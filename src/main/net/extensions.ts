import { MenuItem, session, type BaseWindow, type ContextMenuParams, type Extension, type Menu, type Point, type Rectangle, type Session, type WebContents } from 'electron'
import { ElectronChromeExtensions } from 'electron-chrome-extensions'
import { installChromeWebStore, uninstallExtension, updateExtensions } from 'electron-chrome-web-store'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ID } from '../../shared/types'
import type { Browser } from '../browser'
import { NetRules } from './declarative-net-request'
import { ExtensionGrants, type Grant } from './extension-grants'
import { logInfo } from '../core/log'
import { perf } from '../core/perf'
import { listenBeforeSendHeaders, type ProfileRuntime } from '../core/profiles'
import type { LiveTab } from '../core/tab'

const UPDATE_EVERY = 5 * 3600_000
const BACKGROUNDS_SETTLED_AFTER = 10_000

/** electron-chrome-extensions 4.10 keeps runtime grants in a private map; reaching it is the only way to restore them. */
type LibraryInternals = { api?: { permissions?: { permissionMap?: Map<string, Grant> } } }
/** The library's PopupView, which it doesn't export. */
type Popup = { parent?: BaseWindow; on(event: 'will-move', listener: (position: Point) => void): void }
type ActionMenu = { menu: Menu; extensionId: string; anchorRect: Rectangle; sender?: WebContents }

interface ProfileExtensions {
  library: ElectronChromeExtensions
  session: Session
  folder: string
  grants: ExtensionGrants
  rules: NetRules
}

export class Extensions {
  private byProfile = new Map<ID, ProfileExtensions>()
  private selecting = false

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
      profile.pinnedExtensions = installedIds(folder)
      b.store.save()
    }
    const grants = new ExtensionGrants(join(b.profiles.dir(rt.id), 'extension-permissions.json'))
    const rules = new NetRules(
      rt.session,
      join(b.profiles.dir(rt.id), 'Extension Rules'),
      (wanted) => listenBeforeSendHeaders(rt.session, wanted ? (details, headers) => rules.requestHeaders(details, headers) : undefined),
      () => b.adblock.refresh(rt.session),
      (id) => grants.get(id)?.origins ?? []
    )
    // Before the library's preload, which freezes `chrome`.
    const dnrPreload = join(__dirname, '../preload/extension-dnr.js')
    rt.session.registerPreloadScript({ id: 'yarc-dnr', type: 'frame', filePath: dnrPreload })
    rt.session.registerPreloadScript({ id: 'yarc-dnr-sw', type: 'service-worker', filePath: dnrPreload })
    const ext = new ElectronChromeExtensions({
      session: rt.session,
      createTab: async (details) => {
        const item = b.tabs.newTab(details.url || 'about:blank', { activate: details.active !== false })
        const tab = b.liveFor(item)
        return [tab.wc, b.window.win]
      },
      // Also an echo of our own selectTab: acting on it recursed until the stack overflowed when the tab's window had closed.
      selectTab: (wc) => {
        if (this.selecting) return
        const id = b.itemIdFor(wc)
        if (id) b.activate(id)
      },
      removeTab: (wc) => {
        const id = b.itemIdFor(wc)
        if (id) b.tabs.close(id)
      },
      createWindow: async (details) => {
        const url = Array.isArray(details.url) ? details.url[0] : details.url
        return b.openLittle(url).win
      },
      removeWindow: (win) => {
        if (!win.isDestroyed() && !b.isMainWindow(win)) win.close()
      },
      // As the library does without this hook, every request is granted; here it's also remembered.
      requestPermissions: async (extension, request) => {
        grants.add(extension, request)
        return true
      }
    })
    // After the library's own listener, which resets an extension's grants to its manifest.
    const granted = (ext as unknown as LibraryInternals).api?.permissions?.permissionMap
    rt.session.extensions.on('extension-loaded', (_e, extension) => grants.restore(granted?.get(extension.id), extension.id))
    ext.on('browser-action-popup-created', (popup: Popup) => {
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
    this.byProfile.set(rt.id, { library: ext, session: rt.session, folder, grants, rules })
    // After the library's preload (registered above), so `chrome` already has its APIs to copy.
    const filePath = join(__dirname, '../preload/extension-browser.js')
    rt.session.registerPreloadScript({ id: 'yarc-browser-namespace', type: 'frame', filePath })
    rt.session.registerPreloadScript({ id: 'yarc-browser-namespace-sw', type: 'service-worker', filePath })

    const refresh = (unloadedId?: string) => {
      b.extensionList[rt.id] = rt.session.extensions
        .getAllExtensions()
        .filter((extension) => extension.id !== unloadedId)
        .map((extension) => ({ id: extension.id, name: extension.name, optionsUrl: optionsUrl(extension) }))
      b.emitSoon()
    }
    rt.session.extensions.on('extension-loaded', () => refresh())
    // Electron still lists an extension while it emits extension-unloaded for it.
    rt.session.extensions.on('extension-unloaded', (_event, unloaded) => refresh(unloaded.id))
    try {
      await installChromeWebStore({
        session: rt.session,
        extensionsPath: folder,
        // The library's own updater only tracks one session; we update each profile ourselves.
        autoUpdate: false
      })
    } catch (err) {
      console.error('[extensions] web store setup failed', err)
    }
    refresh()
    if (perf) setTimeout(() => void this.reportBackgrounds(rt.session), BACKGROUNDS_SETTLED_AFTER)
    const update = () => updateExtensions(rt.session).catch((err: unknown) => console.warn('[extensions] update failed', err))
    setTimeout(update, 60_000)
    setInterval(update, UPDATE_EVERY)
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

  async remove(profileId: ID, extensionId: string): Promise<void> {
    const profile = this.byProfile.get(profileId)
    if (!profile) return
    await uninstallExtension(extensionId, { session: profile.session, extensionsPath: profile.folder })
    this.browser.setExtensionPin(profileId, extensionId, false)
    profile.grants.forget(extensionId)
    await profile.rules.forget(extensionId)
    await profile.session.clearStorageData({ origin: `chrome-extension://${extensionId}` })
  }

  /** The library makes a tab it adds the active one when its own active tab is gone; YARC selects tabs itself (`activate`). */
  addTab(tab: LiveTab, win: BaseWindow): void {
    this.selecting = true
    try {
      this.byProfile.get(tab.profileId)?.library.addTab(tab.wc, win)
    } finally {
      this.selecting = false
    }
  }

  selectTab(tab: LiveTab): void {
    const ext = this.byProfile.get(tab.profileId)?.library
    if (!ext) return
    this.selecting = true
    try {
      ext.selectTab(tab.wc)
    } finally {
      this.selecting = false
    }
  }

  /** Call it before YARC knows the tab as an item: the library's removeTab callback closes the item. */
  moveTab(tab: LiveTab, win: BaseWindow): void {
    const ext = this.byProfile.get(tab.profileId)?.library
    if (!ext) return
    ext.removeTab(tab.wc)
    ext.addTab(tab.wc, win)
  }

  contextMenuItems(tab: LiveTab, params: ContextMenuParams): MenuItem[] {
    return this.byProfile.get(tab.profileId)?.library.getContextMenuItems(tab.wc, params) ?? []
  }
}

function optionsUrl(extension: Extension): string | undefined {
  const page = extension.manifest.options_ui?.page || extension.manifest.options_page
  return typeof page === 'string' && URL.canParse(page, extension.url) ? new URL(page, extension.url).href : undefined
}

/** The ids in a profile's Extensions folder (`<id>/<version>/`), read without loading any. */
function installedIds(folder: string): string[] {
  try {
    return readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch {
    return []
  }
}
