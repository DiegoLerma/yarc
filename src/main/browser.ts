import {
  app,
  BrowserWindow,
  nativeTheme,
  powerMonitor,
  screen,
  type BaseWindow,
  type BrowserWindowConstructorOptions,
  type ContextMenuParams,
  type Event,
  type Input,
  type Point,
  type Rectangle,
  type PostBody,
  type Result,
  type View,
  type WebContents
} from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Action } from '../shared/actions'
import { fileKind } from '../shared/bend-formats'
import type { BendsPanel } from '../shared/bend-views'
import { withPin } from '../shared/extension-pins'
import { IPC, type ToastMessage, type ToastPress } from '../shared/ipc'
import type { CommandId, Shortcuts } from '../shared/keymap'
import { findCanvas, findItem, itemsWithFavicon, profileOfItem } from '../shared/tree'
import type {
  AppState,
  DefaultBrowserState,
  ExtensionInfo,
  ID,
  OverlayMode,
  Rect,
  Space,
  TabItem,
  WindowView
} from '../shared/types'
import { sameRect } from '../shared/state-sync'
import { layoutPanes, PANE_BAR, paneIds, splitOf, SPLIT_GAP, todayInsertIndex } from '../shared/split'
import { afterEvent, startTour, type TourEvent, type TourProgress } from '../shared/tour'
import { routeFor } from '../shared/link-routes'
import { addressAfterNavigation, hostOf, originOf } from '../shared/url'
import { appearanceOf, seaNow, STILL_HOUR } from '../shared/sea'
import type { ImportSummary } from '../shared/onboarding'
import { AdBlock } from './net/adblock'
import { AiHints } from './features/ai-hints'
import { BEND_SCREENS, Bends } from './features/bends'
import { Canvases } from './features/canvas'
import { DownloadList } from './core/download-list'
import { FaviconCache } from './core/favicon-cache'
import { Extensions } from './net/extensions'
import { ImportScan } from './importers'
import { LittleWindow } from './features/little'
import { SidebarUndo } from './features/sidebar-undo'
import { LiveFolders } from './features/live-folders'
import { logInfo, logProblem, setLogContext } from './core/log'
import { perf, stopwatch } from './core/perf'
import { Media } from './features/media'
import { Mirror, stillOf } from './features/mirror'
import { DockedDevtools } from './features/docked-devtools'
import { dockedAiChatLayout } from '../shared/ai-chat-layout'
import { dockedDevtoolsLayout } from '../shared/devtools-layout'
import { dockedSidePanelLayout } from '../shared/side-panel-layout'
import { AiChatView } from './core/ai-chat-view'
import { AiChatHost } from './features/ai-chat-host'
import { commandBarPlace } from '../shared/command-bar-place'
import { showsPeekingSidebar, TOP_BAR_HEIGHT } from '../shared/sidebar-geometry'
import { Peek, sameSite } from './features/peek'
import { buildContextMenu } from './features/menus'
import { Profiles, type ProfileRuntime } from './core/profiles'
import type { SiteDecisions } from './core/site-permissions'
import { overlayRect, peekRects, promptAnchor, trafficLightsAt, type WindowFrame } from './features/overlay-layout'
import { PageSwipe, type SwipeTarget } from './features/page-swipe'
import { AgentBarView } from './core/agent-bar-view'
import { PromptView } from './core/prompt-view'
import { QuestionView } from './core/question-view'
import type { Question } from './features/questions'
import { ToastView } from './core/toast-view'
import { SharePicker } from './core/share-picker'
import { setSwipeStage } from './core/swipe-nav'
import { incognitoState, newId, Store } from './core/store'
import { HistorySync } from './sync'
import { adoptedTabView, LiveTab, type OpenDisposition, type SleepingSnapshot, type TabHost } from './core/tab'
import { becomeDefaultBrowser, defaultBrowserState, type DefaultBrowserResult } from './core/default-browser'
import { registerIpc } from './ipc'
import { dispatch, handleDevtoolsInput, handleInput, runCommand } from './features/commands'
import { Agent } from './features/agent'
import { Spaces } from './features/spaces'
import { Splits } from './features/splits'
import { Tabs } from './features/tabs'
import { WhatsNew } from './features/whats-new'
import { Practice } from './features/practice'
import { Updater } from './update/updater'
import { MainWindow, PAD, type ViewSlot } from './core/window'
import { setAppIcon } from './core/app-icon'
import { setUiReduceMotion } from './core/ui-view'
import { StateTarget } from './features/state-sender'
import { addHeldTab, allHeldIds, blankSpaceOf, originSpaceIdForTab, projectBlankState, projectMainState, reconcileBlank, type BlankWorkspace } from './features/blank-state'
import { returnAllFromBlank } from './features/window-detach'
import { applyView, captureView, cascade, newView, selectedIn, spaceOf, splitsIn, stateForView, viewFromState } from './features/window-state'

const SEA_CHECK_EVERY = 60_000
const HOUSEKEEPING_EVERY = 5 * 60_000
const FAVICON_PRUNE_DELAY = 60_000
const FAVICON_PRUNE_EVERY = 24 * 3600_000
// Slack past the revealed sidebar's edge: room to grab it to resize, and no enter/leave flicker at the screen's edge.
const SIDEBAR_REVEAL_GRACE_PX = 32
const HIDE_ON_LEAVE_DELAY_MS = 300
const TITLE_BAR_GRACE_PX = 16

export class WindowSession {
  peek: Peek | undefined
  sidebarReveal = false
  tabDrag: ID | undefined
  /** Hides the revealed sidebar or the window buttons once the pointer has left them. */
  hideOnLeave: ReturnType<typeof setTimeout> | undefined
  /** Closing because a window of the other kind took its place (`Browser.reopenWindows`). */
  replaced = false
  fullscreenTab: LiveTab | undefined
  switcher: { order: ID[]; index: number } | undefined
  layout: AppState['layout'] = { content: { x: 0, y: 0, width: 0, height: 0 }, views: [] }
  uiTarget = new StateTarget()
  overlayTarget = new StateTarget()
  lastFocusedAt = 0
  blank: BlankWorkspace | undefined

  constructor(
    readonly main: MainWindow,
    readonly view: WindowView,
    blank?: BlankWorkspace
  ) {
    this.blank = blank
  }

  get open(): boolean {
    return !this.main.win.isDestroyed()
  }
}

export class Browser implements TabHost {
  readonly store: Store
  readonly favicons: FaviconCache | undefined
  readonly profiles: Profiles
  readonly extensions: Extensions
  readonly adblock: AdBlock
  readonly aiHints: AiHints
  readonly updater: Updater
  /** History sync; only the main controller has it, so incognito windows never sync. */
  readonly historySync: HistorySync | undefined
  /** AI apps over MCP; only the main controller has it, so incognito windows are never reachable. */
  readonly agent: Agent | undefined
  /** Built-in AI chat sidebar; only the main controller has it, never incognito. */
  readonly aiChat: AiChatHost | undefined
  readonly main: Browser | undefined
  private ownBends: Bends | undefined
  wins: WindowSession[] = []
  /** The window commands act on; after the last window closes on macOS it stays, closed. */
  cur!: WindowSession
  private reportedLost: WindowSession | undefined
  readonly live = new Map<ID, LiveTab>()
  private readonly sleeping = new Map<ID, SleepingSnapshot>()
  private onBattery = false
  readonly seaHour = process.env.YARC_TEST ? Number(process.env.YARC_SEA_HOUR ?? STILL_HOUR) : undefined
  readonly canvases = new Canvases(this)
  readonly devtools = new DockedDevtools(
    (tab) => this.inWin(this.winOf(tab), () => this.relayout()),
    (tab, event, input) => {
      this.use(this.winOf(tab))
      handleDevtoolsInput(this, event, input)
    }
  )
  readonly tabs = new Tabs(this)
  readonly splits = new Splits(this)
  readonly spaces = new Spaces(this)
  readonly whatsNew = new WhatsNew(this)
  readonly practice = new Practice(this)
  readonly liveFolders = new LiveFolders(this)
  readonly sidebarUndo = new SidebarUndo(this)
  readonly media = new Media(this)
  private readonly swipe = new PageSwipe((page) => this.swipeTarget(page))
  /** The space editor's unsaved colors; no `spaceId` is a new space, shown on its window's current one. */
  colorPreview: { window: WindowSession; spaceId?: ID; color: string; color2?: string } | undefined
  private mirror = new Mirror((wc, still) => this.sendStill(wc, still))
  recordingShortcut = false
  readonly downloads = new DownloadList({
    toast: (text, downloadId) => (downloadId ? this.toastOfDownload(text, downloadId) : this.toast(text)),
    startedByPage: (page) => [...this.live.values()].some((tab) => tab.wc === page && !tab.userActivated),
    changed: () => this.emitSoon(),
    progressed: () => this.emitSlowly(),
    finished: (path, unasked) => this.reviewDownloadedBend(path, unasked)
  })
  extensionList: Record<ID, ExtensionInfo[]> = {}
  private emitTimer: NodeJS.Timeout | undefined
  private slowEmitTimer: NodeJS.Timeout | undefined
  private debuggerRelayoutTimer: NodeJS.Immediate | undefined
  private lastDebuggerVisibility: string | undefined
  private lastFaviconPrune = 0
  readonly littles = new Set<LittleWindow>()

  /** Read this, not `littles`: Electron marks a closing window destroyed before 'closed' takes it off the list. */
  openLittles(): LittleWindow[] {
    return [...this.littles].filter((little) => !little.win.isDestroyed())
  }
  tour: TourProgress | undefined
  defaultBrowser: DefaultBrowserState = defaultBrowserState()
  lastImport: ImportSummary | undefined
  sidebarArrivesUntil = 0
  readonly imports = new ImportScan(() => this.emitSoon())
  private legacyWindowFile: string | undefined
  private static readonly all = new Set<Browser>()

  /** Pass `main` for an incognito window: state and history in memory, no extensions, all gone when it closes. */
  constructor(main?: Browser, favicons?: FaviconCache) {
    this.main = main
    this.extensions = new Extensions(this)
    this.profiles = new Profiles((runtime) => this.onProfileCreated(runtime), !!main, () => this.syncPrompts())
    if (main) {
      this.favicons = undefined
      this.store = new Store(undefined, incognitoState(main.state.settings))
      this.adblock = main.adblock
      this.aiHints = main.aiHints
      this.updater = main.updater
      this.historySync = undefined
      this.agent = undefined
      return
    }
    const userData = app.getPath('userData')
    this.favicons = favicons
    const store = new Store(join(userData, 'state.json'), undefined, this.favicons)
    this.store = store
    this.legacyWindowFile = join(userData, 'window.json')
    // engine.bin was built from Ghostery's stale copies of the lists.
    void rm(join(userData, 'adblock', 'engine.bin'), { force: true })
    this.adblock = new AdBlock(join(userData, 'adblock', 'lists.bin'), () => this.emitSlowly())
    this.aiHints = new AiHints(join(userData, 'ai-hints', 'sites.txt'), () => this.emitAll())
    this.updater = new Updater(this)
    this.historySync = new HistorySync({
      get profileList() {
        return store.state.profiles
      },
      history: (id) => this.profiles.history(id),
      settings: this.store.state.settings,
      get state() {
        return store.state
      },
      mac: process.platform === 'darwin',
      applySidebar: (map, links) => {
        this.spaces.takeSynced(map, links)
        this.bends.takeSynced(map, links)
      },
      bends: () => this.bends.all(),
      faviconData: (favicon) => this.faviconAsData(favicon),
      saveState: () => this.store.save(),
      emitSoon: () => this.emitSoon(),
      window: () => (this.window?.win.isDestroyed() === false ? this.window.win : undefined),
      openSignIn: (url) => {
        this.ensureWindow()
        this.setOverlay({ kind: 'none' }, false)
        const tab = this.tabs.newTab(url)
        this.focusWindow()
        return () => {
          this.tabs.close(tab.id)
          this.setOverlay({ kind: 'settings', section: 'sync' })
        }
      }
    })
    this.adblock.sync(this.state.settings)
    void this.adblock.load()
    this.aiHints.sync(this.state.settings.aiHints)
    nativeTheme.themeSource = this.store.state.settings.theme
    setUiReduceMotion(this.store.state.settings.reduceMotion)
    setAppIcon(this.store.state.settings.appIcon)
    this.ownBends = new Bends(this)
    this.agent = new Agent(this)
    this.aiChat = new AiChatHost(this)
  }

  get bends(): Bends {
    return (this.main ?? this).ownBends!
  }

  get incognito(): boolean {
    return !!this.main
  }

  get window(): MainWindow {
    return this.cur?.main
  }

  openIncognito(url?: string): Browser {
    const main = this.main ?? this
    main.tourEvent('newIncognitoWindow')
    const incognito = new Browser(main)
    incognito.start()
    if (url) incognito.tabs.newTab(url)
    else incognito.window.win.once('show', () => incognito.runCommand('newTab'))
    return incognito
  }

  get state() {
    return this.store.state
  }

  get space(): Space {
    return this.store.activeSpace
  }

  private focusSeq = 0

  private nextFocusOrder(): number {
    return ++this.focusSeq
  }

  mainWindows(): WindowSession[] {
    return this.wins.filter((window) => window.open && !window.blank && !window.replaced)
  }

  blankWindows(): WindowSession[] {
    return this.wins.filter((window) => window.open && !!window.blank && !window.replaced)
  }

  blankWindowHolding(id: ID): WindowSession | undefined {
    return this.wins.find((window) => window.open && !window.replaced && window.blank?.held.includes(id))
  }

  preferredMainWindow(): WindowSession | undefined {
    if (this.cur?.open && !this.cur.blank && !this.cur.replaced) return this.cur
    return this.mainWindows().sort((first, second) => second.lastFocusedAt - first.lastFocusedAt)[0]
  }

  heldTabIds(): Set<ID> {
    return allHeldIds(this.blankWindows().map((window) => window.blank!))
  }

  windowByElectronId(id: number | undefined): WindowSession | undefined {
    return id !== undefined ? this.wins.find((window) => window.open && window.main.win.id === id) : undefined
  }

  focusedWindow(): WindowSession | undefined {
    const focused = BrowserWindow.getFocusedWindow()
    return focused ? this.wins.find((window) => window.open && window.main.win === focused) : undefined
  }

  spaceIdOfWindow(window: WindowSession): ID {
    if (window.blank) return window.blank.homeSpaceId
    return window === this.cur ? this.state.activeSpaceId : window.view.activeSpaceId
  }

  liveIds(): Set<ID> {
    return new Set([...this.live.entries()].filter(([, live]) => !live.destroyed).map(([liveId]) => liveId))
  }

  spaceForProfile(profileId: ID, preferredSpaceId?: ID): Space | undefined {
    if (preferredSpaceId) {
      const preferred = this.store.space(preferredSpaceId)
      if (preferred && preferred.profileId === profileId) return preferred
    }
    if (!this.cur?.blank && this.space.profileId === profileId) return this.space
    return this.state.spaces.find((space) => space.profileId === profileId)
  }

  spaceOfActiveTab(): Space {
    const blank = this.cur?.blank
    if (!blank) return this.space
    const spaceId = blank.activeItemId ? originSpaceIdForTab(this.state, blank, blank.activeItemId) : blank.homeSpaceId
    return this.spaceForProfile(blank.profileId, spaceId) ?? this.space
  }

  syncReplacementTab(item: TabItem, window: WindowSession): void {
    const live = this.liveFor(item)
    live.loadIfEmpty()
    this.extensions.rehomeTab(live, window.main.win, { syncActive: false })
    this.extensions.selectTab(live)
  }

  /** Used to restore per-window active state after electron-chrome-extensions clears it globally. */
  extensionWindowState(profileId: ID): { expectedActive: Map<BaseWindow, WebContents>; managedWindows: Set<BaseWindow> } {
    const expectedActive = new Map<BaseWindow, WebContents>()
    const managedWindows = new Set<BaseWindow>()
    const heldIds = this.heldTabIds()
    for (const window of this.wins) {
      if (!window.open || window.replaced || window.main.win.isDestroyed()) continue
      managedWindows.add(window.main.win)
      if (window.peek && !window.peek.tab.destroyed) {
        if (window.peek.tab.profileId === profileId) expectedActive.set(window.main.win, window.peek.tab.wc)
        continue
      }
      const activeId = window.blank
        ? window.blank.activeItemId
        : window === this.cur
          ? this.space.activeItemId
          : window.view.selected[window.view.activeSpaceId]
      if (!activeId || (!window.blank && heldIds.has(activeId))) continue
      const liveTab = this.live.get(activeId)
      if (liveTab && !liveTab.destroyed && liveTab.profileId === profileId) {
        expectedActive.set(window.main.win, liveTab.wc)
      }
    }
    for (const little of this.openLittles()) {
      managedWindows.add(little.win)
      if (little.profile.id === profileId && little.activeWebContents) {
        expectedActive.set(little.win, little.activeWebContents)
      }
    }
    return { expectedActive, managedWindows }
  }

  get sidebarVisible(): boolean {
    return this.cur?.blank ? this.cur.view.sidebarVisible : this.state.settings.sidebarVisible
  }

  set sidebarVisible(visible: boolean) {
    if (this.cur?.blank) this.cur.view.sidebarVisible = visible
    else this.state.settings.sidebarVisible = visible
  }

  closeTabById(id: ID): void {
    const holder = this.blankWindowHolding(id)
    if (holder) return this.inWin(holder, () => this.tabs.close(id))
    const target = this.cur?.blank ? this.preferredMainWindow() : this.cur
    if (target) this.inWin(target, () => this.tabs.close(id))
    else this.tabs.close(id)
  }

  reconcileBlankWindows(): void {
    const liveIds = this.liveIds()
    for (const window of this.blankWindows()) {
      const blank = window.blank!
      const { removedIds, empty } = reconcileBlank(this.state, blank, { mru: this.tabs.mru, liveIds })
      if (empty) {
        if (window.open) window.main.win.close()
      } else if (removedIds.length > 0) {
        this.inWin(window, () => {
          const nextFound = blank.activeItemId ? findItem(this.state, blank.activeItemId) : undefined
          if (nextFound) this.syncReplacementTab(nextFound.item, window)
          this.layout()
        })
      }
    }
  }

  /** Call before start(), so pages load with last run's session cookies. Waits a second at most. */
  async restoreSessions(): Promise<void> {
    const restored = this.profiles.restoreSessionCookies(this.state.profiles.map((profile) => profile.id))
    await Promise.race([restored, sleep(1000)])
  }

  start(): void {
    Browser.all.add(this)
    if (Browser.all.size === 1) {
      registerIpc(Browser.all)
      setSwipeStage({
        show: (page, step, offset, progress) => [...Browser.all].some((browser) => browser.swipe.show(page, step, offset, progress)),
        hide: (page) => Browser.all.forEach((browser) => browser.swipe.hide(page))
      })
      setLogContext(() => [...Browser.all].map((browser) => browser.describeWindows()).join('; '))
    }
    this.store.beforeWrite = () => this.captureCurrent()
    const saved = this.state.windows
    if (!saved.length) saved.push({ ...viewFromState(this.state, newId()), ...this.legacyBounds() })
    const lastFocused = saved[saved.length - 1]
    if (!this.incognito) this.followTheSea()
    saved.forEach((view) => this.openWindow(view, view !== lastFocused))
    if (this.incognito) return
    setInterval(() => {
      this.tabs.autoArchive()
      this.tabs.unloadHiddenTabs()
      this.closeIdleLittles()
      if (Date.now() - this.lastFaviconPrune >= FAVICON_PRUNE_EVERY) this.pruneFavicons()
    }, HOUSEKEEPING_EVERY)
    setTimeout(() => this.pruneFavicons(), FAVICON_PRUNE_DELAY).unref()
    this.tabs.autoArchive()
    this.liveFolders.start()
    this.updater.sync()
    this.whatsNew.showStartupScreen()
    this.historySync?.start()
    void this.agent?.sync()
  }

  tourEvent(event: TourEvent): void {
    const progress = this.tour
    if (!progress) return
    const next = afterEvent(progress, event)
    if (next !== progress) this.practice.show(next)
  }

  pageInFront(): boolean {
    const mode = this.window.overlayMode
    return mode.kind === 'none' || mode.kind === 'notice' || mode.kind === 'ai-notice' || mode.kind === 'tour'
  }

  panelInFront(): boolean {
    return !this.pageInFront() && this.window.overlayMode.kind !== 'sidebar'
  }

  private unopenedOrNewView(): WindowView {
    const unopened = this.state.windows.find((view) => !this.wins.some((window) => window.view === view))
    if (unopened) return unopened
    const view = viewFromState(this.state, newId())
    this.state.windows.push(view)
    return view
  }

  private windowInput(window: WindowSession): (event: Event, input: Input) => void {
    return (event, input) => {
      this.use(window)
      this.handleInput(event, input)
    }
  }

  openWindow(view = this.unopenedOrNewView(), background = false, blank?: BlankWorkspace): WindowSession {
    const window = new WindowSession(new MainWindow(view.bounds, background, this.drawsWindowButtons()), view, blank)
    if (!background) window.lastFocusedAt = this.nextFocusOrder()
    this.wins.push(window)
    logInfo(`${this.incognito ? 'incognito ' : blank ? 'blank ' : ''}window ${short(view.id)} opened`)
    this.use(window)
    const win = window.main.win
    if (view.maximized) win.maximize()
    this.syncTrafficLights()
    const onInput = this.windowInput(window)
    win.webContents.on('before-input-event', onInput)
    window.main.onOverlayCreated = (wc) => this.wireOverlay(window, wc, onInput)
    if (window.main.overlay) this.wireOverlay(window, window.main.overlay.webContents, onInput)
    window.main.agentBar = new AgentBarView(
      win,
      (op) => {
        this.use(window)
        ;(this.main ?? this).agent?.barOp(op, this)
      },
      () => this.inWin(window, () => this.focusWhatIsShown())
    )
    if (!this.incognito && this.aiChat) {
      window.main.aiChat = new AiChatView(
        win,
        (op) => {
          this.use(window)
          return this.aiChat?.handleOp(this.space.id, op)
        },
        onInput
      )
    }
    window.main.prompt = new PromptView(
      win,
      (id, answer) => {
        this.use(window)
        this.answerPrompt(id, answer)
      },
      onInput,
      () => window.main.toasts?.raise()
    )
    win.on('focus', () => {
      window.lastFocusedAt = this.nextFocusOrder()
      this.use(window)
      this.defaultBrowser = defaultBrowserState()
      this.saveAsLastFocused(window)
      // Takes back the pages it shares with other windows.
      this.layout()
    })
    // The reveal hides when the pointer leaves it, but a pointer over another app sends this window no moves.
    win.on('blur', () =>
      this.inWin(window, () => {
        const kind = window.main.overlayMode.kind
        if ((window.sidebarReveal && !window.tabDrag && kind === 'sidebar') || kind === 'title-bar') this.setOverlay({ kind: 'none' }, false)
        this.emitSoon()
      })
    )
    win.on('resize', () =>
      this.inWin(window, () => {
        this.layout()
        this.saveBounds(window)
      })
    )
    win.on('move', () => this.saveBounds(window))
    const stepHistory = (step: 'back' | 'forward') => this.inWin(window, () => void this.dispatch({ type: step }))
    win.on('swipe', (_event, direction) => {
      if (direction === 'left') stepHistory('back')
      if (direction === 'right') stepHistory('forward')
    })
    win.on('app-command', (_event, command) => {
      if (command === 'browser-backward') stepHistory('back')
      if (command === 'browser-forward') stepHistory('forward')
    })
    for (const eventName of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'] as const) {
      win.on(eventName as 'maximize', () =>
        this.inWin(window, () => {
          this.layout()
          this.emit()
          this.saveBounds(window)
        })
      )
    }
    const windowId = win.id
    // Detach the pages before the window goes, so they stay alive for the other windows.
    win.on('close', () => {
      if (window.blank && !window.replaced) {
        returnAllFromBlank(this, window, { focus: !this.quitting, allowFullscreen: true })
      }
      if (!window.replaced) {
        const survivor =
          this.wins.find((other) => other !== window && other.open && !other.blank && !other.replaced) ??
          this.wins.find((other) => other !== window && other.open && !other.replaced)
        if (survivor) this.extensions.rehomeWindowTabs(win, survivor.main.win)
      }
      window.main.show([])
      window.main.setTop(undefined)
    })
    win.on('closed', () => this.onWindowClosed(window, windowId))
    win.webContents.once('did-finish-load', () => {
      perf?.mark('sidebar loaded')
      this.emit()
    })
    // A page taking the keyboard doesn't blur the sidebar's focused element (a rename field), so tell it.
    win.webContents.on('blur', () => !win.webContents.isDestroyed() && win.webContents.send(IPC.blur))
    win.webContents.on('before-mouse-event', (_event, mouse) => {
      const kind = window.main.overlayMode.kind
      if (mouse.type === 'mouseDown' && (kind === 'command' || kind === 'switcher')) this.inWin(window, () => this.setOverlay({ kind: 'none' }, false))
    })
    const active = blank ? blank.activeItemId : this.space.activeItemId
    if (active && this.hasItem(active)) this.activate(active)
    else this.layout()
    return window
  }

  openNewWindow(): void {
    if (this.main) return this.main.openNewWindow()
    this.useFocused()
    const from = this.cur?.open ? this.cur.main.win.getNormalBounds() : undefined
    const bounds = from ? cascade(from, screen.getDisplayMatching(from).workArea) : undefined
    const reuseSaved = this.mainWindows().length === 0
    const view = reuseSaved ? this.unopenedOrNewView() : newView(newId(), this.state.activeSpaceId, bounds)
    if (!reuseSaved) this.state.windows.push(view)
    else if (bounds && !view.bounds) view.bounds = bounds
    const window = this.openWindow(view)
    this.store.save()
    // Showing moves the focus, which would close a command bar opened before.
    window.main.win.once('show', () => this.inWin(window, () => this.runCommand('newTab')))
  }

  private drawsWindowButtons(): boolean {
    return process.platform !== 'darwin' && this.state.settings.addressInSidebar
  }

  /** Windows can't drop or add the native buttons' overlay once open, so each window is opened again, where it was, before the old one closes. */
  reopenWindows(): void {
    const front = this.cur
    for (const old of this.wins.filter((window) => window.open && window.main.ownButtons !== this.drawsWindowButtons())) {
      old.replaced = true
      const panel = old.main.overlayMode
      this.inWin(old, () => this.setOverlay({ kind: 'none' }, false))
      if (old.blank && !old.main.win.isDestroyed()) {
        old.view.bounds = old.main.win.getNormalBounds()
        old.view.maximized = old.main.win.isMaximized()
      }
      const fresh = this.openWindow(old.view, old !== front, old.blank)
      this.extensions.rehomeWindowTabs(old.main.win, fresh.main.win)
      fresh.main.win.once('show', () => {
        if (!old.main.win.isDestroyed()) old.main.win.close()
        if (panel.kind === 'settings') this.resumeIn(fresh, () => this.setOverlay(panel))
      })
    }
  }

  private onWindowClosed(window: WindowSession, windowId: number): void {
    this.extensions.windowClosed(windowId)
    this.wins = this.wins.filter((other) => other !== window)
    logInfo(`${this.incognito ? 'incognito ' : ''}window ${short(window.view.id)} closed, ${this.wins.length} left`)
    clearTimeout(window.hideOnLeave)
    if (this.colorPreview?.window === window) this.colorPreview = undefined
    window.peek?.destroy()
    window.peek = undefined
    if (this.wins.length) {
      if (!window.blank && !this.quitting && !window.replaced && this.mainWindows().length > 0) {
        this.state.windows = this.state.windows.filter((view) => view !== window.view)
      }
      if (this.cur === window) this.use(this.wins[this.wins.length - 1])
      for (const other of this.wins) if (this.waitsForPage(other)) this.inWin(other, () => this.layout())
      if (this.extensions.activeDebuggers().length > 0) this.scheduleDebuggerRelayout()
      this.syncMirrors()
      this.store.save()
      return this.emitSoon()
    }
    clearImmediate(this.debuggerRelayoutTimer)
    this.debuggerRelayoutTimer = undefined
    this.media.reset()
    for (const tab of this.live.values()) tab.destroy()
    this.live.clear()
    this.blockedPopups.clear()
    if (this.incognito) this.dispose()
  }

  /** Makes `window` current: the state's per-window fields become its own (window-state.ts). */
  private use(window: WindowSession): void {
    if (window === this.cur) return
    if (!window.open && this.wins.length) logProblem(`window ${short(window.view.id)} made current after it closed`)
    if (this.cur && !this.cur.blank) captureView(this.state, this.cur.view)
    this.cur = window
    if (!window.blank) applyView(this.state, window.view)
  }

  inWin(window: WindowSession, run: () => void): void {
    const previous = this.cur
    this.use(window)
    try {
      run()
    } finally {
      if (previous !== window && previous.open) this.use(previous)
    }
  }

  /** After an await another window may be the current one: carry on in the window the work began in, unless it closed meanwhile. */
  resumeIn(window: WindowSession, run: () => void): void {
    if (window.open) this.inWin(window, run)
  }

  useFocused(): void {
    const focused = BrowserWindow.getFocusedWindow()
    const window = this.wins.find((candidate) => candidate.main.win === focused)
    if (window) this.use(window)
  }

  captureCurrent(): void {
    if (!this.cur || this.cur.blank) return
    const curViewLost = this.wins.length > 0 && (!this.cur.open || !this.state.windows.includes(this.cur.view))
    if (curViewLost && this.reportedLost !== this.cur) logProblem(`saving while the current window ${short(this.cur.view.id)} is closed or not saved`)
    this.reportedLost = curViewLost ? this.cur : undefined
    captureView(this.state, this.cur.view)
  }

  private describeWindows(): string {
    const cur = this.cur
    const flags = cur ? `${cur.open ? '' : ' (closed)'}${!cur.blank && !this.state.windows.includes(cur.view) ? ' (not saved)' : ''}` : ''
    const ids = (list: { id: ID }[]) => list.map((view) => short(view.id)).join(', ')
    return `${this.incognito ? 'incognito' : 'main'}: current ${cur ? short(cur.view.id) + flags : 'none'}, open [${ids(this.wins.map((window) => window.view))}], saved [${ids(this.state.windows)}]`
  }

  private saveAsLastFocused(window: WindowSession): void {
    if (window.blank) return
    const list = this.state.windows
    const index = list.indexOf(window.view)
    if (index < 0 || index === list.length - 1) return
    list.splice(index, 1)
    list.push(window.view)
    this.store.save()
  }

  docksDevtools(tab: LiveTab): boolean {
    return this.wins.some((window) => window.open && window.main.isShown(tab.view))
  }

  inspect(tab: LiveTab, x: number, y: number): void {
    if (!this.docksDevtools(tab)) return tab.wc.inspectElement(x, y)
    const activeId = this.cur.blank ? this.cur.blank.activeItemId : this.space.activeItemId
    if (activeId !== tab.itemId) this.activate(tab.itemId)
    void this.devtools.inspect(tab, x, y)
  }

  private winOf(tab: LiveTab): WindowSession {
    return this.wins.find((window) => window.peek?.tab === tab || (window.open && window.main.isShown(tab.view))) ?? this.cur
  }

  sidebarOrigin(win: BaseWindow): Point | undefined {
    const window = this.wins.find((open) => open.main.win === win)
    if (!window) return undefined
    const sidebarVisible = window.blank ? window.view.sidebarVisible : window === this.cur ? this.state.settings.sidebarVisible : window.view.sidebarVisible
    // Windows, Linux with the toolbar: what asks is in it, never in the revealed sidebar.
    return sidebarVisible || window.main.captionHeight() > 0 ? { x: 0, y: 0 } : window.main.sidebarOrigin()
  }

  isMainWindow(win: BaseWindow): boolean {
    return this.wins.some((window) => window.main.win === win)
  }

  private dispose(): void {
    Browser.all.delete(this)
    for (const little of this.openLittles()) little.discard()
    for (const runtime of this.profiles.all()) {
      this.adblock.detach(runtime.session)
      void runtime.session.clearData()
    }
    this.profiles.closeAll()
  }

  private saveBounds(window: WindowSession): void {
    if (window.blank) return
    const win = window.main.win
    if (win.isDestroyed() || win.isFullScreen()) return
    const bounds = win.getNormalBounds()
    const maximized = win.isMaximized()
    if (sameRect(window.view.bounds, bounds) && window.view.maximized === maximized) return
    window.view.bounds = bounds
    window.view.maximized = maximized
    this.store.save()
  }

  private legacyBounds(): Pick<WindowView, 'bounds' | 'maximized'> {
    try {
      if (!this.legacyWindowFile || !existsSync(this.legacyWindowFile)) return {}
      const { maximized, ...bounds } = JSON.parse(readFileSync(this.legacyWindowFile, 'utf8')) as Rect & { maximized?: boolean }
      return { bounds, maximized }
    } catch {
      return {}
    }
  }

  private sharePickerPage: WebContents | undefined

  readonly sharePicker = new SharePicker((mode, page) => {
    this.sharePickerPage = page
    const tab = page && [...this.live.values()].find((live) => live.wc === page)
    if (tab) this.use(this.winOf(tab))
    this.setOverlay(mode)
  })

  answerSharePick(id: string, sourceId?: string, systemAudio = false): boolean {
    const page = this.sharePickerPage
    if (!this.sharePicker.answer(id, sourceId, systemAudio)) return false
    this.sharePickerPage = undefined
    if (sourceId && page && !page.isDestroyed()) this.profiles.markCapturing(page)
    return true
  }

  private onProfileCreated(runtime: ProfileRuntime): void {
    this.downloads.watch(runtime.session, runtime.id)
    this.sharePicker.answerFor(runtime.session)
    this.adblock.attach(runtime.session)
    if (!this.incognito) void this.extensions.setup(runtime)
  }

  snapshot(window: WindowSession = this.cur, mode = window.main.overlayMode): AppState {
    return this.withPanelData(window, this.snapshotWith(window, this.liveInfo(), mode), mode)
  }

  snapshotFor(sender: WebContents): AppState {
    const window = this.winFor(sender) ?? this.cur
    const snap = this.snapshotWith(window, this.liveInfo())
    if (sender === window.main.overlay?.webContents) {
      const mode = window.main.overlayMode
      const { full, archive } = this.overlayState(window, snap, mode)
      window.overlayTarget.record(full, archive)
      return full
    }
    if (sender === window.main.ui) window.uiTarget.record(snap)
    return snap
  }

  private overlayState(window: WindowSession, snap: AppState, mode: OverlayMode): { full: AppState; archive?: AppState['archive'] } {
    const full = this.withPanelData(window, snap, mode)
    return { full, archive: mode.kind === 'library' ? this.state.archive : undefined }
  }

  private sendOverlayFull(window: WindowSession, mode: OverlayMode): void {
    const snap = this.snapshotWith(window, this.liveInfo(), mode)
    const { full, archive } = this.overlayState(window, snap, mode)
    const payload = window.overlayTarget.payloadFor(full, archive)
    window.main.sendToOverlay(IPC.state, payload)
    perf?.addSize('overlay snapshot', payload)
  }

  private withPanelData(window: WindowSession, snap: AppState, mode: OverlayMode): AppState {
    const bends = this.bendsPanel(window, mode)
    if (bends) snap = { ...snap, bends }
    if (mode.kind === 'library') return { ...snap, archive: this.state.archive }
    if (mode.kind === 'settings') return { ...snap, agentConnect: this.agent?.connect(), sitePermissions: Object.fromEntries(this.state.profiles.map((profile) => [profile.id, this.profiles.decisions(profile.id).list()])) }
    if (mode.kind === 'adblock') {
      const tab = this.live.get(mode.itemId)
      return { ...snap, blockedHosts: tab && !tab.destroyed ? this.adblock.blockedHosts(tab.wc) : [] }
    }
    if (mode.kind === 'onboarding') {
      return {
        ...snap,
        importChoices: this.imports.rows(),
        lastImport: this.lastImport,
        defaultBrowser: { ...this.defaultBrowser, busy: this.settingDefaultBrowser }
      }
    }
    return snap
  }

  private sidebarEntrance(window: WindowSession, mode = window.main.overlayMode): AppState['sidebarEntrance'] {
    if (mode.kind === 'onboarding') return 'waiting'
    return Date.now() < this.sidebarArrivesUntil ? 'arriving' : undefined
  }

  private seaIsDark(): boolean {
    return seaNow(this.state.settings.seaFollowsSun, this.seaHour).dark
  }

  private appearance(space: Space = this.space): Space['appearance'] {
    return appearanceOf(space, this.seaIsDark())
  }

  private followTheSea(): void {
    const updatePower = (onBattery: boolean) => {
      if (this.onBattery === onBattery) return
      this.onBattery = onBattery
      this.emitAll()
    }
    powerMonitor.on('on-battery', () => updatePower(true))
    powerMonitor.on('on-ac', () => updatePower(false))
    powerMonitor.on('resume', () => updatePower(powerMonitor.isOnBatteryPower()))
    this.onBattery = powerMonitor.isOnBatteryPower()

    let wasDark = this.seaIsDark()
    setInterval(() => {
      // Electron does not report both power events on every platform.
      updatePower(powerMonitor.isOnBatteryPower())
      if (this.seaIsDark() === wasDark) return
      wasDark = !wasDark
      for (const window of this.wins)
        this.inWin(window, () => window.main.setAppearance(this.appearance(window.blank ? blankSpaceOf(this.state, window.blank) : this.space)))
    }, SEA_CHECK_EVERY).unref()
  }

  private seaShows(window: WindowSession, mode = window.main.overlayMode): boolean {
    const startSurface = window.layout.views.length === 0
    return startSurface || mode.kind === 'onboarding'
  }

  private bendsPanel(window: WindowSession, mode: OverlayMode): BendsPanel | undefined {
    if (!BEND_SCREENS.includes(mode.kind)) return undefined
    let panel: BendsPanel | undefined
    this.inWin(window, () => (panel = this.bends.screens.panel(this, mode)))
    return panel
  }

  private liveInfo(): AppState['live'] {
    const live: AppState['live'] = {}
    for (const [id, tab] of this.live) {
      if (tab.destroyed) continue
      const info = tab.info()
      info.blocked = this.adblock.count(tab.wc)
      info.shielded = this.adblock.enabled && !this.adblock.isAllowed(info.url)
      info.aiListed = this.aiHints.hinted(info.url, this.state.settings) || undefined
      Object.assign(info, this.bends.summaryOf(tab.wc))
      info.agent = this.agent?.actedOn(id)
      live[id] = info
    }
    return live
  }

  private snapshotWith(window: WindowSession, live: AppState['live'], mode = window.main.overlayMode): AppState {
    const win = window.main.win
    const open = !win.isDestroyed()
    const baseState = window.blank
      ? projectBlankState(this.state, window.blank, window.view.sidebarVisible)
      : projectMainState(this.withColorPreview(window, window === this.cur ? this.state : stateForView(this.state, window.view)), this.heldTabIds())
    const space = baseState.spaces.find((candidate) => candidate.id === baseState.activeSpaceId)
    const covered = mode.kind !== 'none' && mode.kind !== 'sidebar' && mode.kind !== 'title-bar'
    const pauseHarbour = space?.background === 'harbour' && ((this.main ?? this).onBattery || covered)
    return {
      ...baseState,
      live,
      downloads: this.downloads.items,
      extensions: this.extensionList,
      // Unpackaged, Electron answers with its own version.
      appVersion: app.isPackaged ? app.getVersion() : '',
      incognito: this.incognito,
      platform: process.platform,
      maximized: open && win.isMaximized(),
      fullscreen: open && win.isFullScreen(),
      sidebarReveal: window.sidebarReveal,
      tabDrag: window.tabDrag,
      newTabOpen: mode.kind === 'command' && (mode.target ?? 'tab') === 'tab',
      clearTodayArmed: this.tabs.isClearArmed(windowState, window) || undefined,
      seaMoving: !this.state.settings.reduceMotion && !pauseHarbour && open && win.isFocused() && !win.isMinimized() && this.seaShows(window, mode),
      seaHour: this.seaHour,
      sidebarEntrance: this.sidebarEntrance(window, mode),
      tour: this.tour,
      peek: window.peek && !window.peek.tab.destroyed ? window.peek.tab.info() : undefined,
      layout: window.layout,
      update: this.updater.status,
      whatsNew: this.whatsNew.whatsNewPill(),
      archive: [],
      sitePermissions: {},
      blockedHosts: [],
      adblockOn: this.adblock.enabled,
      media: this.media.snapshot(),
      historySync: (this.main ?? this).historySync?.status ?? { state: 'off', drives: [], icloud: false },
      agentClients: this.agent?.clients() ?? [],
      agentPaused: !!this.agent?.paused
    }
  }

  private withColorPreview<T extends { activeSpaceId: ID; spaces: Space[] }>(window: WindowSession, state: T): T {
    const preview = this.colorPreview
    const id = preview && (preview.spaceId ?? (preview.window === window ? state.activeSpaceId : undefined))
    if (!id) return state
    return { ...state, spaces: state.spaces.map((space) => (space.id === id ? { ...space, color: preview.color, color2: preview.color2 } : space)) }
  }

  emit(): void {
    clearTimeout(this.emitTimer)
    clearTimeout(this.slowEmitTimer)
    this.emitTimer = this.slowEmitTimer = undefined
    const emitted = stopwatch('emit')
    const live = this.liveInfo()
    for (const window of this.wins) {
      if (!window.open) continue
      const snap = this.snapshotWith(window, live)
      const uiPayload = window.uiTarget.payloadIfChanged(snap)
      if (uiPayload) {
        window.main.ui.send(IPC.state, uiPayload)
        perf?.addSize('sidebar snapshot', uiPayload)
      }
      const { content } = window.layout
      window.main.agentBar?.show((this.main ?? this).agent?.barState(), content)
      if (this.aiChat && window.layout.aiChat && window.main.aiChat) {
        this.inWin(window, () => window.main.aiChat?.push(this.aiChat!.viewState(this.space.id, !!window.peek)))
      }
      const mode = window.main.overlayMode
      if (mode.kind === 'none' || !window.main.overlay) {
        window.overlayTarget.reset()
        continue
      }
      const { full, archive } = this.overlayState(window, snap, mode)
      const overlayPayload = window.overlayTarget.payloadIfChanged(full, archive)
      if (overlayPayload) {
        window.main.sendToOverlay(IPC.state, overlayPayload)
        perf?.addSize('overlay snapshot', overlayPayload)
      }
    }
    this.practice.tell()
    emitted()
  }

  emitSoon(): void {
    this.emitTimer ??= setTimeout(() => this.emit(), 30)
  }

  private emitSlowly(): void {
    this.slowEmitTimer ??= setTimeout(() => this.emit(), 1000)
  }

  emitAllSlowly(): void {
    for (const browser of Browser.all) browser.emitSlowly()
  }

  showsAny(kinds: OverlayMode['kind'][]): boolean {
    return [...Browser.all].some((browser) => browser.wins.some((window) => window.open && kinds.includes(window.main.overlayMode.kind)))
  }

  emitAll(): void {
    for (const browser of Browser.all) browser.emitSoon()
  }

  /** The main controller and every incognito window's: each has its own copy of the settings. */
  everyController(): Browser[] {
    return [...Browser.all]
  }

  syncAppearance({ reduceMotion, appIcon }: Partial<AppState['settings']>): void {
    if (reduceMotion !== undefined) setUiReduceMotion(reduceMotion)
    if (appIcon !== undefined) setAppIcon(appIcon)
    for (const owner of this.everyController()) {
      if (reduceMotion !== undefined) owner.state.settings.reduceMotion = reduceMotion
      if (appIcon !== undefined) owner.state.settings.appIcon = appIcon
      if (owner === this) continue
      if (!owner.main) owner.changed()
      else owner.emitSoon()
    }
  }

  toast(text: string, extras: Omit<ToastMessage, 'text'> = {}): void {
    const window = this.cur
    const win = this.window?.win
    if (!win || win.isDestroyed()) return
    this.window.toasts ??= new ToastView(win, this.windowInput(window), (press) => this.resumeIn(window, () => this.toastPressed(press)))
    this.window.toasts.show({ text, ...extras }, window.layout.content)
  }

  /** In a card over the current window, in its space's colours; no without a window to ask in. */
  ask(question: Question): Promise<boolean> {
    const window = this.cur
    const win = this.window?.win
    if (!win || win.isDestroyed()) return Promise.resolve(false)
    window.main.questions ??= new QuestionView(win, {
      waitingChanged: () => this.resumeIn(window, () => this.syncPrompts()),
      failed: () => this.resumeIn(window, () => this.toast('YARC couldn’t ask its question, so nothing was changed. Try again.'))
    })
    const themeSpace = this.spaceOfActiveTab()
    const { color, color2 } = themeSpace
    return window.main.questions.ask({ ...question, theme: { color, color2, appearance: this.appearance(themeSpace) } })
  }

  private toastedDownloads = new Map<ID, WindowSession>()
  private blockedPopups = new Map<ID, { id: number; url: string; openerOrigin: string }>()
  private nextBlockedPopup = 0

  /** In the window its first toast showed in, so "Downloaded" takes the place of "Downloading" there even when another window is current by then. */
  private toastOfDownload(text: string, id: ID): void {
    const first = this.toastedDownloads.get(id)
    const window = first?.open ? first : this.cur
    const stillComing = this.downloads.items.find((item) => item.id === id)?.state === 'progressing'
    if (stillComing) this.toastedDownloads.set(id, window)
    else this.toastedDownloads.delete(id)
    const extras: Omit<ToastMessage, 'text'> = { key: id, press: { kind: 'download', id } }
    if (window?.open) this.inWin(window, () => this.toast(text, extras))
    else this.toast(text, extras)
  }

  /** A finished download opens; one still coming shows where its progress is. */
  private toastPressed(press: ToastPress): void {
    if (press?.kind === 'undo') return this.sidebarUndo.undoStep(Number(press.step))
    if (press?.kind === 'adblockOn') return void dispatch(this, { type: 'adblockOn', turnedOff: Number(press.turnedOff) })
    if (press?.kind === 'aiHintsOn') return void dispatch(this, { type: 'aiHintsOn', turnedOff: Number(press.turnedOff) })
    if (press?.kind === 'openPopup') return this.openBlockedPopup(press.tabId, Number(press.id))
    if (press?.kind !== 'download') return
    const download = this.downloads.items.find((item) => item.id === press.id)
    if (download?.state === 'completed') void this.downloads.open(download.id, false, this.window.win)
    else this.setOverlay({ kind: 'library', tab: 'downloads' })
  }

  /** It closes itself after a while (AiNotice); main takes it away sooner when its tab leaves the site or the front. */
  private showAiNotice(tab: LiveTab, site: string): void {
    if (this.activeTab() !== tab || this.window.overlayMode.kind !== 'none') return
    this.setOverlay({ kind: 'ai-notice', itemId: tab.itemId, site }, false)
  }

  private dropAiNoticeLeftBehind(): void {
    const notice = this.window.overlayMode
    if (notice.kind !== 'ai-notice') return
    const tab = this.activeTab()
    const stillAbout = tab?.itemId === notice.itemId && hostOf(tab.wc.getURL()) === notice.site && this.aiHints.hinted(tab.wc.getURL(), this.state.settings)
    if (!stillAbout) this.setOverlay({ kind: 'none' }, false)
  }

  /** After hints were switched off, everywhere or for a site: a notice may be showing in any window. */
  dropAiNoticesSwitchedOff(): void {
    for (const window of this.wins) if (window.open) this.inWin(window, () => this.dropAiNoticeLeftBehind())
  }

  private showNotice(text: string, closeAfterMs: number): void {
    const notice: OverlayMode = { kind: 'notice', text }
    this.setOverlay(notice, false)
    const window = this.cur
    setTimeout(() => {
      if (window.open && this.wins.includes(window)) this.inWin(window, () => this.window.overlayMode === notice && this.setOverlay({ kind: 'none' }, false))
    }, closeAfterMs)
  }

  changed(): void {
    this.tabs.pruneClearArmed()
    this.store.save()
    this.emitSoon()
    this.historySync?.sidebarChanged()
  }

  setExtensionPin(profileId: ID, extensionId: string, pinned: boolean): void {
    const profile = this.store.profile(profileId)
    if (!profile) return
    profile.pinnedExtensions = withPin(profile.pinnedExtensions ?? [], extensionId, pinned)
    this.changed()
  }

  relayout(): void {
    this.layout()
    this.changed()
  }

  activeTab(): LiveTab | undefined {
    if (this.cur.peek && !this.cur.peek.tab.destroyed) return this.cur.peek.tab
    const id = this.cur.blank ? this.cur.blank.activeItemId : this.space.activeItemId
    const tab = id ? this.live.get(id) : undefined
    return tab && !tab.destroyed ? tab : undefined
  }

  liveFor(item: TabItem): LiveTab {
    const existing = this.live.get(item.id)
    if (existing && !existing.destroyed) return existing
    existing?.destroy()
    const profileId = profileOfItem(this.state, item.id) ?? this.space.profileId
    const runtime = this.profiles.get(profileId)
    const snapshot = this.takeSleepSnapshot(item, profileId)
    const tab = new LiveTab(this, item.id, profileId, runtime.session, snapshot ? undefined : item.url, undefined, snapshot)
    tab.favicon = item.favicon
    this.live.set(item.id, tab)
    this.extensions.addTab(tab, this.window.win)
    return tab
  }

  private takeSleepSnapshot(item: TabItem, profileId: ID): SleepingSnapshot | undefined {
    const snapshot = this.sleeping.get(item.id)
    if (!snapshot) return undefined
    this.sleeping.delete(item.id)
    return snapshot.url === item.url && snapshot.profileId === profileId ? snapshot : undefined
  }

  forgetSleep(id: ID): void {
    this.sleeping.delete(id)
  }

  pruneSleeping(): void {
    for (const id of this.sleeping.keys()) if (!findItem(this.state, id)) this.sleeping.delete(id)
  }

  sleepLive(id: ID): boolean {
    const tab = this.live.get(id)
    if (!tab || tab.destroyed) return false
    const snapshot = tab.captureSnapshot()
    this.destroyLive(id)
    if (snapshot) this.sleeping.set(id, snapshot)
    else this.sleeping.delete(id)
    return true
  }

  itemIdFor(wc: WebContents): ID | undefined {
    for (const [id, tab] of this.live) if (tab.wc === wc) return id
    return undefined
  }

  hasItem(id: ID): boolean {
    return !!findItem(this.state, id) || !!findCanvas(this.state, id)
  }

  detachEverywhere(view: View): void {
    for (const window of this.wins) if (window.open) window.main.detach(view)
  }

  dropLive(id: ID): void {
    this.sleeping.delete(id)
    this.destroyLive(id)
  }

  private destroyLive(id: ID): void {
    const tab = this.live.get(id)
    if (!tab) return
    this.media.gone(id)
    this.aiHints.tabClosed(id)
    this.blockedPopups.delete(id)
    this.live.delete(id)
    for (const window of this.wins) {
      if (window.open) window.main.detach(tab.view)
      if (window.fullscreenTab === tab) window.fullscreenTab = undefined
    }
    tab.destroy()
  }

  stampActiveLeft(nextId?: ID, now = Date.now()): void {
    const previousId = this.cur?.blank ? this.cur.blank.activeItemId : this.space.activeItemId
    if (!previousId || previousId === nextId) return
    const previousTab = findItem(this.state, previousId)?.item
    if (previousTab) previousTab.lastActive = now
    const previousCanvas = findCanvas(this.state, previousId)?.canvas
    if (previousCanvas) previousCanvas.lastActive = now
  }

  activate(id: ID, focus = true): void {
    if (this.cur.blank) {
      const otherHolder = this.blankWindowHolding(id)
      if (otherHolder && otherHolder !== this.cur) {
        this.inWin(otherHolder, () => this.activate(id, focus))
        if (focus) otherHolder.main.win.focus()
        return
      }
      if (!this.cur.blank.held.includes(id)) {
        if (!this.hasItem(id)) return
        this.ensureWindow()
        this.activate(id, focus)
        if (focus) this.focusWindow()
        return
      }
      const found = findItem(this.state, id)
      if (!found) return
      this.closePeek()
      const now = Date.now()
      this.stampActiveLeft(id, now)
      this.cur.blank.activeItemId = id
      found.item.lastActive = now
      this.tabs.used(id)
      const tab = this.liveFor(found.item)
      tab.loadIfEmpty()
      this.extensions.rehomeTab(tab, this.window.win, { syncActive: false })
      this.extensions.selectTab(tab)
      this.layout()
      if (focus && this.pageInFront()) tab.wc.focus()
      this.changed()
      return
    }
    const holder = this.blankWindowHolding(id)
    if (holder) {
      this.inWin(holder, () => this.activate(id, focus))
      if (focus) holder.main.win.focus()
      return
    }
    const canvas = findCanvas(this.state, id)
    if (canvas) return this.activateCanvas(id, focus)
    const found = findItem(this.state, id)
    if (!found) return
    this.closePeek()
    const now = Date.now()
    this.stampActiveLeft(id, now)
    let space = this.space
    if (found.loc.kind === 'favorite') {
      const profileId = found.loc.profileId
      if (space.profileId !== profileId) space = this.state.spaces.find((other) => other.profileId === profileId) ?? space
    } else {
      space = this.store.space(found.loc.spaceId) ?? space
    }
    this.state.activeSpaceId = space.id
    space.activeItemId = id
    found.item.lastActive = now
    this.tabs.used(id)
    const tab = this.liveFor(found.item)
    tab.loadIfEmpty()
    this.extensions.rehomeTab(tab, this.window.win, { syncActive: false })
    this.extensions.selectTab(tab)
    this.layout()
    if (focus && this.pageInFront()) tab.wc.focus()
    this.changed()
  }

  focusWhatIsShown(): void {
    const tab = this.activeTab()
    if (tab) return tab.wc.focus()
    const canvasId = this.cur.blank ? undefined : this.space.activeItemId
    if (canvasId && findCanvas(this.state, canvasId)) return this.canvases.page(canvasId).wc.focus()
    this.window.win.webContents.focus()
  }

  private activateCanvas(id: ID, focus = true): void {
    const hit = findCanvas(this.state, id)
    if (!hit) return
    this.closePeek()
    const now = Date.now()
    this.stampActiveLeft(id, now)
    this.state.activeSpaceId = hit.space.id
    hit.space.activeItemId = id
    hit.canvas.lastActive = now
    const page = this.canvases.page(id)
    this.layout()
    if (focus && this.pageInFront()) page.wc.focus()
    this.changed()
  }

  private syncTrafficLights(): void {
    this.window.setTrafficLights(this.sidebarVisible || showsPeekingSidebar(this.window.overlayMode), trafficLightsAt(this.frame()))
  }

  private peekArea(): Rect {
    const { content, devtools = [], sidePanel } = this.cur.layout
    const right = Math.max(content.x + content.width, ...devtools.map(({ bar }) => bar.x + bar.width), sidePanel ? sidePanel.bar.x + sidePanel.bar.width : 0)
    const bottom = Math.max(content.y + content.height, ...devtools.map(({ rect }) => rect.y + rect.height), sidePanel ? sidePanel.rect.y + sidePanel.rect.height : 0)
    return { ...content, width: right - content.x, height: bottom - content.y }
  }

  private frame(): WindowFrame {
    const sidebarVisible = this.sidebarVisible
    const settings = sidebarVisible === this.state.settings.sidebarVisible ? this.state.settings : { ...this.state.settings, sidebarVisible }
    return {
      size: this.window.size(),
      content: this.cur.layout.content,
      peekArea: this.peekArea(),
      settings,
      sidebarRevealed: !sidebarVisible && showsPeekingSidebar(this.window.overlayMode),
      captionHeight: this.window.captionHeight(),
      topBarHeight: this.window.topBarHeight(settings.titleBarLocked)
    }
  }

  layout(keepElsewhere = false): void {
    const mainWindow = this.window
    if (!mainWindow || mainWindow.win.isDestroyed()) return
    const settings = this.state.settings
    const sidebarVisible = this.sidebarVisible
    const fullscreen = this.cur.fullscreenTab
    const laidOut = stopwatch('layout')
    const rawContent = mainWindow.contentRect(sidebarVisible, settings.sidebarWidth, settings.sidebarRight, !!fullscreen, settings.titleBarLocked)
    let content = rawContent
    let aiChatRect: Rectangle | undefined
    if (!this.incognito && !fullscreen && settings.aiChatVisible && this.aiChat && mainWindow.aiChat) {
      const docked = dockedAiChatLayout(rawContent, settings.aiChatWidth, settings.sidebarRight)
      content = docked.page
      aiChatRect = docked.panel
    }
    this.syncTrafficLights()
    const activeSpace = this.cur.blank ? blankSpaceOf(this.state, this.cur.blank) : this.space
    mainWindow.setAppearance(this.appearance(activeSpace))
    const views: AppState['layout']['views'] = []
    let splitId: ID | undefined
    const devtools: NonNullable<AppState['layout']['devtools']> = []
    const debuggers: NonNullable<AppState['layout']['debuggers']> = []
    const shownTabs: LiveTab[] = []
    let pageArea: Rectangle | undefined
    const belowBar = (area: Rectangle, height = PANE_BAR): Rectangle => ({
      x: area.x,
      y: area.y + height,
      width: area.width,
      height: Math.max(0, area.height - height)
    })
    const isFullscreen = Boolean(fullscreen && !fullscreen.destroyed)
    const visibleWcIds = this.visibleDebuggerWcIds()
    const activeDebuggers = this.extensions.activeDebuggers()
    const backgroundDebuggers = new Map<string, { profileId: ID; extensionId: string; extensionName: string }>()
    for (const session of activeDebuggers) {
      const key = `${session.profileId}:${session.extensionId}`
      if (!visibleWcIds.has(session.tabId) && !backgroundDebuggers.has(key)) {
        backgroundDebuggers.set(key, {
          profileId: session.profileId,
          extensionId: session.extensionId,
          extensionName: session.extensionName
        })
      }
    }
    for (const [key, { profileId, extensionId, extensionName }] of backgroundDebuggers) {
      debuggers.push({
        id: `bg:${key}`,
        profileId,
        extensionId,
        extensionName,
        rect: { x: content.x, y: content.y, width: content.width, height: PANE_BAR },
        fullscreen: isFullscreen || undefined,
        background: true
      })
      content = belowBar(content, isFullscreen ? PANE_BAR : PANE_BAR + SPLIT_GAP)
    }
    let layoutArea: Rectangle = content
    let sidePanel: AppState['layout']['sidePanel']
    if (fullscreen && !fullscreen.destroyed) {
      const elsewhere = keepElsewhere && this.ownedElsewhere(fullscreen.view)
      if (!elsewhere) fullscreen.view.setBorderRadius(0)
      const debuggerInfo = this.extensions.debuggerOf(fullscreen)
      const fullRect = debuggerInfo ? belowBar(content) : content
      if (debuggerInfo) {
        debuggers.push({
          id: fullscreen.itemId,
          extensionId: debuggerInfo.extensionId,
          extensionName: debuggerInfo.extensionName,
          rect: { x: content.x, y: content.y, width: content.width, height: PANE_BAR },
          fullscreen: true
        })
      }
      this.show(elsewhere ? [] : [{ view: fullscreen.view, rect: fullRect }])
      if (!elsewhere) shownTabs.push(fullscreen)
      views.push({ id: fullscreen.itemId, rect: fullRect, ...(elsewhere ? { elsewhere: true } : {}) })
    } else {
      const heldElsewhere = this.cur.blank ? undefined : this.heldTabIds()
      const candidateActive = activeSpace.activeItemId && !heldElsewhere?.has(activeSpace.activeItemId) ? activeSpace.activeItemId : undefined
      const active = candidateActive && findItem(this.state, candidateActive) ? candidateActive : undefined
      const activeTab = active ? this.live.get(active) : undefined
      const visiblePanel = this.incognito
        ? undefined
        : this.extensions.visibleSidePanel(
            mainWindow.win.id,
            activeSpace.profileId,
            activeTab && !activeTab.destroyed ? activeTab.wc.id : undefined,
            keepElsewhere ? (view) => this.ownedElsewhere(view) : undefined
          )
      const panelDocked = visiblePanel ? dockedSidePanelLayout(content, settings.sidePanelWidth) : undefined
      const workArea = panelDocked?.main ?? content
      layoutArea = workArea
      const slots: ViewSlot[] = []
      const canvas = !this.cur.blank && !active && activeSpace.activeItemId ? findCanvas(this.state, activeSpace.activeItemId) : undefined
      if (canvas) {
        const stage = this.canvases.page(canvas.canvas.id).stage
        const elsewhere = keepElsewhere && this.ownedElsewhere(stage)
        if (!elsewhere) slots.push({ view: stage, rect: workArea })
        views.push({ id: canvas.canvas.id, rect: workArea, ...(elsewhere ? { elsewhere: true } : {}) })
      } else if (active) {
        const split = splitOf(activeSpace.splits, active)
        splitId = split?.id
        const panes = (split ? layoutPanes(split.root, workArea) : [{ id: active, rect: workArea }]).filter((pane) => !heldElsewhere?.has(pane.id))
        for (const pane of panes) {
          const item = findItem(this.state, pane.id)?.item
          if (!item) continue
          const tab = this.liveFor(item)
          const elsewhere = keepElsewhere && this.ownedElsewhere(tab.view)
          if (!elsewhere) tab.view.setBorderRadius(8)
          const devtoolsView = this.devtools.viewOf(tab)
          const devtoolsElsewhere = Boolean(devtoolsView && (elsewhere || (keepElsewhere && this.ownedElsewhere(devtoolsView))))
          const docked = devtoolsView && !devtoolsElsewhere
            ? dockedDevtoolsLayout(pane.rect, {
                bottom: settings.devtoolsBottom,
                width: settings.devtoolsWidth,
                height: settings.devtoolsHeight,
                splitPaneBar: split ? PANE_BAR : 0
              })
            : undefined
          const area = docked?.page ?? pane.rect
          const debuggerInfo = this.extensions.debuggerOf(tab)
          if (split) {
            const { x, y, width } = area
            const bar = { x, y, width, height: PANE_BAR }
            const rect = belowBar(area, debuggerInfo ? PANE_BAR * 2 : PANE_BAR)
            if (debuggerInfo) debuggers.push({ id: pane.id, extensionId: debuggerInfo.extensionId, extensionName: debuggerInfo.extensionName, rect: { x, y: y + PANE_BAR, width, height: PANE_BAR } })
            if (!tab.problem && !elsewhere) {
              slots.push({ view: tab.view, rect })
              shownTabs.push(tab)
            }
            views.push({ id: pane.id, rect, bar, ...(elsewhere ? { elsewhere: true } : {}) })
            tab.sampleBarColor()
          } else {
            const rect = debuggerInfo ? belowBar(area) : area
            if (debuggerInfo) debuggers.push({ id: pane.id, extensionId: debuggerInfo.extensionId, extensionName: debuggerInfo.extensionName, rect: { x: area.x, y: area.y, width: area.width, height: PANE_BAR } })
            if (!tab.problem && !elsewhere) {
              slots.push({ view: tab.view, rect })
              shownTabs.push(tab)
            }
            views.push({ id: pane.id, rect, ...(elsewhere ? { elsewhere: true } : {}) })
            pageArea = area
          }
          if (devtoolsView && docked) {
            slots.push({ view: devtoolsView, rect: docked.devtools })
            devtools.push({ id: pane.id, bar: docked.bar, rect: docked.devtools })
          }
        }
      }
      if (visiblePanel && panelDocked && panelDocked.bar.width > 0) {
        slots.push({ view: visiblePanel.view, rect: panelDocked.panel })
        sidePanel = {
          extensionId: visiblePanel.extensionId,
          profileId: visiblePanel.profileId,
          title: visiblePanel.title,
          bar: panelDocked.bar,
          rect: panelDocked.panel
        }
      }
      this.show(slots)
    }
    for (const shown of shownTabs) {
      if (mainWindow.isShown(shown.view)) this.extensions.rehomeTab(shown, mainWindow.win, { syncActive: false })
    }
    if (aiChatRect && this.aiChat && mainWindow.aiChat) {
      mainWindow.aiChat.show(aiChatRect, this.aiChat.viewState(this.space.id, !!this.cur.peek), this.focusAiChatNext)
      mainWindow.syncAiChatLayer()
      this.focusAiChatNext = false
    } else {
      mainWindow.aiChat?.hide()
      this.focusAiChatNext = false
    }
    this.cur.layout = { content: pageArea ?? layoutArea, views, splitId, devtools, sidePanel, debuggers, aiChat: aiChatRect }
    this.tabs.hidden.shown(views.map((view) => view.id))
    mainWindow.toasts?.place(pageArea ?? layoutArea)
    if (this.cur.peek) mainWindow.setTop(this.cur.peek.tab.view, peekRects(content).card)
    this.dropAiNoticeLeftBehind()
    const mode = mainWindow.overlayMode.kind === 'peek' ? this.peekMode() : this.placed(mainWindow.overlayMode)
    if (mode.kind !== 'none') mainWindow.setOverlay(mode, overlayRect(mode, this.frame(), !!this.cur.tabDrag))
    this.syncPrompts()
    this.syncMirrors()
    this.media.sync(this.tabsInSight())
    this.extensions.reconcileAll()
    this.emitSoon()
    laidOut()
    for (const other of this.wins) if (other !== this.cur && this.waitsForPage(other)) this.inWin(other, () => this.layout())
    if (activeDebuggers.length === 0) {
      this.lastDebuggerVisibility = undefined
    } else {
      const debuggedIds = new Set(activeDebuggers.map((session) => session.tabId))
      const visibilityKey = [...visibleWcIds]
        .filter((id) => debuggedIds.has(id))
        .sort((a, b) => a - b)
        .join(',')
      if (visibilityKey !== this.lastDebuggerVisibility) {
        this.lastDebuggerVisibility = visibilityKey
        if (!keepElsewhere) this.scheduleDebuggerRelayout()
      }
    }
  }

  private waitsForPage(window: WindowSession): boolean {
    if (!window.open) return false
    return window.layout.views.some((pane) => {
      const view = pane.elsewhere ? this.live.get(pane.id)?.view : undefined
      return !!view && !this.wins.some((other) => other.open && other.main.isShown(view))
    })
  }

  handleInput(event: Event, input: Input): void {
    handleInput(this, event, input)
  }

  private windowById(windowId: number): WindowSession | undefined {
    return this.wins.find((window) => window.open && window.main.win.id === windowId)
  }

  handleSidePanelInput(windowId: number, event: Event, input: Input): void {
    const targetWindow = this.windowById(windowId)
    if (!targetWindow) return
    this.use(targetWindow)
    handleDevtoolsInput(this, event, input)
  }

  relayoutWindow(windowId: number): void {
    const targetWindow = this.windowById(windowId)
    if (!targetWindow) return
    this.inWin(targetWindow, () => this.layout())
  }

  openUrlInWindow(windowId: number, profileId: ID, url: string): void {
    const targetWindow = this.windowById(windowId)
    if (!targetWindow) return
    this.inWin(targetWindow, () => {
      // Never cross a profile boundary if the window switched to another profile's space.
      if (this.space.profileId !== profileId) return
      this.tabs.newTab(url, { activate: true })
    })
  }

  closeSidePanel(): void {
    if (this.incognito || !this.cur?.open) return
    const activeTab = this.space.activeItemId ? this.live.get(this.space.activeItemId) : undefined
    this.extensions.closeSidePanel(this.cur.main.win.id, this.space.profileId, activeTab && !activeTab.destroyed ? activeTab.wc.id : undefined)
  }

  private ownedElsewhere(view: View): boolean {
    return this.wins.some((other) => other !== this.cur && other.open && other.main.isShown(view))
  }

  private visibleDebuggerWcIds(): Set<number> {
    const ids = new Set<number>()
    for (const window of this.wins) {
      if (!window.open) continue
      const fullscreen = window.fullscreenTab
      if (fullscreen && !fullscreen.destroyed) {
        ids.add(fullscreen.wc.id)
        continue
      }
      const space =
        window === this.cur
          ? this.space
          : this.state.spaces.find((entry) => entry.id === spaceOf(this.state, window.view))
      if (!space) continue
      const active = window === this.cur ? space.activeItemId : selectedIn(this.state, space, window.view)
      if (!active) continue
      const splits = window === this.cur ? space.splits : splitsIn(this.state, space, window.view)
      const activeSplit = splitOf(splits, active)
      for (const paneId of activeSplit ? paneIds(activeSplit.root) : [active]) {
        const live = this.live.get(paneId)
        if (live && !live.destroyed) ids.add(live.wc.id)
      }
    }
    return ids
  }

  scheduleDebuggerRelayout(): void {
    if (this.debuggerRelayoutTimer || this.quitting) return
    this.debuggerRelayoutTimer = setImmediate(() => {
      this.debuggerRelayoutTimer = undefined
      if (!this.quitting && this.wins.length > 0) this.relayoutAll()
    })
  }

  relayoutAll(): void {
    for (const window of this.wins) {
      if (window.open) this.inWin(window, () => this.layout(true))
    }
  }

  detachDebugger(itemId?: ID, profileId?: ID, extensionId?: string): void {
    if (itemId) {
      const tab = this.live.get(itemId)
      if (tab) this.extensions.detachDebuggerByUser(tab)
    } else if (extensionId) {
      this.extensions.detachExtensionDebuggerByUser(profileId ?? this.space.profileId, extensionId, this.visibleDebuggerWcIds())
    }
  }

  runCommand(cmd: CommandId | string): void {
    runCommand(this, cmd)
  }

  dispatch(action: Action): Promise<void> {
    return dispatch(this, action)
  }

  private tabsInSight(): Set<ID> {
    const ids = new Set<ID>()
    for (const window of this.wins) if (window.open) for (const pane of window.layout.views) if (!pane.elsewhere) ids.add(pane.id)
    return ids
  }

  /** A page can be in one window only: one another window shows moves here, and that window shows a still of it. */
  private show(slots: ViewSlot[]): void {
    // A view has one parent: the floating video goes back into its page first.
    this.media.takeBackFloating(slots.map((slot) => slot.view))
    for (const other of this.wins) {
      if (other === this.cur || !other.open) continue
      for (const { view } of slots) if (other.main.isShown(view)) this.lend(other, view)
    }
    this.window.show(slots)
    this.canvases.showing((view) => this.wins.some((window) => window.open && window.main.isShown(view)))
  }

  private lend(window: WindowSession, view: View): void {
    window.main.detach(view)
    const docked = window.layout.devtools ?? []
    const keptDevtools = docked.filter((shown) => this.devtools.viewOf(this.live.get(shown.id)) !== view)
    if (keptDevtools.length !== docked.length) {
      window.layout.devtools = keptDevtools
      return this.emitSoon()
    }
    if (window.layout.sidePanel && this.extensions.isSidePanelView(view)) {
      window.layout.sidePanel = undefined
      return this.emitSoon()
    }
    const pane = window.layout.views.find((shown) => this.live.get(shown.id)?.view === view)
    if (!pane) return
    pane.elsewhere = true
    const tab = this.live.get(pane.id)!
    // The mirror only sends a frame when the page paints again; a still page needs one now.
    void tab.wc
      .capturePage()
      .then((image) => {
        if (window.open && !image.isEmpty()) window.main.ui.send(IPC.still, { id: pane.id, image: stillOf(image) })
      })
      .catch(() => {})
    this.emitSoon()
  }

  private syncMirrors(): void {
    const pages = new Set<WebContents>()
    for (const window of this.wins) {
      if (!window.open) continue
      for (const pane of window.layout.views) {
        const tab = pane.elsewhere ? this.live.get(pane.id) : undefined
        if (tab && !tab.destroyed) pages.add(tab.wc)
      }
    }
    this.mirror.watch(pages)
  }

  private sendStill(wc: WebContents, image: string): void {
    const id = this.itemIdFor(wc)
    if (!id) return
    for (const window of this.wins) {
      if (window.open && window.layout.views.some((pane) => pane.id === id && pane.elsewhere)) window.main.ui.send(IPC.still, { id, image })
    }
  }

  setOverlay(mode: OverlayMode, refocus = true): void {
    const current = this.window.overlayMode
    if (mode.kind === 'tour') this.tour ??= startTour()
    else if (this.tour && mode.kind === 'none') mode = { kind: 'tour' }
    if (current.kind === 'share-picker' && mode.kind !== 'share-picker') this.sharePicker.answer(current.id)
    if (mode.kind !== 'settings') this.recordingShortcut = false
    if (mode.kind !== 'peek') this.dropPeek()
    this.bends.screenLeft(this, current, mode)
    if (current.kind === 'find' && mode.kind !== 'find') this.activeTab()?.wc.stopFindInPage('keepSelection')
    if (mode.kind !== 'sidebar') this.cur.sidebarReveal = false
    if (mode.kind !== 'sidebar' && mode.kind !== 'split-drop') this.cur.tabDrag = undefined
    this.hideWhenPointerLeaves(mode)
    if (mode.kind !== 'switcher') this.cur.switcher = undefined
    if (mode.kind !== 'space-editor' && this.colorPreview?.window === this.cur) this.colorPreview = undefined
    mode = this.placed(mode)
    if (mode.kind === 'none') this.cur.overlayTarget.reset()
    else if (mode.kind !== current.kind && this.window.overlay) this.sendOverlayFull(this.cur, mode)
    this.window.setOverlay(mode, overlayRect(mode, this.frame(), !!this.cur.tabDrag))
    this.syncTrafficLights()
    if (mode.kind === 'none' && refocus) this.focusWhatIsShown()
    if (mode.kind === 'command') this.tourEvent('newTab')
    this.syncPrompts()
    this.emitSoon()
  }

  syncPrompts(): void {
    const queue = this.profiles.permissionQueue
    const canPrompt = this.pagesThatCanPrompt()
    for (const wcId of queue.waitingPages()) {
      if (canPrompt.has(wcId)) continue
      const request = queue.next([wcId])
      if (request) queue.answer(request.id, 'dismiss')
    }
    for (const little of this.openLittles()) little.syncPrompt(queue)
    for (const window of this.wins) if (window.open) this.inWin(window, () => this.syncPrompt())
  }

  private pagesThatCanPrompt(): Set<number> {
    const pages = new Set<number>([...this.live.values()].filter((tab) => !tab.destroyed).map((tab) => tab.wc.id))
    for (const window of this.wins) if (window.peek && !window.peek.tab.destroyed) pages.add(window.peek.tab.wc.id)
    for (const little of this.openLittles()) if (little.pageId !== undefined) pages.add(little.pageId)
    return pages
  }

  private syncPrompt(): void {
    const queue = this.profiles.permissionQueue
    const mainWindow = this.window
    if (!mainWindow.prompt || mainWindow.win.isDestroyed()) return
    const kind = mainWindow.overlayMode.kind
    // A question has the window's keys until it is answered: a site's request waits behind it, so no key meant for one lands on the other.
    if (mainWindow.questions?.waiting) return mainWindow.prompt.show(undefined)
    if (kind !== 'none' && kind !== 'sidebar' && kind !== 'find' && kind !== 'peek') return mainWindow.prompt.show(undefined)
    mainWindow.prompt.show(queue.next(this.pagesOnScreen()), promptAnchor(this.frame(), !!this.cur.fullscreenTab))
  }

  private pagesOnScreen(): number[] {
    const ids: number[] = []
    if (this.cur.peek && !this.cur.peek.tab.destroyed) ids.push(this.cur.peek.tab.wc.id)
    const active = this.cur.blank ? this.cur.blank.activeItemId : this.space.activeItemId
    const activeFirst = [...this.cur.layout.views.map((pane) => pane.id)].sort((first, second) => Number(second === active) - Number(first === active))
    for (const id of activeFirst) {
      const tab = this.live.get(id)
      if (tab && !tab.destroyed && this.window.isShown(tab.view)) ids.push(tab.wc.id)
    }
    return ids
  }

  private answerPrompt(id: string, answer: 'allow' | 'deny' | 'dismiss'): void {
    this.profiles.permissionQueue.answer(id, answer)
    if (!this.window.prompt?.visible && this.window.overlayMode.kind === 'none') this.activeTab()?.wc.focus()
  }

  private hideWhenPointerLeaves(mode: OverlayMode): void {
    const window = this.cur
    clearTimeout(window.hideOnLeave)
    window.hideOnLeave = undefined
    const near = this.pointerNear(window, mode)
    if (!near) return window.main.watchPointer(undefined)
    window.main.watchPointer((pointer) => {
      if (near(pointer)) {
        clearTimeout(window.hideOnLeave)
        window.hideOnLeave = undefined
      } else {
        window.hideOnLeave ??= setTimeout(() => this.inWin(window, () => this.setOverlay({ kind: 'none' }, false)), HIDE_ON_LEAVE_DELAY_MS)
      }
    })
  }

  private pointerNear(window: WindowSession, mode: OverlayMode): ((pointer: Point) => boolean) | undefined {
    const settings = this.state.settings
    const width = () => window.main.size().width
    if (mode.kind === 'title-bar') return (pointer) => pointer.y <= TOP_BAR_HEIGHT + TITLE_BAR_GRACE_PX && pointer.x >= (window.main.overlay?.getBounds().x ?? 0) - TITLE_BAR_GRACE_PX
    if (!showsPeekingSidebar(mode) || window.tabDrag) return undefined
    const reach = settings.sidebarWidth + PAD + SIDEBAR_REVEAL_GRACE_PX
    return (pointer) => (settings.sidebarRight ? pointer.x >= width() - reach : pointer.x <= reach)
  }

  private swipeTarget(page: WebContents): SwipeTarget | undefined {
    const tab = [...this.live.values()].find((live) => live.wc === page && !live.destroyed)
    const window = tab && this.wins.find((candidate) => candidate.open && candidate.main.isShown(tab.view))
    if (!tab || !window) return undefined
    return { tab, window, relayout: () => this.inWin(window, () => this.layout()) }
  }

  openPeek(profileId: ID, url: string): void {
    this.dropPeek()
    this.cur.peek = new Peek(this, this.profiles.get(profileId), url)
    this.extensions.selectTab(this.cur.peek.tab)
    this.window.setTop(this.cur.peek.tab.view, peekRects(this.peekArea()).card)
    this.setOverlay(this.peekMode())
    this.cur.peek.tab.wc.focus()
  }

  closePeek(): void {
    if (this.window.overlayMode.kind === 'peek') this.setOverlay({ kind: 'none' })
    else this.dropPeek()
  }

  expandPeek(split = false): void {
    const peek = this.cur.peek
    if (!peek || peek.tab.destroyed) return
    this.cur.peek = undefined
    this.window.setTop(undefined)
    this.setOverlay({ kind: 'none' }, false)
    const targetSpace = this.cur.blank ? (this.store.space(this.cur.blank.homeSpaceId) ?? this.space) : this.space
    const id = this.tabs.takeInAsTodayTab(peek.release(), targetSpace)
    if (this.cur.blank) addHeldTab(this.cur.blank, id, { activate: !split })
    if (split) this.splits.splitWith(id)
    else this.activate(id)
  }

  private dropPeek(): void {
    const peek = this.cur.peek
    if (!peek) return
    this.cur.peek = undefined
    if (!this.window.win.isDestroyed()) this.window.setTop(undefined)
    peek.destroy()
    this.extensions.reconcileAll()
    this.emitSoon()
  }

  private placed(mode: OverlayMode): OverlayMode {
    if (mode.kind !== 'command') return mode
    const place = commandBarPlace(this.frame())
    const unmoved = mode.place && mode.place.x === place.x && mode.place.y === place.y && mode.place.width === place.width
    return unmoved ? mode : { ...mode, place }
  }

  private peekMode(): OverlayMode {
    return { kind: 'peek', card: peekRects(this.peekArea()).local }
  }

  onPeekChanged(tab: LiveTab, change: { url?: string; navigated?: boolean }): void {
    if (change.navigated && change.url) this.recordHistory(tab, (history) => history.visit(change.url!, tab.wc.getTitle()))

    this.emitSoon()
  }

  onPopupBlocked(tab: LiveTab, url: string, fromUrl?: string): void {
    if (this.winOf(tab) !== this.cur) return
    const openerUrl = tab.wc.getURL()
    const openerOrigin = originOf(openerUrl)
    const validOrigin = openerOrigin && openerOrigin !== 'null' ? openerOrigin : ''
    const parsed = URL.parse(url)
    const openable = !!(parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:'))
    const text = `Blocked a pop-up from ${hostOf(fromUrl ?? '') || hostOf(openerUrl) || 'this page'}${hostOf(url) ? ` to ${hostOf(url)}` : ''}`
    if (openable && validOrigin && this.live.get(tab.itemId) === tab) {
      const id = ++this.nextBlockedPopup
      this.blockedPopups.set(tab.itemId, { id, url, openerOrigin: validOrigin })
      this.toast(text, { key: `popup:${tab.itemId}`, press: { kind: 'openPopup', tabId: tab.itemId, id } })
      return
    }
    this.blockedPopups.delete(tab.itemId)
    this.toast(text, { key: `popup:${tab.itemId}` })
  }

  shortcuts(): Shortcuts {
    return this.state.settings.shortcuts ?? {}
  }

  private openBlockedPopup(tabId: ID, id: number): void {
    const blocked = this.blockedPopups.get(tabId)
    if (!blocked || blocked.id !== id) return
    this.blockedPopups.delete(tabId)
    const opener = this.live.get(tabId)
    if (!opener || opener.destroyed) return
    const openerOrigin = originOf(opener.wc.getURL())
    if (!openerOrigin || openerOrigin === 'null' || openerOrigin !== blocked.openerOrigin) return
    const parsed = URL.parse(blocked.url)
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return
    const openerItem = findItem(this.state, opener.itemId)
    const space =
      (openerItem && openerItem.loc.kind !== 'favorite' ? this.store.space(openerItem.loc.spaceId) : undefined) ??
      (this.space.profileId === opener.profileId ? this.space : this.state.spaces.find((candidate) => candidate.profileId === opener.profileId))
    if (!space) return
    const open = () => this.tabs.newTab(blocked.url, { spaceId: space.id })
    const openerWindow = this.winOf(opener)
    if (openerWindow) this.resumeIn(openerWindow, open)
    else open()
  }

  siteDecisions(profileId: ID): SiteDecisions {
    return this.profiles.decisions(profileId)
  }

  onSitePermissionsChanged(): void {
    this.emitSoon()
  }

  openedByApp(opener: LiveTab, url: string, postBody?: PostBody): boolean {
    return this.agent?.openedByApp(opener.itemId, opener.wc, url, postBody) ?? false
  }

  /** Peek loads outside the tab's guarded requests, so a link the AI app clicks stays in the tab. */
  interceptLink(tab: LiveTab, url: string): boolean {
    if (!this.state.settings.peekPinnedLinks || !/^https?:/i.test(url) || this.agent?.actingIn(tab.wc)) return false
    const found = findItem(this.state, tab.itemId)
    if (!found || found.loc.kind === 'today' || sameSite(tab.wc.getURL(), url)) return false
    this.openPeek(tab.profileId, url)
    return true
  }

  peekLink(tab: LiveTab, url: string): boolean {
    if (!/^https?:/i.test(url) || tab.host !== this) return false
    this.openPeek(tab.profileId, url)
    return true
  }

  setTabDrag(id: ID | undefined): void {
    if (id === this.cur.tabDrag) return
    const kind = this.window.overlayMode.kind
    if (id) {
      if (this.panelInFront()) return
      this.cur.tabDrag = id
      this.setOverlay(kind === 'sidebar' ? { kind: 'sidebar' } : { kind: 'split-drop' }, false)
    } else {
      this.cur.tabDrag = undefined
      if (kind === 'split-drop') this.setOverlay({ kind: 'none' }, false)
      else if (kind === 'sidebar') this.setOverlay({ kind: 'sidebar' }, false)
      else this.emitSoon()
    }
  }

  onTabProblem(tab: LiveTab): void {
    // Its view is off screen while the problem lasts, so the window is found by the pane it keeps for the tab.
    const holding = this.wins.filter((window) => window.open && window.layout.views.some((pane) => pane.id === tab.itemId && !pane.elsewhere))
    for (const window of holding.length ? holding : [this.winOf(tab)]) this.inWin(window, () => this.relayout())
  }

  /** A page whose process died starts over in a new one. */
  reviveCrashed(tab: LiveTab): void {
    this.dropLive(tab.itemId)
    this.relayout()
  }

  storeFavicon(dataUrl: string): string {
    return this.favicons ? this.favicons.storeDataUrl(dataUrl) : dataUrl
  }

  faviconAsData(favicon: string | undefined): string | undefined {
    return this.favicons ? this.favicons.toDataUrl(favicon) : favicon
  }

  externalizeFavicons(): void {
    this.favicons?.externalizeState(this.state)
  }

  private pruneFavicons(): void {
    if (!this.favicons) return
    this.lastFaviconPrune = Date.now()
    const referenced: string[] = [...this.sidebarUndo.referencedFavicons()]
    for (const item of itemsWithFavicon(this.state)) if (item.favicon) referenced.push(item.favicon)
    for (const tab of this.live.values()) if (tab.favicon) referenced.push(tab.favicon)
    for (const little of this.openLittles()) if (little.favicon) referenced.push(little.favicon)
    for (const window of this.wins) if (window.peek?.tab.favicon) referenced.push(window.peek.tab.favicon)
    this.favicons.prune(referenced)
  }

  onTabChanged(tab: LiveTab, change: { url?: string; title?: string; favicon?: string; navigated?: boolean; restored?: boolean }): void {
    if (tab.wc.isLoading()) this.practice.forget(tab.itemId)
    const item = findItem(this.state, tab.itemId)?.item
    if (!item) return
    let persist = false
    const url = change.url && addressAfterNavigation(item.url, change.url)
    if (url && url !== item.url) {
      item.url = url
      persist = true
    }
    if (change.title && change.title !== item.title) {
      item.title = change.title
      this.recordHistory(tab, (history) => history.setTitle(tab.wc.getURL(), change.title!))
    }
    if (change.favicon && change.favicon !== item.favicon) {
      item.favicon = change.favicon
      persist = true
    }
    if (change.navigated && change.url) {
      const blocked = this.blockedPopups.get(tab.itemId)
      if (blocked && originOf(change.url) !== blocked.openerOrigin) this.blockedPopups.delete(tab.itemId)
      if (!change.restored) this.recordHistory(tab, (history) => history.visit(change.url!, tab.wc.getTitle()))
      this.adblock.resetCount(tab.wc)
      const aiSite = this.aiHints.arrivedAt(tab.itemId, change.url, this.state.settings)
      this.inWin(this.winOf(tab), () => {
        this.dropAiNoticeLeftBehind()
        if (aiSite && !change.restored) this.showAiNotice(tab, aiSite)
      })
    }
    if (persist) this.store.save()
    this.media.pageChanged(tab.itemId, change.navigated)
    this.emitSoon()
  }

  onTabDestroyed(tab: LiveTab): void {
    if (this.live.get(tab.itemId) !== tab) return
    this.media.gone(tab.itemId)
    this.aiHints.tabClosed(tab.itemId)
    this.blockedPopups.delete(tab.itemId)
    const found = findItem(this.state, tab.itemId)
    if (found?.loc.kind === 'today') this.closeTabById(tab.itemId)
    else {
      this.live.delete(tab.itemId)
      this.layout()
      this.emitSoon()
    }
  }

  private recordHistory(tab: LiveTab, write: (history: ProfileRuntime['history']) => void): void {
    if (this.quitting) return
    try {
      write(this.profiles.get(tab.profileId).history)
    } catch (err) {
      console.warn('[history]', (err as Error).message)
    }
  }

  onTabInput(tab: LiveTab, event: Event, input: Input): void {
    this.use(this.winOf(tab))
    this.handleInput(event, input)
  }

  onTabFocus(tab: LiveTab): void {
    const owner = this.winOf(tab)
    this.use(owner)
    if (owner.blank) {
      if (owner.blank.activeItemId === tab.itemId) return
      const split = splitOf(owner.blank.splits, tab.itemId)
      if (split && paneIds(split.root).includes(owner.blank.activeItemId ?? '')) {
        const now = Date.now()
        this.stampActiveLeft(tab.itemId, now)
        owner.blank.activeItemId = tab.itemId
        const item = findItem(this.state, tab.itemId)?.item
        if (item) item.lastActive = now
        this.tabs.used(tab.itemId)
        this.extensions.selectTab(tab)
        this.emitSoon()
      }
      return
    }
    const space = this.space
    if (space.activeItemId === tab.itemId) return
    const split = splitOf(space.splits, tab.itemId)
    if (split && paneIds(split.root).includes(space.activeItemId ?? '')) {
      const now = Date.now()
      this.stampActiveLeft(tab.itemId, now)
      space.activeItemId = tab.itemId
      const item = findItem(this.state, tab.itemId)?.item
      if (item) item.lastActive = now
      this.tabs.used(tab.itemId)
      this.extensions.selectTab(tab)
      this.relayout()
    }
  }

  newCanvas(): void {
    if (this.incognito) return this.toast('Canvases aren’t available in incognito windows')
    const canvas = this.canvases.create(this.space)
    this.activate(canvas.id)
    if (this.state.settings.sidebarVisible) this.window.ui.send(IPC.edit, { kind: 'renameCanvas', id: canvas.id })
  }

  startCapture(): void {
    if (this.incognito) return this.toast('Canvases aren’t available in incognito windows')
    const tab = this.activeTab()
    const pane = tab && !this.cur.peek ? this.cur.layout.views.find((shown) => shown.id === tab.itemId && !shown.elsewhere) : undefined
    if (!tab || !pane) return this.toast('Open a page to capture part of it')
    const content = this.cur.layout.content
    this.setOverlay({ kind: 'capture', page: { x: pane.rect.x - content.x, y: pane.rect.y - content.y, width: pane.rect.width, height: pane.rect.height } })
  }

  onTabFullscreen(tab: LiveTab, on: boolean): void {
    this.use(this.winOf(tab))
    this.cur.fullscreenTab = on ? tab : undefined
    const win = this.window.win
    if (on !== win.isFullScreen()) win.setFullScreen(on)
    this.layout()
    // A page in full screen could draw a fake browser or system: say whose page it is and how to leave.
    if (on && this.pageInFront()) {
      const site = hostOf(tab.wc.getURL())
      this.showNotice(`${site ? `${site} is` : 'This page is'} in full screen · Press Esc to exit`, 3500)
    } else if (!on && this.window.overlayMode.kind === 'notice') this.setOverlay({ kind: 'none' }, false)
  }

  onFoundInPage(tab: LiveTab, result: Result): void {
    this.winOf(tab).main.sendToOverlay(IPC.find, { matches: result.matches, active: result.activeMatchOrdinal })
  }

  canAdoptOpenedPage(opener: LiveTab): boolean {
    return !!this.spaceForProfile(opener.profileId)
  }

  adoptOpenedPage(opener: LiveTab, options: BrowserWindowConstructorOptions | undefined, disposition: OpenDisposition, url: string): WebContents {
    const openerItem = opener.host === this ? findItem(this.state, opener.itemId) : undefined
    const heldInBlank = opener.host === this ? this.blankWindowHolding(opener.itemId) : undefined
    const peekWindow = this.wins.find((window) => window.open && window.peek?.tab === opener)
    const shownWindow = opener.host === this ? this.wins.find((window) => window.open && window.main.isShown(opener.view)) : undefined
    const matchingBlank =
      heldInBlank?.blank?.profileId === opener.profileId
        ? heldInBlank
        : peekWindow?.blank?.profileId === opener.profileId
          ? peekWindow
          : undefined
    let targetWindow: WindowSession
    if (matchingBlank) {
      targetWindow = matchingBlank
    } else if (shownWindow && !shownWindow.blank) {
      targetWindow = shownWindow
    } else if (peekWindow && !peekWindow.blank) {
      targetWindow = peekWindow
    } else {
      const main = this.preferredMainWindow()
      if (main) {
        targetWindow = main
      } else {
        this.ensureWindow()
        targetWindow = this.cur
      }
    }
    this.use(targetWindow)
    const preferredSpaceId = matchingBlank?.blank
      ? heldInBlank
        ? originSpaceIdForTab(this.state, matchingBlank.blank, opener.itemId)
        : matchingBlank.blank.homeSpaceId
      : openerItem && openerItem.loc.kind !== 'favorite'
        ? openerItem.loc.spaceId
        : undefined
    const space = this.spaceForProfile(opener.profileId, preferredSpaceId)
    if (!space) throw new Error(`No space available for profile ${opener.profileId}`)
    const item: TabItem = { id: newId(), url, title: url, lastActive: Date.now() }
    space.today.splice(todayInsertIndex(space, opener.itemId), 0, item)
    if (matchingBlank?.blank) addHeldTab(matchingBlank.blank, item.id, { activate: disposition !== 'background-tab' })
    let tab: LiveTab
    if (options) {
      tab = new LiveTab(this, item.id, opener.profileId, opener.session, undefined, adoptedTabView(options))
    } else {
      tab = new LiveTab(this, item.id, opener.profileId, opener.session, url)
    }
    this.live.set(item.id, tab)
    this.extensions.addTab(tab, targetWindow.main.win)
    if (disposition === 'background-tab') this.changed()
    else setImmediate(() => this.resumeIn(targetWindow, () => this.activate(item.id)))
    return tab.wc
  }

  showContextMenu(tab: LiveTab, params: ContextMenuParams): void {
    this.use(this.winOf(tab))
    buildContextMenu(this, tab, params).popup({ window: this.window.win })
  }

  openLittle(url?: string, profileId = this.littleProfile(url), bounds?: Rectangle): LittleWindow {
    const little = new LittleWindow(this, this.profiles.get(profileId), url, bounds)
    this.tourEvent('littleArc')
    this.littles.add(little)
    this.extensions.reconcile(profileId)
    little.win.on('closed', () => this.littles.delete(little))
    return little
  }

  private littleProfile(url?: string): ID {
    const known = (id: ID | undefined) => (id && this.store.profile(id) ? id : undefined)
    return known(this.state.littleArc.profileByHost[hostOf(url ?? '')]) ?? known(this.state.settings.littleArcProfileId) ?? this.cur?.blank?.profileId ?? this.space.profileId
  }

  archiveLittle(page: Pick<TabItem, 'url' | 'title' | 'favicon'>, spaceId: ID, profileId?: ID): void {
    this.tabs.archiveClosed(page, spaceId, profileId)
    this.changed()
    // Little Windows close after the state was written for quitting.
    if (this.quitting) this.store.flush()
  }

  private closeIdleLittles(): void {
    const now = Date.now()
    for (const little of this.openLittles()) if (little.expired(now, this.state.settings.littleCloseAfterHours)) little.win.close()
  }

  adoptTab(tab: LiveTab, space: Space): void {
    this.extensions.moveTab(tab, this.window.win)
    tab.host = this
    this.activate(this.tabs.takeInAsTodayTab(tab, space))
    this.focusWindow()
  }

  private reviewBendFile(path: string, unasked = false): boolean {
    if (this.incognito || fileKind(path) !== 'bend') return false
    this.ensureWindow()
    void this.bends.files.reviewFile(this, path, unasked)
    return true
  }

  private reviewDownloadedBend(path: string, unasked: boolean): void {
    if (this.incognito || (fileKind(path) !== 'bend' && !/\.zip$/i.test(path))) return
    this.ensureWindow()
    this.bends.files.reviewDownload(this, path, unasked).catch((error: Error) => console.warn('bend download', error))
  }

  private static pathOf(url: string): string | undefined {
    try {
      return fileURLToPath(url)
    } catch {
      return undefined
    }
  }

  /** Links opened from other apps. */
  openExternalUrl(url: string): void {
    if (!/^https?:|^file:/i.test(url)) return
    const path = /^file:/i.test(url) ? Browser.pathOf(url) : undefined
    if (path && this.reviewBendFile(path)) return void this.focusWindow()
    const route = routeFor(this.state.settings.linkRoutes, url)
    const space = route && this.store.space(route.spaceId)
    if (!space && this.state.settings.littleArcForExternalLinks) return void this.openLittle(url)
    this.ensureWindow()
    if (space && space.id !== this.state.activeSpaceId) this.spaces.switchSpace(space.id)
    this.tabs.newTab(url)
    this.focusWindow()
  }

  windowShowing(id: ID): WindowSession | undefined {
    return this.wins.find((window) => window.open && window.layout.views.some((view) => view.id === id && !view.elsewhere))
  }

  lastTabActivationAt(windowId: number): number {
    const window = this.windowById(windowId)
    if (!window) return 0
    let latest = window.peek && !window.peek.tab.destroyed ? window.peek.tab.lastActivatedAt : 0
    for (const view of window.layout.views) {
      if (view.elsewhere) continue
      const tab = this.live.get(view.id)
      if (tab && !tab.destroyed && tab.lastActivatedAt > latest) latest = tab.lastActivatedAt
    }
    return latest
  }

  private wireOverlay(window: WindowSession, wc: WebContents, onInput: (event: Event, input: Input) => void): void {
    const win = window.main.win
    wc.on('before-input-event', onInput)
    wc.on('blur', () => {
      if (!wc.isDestroyed()) wc.send(IPC.blur)
      if (!window.open) return
      const mode = window.main.overlayMode
      if (mode.kind !== 'command' && mode.kind !== 'switcher') return
      // Windows blurs the overlay whenever a page finishes loading: hand the keyboard back; only leaving the window closes these panels.
      setTimeout(() => {
        if (!window.open || window.main.overlayMode !== mode) return
        if (win.isFocused()) wc.focus()
        else this.inWin(window, () => this.setOverlay({ kind: 'none' }, false))
      }, 50)
    })
  }

  private focusAiChatNext = false

  shownSpaceOf(windowSession: WindowSession): ID {
    return windowSession === this.cur ? this.space.id : windowSession.view.activeSpaceId
  }

  private aiChatUnavailableMessage(): string {
    return this.cur.fullscreenTab ? 'Exit fullscreen to view the AI chat sidebar' : 'Widen the window or hide the sidebar to view the AI chat panel'
  }

  toggleAiChat(force?: boolean): void {
    if (this.incognito || !this.aiChat) return this.toast('AI chat is unavailable in incognito windows')
    const next = force ?? !this.state.settings.aiChatVisible
    this.state.settings.aiChatVisible = next
    this.focusAiChatNext = next
    this.relayout()
    if (next && !this.cur.layout.aiChat) {
      this.toast(this.aiChatUnavailableMessage())
    } else if (!next) {
      this.focusWhatIsShown()
    }
  }

  summarizePage(): void {
    if (this.incognito || !this.aiChat) return this.toast('AI chat is unavailable in incognito windows')
    if (!this.state.settings.aiChatVisible) {
      this.state.settings.aiChatVisible = true
      this.focusAiChatNext = true
      this.relayout()
    }
    if (!this.cur.layout.aiChat) return this.toast(this.aiChatUnavailableMessage())
    this.aiChat.summarizeActive(this.space.id)
  }

  askAiSelection(text: string, url: string, title: string, summarizeNow: boolean): void {
    if (this.incognito || !this.aiChat) return this.toast('AI chat is unavailable in incognito windows')
    const wasVisible = this.state.settings.aiChatVisible
    if (!wasVisible) {
      this.state.settings.aiChatVisible = true
      this.focusAiChatNext = true
      this.relayout()
    }
    if (!this.cur.layout.aiChat) return this.toast(this.aiChatUnavailableMessage())
    if (wasVisible && !summarizeNow) this.window.aiChat?.webContents?.focus()
    this.aiChat.openWithSelection(this.space.id, text, url, title, summarizeNow)
  }

  pushAiChatForSpace(spaceId: ID): void {
    if (!this.aiChat) return
    for (const window of this.wins) {
      if (!window.open || !window.main.aiChat || !window.layout.aiChat) continue
      if (this.shownSpaceOf(window) !== spaceId) continue
      this.inWin(window, () => window.main.aiChat?.push(this.aiChat!.viewState(spaceId, !!window.peek)))
    }
  }

  private winFor(wc: WebContents): WindowSession | undefined {
    return this.wins.find((window) => window.open && (window.main.ui === wc || window.main.overlay?.webContents === wc || window.main.aiChat?.webContents === wc))
  }

  windowOf(wc: WebContents): MainWindow | undefined {
    return this.winFor(wc)?.main
  }

  private ownsLittle(wc: WebContents): boolean {
    return this.openLittles().some((little) => little.win.webContents === wc)
  }

  /** Whether an IPC sender is one of this controller's views; its window becomes the current one. */
  takes(sender: WebContents): boolean {
    const window = this.winFor(sender)
    if (window) this.use(window)
    return !!window || this.ownsLittle(sender)
  }

  private settingDefaultBrowser = false

  makeDefaultBrowser(): void {
    if (this.settingDefaultBrowser) return
    this.settingDefaultBrowser = true
    this.emitSoon()
    const window = this.cur
    void becomeDefaultBrowser()
      .catch(() => 'failed' as const)
      .then((result) => {
        if (this.quitting) return
        this.defaultBrowser = defaultBrowserState()
        const message = defaultBrowserToast(result, app.isPackaged)
        if (!message) return
        if (result === 'set' && window?.main.overlayMode.kind === 'onboarding') return
        if (window) this.resumeIn(window, () => this.toast(message))
      })
      .finally(() => {
        this.settingDefaultBrowser = false
        if (!this.quitting) this.emitSoon()
      })
  }

  private quitting = false

  shutdown(): void {
    this.quitting = true
    this.aiChat?.shutdown()
    this.historySync?.shutdown()
    this.agent?.shutdown()
    this.ownBends?.flush()
    this.store.flush()
    this.profiles.closeAll()
  }

  ensureWindow(): void {
    const main = this.preferredMainWindow()
    if (main) this.use(main)
    else this.openWindow()
  }

  focusWindow(): void {
    if (!this.cur?.open) return void this.openWindow()
    const win = this.cur.main.win
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
}

function short(id: ID): string {
  return id.slice(0, 8)
}

function defaultBrowserToast(result: DefaultBrowserResult, isPackaged: boolean): string | undefined {
  if (result === 'set') return 'YARC is now your default browser'
  if (result === 'prompted') return undefined
  if (result === 'settings-opened') return isPackaged ? undefined : 'Install YARC first, then pick it in your system settings'
  if (!isPackaged) return 'Install YARC first, then pick it in your system settings'
  if (result === 'no-desktop-entry') return 'Add a desktop launcher for YARC first'
  return 'Couldn’t set YARC as default. Pick it in your system settings'
}
