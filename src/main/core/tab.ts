import {
  nativeTheme,
  WebContentsView,
  type BrowserWindowConstructorOptions,
  type ContextMenuParams,
  type DownloadItem,
  type Event,
  type Input,
  type NativeImage,
  type NavigationEntry,
  type PostBody,
  type Rectangle,
  type Result,
  type Session,
  type WebContents
} from 'electron'
import type { Shortcuts } from '../../shared/keymap'
import type { Reader } from '../../shared/reader'
import type { ID, LiveInfo } from '../../shared/types'
import { emptyAnswerProblem, problemOfFailedLoad, type PageProblem } from '../../shared/page-problems'
import { directChromeWebStoreUrl, hostOf, isAddressAsTitle, originOf, withoutSignIn } from '../../shared/url'
import { readSignIn, type SignIn } from './address-sign-in'
import { acceptRefusedCertificate, openedDespiteCertificate, refusedCertificateOf } from './certificate-exceptions'
import { wireChromeWebStoreTab } from './chrome-web-store'
import { createExternalGestureTracker, isMainFrameExternalNav, openExternalLink } from './external-links'
import { FAVICON_EXT_TO_MIME, FAVICON_MAX } from './favicon-cache'
import { letPageAskToStay } from './leave-page'
import { consumeExternalDebuggerInputEvent, withDebugger } from './page-devtools'
import { closeReader, holdMedia, leaveFullScreen, leavePictureInPicture, lookForReader, playHeldMedia, sentNothing, stopFrames, typedTextIn } from './page-scripts'
import { perf } from './perf'
import { childPopupGuard, IGNORE_APP_REGIONS, isActivationInput, popupOptions, STOPPABLE_MESSAGES, USER_ACTIVATION_MS, WEB_SCHEMES, wirePopup } from './popup'
import { isNotSecure, shownSite } from './shown-site'
import type { SiteDecisions } from './site-permissions'
import type { TypedText } from './typed-text'
import { googleSignInAgent, userAgentFor, yarcAgent } from './useragent'
import { DARK_WINDOW_BG } from './window'

export type OpenDisposition = 'foreground-tab' | 'background-tab' | 'new-window' | 'other'

export interface SleepingSnapshot {
  entries: NavigationEntry[]
  index: number
  url: string
  profileId: ID
  mayHoldText?: boolean
}

export interface TabChange {
  url?: string
  title?: string
  favicon?: string
  navigated?: boolean
  restored?: boolean
}

export interface TabHost {
  onTabChanged(tab: LiveTab, change: TabChange): void
  storeFavicon(dataUrl: string): string
  /** The tab got a problem, or its problem went away: its page gives way to the window's card, or comes back. */
  onTabProblem?(tab: LiveTab): void
  onTabInput(tab: LiveTab, event: Event, input: Input): void
  /** Ctrl and the mouse wheel over the page. */
  onTabZoom(tab: LiveTab, delta: 1 | -1): void
  onTabDestroyed(tab: LiveTab): void
  onTabFocus(tab: LiveTab): void
  onTabFullscreen(tab: LiveTab, on: boolean): void
  onFoundInPage(tab: LiveTab, result: Result): void
  /** A page opened a tab: adopt the page Electron made from `options`, or, without them, open `url` in a new tab. */
  /** A page the AI app's input opens; return true if it was opened elsewhere, held. */
  openedByApp?(opener: LiveTab, url: string, postBody?: PostBody): boolean
  adoptOpenedPage(opener: LiveTab, options: BrowserWindowConstructorOptions | undefined, disposition: OpenDisposition, url: string): WebContents
  showContextMenu(tab: LiveTab, params: ContextMenuParams): void
  /** A link the user clicked is about to replace the page; return true to open it elsewhere instead. */
  interceptLink?(tab: LiveTab, url: string): boolean
  /** A link the user shift-clicked; return true if it opened in Peek instead of a new window. */
  peekLink?(tab: LiveTab, url: string): boolean
  onPopupBlocked?(tab: LiveTab, url: string, fromUrl?: string): void
  shortcuts?(): Shortcuts
  siteDecisions?(profileId: ID): SiteDecisions
  onSitePermissionsChanged?(): void
}

const LINK_CLICK_MS = 1000
/** One unrequested window is always allowed: clicks in a cross-site frame ("Sign in with Google") don't reach the tab's input events. */
const UNREQUESTED_POPUP_MS = 30_000
const LOAD_RETRIES = 3
const LOAD_RETRY_MS = 1500
const PAINT_DELAY_MS = 200
const SLOW_LOAD_MS = 30_000
const PINCH_ZOOM_MAX = 5
const WHEEL_ZOOM_STEP_MS = 50
const ADDRESS_CHANGE_SETTLES_MS = 1000
/** A page may fetch its article only once it has loaded. */
const ARTICLE_ARRIVES_MS = 3000
/** Chromium's net::ERR_ABORTED when the user stops or navigates away during a load. */
const ABORTED = -3
/** Electron's error for a load that ended without a page and without failing: a download, Stop, or a server with nothing to show. */
const NO_PAGE = -2
// For input.code: an input method hides input.key.
const LETTER_OR_DIGIT = /^(Key|Digit)/

/** For a page a site opened itself: Chromium already made its webContents, with the opener's preferences. */
export function adoptedTabView(options: BrowserWindowConstructorOptions): WebContentsView {
  const view = new WebContentsView({ webContents: (options as { webContents?: WebContents }).webContents, webPreferences: options.webPreferences })
  view.setBackgroundColor('#ffffff')
  return view
}

export function createTabView(session: Session): WebContentsView {
  const view = new WebContentsView({
    webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true, scrollBounce: true, ...STOPPABLE_MESSAGES }
  })
  // Chromium paints the view's background color before first commit, which flashes white in dark mode.
  if (nativeTheme.shouldUseDarkColors) {
    view.setBackgroundColor(DARK_WINDOW_BG)
    view.webContents.once('did-navigate', () => view.setBackgroundColor('#ffffff'))
  } else {
    view.setBackgroundColor('#ffffff')
  }
  view.setBorderRadius(8)
  return view
}

export class LiveTab {
  readonly view: WebContentsView
  /** Kept separately: a view drops its webContents reference once the page is destroyed. */
  readonly wc: WebContents
  fullscreen = false
  problem?: PageProblem
  reader?: Reader
  /** Chromium says it doesn't respond, also after Wait put its card away. */
  hung = false
  playing = false
  mayHoldText = false
  /** The address YARC itself sent a form to: Chromium doesn't keep what kind of form that was. */
  sentFormTo?: string
  /** Set while nobody has looked at this tab's page yet: it makes no sound, and what starts to play waits. */
  private unseen?: { muted: boolean; heldMedia: boolean }
  openedBy?: WebContents
  /** The click is also for the first file this tab saves. */
  openedByClick = false
  /** Electron gives a page a click when YARC loads another address over it, so that the page may ask to stay. */
  hasClickNobodyMade = false
  private lastClick = 0
  private lastActivation = 0
  private lastUnrequestedPopup = 0
  private restoring = false
  private restoredUrl: string | undefined
  private readonly openerCanWrite: boolean

  get lastActivatedAt(): number {
    return this.lastActivation
  }

  get userActivated(): boolean {
    return Date.now() - this.lastActivation < USER_ACTIVATION_MS
  }

  /** With the click nobody made, which isn't for a frame of another site. The file can come in another tab: one this page opened, or that opened it. */
  savesWhileLeft(file: DownloadItem): boolean {
    if (this.destroyed || this.problem || !this.hasClickNobodyMade) return false
    const page = this.wc.mainFrame
    // Chromium gives an empty tab the origin of any sandboxed frame, 'null'.
    return !page.isDestroyed() && !!page.url && page.origin === file.getInitiatorOrigin()
  }

  constructor(
    public host: TabHost,
    public itemId: ID,
    readonly profileId: ID,
    readonly session: Session,
    url?: string,
    adopt?: WebContentsView,
    restore?: SleepingSnapshot
  ) {
    this.view = adopt ?? createTabView(session)
    this.wc = this.view.webContents
    this.view.setBorderRadius(8)
    this.openerCanWrite = !!this.wc.opener
    this.wire()
    if (restore?.entries[restore.index].pageState) void this.restore(restore)
    else if (restore) this.restoreFromLastRun(restore)
    else if (url) void this.load(url)
  }

  stayQuietUntilSeen(): void {
    this.unseen = { muted: this.muted, heldMedia: false }
    this.wc.setAudioMuted(true)
  }

  seen(): void {
    if (!this.unseen) return
    const { muted, heldMedia } = this.unseen
    this.unseen = undefined
    this.wc.setAudioMuted(muted)
    if (heldMedia) void playHeldMedia(this.wc)
  }

  get muted(): boolean {
    return this.unseen ? this.unseen.muted : this.wc.isAudioMuted()
  }

  set muted(muted: boolean) {
    if (this.unseen) this.unseen.muted = muted
    else this.wc.setAudioMuted(muted)
  }

  captureSnapshot(): SleepingSnapshot | undefined {
    if (this.destroyed || this.problem) return undefined
    const entries = this.wc.navigationHistory.getAllEntries()
    const index = this.wc.navigationHistory.getActiveIndex()
    const current = index >= 0 && index < entries.length ? entries[index] : undefined
    if (!current?.url || !/^https?:/i.test(current.url)) return undefined
    return { entries, index, url: withoutSignIn(current.url), profileId: this.profileId, mayHoldText: this.mayHoldText }
  }

  async lookForText(): Promise<TypedText | undefined> {
    if (!this.mayHoldText) return undefined
    const typed = await typedTextIn(this.wc).catch(() => undefined)
    this.mayHoldText = !!typed?.text
    return typed
  }

  async putAway(): Promise<TypedText | undefined> {
    await Promise.all([leaveFullScreen(this.wc), leavePictureInPicture(this.wc)])
    return this.lookForText()
  }

  // While a Mac's window moves to or from full screen, Electron tells its pages they fill the screen; setting the zoom has Chromium tell them anew.
  hearFullScreen(isOver = false): void {
    if (this.destroyed) return
    this.wc.setZoomLevel(this.wc.getZoomLevel())
    if (isOver && this.fullscreen) void leaveFullScreen(this.wc)
  }

  // Chromium takes a frozen page for hidden, so never freeze one in sight.
  setFrozen(frozen: boolean): Promise<void> {
    return withDebugger(this.wc, () => this.wc.debugger.sendCommand('Page.setWebLifecycleState', { state: frozen ? 'frozen' : 'active' }))
  }

  get destroyed(): boolean {
    return this.wc.isDestroyed()
  }

  private wantedUrl?: string
  private loadAttempts = 0
  private retry: NodeJS.Timeout | undefined
  private navSeq = 0
  private signInWhileLoading?: SignIn

  offerSignIn(address: string): void {
    if (withoutSignIn(address) !== address) this.signInWhileLoading = readSignIn(address)
  }

  private addedHttps: string | undefined

  /** YARC put the https:// in front of this address, so if that fails its card offers to go without. */
  offerWithoutHttps(address: string): void {
    this.addedHttps = URL.parse(address)?.href
  }

  openWithoutHttps(): void {
    if (this.problem?.kind === 'no-https') void this.load(this.address.replace(/^https:/, 'http:'))
  }

  async load(url: string, retryOnFailure = false): Promise<void> {
    const address = directChromeWebStoreUrl(url) ?? url
    const targetUrl = withoutSignIn(address)
    if (URL.parse(targetUrl)?.href !== this.addedHttps) this.addedHttps = undefined
    this.offerSignIn(address)
    this.restoring = false
    if (targetUrl !== this.restoredUrl) this.restoredUrl = undefined
    this.wantedUrl = targetUrl
    if (this.hung) await this.endProcess()
    try {
      const ua = this.session.getUserAgent()
      const signInAgent = googleSignInAgent(targetUrl, ua)
      // loadURL's userAgent changes the old page even if it vetoes the navigation. On exit change only the request.
      const leaving = !signInAgent && this.wc.getUserAgent() === yarcAgent(ua)
      this.hasClickNobodyMade = true
      await this.wc.loadURL(targetUrl, {
        userAgent: this.neverLoaded ? signInAgent : undefined,
        extraHeaders: leaving ? `User-Agent: ${userAgentFor(targetUrl, ua)}` : undefined
      })
      this.loadAttempts = 0
      if (this.restoredUrl === targetUrl) this.restoredUrl = undefined
    } catch (err) {
      const { errno: code, code: name } = err as { errno?: number; code?: string }
      // Never the error's message: Electron puts the whole address in it. The site is named only while measuring (YARC_PERF), an incognito tab's never.
      if (!(code === ABORTED && this.wantedUrl !== targetUrl)) {
        console.warn('[tab] load failed', code, name ?? '', perf && this.session.isPersistent() ? originOf(targetUrl) : '')
      }
      // Right after waking or unlocking, the Mac's network is often still coming back and the first load fails.
      if (retryOnFailure && code !== ABORTED && code !== NO_PAGE && this.loadAttempts++ < LOAD_RETRIES) {
        this.setProblem(undefined)
        const seq = this.navSeq
        this.retry = setTimeout(() => this.retryLoad(targetUrl, seq), LOAD_RETRY_MS * this.loadAttempts)
        return
      }
      if (this.restoredUrl === targetUrl) this.restoredUrl = undefined
    }
  }

  private retryLoad(url: string, seq: number): void {
    if (!this.wc.isDestroyed() && !this.wc.isLoading() && this.wantedUrl === url && this.navSeq === seq) void this.load(url, true)
    else if (this.restoredUrl === url) this.restoredUrl = undefined
  }

  private async restore(snapshot: SleepingSnapshot): Promise<void> {
    this.wantedUrl = snapshot.url
    this.restoring = true
    this.restoredUrl = snapshot.url
    const startSeq = this.navSeq
    try {
      await this.wc.navigationHistory.restore({ entries: snapshot.entries, index: snapshot.index })
      this.loadAttempts = 0
    } catch (err) {
      const { errno: code, code: name } = err as { errno?: number; code?: string }
      // navigationHistory.restore() starts one main-frame navigation, incrementing navSeq once.
      const stillOurRestore = this.restoring && this.navSeq <= startSeq + 1
      this.restoring = false
      if (code !== ABORTED && code !== NO_PAGE && !this.wc.isDestroyed() && stillOurRestore) {
        console.warn('[tab] restore failed, falling back to load', code, name ?? '')
        this.setProblem(undefined)
        this.restoredUrl = directChromeWebStoreUrl(snapshot.url) ?? snapshot.url
        return this.load(snapshot.url, true)
      }
    } finally {
      this.restoring = false
    }
    if (this.restoredUrl === snapshot.url) this.restoredUrl = undefined
  }

  private restoreFromLastRun({ entries, index, url }: SleepingSnapshot): void {
    if (googleSignInAgent(url, this.session.getUserAgent())) return void this.load(url)
    this.wantedUrl = url
    this.restoredUrl = url
    this.wc.navigationHistory.restore({ entries, index }).catch(({ errno }: { errno?: number }) => {
      if (errno !== ABORTED && !this.wc.isDestroyed()) void this.load(url)
    })
    // Replaces the load above, which Chromium answers from its cache: the page as it was in the last run.
    this.wc.reload()
  }

  /** The page a navigation is on its way to, until it arrives. */
  private goingTo?: string
  private slowLoad: NodeJS.Timeout | undefined

  /** A load that neither ends nor fails shows only a spinner and would leave no trace of which site hung. */
  private noteIfLoadIsSlow(): void {
    clearTimeout(this.slowLoad)
    // Only while measuring (YARC_PERF), and never for incognito: the log would keep the name of a site that was visited.
    if (!perf || !this.session.isPersistent()) return
    this.slowLoad = setTimeout(() => {
      const wc = this.wc
      if (wc.isDestroyed() || !wc.isLoading()) return
      const waitingFor = this.goingTo ? 'the page itself has not arrived' : 'the page is there, something on it is not'
      console.warn(`[tab] still loading after ${SLOW_LOAD_MS / 1000} s:`, originOf(this.goingTo ?? wc.getURL()), `(${waitingFor})`)
    }, SLOW_LOAD_MS)
  }

  private setProblem(problem: PageProblem | undefined): void {
    if (!problem && !this.problem) return
    this.problem = problem
    // Not at once: Electron refuses an address that can't be one inside loadURL, so inside the constructor, before the host has this tab to lay out.
    queueMicrotask(() => this.host.onTabProblem?.(this))
  }

  openDespiteCertificate(shownOnCard: string): void {
    if (this.problem?.refusedCertificate === shownOnCard && acceptRefusedCertificate(this.wc, shownOnCard)) this.wc.reload()
  }

  /** A page that doesn't respond holds up every navigation, so its process ends before one. */
  async endProcess(): Promise<void> {
    this.hung = false
    const processId = this.wc.getOSProcessId()
    if (!processId) return
    const ended = new Promise<void>((resolve) => this.wc.once('render-process-gone', () => resolve()))
    // forcefullyCrashRenderer() leaves some pages running on Linux.
    process.kill(processId, 'SIGKILL')
    await ended
  }

  /** Nothing in the page runs any more, not even what it does on leaving. */
  async endPage(): Promise<void> {
    await this.endProcess()
    this.setProblem(undefined)
  }

  /** Chromium leaves a frame grey when its process ends, until the page around it loads again. */
  get hasEndedFrame(): boolean {
    return this.wc.mainFrame.framesInSubtree.some((frame) => frame.isDestroyed())
  }

  /** Until Chromium says again that the page doesn't respond. */
  waitForPage(): void {
    if (this.problem?.kind === 'unresponsive') this.setProblem(undefined)
  }

  private async explainEmptyAnswer(status: number, url: string): Promise<void> {
    const navigation = this.navSeq
    const isEmpty = await sentNothing(this.wc).catch(() => false)
    if (isEmpty && this.navSeq === navigation) this.setProblem(emptyAnswerProblem(status, url))
  }

  private lookingForReader: NodeJS.Timeout | undefined

  private lookForReaderIn(ms: number, again = true): void {
    clearTimeout(this.lookingForReader)
    this.lookingForReader = setTimeout(async () => {
      if (this.wc.isDestroyed() || !/^(https?|file):/.test(this.wc.getURL())) return
      const navigation = this.navSeq
      const reader = (await lookForReader(this.wc).catch(() => null)) ?? undefined
      if (this.navSeq !== navigation) return
      if (!reader && again) this.lookForReaderIn(ARTICLE_ARRIVES_MS, false)
      if (this.reader === reader) return
      this.reader = reader
      this.host.onTabChanged(this, {})
    }, ms)
  }

  async backToPage(): Promise<void> {
    if (this.reader === 'open') await closeReader(this.wc)
  }

  get neverLoaded(): boolean {
    return !this.restoring && !this.wc.isDestroyed() && this.wc.getURL() === '' && !this.wc.isLoading()
  }

  /** True as well for a blank window its opener wrote in: Chromium keeps no entry for that. */
  get waitsForFirstPage(): boolean {
    return !!this.goingTo && !this.wc.navigationHistory.getAllEntries().length
  }

  private get askedUrl(): string {
    return this.wantedUrl ?? this.goingTo ?? ''
  }

  /** The page's, or while none has come the one asked for. Never that one if the page that opened this tab can write in it: it could pose as that site. */
  get address(): string {
    return withoutSignIn(this.wc.getURL() || (this.openerCanWrite ? '' : this.askedUrl))
  }

  /** '' until the page has named itself. */
  get ownTitle(): string {
    const title = this.wc.getTitle()
    return isAddressAsTitle(title, this.address) ? '' : title
  }

  stop(): void {
    clearTimeout(this.retry)
    this.wc.stop()
  }

  stopWithFrames(): void {
    this.stop()
    // Electron's stop() leaves out the frames of other sites.
    void stopFrames(this.wc).catch(() => {})
  }

  reload(ignoreCache = false): void {
    // Chromium has nothing to reload while no page has come.
    if (this.neverLoaded) return void this.load(this.askedUrl)
    const isGone = this.problem ? !this.problem.connectionLostAt : !this.wc.getOSProcessId()
    if (ignoreCache) this.wc.reloadIgnoringCache()
    else this.wc.reload()
    // Electron doesn't reload a page that came from a form. One that is gone loads again without the form.
    if (isGone && !this.wc.isLoading()) void this.load(this.address)
  }

  private get notSecure(): boolean {
    if (this.problem) return this.problem.kind === 'certificate'
    const url = this.wc.getURL()
    return isNotSecure(url) || openedDespiteCertificate(this.session, url)
  }

  private namedSite: { address: string; site: LiveInfo['site'] } | undefined

  /** The windows ask for every tab at each change of any of them, so a name is worked out once. */
  private siteAt(address: string): LiveInfo['site'] {
    if (this.namedSite?.address !== address) this.namedSite = { address, site: shownSite(address) }
    return this.namedSite.site
  }

  info(): LiveInfo {
    const wc = this.wc
    const { address } = this
    return {
      wcId: wc.id,
      url: withoutSignIn(wc.getURL()),
      address,
      site: this.siteAt(address),
      title: wc.getTitle(),
      favicon: this.favicon,
      loading: wc.isLoading(),
      audible: !this.unseen && wc.isCurrentlyAudible(),
      muted: this.muted,
      playing: this.playing,
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      zoom: wc.getZoomLevel(),
      blocked: 0,
      shielded: false,
      barColor: this.barColor,
      bends: 0,
      bendsAttention: false,
      problem: this.problem,
      notSecure: this.notSecure || undefined,
      reader: this.reader
    }
  }

  /** '' for a page without one, or the icon kept with the tab would stand in for it. */
  favicon?: string
  readonly faviconsBySite = new Map<string, string>()
  private latestFaviconRequest = 0
  barColor?: string
  /** Set once the tab has been in a split, so later loads read the bar color again. */
  private sampledFor?: string

  sampleBarColor(again = false): void {
    const wc = this.wc
    if (wc.isDestroyed()) return
    const url = wc.getURL()
    if (!again && this.sampledFor === url) return
    this.sampledFor = url
    setTimeout(() => {
      const { width } = this.view.getBounds()
      if (wc.isDestroyed() || width <= 0) return
      void this.capturePart({ x: 0, y: 0, width, height: 2 })
        .then((image) => {
          if (image.isEmpty() || wc.isDestroyed()) return
          const color = commonColor(image.toBitmap())
          if (!color || color === this.barColor) return
          this.barColor = color
          this.host.onTabChanged(this, {})
        })
        .catch(() => {})
    }, PAINT_DELAY_MS)
  }

  // Chromium gives a page of which only a part was captured that part's size once it is in full screen.
  async capturePart({ x, y, width, height }: Rectangle): Promise<NativeImage> {
    const whole = await this.wc.capturePage()
    const pixels = (length: number) => Math.round((length * whole.getSize().width) / this.view.getBounds().width)
    return whole.crop({ x: pixels(x), y: pixels(y), width: pixels(width), height: pixels(height) })
  }

  startWithFavicon(favicon: string, url: string): void {
    this.favicon = favicon
    this.faviconsBySite.set(originOf(url), favicon)
  }

  /** The page's own icon, else the last one its site showed in this tab. */
  private showFavicon(ownIcon?: string): void {
    const site = originOf(this.wc.getURL())
    if (ownIcon) this.faviconsBySite.set(site, ownIcon)
    this.favicon = this.faviconsBySite.get(site) ?? ''
    this.host.onTabChanged(this, { favicon: this.favicon })
  }

  private setPlaying(on: boolean): void {
    if (this.playing === on) return
    this.playing = on
    this.host.onTabChanged(this, {})
  }

  destroy(): void {
    if (!this.wc.isDestroyed()) this.wc.close()
  }

  allowUnrequestedPopup(url: string, fromUrl?: string): boolean {
    if (Date.now() - this.lastUnrequestedPopup < UNREQUESTED_POPUP_MS) {
      if (!this.destroyed) this.host.onPopupBlocked?.(this, url, fromUrl)
      return false
    }
    this.lastUnrequestedPopup = Date.now()
    return true
  }

  private wire(): void {
    const wc = this.wc
    // Electron turns pinch zoom off for every page. In a new tab, which has no page yet, this turns it on and rejects all the same.
    void wc.setVisualZoomLevelLimits(1, PINCH_ZOOM_MAX).catch((err: Error) => {
      if (!err.message.startsWith('Render frame was disposed')) throw err
    })
    wc.on('dom-ready', () => void wc.insertCSS(IGNORE_APP_REGIONS, { cssOrigin: 'user' }).catch(() => {}))
    letPageAskToStay(wc)
    wireChromeWebStoreTab(wc, this.session, (url) => void this.load(url))
    wc.on('page-title-updated', (_e, title) => this.host.onTabChanged(this, { title }))
    wc.on('page-favicon-updated', (_e, icons) => {
      const asked = ++this.latestFaviconRequest
      void faviconData(this.session, icons[0]).then((data) => {
        if (asked !== this.latestFaviconRequest || wc.isDestroyed()) return
        this.showFavicon(data && this.session.isPersistent() ? this.host.storeFavicon(data) : data)
      })
    })
    wc.on('did-start-loading', () => {
      this.noteIfLoadIsSlow()
      this.host.onTabChanged(this, {})
    })
    wc.on('did-stop-loading', () => {
      perf?.mark('first page loaded')
      clearTimeout(this.slowLoad)
      // Chromium names an icon for every web page that loads, if only its site's /favicon.ico, and none for the rest.
      if (this.problem || !/^https?:/i.test(wc.getURL())) this.showFavicon()
      this.host.onTabChanged(this, {})
      if (this.sampledFor !== undefined) this.sampleBarColor(true)
      this.lookForReaderIn(0)
    })
    wc.on('did-navigate', (_event, address, status) => {
      const url = withoutSignIn(address)
      this.signInWhileLoading = undefined
      this.addedHttps = undefined
      this.goingTo = undefined
      this.hasClickNobodyMade = false
      this.hung = false
      this.mayHoldText = false
      this.reader = undefined
      this.latestFaviconRequest++
      // Chromium doesn't always name the icon again for a page it kept, after Back.
      if (this.faviconsBySite.has(originOf(url))) this.showFavicon()
      this.setProblem(undefined)
      if (status >= 400) void this.explainEmptyAnswer(status, url)
      const restored = this.restoredUrl !== undefined && url === this.restoredUrl
      this.restoredUrl = undefined
      this.host.onTabChanged(this, { url, navigated: true, restored })
    })
    wc.on('did-fail-load', (_e, errorCode, errorDescription, url, isMainFrame) => {
      if (this.restoring && url === this.wantedUrl) return
      const problem = isMainFrame ? problemOfFailedLoad(errorCode, errorDescription, url, this.problem, url === this.addedHttps) : undefined
      if (problem) this.setProblem(problem.kind === 'certificate' ? { ...problem, refusedCertificate: refusedCertificateOf(wc) } : problem)
    })
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame) return
      this.host.onTabChanged(this, { url: withoutSignIn(url) })
      this.lookForReaderIn(ADDRESS_CHANGE_SETTLES_MS)
    })
    wc.on('audio-state-changed', () => this.host.onTabChanged(this, {}))
    wc.on('media-started-playing', () => {
      this.setPlaying(true)
      if (!this.unseen) return
      this.unseen.heldMedia = true
      void holdMedia(wc)
    })
    wc.on('media-paused', () => this.setPlaying(false))
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return
      this.navSeq++
      this.goingTo = details.url
      this.setPlaying(false)
    })
    // Not 'input-event': Electron sends the tab none for typing in a frame of another site.
    wc.on('before-input-event', (event, input) => {
      this.host.onTabInput(this, event, input)
      if (input.type !== 'keyDown' || event.defaultPrevented) return
      if (LETTER_OR_DIGIT.test(input.code)) this.mayHoldText = true
      if (input.key !== 'Escape' || this.reader !== 'open' || this.fullscreen) return
      event.preventDefault()
      void this.backToPage()
    })
    wc.on('login', (event, { url }, { isProxy }, callback) => {
      const signIn = this.signInWhileLoading
      if (!signIn || isProxy || originOf(url) !== signIn.site) return
      // A site that refuses them asks again, for ever.
      this.signInWhileLoading = undefined
      event.preventDefault()
      callback(signIn.name, signIn.password)
    })
    let lastWheelZoom = 0
    wc.on('zoom-changed', (_e, direction) => {
      if (Date.now() - lastWheelZoom < WHEEL_ZOOM_STEP_MS) return
      lastWheelZoom = Date.now()
      this.host.onTabZoom(this, direction === 'in' ? 1 : -1)
    })
    wc.on('focus', () => this.host.onTabFocus(this))
    wc.on('context-menu', (_e, params) => this.host.showContextMenu(this, params))
    wc.on('found-in-page', (_e, result) => this.host.onFoundInPage(this, result))
    wc.on('enter-html-full-screen', () => {
      this.fullscreen = true
      this.host.onTabFullscreen(this, true)
    })
    wc.on('leave-html-full-screen', () => {
      this.fullscreen = false
      this.host.onTabFullscreen(this, false)
    })
    wc.once('destroyed', () => this.host.onTabDestroyed(this))
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return
      console.warn('[tab] renderer gone', details.reason)
      this.hung = false
      this.setProblem({ kind: 'crashed', host: hostOf(wc.getURL()) })
    })
    wc.on('unresponsive', () => {
      this.hung = true
      this.setProblem({ kind: 'unresponsive', host: hostOf(wc.getURL()) })
    })
    wc.on('responsive', () => {
      this.hung = false
      this.waitForPage()
    })
    const externalGestures = createExternalGestureTracker()
    const externalGestureId = externalGestures.current
    wc.on('input-event', (_e, input) => {
      if (consumeExternalDebuggerInputEvent(wc, input)) return
      externalGestures.record(input)
      if (input.type === 'mouseUp') this.lastClick = Date.now()
      if (!isActivationInput(input)) return
      this.lastActivation = Date.now()
      this.hasClickNobodyMade = false
    })
    const openExternal = (targetUrl: string, fromOwnMainFrame: boolean) => {
      void openExternalLink(wc, targetUrl, {
        gestureId: externalGestureId(),
        fromOwnMainFrame,
        decisions: this.host.siteDecisions?.(this.profileId),
        onDecisionChanged: () => this.host.onSitePermissionsChanged?.()
      })
    }
    wc.on('will-navigate', (details) => {
      if (!WEB_SCHEMES.test(details.url)) {
        details.preventDefault()
        openExternal(details.url, isMainFrameExternalNav(wc, details))
        return
      }
      const clicked = Date.now() - this.lastClick < LINK_CLICK_MS
      const directStoreUrl = details.isMainFrame ? directChromeWebStoreUrl(details.url) : undefined
      if (directStoreUrl) {
        details.preventDefault()
        if (!clicked || !this.host.interceptLink?.(this, directStoreUrl)) void this.load(directStoreUrl)
        return
      }
      if (clicked && this.host.interceptLink?.(this, details.url)) details.preventDefault()
    })
    wc.setWindowOpenHandler(({ url, disposition, features, postBody }) => {
      if (!WEB_SCHEMES.test(url)) {
        openExternal(url, false)
        return { action: 'deny' }
      }
      const directStoreUrl = directChromeWebStoreUrl(url)
      const targetUrl = directStoreUrl ?? url
      if (!this.userActivated && !this.allowUnrequestedPopup(targetUrl)) return { action: 'deny' }
      if (this.host.openedByApp?.(this, targetUrl, postBody)) return { action: 'deny' }
      // Input events from a real mouse carry no modifiers; a featureless new window right after a click is a shift-click.
      const shiftClicked = disposition === 'new-window' && !features && Date.now() - this.lastClick < LINK_CLICK_MS
      if (shiftClicked && this.host.peekLink?.(this, targetUrl)) return { action: 'deny' }
      // Sized windows (OAuth/SSO) stay popups so window.opener works, unless unwrapping a translated Chrome Web Store link.
      if (disposition === 'new-window' && features && !directStoreUrl) {
        return { action: 'allow', overrideBrowserWindowOptions: popupOptions(this.session) }
      }
      // A window.open page keeps the session's UA in navigator.userAgent whatever setUserAgent says, so Teams opens with loadURL.
      const ua = this.session.getUserAgent()
      if (directStoreUrl || userAgentFor(targetUrl, ua) !== ua) {
        this.host.adoptOpenedPage(this, undefined, disposition as OpenDisposition, targetUrl)
        return { action: 'deny' }
      }
      return {
        action: 'allow',
        createWindow: (options) => this.host.adoptOpenedPage(this, options, disposition as OpenDisposition, targetUrl)
      }
    })
    wc.on('did-create-window', (win) =>
      wirePopup(win, this.session, {
        shortcuts: () => this.host.shortcuts?.(),
        siteDecisions: () => this.host.siteDecisions?.(this.profileId),
        onSitePermissionsChanged: () => this.host.onSitePermissionsChanged?.(),
        allowChildPopup: childPopupGuard(wc, this.lastUnrequestedPopup, UNREQUESTED_POPUP_MS, (url, fromUrl) => ({
          allowed: this.allowUnrequestedPopup(url, fromUrl),
          lastPopup: this.lastUnrequestedPopup
        }))
      })
    )
  }
}

/** With the tab's own session (in memory for incognito), so YARC's UI never loads anything from the network itself. */
export async function faviconData(session: Session, url: string | undefined): Promise<string | undefined> {
  if (!url) return undefined
  if (/^data:image\//i.test(url)) return url.length <= FAVICON_MAX * 1.4 ? url : undefined
  if (!/^https?:/i.test(url)) return undefined
  // Not for incognito: the sidebar would fetch the URL through the default, persistent session.
  const uncached = session.isPersistent() && /^https:/i.test(url) ? url : undefined
  try {
    const res = await session.fetch(url, { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) return undefined
    let type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    // Servers often send .ico files as text/plain or application/octet-stream.
    if (!type.startsWith('image/')) type = FAVICON_EXT_TO_MIME[/\.(\w+)$/.exec(new URL(url).pathname)?.[1]?.toLowerCase() ?? ''] ?? ''
    if (!type) return uncached
    const body = Buffer.from(await res.arrayBuffer())
    if (!body.length || body.length > FAVICON_MAX) return uncached
    return `data:${type};base64,${body.toString('base64')}`
  } catch {
    return uncached
  }
}

function commonColor(bgra: Buffer): string | undefined {
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>()
  for (let i = 0; i + 3 < bgra.length; i += 4) {
    const b = bgra[i]
    const g = bgra[i + 1]
    const r = bgra[i + 2]
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
    const s = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 }
    s.n++
    s.r += r
    s.g += g
    s.b += b
    buckets.set(key, s)
  }
  let best: { n: number; r: number; g: number; b: number } | undefined
  for (const s of buckets.values()) if (!best || s.n > best.n) best = s
  if (!best) return undefined
  return `rgb(${Math.round(best.r / best.n)}, ${Math.round(best.g / best.n)}, ${Math.round(best.b / best.n)})`
}
