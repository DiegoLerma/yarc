import {
  clipboard,
  Menu,
  screen,
  webContents,
  type BrowserWindow,
  type BrowserWindowConstructorOptions,
  type ContextMenuParams,
  type Event,
  type Input,
  type Rectangle,
  type Result,
  type WebContents
} from 'electron'
import type { Action } from '../../shared/actions'
import { IPC, type LittleAnchor, type LittleOp, type LittleState } from '../../shared/ipc'
import { commandForInput, matches, pageComesFirst, type CommandId } from '../../shared/keymap'
import type { ID, Space } from '../../shared/types'
import { hostOf, originOf, SEARCH_ENGINES, withoutSignIn, withoutTracking } from '../../shared/url'
import { INCOGNITO_TITLE } from '../../shared/window-title'
import type { Browser } from '../browser'
import { COMMAND_ACTIONS, toggleMute } from './commands'
import { littleBarColor, littleBounds, littleExpired } from './little-layout'
import { buildContextMenu, installPageFirstKeys } from './menus'
import { runPageAction, savePage, toggleReader, zoomPage } from './page-actions'
import { addsHttps, resolveInput } from './typed-address'
import type { PermissionQueue } from '../core/permission-queue'
import type { ProfileRuntime } from '../core/profiles'
import { PromptView } from '../core/prompt-view'
import { shownSite } from '../core/shown-site'
import { LiveTab, type OpenDisposition, type TabHost } from '../core/tab'
import { ToastView } from '../core/toast-view'
import { uiWindow } from '../core/ui-view'

const TOOLBAR_HEIGHT = 47
const isMac = process.platform === 'darwin'
const TRAFFIC_LIGHTS_END = isMac ? 83 : 8
const URL_PILL_SITE_NAME_X = TRAFFIC_LIGHTS_END + 120
const URL_PILL_BOTTOM = TOOLBAR_HEIGHT - 6
const MAIN_WINDOW_TAB_RADIUS = 8
const PAGE_COMMANDS = new Set<CommandId>(['back', 'forward', 'reload', 'hardReload', 'stop', 'zoomIn', 'zoomOut', 'zoomReset'])

export class LittleWindow implements TabHost {
  readonly win: BrowserWindow
  private tab: LiveTab | undefined
  private released = false
  /** Reopened with another profile, or an incognito window's. */
  private discarded = false
  private lastActive = Date.now()
  private prompt: PromptView
  private toasts: ToastView
  private field: LittleState['field']

  constructor(
    private browser: Browser,
    readonly profile: ProfileRuntime,
    private wantedUrl: string | undefined = originOf(SEARCH_ENGINES[browser.state.settings.searchEngine].url),
    bounds?: Rectangle
  ) {
    const cursor = screen.getCursorScreenPoint()
    const area = screen.getDisplayNearestPoint(cursor).workArea
    this.win = uiWindow('little', {
      ...(bounds ?? littleBounds(area, browser.state.littleArc.size)),
      minWidth: 360,
      minHeight: 240,
      titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
      trafficLightPosition: { x: 11, y: 17 },
      titleBarOverlay: isMac ? undefined : { color: '#00000000', symbolColor: '#f1eff6', height: TOOLBAR_HEIGHT },
      backgroundColor: littleBarColor(browser.store.activeSpace.color),
      show: false
    })
    this.win.setMenuBarVisibility(false)
    if (!isMac) installPageFirstKeys(browser, this.win)
    this.win.webContents.on('before-input-event', (event, input) => input.key !== 'Escape' && this.onTabInput(undefined, event, input))
    this.win.once('ready-to-show', () => this.win.show())

    this.tab = new LiveTab(this, 'little', profile.id, profile.session, wantedUrl)
    this.tab.view.setBorderRadius(0)
    this.browser.extensions.addTab(this.tab, this.win)
    this.win.contentView.addChildView(this.tab.view)
    this.prompt = new PromptView(
      this.win,
      (id, answer) => {
        browser.profiles.permissionQueue.answer(id, answer)
        if (!this.prompt.visible) this.tab?.wc.focus()
      },
      (e, input) => this.onTabInput(undefined, e, input)
    )
    this.toasts = new ToastView(
      this.win,
      (event, input) => this.onTabInput(undefined, event, input),
      () => {},
      () => this.returnKeyboard()
    )
    this.layout()
    this.win.on('resize', () => this.layout())
    this.win.on('enter-full-screen', () => this.tab?.hearFullScreen())
    this.win.on('leave-full-screen', () => this.tab?.hearFullScreen(true))
    this.win.on('resized', () => {
      const [width, height] = this.win.getSize()
      browser.state.littleArc.size = { width, height }
      browser.store.save()
    })
    this.win.on('focus', () => (this.lastActive = Date.now()))
    this.win.on('blur', () => (this.lastActive = Date.now()))
    this.win.on('close', () => {
      if (this.released || this.discarded || !this.tab || this.tab.destroyed) return
      const { title, favicon } = this.tab.info()
      const idle = this.expired(Date.now(), this.browser.state.settings.littleCloseAfterHours)
      this.browser.archiveLittle({ url: this.url, title, favicon }, this.targetSpace.id, idle, this.tab.captureSnapshot())
    })
    this.win.on('closed', () => {
      if (!this.released) this.tab?.destroy()
    })
    this.tab.wc.focus()
  }

  expired(now: number, hours: number): boolean {
    const inUse = !!this.tab && !this.tab.destroyed && (this.tab.mayHoldText || this.tab.info().audible)
    return littleExpired({ inFront: this.win.isFocused(), inUse, lastActive: this.lastActive }, now, hours)
  }

  discard(): void {
    this.discarded = true
    this.win.close()
  }

  get url(): string {
    // A tab keeps the previous address until the next page arrives.
    return withoutSignIn(this.wantedUrl ?? this.liveTab?.address ?? '')
  }

  get liveTab(): LiveTab | undefined {
    return this.tab && !this.tab.destroyed && !this.released ? this.tab : undefined
  }

  get pageId(): number | undefined {
    return this.liveTab?.wc.id
  }

  get activeWebContents(): WebContents | undefined {
    return this.tab && !this.tab.destroyed && !this.released ? this.tab.wc : undefined
  }

  get targetSpace(): Space {
    const { store } = this.browser
    if (store.activeSpace.profileId === this.profile.id) return store.activeSpace
    return store.state.spaces.find((s) => s.profileId === this.profile.id) ?? store.activeSpace
  }

  switchProfile(profileId: ID): void {
    const url = this.url
    const host = hostOf(url)
    if (host) this.browser.state.littleArc.profileByHost[host] = profileId
    this.browser.store.save()
    this.browser.openLittle(url, profileId, this.win.getBounds())
    this.discard()
  }

  private openInMain(spaceId?: ID): void {
    this.browser.ensureWindow()
    const space = (spaceId && this.browser.store.space(spaceId)) || this.targetSpace
    this.browser.adoptTab(this.release(), space)
  }

  private showSource(): void {
    this.browser.ensureWindow()
    this.browser.tabs.newTab(`view-source:${this.url}`, { spaceId: this.targetSpace.id })
    this.browser.focusWindow()
  }

  syncPrompt(queue: PermissionQueue): void {
    if (this.win.isDestroyed()) return
    const id = this.pageId
    if (id === undefined || this.tab?.fullscreen) return this.prompt.show(undefined)
    this.prompt.show(queue.next([id]), { arrow: true, x: URL_PILL_SITE_NAME_X, y: URL_PILL_BOTTOM })
  }

  private layout(): void {
    if (!this.tab || this.released) return
    const { width, height } = sizeOf(this.win)
    const y = this.tab.fullscreen ? 0 : TOOLBAR_HEIGHT
    const pageArea = { x: 0, y, width, height: height - y }
    this.tab.view.setBounds(pageArea)
    this.toasts.place(pageArea)
  }

  toast(text: string): void {
    this.toasts.show({ text, theme: this.browser.theme }, this.tab!.view.getBounds())
  }

  private push(): void {
    if (!this.tab || this.tab.destroyed || this.win.isDestroyed()) return
    const { title, favicon, loading, problem, canGoBack, notSecure } = this.tab.info()
    const spaceColor = this.browser.store.activeSpace.color
    const spaces = this.browser.state.spaces.filter((s) => s.profileId === this.profile.id)
    const state: LittleState = {
      url: this.url,
      site: shownSite(this.url),
      notSecure: !this.wantedUrl && notSecure,
      title: this.browser.incognito ? INCOGNITO_TITLE : title,
      favicon,
      loading,
      problem,
      canGoBack,
      field: this.field,
      barColor: littleBarColor(spaceColor),
      spaceColor,
      profileName: this.browser.store.profile(this.profile.id)?.name ?? '',
      spaceName: this.targetSpace.name,
      moreSpaces: spaces.length > 1
    }
    this.win.webContents.send(IPC.little, state)
  }

  release(): LiveTab {
    const tab = this.tab!
    this.released = true
    if (this.field === 'find') tab.wc.stopFindInPage('keepSelection')
    this.win.contentView.removeChildView(tab.view)
    tab.view.setBorderRadius(MAIN_WINDOW_TAB_RADIUS)
    this.tab = undefined
    this.win.close()
    return tab
  }

  op(op: LittleOp, at?: LittleAnchor): void {
    switch (op) {
      case 'sync':
        return this.push()
      case 'openInMain':
        return this.openInMain()
      case 'copyUrl':
        return void clipboard.writeText(withoutTracking(this.url))
      case 'editAddress':
        return this.showField('address')
      case 'profileMenu':
        return this.profileMenu(at)
      case 'spaceMenu':
        return this.spaceMenu(at)
    }
  }

  dispatch(action: Action): void {
    const tab = this.liveTab
    if (!tab) return
    switch (action.type) {
      case 'open': {
        const url = resolveInput(action.url, this.browser.state.settings.searchEngine)
        if (!url) return
        this.wantedUrl = url
        this.showField(undefined)
        if (addsHttps(action.url)) tab.offerWithoutHttps(url)
        return void tab.load(url)
      }
      case 'openDespiteCertificate':
        return tab.openDespiteCertificate(action.refusedCertificate)
      case 'openWithoutHttps':
        return tab.openWithoutHttps()
      case 'waitForPage':
        return tab.waitForPage()
      case 'close':
        return this.win.close()
      case 'zoom':
        return void zoomPage(tab.wc, action.delta)
      case 'stopFind':
        return this.showField(undefined)
      case 'back':
      case 'forward':
      case 'reload':
      case 'stop':
      case 'find':
        return void runPageAction(tab, action)
    }
  }

  private showField(field: LittleState['field']): void {
    if (this.field === 'find' && field !== 'find') this.liveTab?.wc.stopFindInPage('keepSelection')
    this.field = field
    this.focusWhatIsShown()
    this.push()
  }

  private focusWhatIsShown(): void {
    const page = this.field || this.tab?.problem ? undefined : this.liveTab
    ;(page?.wc ?? this.win.webContents).focus()
  }

  private returnKeyboard(): void {
    setImmediate(() => {
      if (!this.win.isDestroyed() && this.win.isFocused() && !webContents.getFocusedWebContents()) this.focusWhatIsShown()
    })
  }

  private profileMenu(at?: LittleAnchor): void {
    const items = this.browser.state.profiles.map((p) => ({
      label: p.name,
      type: 'radio' as const,
      checked: p.id === this.profile.id,
      click: () => {
        if (p.id !== this.profile.id) this.switchProfile(p.id)
      }
    }))
    Menu.buildFromTemplate(items).popup({ window: this.win, x: at?.x, y: at?.y })
  }

  private spaceMenu(at?: LittleAnchor): void {
    const spaces = this.browser.state.spaces.filter((s) => s.profileId === this.profile.id)
    const items = spaces.map((s) => ({
      label: s.emoji ? `${s.emoji}  ${s.name}` : s.name,
      click: () => this.openInMain(s.id)
    }))
    Menu.buildFromTemplate(items).popup({ window: this.win, x: at?.x, y: at?.y })
  }

  onTabChanged(tab: LiveTab, change: { navigated?: boolean }): void {
    if (change.navigated || (!tab.wc.isLoading() && tab.wc.getURL())) this.wantedUrl = undefined
    this.push()
  }

  onTabProblem(tab: LiveTab): void {
    if (this.win.isDestroyed()) return
    if (tab.problem) this.win.contentView.removeChildView(tab.view)
    else this.win.contentView.addChildView(tab.view, 0)
    // Focusing a page brings its window to the front.
    if (this.win.isFocused()) this.focusWhatIsShown()
    this.push()
  }
  storeFavicon = (dataUrl: string) => this.browser.storeFavicon(dataUrl)
  canAdoptOpenedPage = (opener: LiveTab) => this.browser.canAdoptOpenedPage(opener)
  adoptOpenedPage = (opener: LiveTab, options: BrowserWindowConstructorOptions | undefined, disposition: OpenDisposition, url: string) =>
    this.browser.adoptOpenedPage(opener, options, disposition, url)
  shortcuts = () => this.browser.shortcuts()
  siteDecisions = (profileId: string) => this.browser.siteDecisions(profileId)
  onSitePermissionsChanged = () => this.browser.onSitePermissionsChanged()

  onTabInput(_tab: LiveTab | undefined, event: Event, input: Input): void {
    const run = this.whatKeyDoes(input)
    if (!run) return
    event.preventDefault()
    run()
  }

  private whatKeyDoes(input: Input): (() => void) | undefined {
    if (input.type !== 'keyDown') return undefined
    const mod = isMac ? 'Cmd' : 'Ctrl'
    if (input.key === 'Escape' && this.field) return () => this.showField(undefined)
    if (matches(input, `${mod}+O`)) return () => this.op('openInMain')
    if (matches(input, `${mod}+Shift+O`)) return () => this.op('spaceMenu')
    const shortcuts = this.browser.shortcuts()
    const command = commandForInput(input, isMac, shortcuts)
    if (!command || pageComesFirst(command, shortcuts)) return undefined
    return command === 'fullScreen' && input.isAutoRepeat ? () => {} : this.whatCommandDoes(command)
  }

  whatCommandDoes(command: CommandId): (() => void) | undefined {
    const tab = this.liveTab
    switch (command) {
      case 'closeTab':
        return () => this.win.close()
      case 'copyUrl':
        return () => this.op('copyUrl')
      case 'editUrl':
        return () => this.op('editAddress')
      case 'find':
        return () => this.showField('find')
      case 'findNext':
      case 'findPrev':
        return () => {
          this.showField('find')
          this.win.webContents.send(IPC.find, { step: command === 'findNext' ? 1 : -1 })
        }
      case 'print':
        return () => tab?.wc.print()
      case 'savePage':
        return () => tab && void savePage(this.browser, tab, 'html')
      case 'savePagePdf':
        return () => tab && void savePage(this.browser, tab, 'pdf')
      case 'readPage':
        return () => tab && void toggleReader(this.browser, tab)
      case 'viewSource':
        return () => this.showSource()
      case 'fullScreen':
        return () => this.win.setFullScreen(!this.win.isFullScreen())
      case 'muteTab':
        return () => toggleMute(this.browser, tab)
      default:
        return PAGE_COMMANDS.has(command) ? () => this.dispatch(COMMAND_ACTIONS[command]!) : undefined
    }
  }

  onTabFocus(): void {
    if (this.field !== 'address') return
    this.field = undefined
    this.push()
  }

  onTabDestroyed(): void {
    if (!this.released && !this.win.isDestroyed()) this.win.close()
  }

  onTabFullscreen(): void {
    this.browser.syncPrompts()
    this.layout()
  }

  onFoundInPage(_tab: LiveTab, result: Result): void {
    this.win.webContents.send(IPC.find, { matches: result.matches, active: result.activeMatchOrdinal })
  }

  onTabZoom(tab: LiveTab, delta: 1 | -1): void {
    void zoomPage(tab.wc, delta)
  }

  showContextMenu(tab: LiveTab, params: ContextMenuParams): void {
    buildContextMenu(this.browser, tab, params).popup({ window: this.win })
  }
}

function sizeOf(win: BrowserWindow): { width: number; height: number } {
  const [width, height] = win.getContentSize()
  return { width, height }
}
