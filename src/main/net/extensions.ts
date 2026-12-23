import { BrowserWindow, MenuItem, nativeImage, session, type BaseWindow, type ContextMenuParams, type Extension, type Menu, type Point, type Rectangle, type Session, type View, type WebContents } from 'electron'
import { ElectronChromeExtensions } from 'electron-chrome-extensions'
import { installChromeWebStore } from 'electron-chrome-web-store'
import { join } from 'node:path'
import type { ID } from '../../shared/types'
import type { Browser } from '../browser'
import { NetRules } from './declarative-net-request'
import { ExtensionAccess } from './extension-access'
import { ExtensionApis } from './extension-apis'
import { ExtensionCaptureTab } from './extension-capture-tab'
import { ExtensionDebuggers, type DebuggerIndicator, type ExtensionDebuggerHost } from './extension-debugger'
import { truncateExtensionName } from './extension-debugger-policy'
import { ExtensionGestures } from './extension-gestures'
import { ExtensionTabGroups } from './extension-group-api'
import { ExtensionGrants, readGrants } from './extension-grants'
import { ExtensionGuard } from './extension-guard'
import { ExtensionPermissions, onlyUnasked } from './extension-permissions'
import {
  installPerWindowActiveSync,
  reconcileLibraryActiveTabs,
  rehomeInLibraryStore,
  rehomeWindowInLibraryStore,
  type ExtensionLibraryRouter,
  type ExtensionLibraryStore,
  type ExtensionLibraryTabsApi
} from './extension-rehome'
import { ExtensionSidePanels, type ExtensionSidePanelHost, type VisibleSidePanel } from './extension-side-panel'
import type { ExtensionUpdates } from './extension-updates'
import { foldersIn, isInside, UnpackedFolders, unpackedProblem } from './unpacked-extensions'
import { logInfo, logProblem } from '../core/log'
import { perf } from '../core/perf'
import { listenBeforeSendHeaders, type ProfileRuntime } from '../core/profiles'
import { PromptView } from '../core/prompt-view'
import type { LiveTab } from '../core/tab'
import { fromUi, uiOrigin } from '../core/ui-origin'

const BACKGROUNDS_SETTLED_AFTER = 10_000
const LONGEST_NAME_IN_STORE = 75

/** The library's tabs, router, and private store fields, which it doesn't export. */
type LibraryInternals = {
  api?: { tabs?: ExtensionLibraryTabsApi }
  ctx: {
    router: ExtensionLibraryRouter & { sendEvent(extensionId: string, name: string, ...args: unknown[]): void }
    store: ExtensionLibraryStore & { getTabById(tabId: number): WebContents | undefined }
  }
}
/** The library's PopupView, which it doesn't export. */
type Popup = { extensionId: string; parent?: BaseWindow; on(event: 'will-move' | 'moved', listener: (position: Point) => void): void; setAside(): void; bringBack(): void; destroy(): void }
type ActionMenu = { menu: Menu; extensionId: string; anchorRect: Rectangle; sender?: WebContents }
type ActionClick = { extensionId: string; tab: WebContents; sender?: WebContents; handle: () => void }
type MenuItemClick = { extensionId: string; tab: WebContents }

interface ProfileExtensions {
  library: ElectronChromeExtensions
  session: Session
  folder: string
  grants: ExtensionGrants
  access: ExtensionAccess
  rules: NetRules
  tabGroups: ExtensionTabGroups
  sidePanels: ExtensionSidePanels
  apis: ExtensionApis
  debuggers: ExtensionDebuggers
  unpacked: UnpackedFolders
  updates: Promise<ExtensionUpdates>
}

export class Extensions {
  private byProfile = new Map<ID, ProfileExtensions>()
  private watchedTabs = new WeakSet<WebContents>()
  private selecting = false
  private suppressedActivationTabId: number | undefined
  private reportedUnsupportedTabsApi = false

  constructor(private browser: Browser) {}

  /** <browser-action-list> in the UI needs crx:// there. */
  static prepareUiSession(): void {
    ElectronChromeExtensions.handleCRXProtocol(session.defaultSession)
  }

  async setup(rt: ProfileRuntime): Promise<void> {
    const b = this.browser
    const folder = join(b.profiles.dir(rt.id), 'Extensions')
    const profile = b.store.profile(rt.id)
    // A profile from before pins starts with every extension it has pinned: decided before any loads, so one loaded or a pin changed meanwhile isn't overwritten.
    if (profile && !profile.pinnedExtensions) {
      profile.pinnedExtensions = foldersIn(folder)
      b.store.save()
    }
    // An older format: only what needs no question is taken over.
    const older = readGrants(join(b.profiles.dir(rt.id), 'extension-permissions.json'))
    const grants = new ExtensionGrants(join(b.profiles.dir(rt.id), 'extension-grants.json'), onlyUnasked(older))
    const access = new ExtensionAccess(grants, (extensionId) => rt.session.extensions.getExtension(extensionId)?.manifest)
    const gestures = new ExtensionGestures(rt.session)
    const unpacked = new UnpackedFolders(join(b.profiles.dir(rt.id), 'unpacked-extensions.json'))
    const rules = new NetRules(
      rt.session,
      join(b.profiles.dir(rt.id), 'Extension Rules'),
      (wanted) => listenBeforeSendHeaders(rt.session, wanted ? (details, headers) => rules.requestHeaders(details, headers) : undefined),
      () => b.adblock.refresh(rt.session),
      (extensionId, url) => access.reaches(extensionId, url)
    )
    const apis = new ExtensionApis(rt.session, {
      access,
      shortcuts: () => b.state.settings.shortcuts
    })
    const tabGroups = new ExtensionTabGroups(apis)
    const sidePanelHost = this.sidePanelHost(rt.id)
    const sidePanels = new ExtensionSidePanels(apis, sidePanelHost, gestures, join(b.profiles.dir(rt.id), 'extension-side-panel.json'))
    const debuggers = new ExtensionDebuggers(apis, this.debuggerHost(rt.id))
    const captureTab = new ExtensionCaptureTab(apis, access, (windowId) => this.activeTabInWindow(rt.id, windowId))
    const internals = () => (ext as unknown as LibraryInternals).ctx
    let lastPopup: Popup | undefined
    const permissions = new ExtensionPermissions(access, {
      spendGesture: (extensionId) => gestures.spendOnQuestion(extensionId),
      ask: (extension, wants) => this.askUser(rt.id, extension, wants, lastPopup),
      changed: (extensionId, event, change) => {
        internals().router.sendEvent(extensionId, event, change)
        refresh()
      }
    })
    // Before the library's preload, which freezes `chrome`.
    const dnrPreload = join(__dirname, '../preload/extension-dnr.js')
    rt.session.registerPreloadScript({ id: 'yarc-dnr', type: 'frame', filePath: dnrPreload })
    rt.session.registerPreloadScript({ id: 'yarc-dnr-sw', type: 'service-worker', filePath: dnrPreload })
    const apisPreload = join(__dirname, '../preload/extension-apis.js')
    rt.session.registerPreloadScript({ id: 'yarc-ext-apis', type: 'frame', filePath: apisPreload })
    rt.session.registerPreloadScript({ id: 'yarc-ext-apis-sw', type: 'service-worker', filePath: apisPreload })
    const ext = new ElectronChromeExtensions({
      session: rt.session,
      assignTabDetails: (details, tab) => {
        details.groupId = tabGroups.groupIdOf(tab.id)
      },
      createTab: async (details) => {
        const ownSpace = b.state.spaces.find((space) => space.profileId === rt.id)
        if (!ownSpace) throw new Error(`No space available for profile ${rt.id}`)
        const candidate = b.windowByElectronId(details.windowId) ?? b.focusedWindow() ?? b.cur
        const wrongBlank = candidate?.blank && candidate.blank.profileId !== rt.id
        const target = wrongBlank ? b.preferredMainWindow() : candidate
        let tab!: LiveTab
        const run = (): void => {
          const inBlank = !!target?.blank && target.blank.profileId === rt.id
          const preferredSpaceId = inBlank ? target.blank!.homeSpaceId : b.space.profileId === rt.id ? b.space.id : ownSpace.id
          const targetSpace = b.spaceForProfile(rt.id, preferredSpaceId)
          if (!targetSpace) throw new Error(`No space available for profile ${rt.id}`)
          const item = b.tabs.newTab(details.url || 'about:blank', {
            activate: details.active !== false,
            spaceId: targetSpace.id,
            inBlank
          })
          tab = b.liveFor(item)
          if (tab.profileId !== rt.id) throw new Error(`Created tab profile mismatch for ${rt.id}`)
        }
        if (target?.open) b.inWin(target, run)
        else {
          b.ensureWindow()
          run()
        }
        this.reconcile(rt.id)
        return [tab.wc, (target?.open ? target : b.cur).main.win]
      },
      // Also an echo of our own selectTab: acting on it recursed until the stack overflowed when the tab's window had closed.
      selectTab: (wc, win) => {
        if (this.selecting) return
        const id = b.itemIdFor(wc)
        if (!id) return
        const target = win && !win.isDestroyed() ? b.windowByElectronId(win.id) : undefined
        if (target?.open && !target.blank && !b.blankWindowHolding(id)) b.inWin(target, () => b.activate(id))
        else b.activate(id)
      },
      removeTab: (wc) => {
        const id = b.itemIdFor(wc)
        if (id) b.closeTabById(id)
      },
      createWindow: async (details) => {
        const url = Array.isArray(details.url) ? details.url[0] : details.url
        return b.openLittle(url).win
      },
      removeWindow: (win) => {
        if (!win.isDestroyed() && !b.isMainWindow(win)) win.close()
      },
      guard: new ExtensionGuard(access, permissions, {
        fromUi,
        tabAddress: (tabId) => internals().store.getTabById(tabId)?.getURL(),
        questionIsOpen: () => PromptView.extensionQuestions().length > 0
      })
    })
    ext.on('browser-action-clicked', ({ extensionId, tab, sender, handle }: ActionClick) => {
      if (!sender || sender.isDestroyed() || !sender.getURL().startsWith(`${uiOrigin()}/`)) return
      const clickedWindowId = b.windowOf(sender)?.win.id
      gestures.record(extensionId)
      if (tab === this.activeTabInWindow(rt.id, clickedWindowId)) access.grantActiveTab(extensionId, tab)
      const targetWindowId = clickedWindowId ?? sidePanelHost.tabForId(tab.id)?.windowId
      const targetTabId = clickedWindowId !== undefined ? sidePanelHost.activeTabIdInWindow(clickedWindowId) : tab.id
      if (sidePanels.handleActionClick(extensionId, targetTabId, targetWindowId)) handle()
    })
    ext.on('context-menu-clicked', ({ extensionId, tab }: MenuItemClick) => {
      gestures.record(extensionId)
      access.grantActiveTab(extensionId, tab)
    })
    ext.on('browser-action-popup-created', (popup: Popup) => {
      lastPopup = popup
      const extensionUrl = `chrome-extension://${popup.extensionId}/`
      // A window of its own, it would cover a question.
      this.dropQuestion(rt.id, extensionUrl)
      for (const question of PromptView.extensionQuestions()) b.profiles.permissionQueue.answer(question.id, 'dismiss')
      // The library shows it only once its page has loaded: by then another extension's question can be on screen.
      popup.on('moved', () => {
        if (PromptView.extensionQuestions().some(({ origin }) => origin !== extensionUrl)) popup.destroy()
      })
      const origin = popup.parent && b.sidebarOrigin(popup.parent)
      // The library places the popup from the anchor plus the window's origin; the position it emits is the one it then applies.
      if (origin) popup.on('will-move', (position: Point) => Object.assign(position, { x: position.x + origin.x, y: position.y + origin.y }))
    })
    ext.on('browser-action-context-menu', ({ menu, extensionId, anchorRect, sender }: ActionMenu) => {
      const clickedWindow = (sender && b.windowOf(sender)) ?? b.window
      const pinned = b.store.profile(rt.id)?.pinnedExtensions?.includes(extensionId) ?? false
      menu.append(new MenuItem({ type: 'separator' }))
      menu.append(new MenuItem({ label: pinned ? 'Unpin' : 'Pin', click: () => b.setExtensionPin(rt.id, extensionId, !pinned) }))
      const origin = b.sidebarOrigin(clickedWindow.win) ?? { x: 0, y: 0 }
      menu.popup({ window: clickedWindow.win, x: Math.floor(anchorRect.x + origin.x), y: Math.floor(anchorRect.y + anchorRect.height + origin.y) })
    })
    let updates: ExtensionUpdates | undefined
    const updatesReady = import('./extension-updates').then(({ ExtensionUpdates }) => (updates = new ExtensionUpdates(rt.session, folder, join(b.profiles.dir(rt.id), 'Extension Updates'), access, () => refresh())))
    this.byProfile.set(rt.id, { library: ext, session: rt.session, folder, grants, access, rules, tabGroups, sidePanels, apis, debuggers, unpacked, updates: updatesReady })
    const extInternals = ext as unknown as LibraryInternals
    const isManagedWindow = (windowId: number) => !!b.windowByElectronId(windowId) || b.openLittles().some((little) => little.win.id === windowId)
    const managedWindowIdFor = (win: BrowserWindow | null | undefined): number | undefined => {
      if (!win || win.isDestroyed()) return undefined
      if (isManagedWindow(win.id)) return win.id
      const parent = win.getParentWindow()
      return parent && !parent.isDestroyed() && isManagedWindow(parent.id) ? parent.id : undefined
    }
    tabGroups.register(extInternals.ctx?.store, () => managedWindowIdFor(BrowserWindow.getFocusedWindow()) ?? sidePanelHost.currentWindowId())
    const synced = installPerWindowActiveSync(extInternals.api?.tabs, extInternals.ctx?.store, extInternals.ctx?.router, {
      reconcile: () => this.reconcile(rt.id),
      shouldSuppressActivation: (tabId) => this.suppressedActivationTabId === tabId,
      isLiveWindowId: isManagedWindow,
      focusedWindowId: () => managedWindowIdFor(BrowserWindow.getFocusedWindow()),
      windowIdForSender: (sender) => (sender.isDestroyed() ? undefined : managedWindowIdFor(BrowserWindow.fromWebContents(sender))),
      fallbackFocusedWindowId: () => {
        const win = (b.focusedWindow() ?? b.cur)?.main.win
        return win && !win.isDestroyed() ? win.id : undefined
      }
    })
    if (!synced && !this.reportedUnsupportedTabsApi) {
      this.reportedUnsupportedTabsApi = true
      logProblem('electron-chrome-extensions tabs API layout changed; per-window active sync inactive')
    }
    // After the library's preload (registered above), so `chrome` already has its APIs to copy.
    const filePath = join(__dirname, '../preload/extension-browser.js')
    rt.session.registerPreloadScript({ id: 'yarc-browser-namespace', type: 'frame', filePath })
    rt.session.registerPreloadScript({ id: 'yarc-browser-namespace-sw', type: 'service-worker', filePath })

    const refresh = (unloadedId?: string) => {
      b.extensionList[rt.id] = rt.session.extensions
        .getAllExtensions()
        .filter((extension) => extension.id !== unloadedId)
        .map((extension) => ({
          id: extension.id,
          name: truncateExtensionName(extension.name, LONGEST_NAME_IN_STORE),
          optionsUrl: optionsUrl(extension),
          unpacked: unpacked.has(extension.path) || undefined,
          update: updates?.waitingFor(extension.id)
        }))
      b.emitSoon()
    }
    rt.session.extensions.on('extension-loaded', (_event, loaded) => {
      access.reset(loaded.id)
      sidePanels.registerExtension(loaded)
      refresh()
    })
    // Electron still lists an extension while it emits extension-unloaded for it; updates/reloads also fire this, so keep persisted panel behavior until remove().
    rt.session.extensions.on('extension-unloaded', (_event, unloaded) => {
      sidePanels.unloadExtension(unloaded.id)
      apis.forgetExtension(unloaded.id)
      debuggers.detachExtension(unloaded.id, false)
      captureTab.forgetExtension(unloaded.id)
      gestures.forget(unloaded.id)
      access.reset(unloaded.id)
      refresh(updates?.replacing === unloaded.id ? undefined : unloaded.id)
    })
    try {
      await installChromeWebStore({
        session: rt.session,
        extensionsPath: folder,
        uninstall: (extensionId) => this.remove(rt.id, extensionId),
        // The library's own updater only tracks one session; we update each profile ourselves.
        autoUpdate: false
      })
      await (await updatesReady).loadVersionBeforeRefused()
    } catch (err) {
      console.error('[extensions] web store setup failed', err)
    }
    await this.loadSavedUnpacked(rt.session, unpacked)
    ;(await updatesReady).keepChecking()
    refresh()
    if (perf) setTimeout(() => void this.reportBackgrounds(rt.session), BACKGROUNDS_SETTLED_AFTER)
  }

  /** The web store library asks for each background the moment it loaded the extension, before Chromium has registered it, and logs "Failed to start worker" for every one. Asked once things settled, the answer is real. Only while measuring (YARC_PERF): the log would name the extensions. */
  private async reportBackgrounds(ses: Session): Promise<void> {
    for (const extension of ses.extensions.getAllExtensions()) {
      if (!extension.manifest.background?.service_worker) continue
      try {
        await ses.serviceWorkers.startWorkerForScope(`chrome-extension://${extension.id}/`)
        logInfo(`[extensions] the background of ${extension.name} runs`)
      } catch (err) {
        console.error(`[extensions] the background of ${extension.name} (${extension.id}) does not run:`, (err as Error).message)
      }
    }
  }

  private async loadSavedUnpacked(profileSession: Session, unpacked: UnpackedFolders): Promise<void> {
    for (const unpackedFolder of [...unpacked.list()]) {
      // Its manifest may have changed since it was loaded from Settings.
      const problem = await unpackedProblem(unpackedFolder)
      // Settings may have loaded or removed it while the manifest was read.
      if (!unpacked.has(unpackedFolder) || profileSession.extensions.getAllExtensions().some((extension) => extension.path === unpackedFolder)) continue
      if (problem) console.warn(`[extensions] an unpacked extension isn’t loaded: ${problem}`)
      else await profileSession.extensions.loadExtension(unpackedFolder).catch((err: unknown) => console.warn('[extensions] could not load an unpacked extension', err))
    }
  }

  async loadUnpacked(profileId: ID, folder: string): Promise<string> {
    // A profile starts, and sets its extensions up, with its first page.
    if (!this.browser.incognito) this.browser.profiles.get(profileId)
    const profile = this.byProfile.get(profileId)
    if (!profile) throw new Error('this profile has no extensions')
    if (isInside(profile.folder, folder)) throw new Error('it’s already installed from the Chrome Web Store')
    const problem = await unpackedProblem(folder)
    if (problem) throw new Error(problem)
    const savedBefore = profile.unpacked.has(folder)
    profile.unpacked.add(folder)
    const loadedBefore = profile.session.extensions.getAllExtensions().find((extension) => extension.path === folder)
    if (loadedBefore) profile.session.extensions.removeExtension(loadedBefore.id)
    try {
      return (await profile.session.extensions.loadExtension(folder)).name
    } catch (err) {
      if (!savedBefore) profile.unpacked.forget(folder)
      throw err
    }
  }

  async reload(profileId: ID, extensionId: string): Promise<string> {
    const profile = this.byProfile.get(profileId)
    const folder = profile?.session.extensions.getExtension(extensionId)?.path
    if (!folder || !profile?.unpacked.has(folder)) throw new Error('only an unpacked extension can be reloaded')
    return this.loadUnpacked(profileId, folder)
  }

  async remove(profileId: ID, extensionId: string): Promise<void> {
    const profile = this.byProfile.get(profileId)
    if (!profile) return
    this.dropQuestion(profileId, `chrome-extension://${extensionId}/`)
    const loadedFrom = profile.session.extensions.getExtension(extensionId)?.path
    // An unpacked extension's folder is the user's own: only YARC's record of it goes.
    if (loadedFrom && profile.unpacked.has(loadedFrom)) {
      profile.unpacked.forget(loadedFrom)
      profile.session.extensions.removeExtension(extensionId)
    } else await (await profile.updates).uninstall(extensionId)
    this.browser.setExtensionPin(profileId, extensionId, false)
    profile.sidePanels.removeExtension(extensionId)
    profile.apis.forgetExtension(extensionId)
    profile.debuggers.detachExtension(extensionId, false)
    profile.grants.forget(extensionId)
    profile.access.reset(extensionId)
    await profile.rules.forget(extensionId)
    await profile.session.clearStorageData({ origin: `chrome-extension://${extensionId}` })
  }

  async answerUpdate(profileId: ID, extensionId: string, wants: string[], allowed: boolean): Promise<void> {
    const updates = await this.byProfile.get(profileId)?.updates
    if (allowed) await updates?.install(extensionId, wants)
    else updates?.decline(extensionId, wants)
  }

  reconcile(profileId: ID): void {
    const ext = this.byProfile.get(profileId)?.library
    if (!ext) return
    const { expectedActive, managedWindows } = this.browser.extensionWindowState(profileId)
    reconcileLibraryActiveTabs((ext as unknown as LibraryInternals).ctx?.store, expectedActive, managedWindows)
  }

  reconcileAll(): void {
    for (const profileId of this.byProfile.keys()) this.reconcile(profileId)
  }

  /** The library makes a tab it adds the active one when its own active tab is gone; YARC selects tabs itself (`activate`). */
  addTab(tab: LiveTab, win: BaseWindow): void {
    if (tab.destroyed || win.isDestroyed()) return
    const profile = this.byProfile.get(tab.profileId)
    if (!profile) return
    const tabId = tab.wc.id
    if (!this.watchedTabs.has(tab.wc)) {
      this.watchedTabs.add(tab.wc)
      tab.wc.once('destroyed', () => {
        profile.tabGroups.tabRemoved(tabId)
        profile.sidePanels.tabRemoved(tabId)
        profile.debuggers.tabRemoved(tabId)
      })
    }
    const { expectedActive } = this.browser.extensionWindowState(tab.profileId)
    const previousSuppressed = this.suppressedActivationTabId
    if (expectedActive.get(win) !== tab.wc) this.suppressedActivationTabId = tab.wc.id
    this.selecting = true
    try {
      profile.library.addTab(tab.wc, win)
      this.reconcile(tab.profileId)
    } finally {
      this.suppressedActivationTabId = previousSuppressed
      this.selecting = false
    }
  }

  visibleSidePanel(windowId: number, profileId: ID, activeTabId?: number, keepElsewhere?: (view: View) => boolean): VisibleSidePanel | undefined {
    return this.byProfile.get(profileId)?.sidePanels.visibleFor(windowId, activeTabId, keepElsewhere)
  }

  isSidePanelView(view: View): boolean {
    for (const profile of this.byProfile.values()) {
      if (profile.sidePanels.isPanelView(view)) return true
    }
    return false
  }

  closeSidePanel(windowId: number, profileId: ID, activeTabId?: number): boolean {
    return this.byProfile.get(profileId)?.sidePanels.closeVisible(windowId, activeTabId) ?? false
  }

  windowClosed(windowId: number): void {
    for (const profile of this.byProfile.values()) profile.sidePanels.windowClosed(windowId)
  }

  private sidePanelHost(profileId: ID): ExtensionSidePanelHost {
    const browser = this.browser
    const openWindowId = (): number => (browser.cur?.open && !browser.cur.main.win.isDestroyed() ? browser.cur.main.win.id : -1)
    const windowOfTab = (tab: LiveTab): number => {
      const owner = browser.wins.find((window) => window.open && (window.peek?.tab === tab || window.main.isShown(tab.view)))
      return owner ? owner.main.win.id : openWindowId()
    }
    const selectedTabId = (windowId: number): number | undefined => {
      const targetWindow = browser.wins.find((window) => window.open && window.main.win.id === windowId)
      if (!targetWindow) return undefined
      const itemId = targetWindow === browser.cur ? browser.space.activeItemId : targetWindow.view.selected[targetWindow.view.activeSpaceId]
      const tab = itemId ? browser.live.get(itemId) : undefined
      if (!tab || tab.destroyed || tab.profileId !== profileId) return undefined
      return tab.wc.id
    }
    return {
      profileId,
      currentWindowId: openWindowId,
      hasMainWindow: (windowId: number): boolean => browser.wins.some((window) => window.open && window.main.win.id === windowId),
      tabForId: (tabId: number) => {
        for (const tab of browser.live.values()) {
          if (!tab.destroyed && tab.profileId === profileId && tab.wc.id === tabId) {
            return { tabId, windowId: windowOfTab(tab) }
          }
        }
        return undefined
      },
      activeTabIdInWindow: selectedTabId,
      lastTabActivationAt: (windowId: number): number => browser.lastTabActivationAt(windowId),
      openExternalUrl: (windowId: number, ownerProfileId: ID, url: string): void => {
        browser.openUrlInWindow(windowId, ownerProfileId, url)
      },
      isPanelSlotTaken: (windowId: number): boolean => browser.isAiChatShownInWindow(windowId),
      onPanelOpened: (windowId: number): void => {
        browser.sidePanelOpened(windowId)
      },
      onLayoutChanged: (windowId: number): void => {
        browser.relayoutWindow(windowId)
      },
      onInput: (windowId: number, event, input): void => {
        browser.handleSidePanelInput(windowId, event, input)
      }
    }
  }

  debuggerOf(tab: LiveTab): DebuggerIndicator | undefined {
    if (tab.destroyed) return undefined
    return this.byProfile.get(tab.profileId)?.debuggers.indicatorFor(tab.wc.id)
  }

  activeDebuggers(): Array<{ profileId: ID; tabId: number; extensionId: string; extensionName: string }> {
    const active: Array<{ profileId: ID; tabId: number; extensionId: string; extensionName: string }> = []
    for (const [profileId, entry] of this.byProfile) {
      for (const session of entry.debuggers.activeSessions()) {
        active.push({ profileId, ...session })
      }
    }
    return active
  }

  detachDebuggerByUser(tab: LiveTab): boolean {
    if (tab.destroyed) return false
    return this.byProfile.get(tab.profileId)?.debuggers.detachByUser(tab.wc.id) ?? false
  }

  detachExtensionDebuggerByUser(profileId: ID, extensionId: string, excludeTabIds?: ReadonlySet<number>): void {
    this.byProfile.get(profileId)?.debuggers.detachExtension(extensionId, true, excludeTabIds)
  }

  private debuggerHost(profileId: ID): ExtensionDebuggerHost {
    const browser = this.browser
    const toTarget = (tab: LiveTab) => ({ tabId: tab.wc.id, wc: tab.wc, title: tab.wc.getTitle(), url: tab.wc.getURL() })
    return {
      tabForId: (tabId: number) => {
        for (const tab of browser.live.values()) {
          if (!tab.destroyed && tab.profileId === profileId && tab.wc.id === tabId) return toTarget(tab)
        }
        return undefined
      },
      listTabs: () => {
        const targets = []
        for (const tab of browser.live.values()) {
          if (!tab.destroyed && tab.profileId === profileId) targets.push(toTarget(tab))
        }
        return targets
      },
      onDebuggerChanged: (): void => {
        browser.scheduleDebuggerRelayout()
      }
    }
  }

  selectTab(tab: LiveTab): void {
    if (tab.destroyed) return
    const ext = this.byProfile.get(tab.profileId)?.library
    if (!ext) return
    this.selecting = true
    try {
      ext.selectTab(tab.wc)
      this.reconcileAll()
    } finally {
      this.selecting = false
    }
  }

  private reportedUnsupportedStore = false

  private activateRehomedTab(internals: LibraryInternals, wc: WebContents): void {
    this.selecting = true
    try {
      if (internals.api?.tabs?.onActivated) internals.api.tabs.onActivated(wc.id)
      else internals.ctx?.store?.setActiveTab?.(wc)
    } finally {
      this.selecting = false
    }
  }

  rehomeTab(tab: LiveTab, win: BaseWindow, options: { syncActive?: boolean } = {}): void {
    if (tab.destroyed || win.isDestroyed()) return
    const profile = this.byProfile.get(tab.profileId)
    if (!profile) return
    const ext = profile.library
    const syncActive = options.syncActive !== false
    const internals = ext as unknown as LibraryInternals
    const store = internals.ctx?.store
    const activate = syncActive
      ? () => {
          const { expectedActive } = this.browser.extensionWindowState(tab.profileId)
          if (expectedActive.get(win) !== tab.wc) return
          this.activateRehomedTab(internals, tab.wc)
        }
      : undefined
    const result = rehomeInLibraryStore(store, tab.wc, win, activate)
    if (result === 'untracked') this.addTab(tab, win)
    else if (result === 'rehomed') {
      profile.tabGroups.tabRehomed(tab.wc, win.id)
      if (syncActive) this.reconcile(tab.profileId)
    } else if (result === 'unsupported' && !this.reportedUnsupportedStore) {
      this.reportedUnsupportedStore = true
      logProblem('electron-chrome-extensions store layout changed; skipping tab rehome')
    }
  }

  rehomeWindowTabs(closingWin: BaseWindow, fallbackWin: BaseWindow): void {
    if (closingWin === fallbackWin || fallbackWin.isDestroyed()) return
    for (const [profileId, profile] of this.byProfile) {
      const internals = profile.library as unknown as LibraryInternals
      const store = internals.ctx?.store
      const { expectedActive } = this.browser.extensionWindowState(profileId)
      const moved = rehomeWindowInLibraryStore(store, closingWin, fallbackWin, (wc) => {
        if (expectedActive.get(fallbackWin) !== wc) return
        this.activateRehomedTab(internals, wc)
      })
      if (moved) {
        for (const tab of store?.tabs ?? []) {
          if (!tab.isDestroyed() && store?.tabToWindow?.get(tab) === fallbackWin) profile.tabGroups.tabRehomed(tab, fallbackWin.id)
        }
      }
      this.reconcile(profileId)
    }
  }

  contextMenuItems(tab: LiveTab, params: ContextMenuParams): MenuItem[] {
    return this.byProfile.get(tab.profileId)?.library.getContextMenuItems(tab.wc, params) ?? []
  }

  private async askUser(profileId: ID, extension: Extension, wants: string[], popup?: Popup): Promise<boolean> {
    const { profiles } = this.browser
    const page = this.activeTabInWindow(profileId) ?? this.tabUnderErrorScreen(profileId)
    if (!page || profiles.permissionQueue.askedByExtension(profileId, extension.url)?.wcId === page.id) return false
    this.dropQuestion(profileId, extension.url)
    profiles.cancelRequestsOnLeave(page)
    if (popup?.extensionId === extension.id) popup.setAside()
    else popup?.destroy()
    const asking = { name: truncateExtensionName(extension.name), icon: iconAsDataUrl(extension), wants }
    const { allowed, byUser } = await new Promise<{ allowed: boolean; byUser: boolean }>((answered) =>
      profiles.permissionQueue.request({ profileId, wcId: page.id, origin: extension.url, permission: 'extension', extension: asking }, (allowed, byUser) => answered({ allowed, byUser }))
    )
    if (byUser) popup?.bringBack()
    else popup?.destroy()
    return allowed
  }

  private dropQuestion(profileId: ID, extensionUrl: string): void {
    const { permissionQueue } = this.browser.profiles
    const question = permissionQueue.askedByExtension(profileId, extensionUrl)
    if (question) permissionQueue.answer(question.id, 'dismiss')
  }

  private tabUnderErrorScreen(profileId: ID): WebContents | undefined {
    const tab = this.browser.activeTab()
    return tab?.problem && tab.profileId === profileId ? tab.wc : undefined
  }

  private activeTabInWindow(profileId: ID, windowId?: number): WebContents | undefined {
    const browser = this.browser
    if (windowId !== undefined) {
      const little = [...browser.littles].find((win) => !win.win.isDestroyed() && win.profile.id === profileId && win.win.id === windowId)
      const littleTab = little?.liveTab
      if (littleTab && littleTab.profileId === profileId) return littleTab.wc
    } else {
      const focused = BrowserWindow.getFocusedWindow()
      if (focused) {
        const little = [...browser.littles].find((win) => win.win === focused && !win.win.isDestroyed() && win.profile.id === profileId)
        const littleTab = little?.liveTab
        if (littleTab && littleTab.profileId === profileId) return littleTab.wc
      }
    }
    const targetWindow = windowId === undefined ? browser.cur : browser.wins.find((window) => window.open && window.main.win.id === windowId)
    if (!targetWindow || !targetWindow.open || targetWindow.main.win.isDestroyed()) return undefined
    let tab: LiveTab | undefined
    if (targetWindow === browser.cur) {
      tab = browser.activeTab()
    } else if (targetWindow.peek && !targetWindow.peek.tab.destroyed) {
      tab = targetWindow.peek.tab
    } else {
      const itemId = targetWindow.view.selected[targetWindow.view.activeSpaceId]
      tab = itemId ? browser.live.get(itemId) : undefined
    }
    if (!tab || tab.destroyed || tab.profileId !== profileId) return undefined
    if (!targetWindow.main.isShown(tab.view) && targetWindow.peek?.tab !== tab) return undefined
    return tab.wc
  }
}

function optionsUrl(extension: Extension): string | undefined {
  const page = extension.manifest.options_ui?.page || extension.manifest.options_page
  return typeof page === 'string' && URL.canParse(page, extension.url) ? new URL(page, extension.url).href : undefined
}

function iconAsDataUrl({ path, manifest }: Extension): string | undefined {
  const [largest] = Object.entries<string>(manifest.icons ?? {}).sort(([size], [otherSize]) => Number(otherSize) - Number(size))
  const icon = largest && nativeImage.createFromPath(join(path, largest[1]))
  return icon && !icon.isEmpty() ? icon.resize({ height: 40, quality: 'best' }).toDataURL() : undefined
}
