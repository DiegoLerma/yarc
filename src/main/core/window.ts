import { nativeTheme, screen, WebContentsView, type BrowserWindow, type BrowserWindowConstructorOptions, type Point, type Rectangle, type View, type WebContents } from 'electron'
import { release } from 'node:os'
import { IPC } from '../../shared/ipc'
import { sameRect } from '../../shared/state-sync'
import { showsPeekingSidebar } from '../../shared/sidebar-geometry'
import type { OverlayMode } from '../../shared/types'
import type { AgentBarView } from './agent-bar-view'
import type { AiChatView } from './ai-chat-view'
import { PageSlide, type SlideOrder, type ViewSlot } from './page-slide'
import { perf } from './perf'
import type { PromptView } from './prompt-view'
import type { QuestionView } from './question-view'
import type { ToastView } from './toast-view'
import { uiView, uiWindow } from './ui-view'

export const PAD = 8
export const DARK_WINDOW_BG = '#1f1e24'

const mac = process.platform === 'darwin'
export const TRAFFIC_LIGHTS = { x: 13, y: 16 }
/** Electron doesn't report the button group's width. From macOS 26 (Darwin 25), apps built with its SDK space the buttons 23pt apart instead of 20. */
export const TRAFFIC_LIGHTS_WIDTH = Number(release().split('.')[0]) >= 25 ? 60 : 54
export const CAPTION_H = mac ? 0 : 32
/** The UI's --text (base.css). */
export const captionSymbols = (dark: boolean): string => (dark ? '#f1eff6' : '#1d1b22')

const LEAVES_KEYBOARD_WITH_PAGE = new Set<OverlayMode['kind']>(['none', 'sidebar', 'title-bar', 'notice', 'ai-notice', 'split-drop', 'tour'])

function onSomeDisplay(r: Rectangle): boolean {
  return screen.getAllDisplays().some(({ workArea: a }) => {
    const w = Math.min(r.x + (r.width ?? 0), a.x + a.width) - Math.max(r.x, a.x)
    const h = Math.min(r.y + (r.height ?? 0), a.y + a.height) - Math.max(r.y, a.y)
    return w >= 100 && h >= 50
  })
}

export class MainWindow {
  readonly win: BrowserWindow
  private overlayView: WebContentsView | undefined
  onOverlayCreated: ((wc: WebContents) => void) | undefined
  overlayMode: OverlayMode = { kind: 'none' }
  peekingSidebarDrawn = false
  private shown: View[] = []
  private painted: View[] = []
  private slide: PageSlide | undefined
  private overlayAttached = false
  private top: WebContentsView | undefined
  prompt: PromptView | undefined
  agentBar: AgentBarView | undefined
  aiChat: AiChatView | undefined
  toasts: ToastView | undefined
  questions: QuestionView | undefined
  /** Unset follows the system. */
  private appearance: 'light' | 'dark' | undefined
  private captionDark: boolean | undefined
  private pointerWatch: ((p: Point) => void) | undefined
  private pointerStops = new Map<WebContents, () => void>()

  /** `background`: windows restored behind the front one. `ownButtons`: Windows, Linux without the toolbar strip, so the UI draws minimize, maximize and close. */
  constructor(
    bounds: Partial<Rectangle> | undefined,
    background = false,
    readonly ownButtons = false
  ) {
    const area = screen.getPrimaryDisplay().workArea
    if (bounds?.x !== undefined && bounds.y !== undefined && !onSomeDisplay(bounds as Rectangle)) bounds = { width: bounds.width, height: bounds.height }
    const options: Omit<BrowserWindowConstructorOptions, 'webPreferences'> = {
      width: bounds?.width ?? Math.min(1440, area.width - 80),
      height: bounds?.height ?? Math.min(920, area.height - 80),
      x: bounds?.x,
      y: bounds?.y,
      minWidth: 520,
      minHeight: 360,
      show: false,
      titleBarStyle: mac ? 'hiddenInset' : 'hidden',
      trafficLightPosition: TRAFFIC_LIGHTS
    }
    if (mac) {
      options.vibrancy = 'under-window'
      options.visualEffectState = 'active'
      options.backgroundColor = '#00000000'
    } else {
      options.backgroundColor = nativeTheme.shouldUseDarkColors ? DARK_WINDOW_BG : '#e9e7f3'
      this.captionDark = nativeTheme.shouldUseDarkColors
      if (!ownButtons) options.titleBarOverlay = { color: '#00000000', symbolColor: captionSymbols(this.captionDark), height: CAPTION_H }
    }
    this.win = uiWindow('index', options)
    if (!mac && !ownButtons) {
      const sync = () => this.syncCaption()
      nativeTheme.on('updated', sync)
      this.win.once('closed', () => nativeTheme.off('updated', sync))
    }
    this.win.setMenuBarVisibility(false)
    this.win.once('ready-to-show', () => {
      perf?.mark('window shown')
      if (background) this.win.showInactive()
      else this.win.show()
    })

    if (background) this.win.once('focus', () => !this.win.isDestroyed() && this.ensureOverlay())
    else this.ensureOverlay()
    this.win.once('closed', () => {
      this.slide?.stop()
      // Its pointer listeners sit on tab pages that outlive it in other windows.
      this.watchPointer(undefined)
      if (this.overlayView && !this.overlayView.webContents.isDestroyed()) this.overlayView.webContents.close()
    })
  }

  get overlay(): WebContentsView | undefined {
    return this.overlayView
  }

  ensureOverlay(): WebContentsView {
    if (this.overlayView) return this.overlayView
    const view = uiView('overlay')
    view.setBackgroundColor('#00000000')
    this.overlayView = view
    this.onOverlayCreated?.(view.webContents)
    return view
  }

  sendToOverlay(channel: string, data: unknown): void {
    if (this.overlayView && !this.overlayView.webContents.isDestroyed()) this.overlayView.webContents.send(channel, data)
  }

  get ui(): WebContents {
    return this.win.webContents
  }

  size(): { width: number; height: number } {
    const [width, height] = this.win.getContentSize()
    return { width, height }
  }

  /** Windows, Linux: the toolbar's strip, kept in fullscreen too as it holds the address. */
  captionHeight(): number {
    return mac || this.ownButtons ? 0 : CAPTION_H
  }

  /** Above the page: the toolbar's strip, or the title bar YARC draws while it is locked. */
  topBarHeight(titleBarLocked: boolean): number {
    return this.ownButtons && titleBarLocked ? CAPTION_H : this.captionHeight()
  }

  /** Electron shows them again at macOS's default spot, out of line with the sidebar's top bar. */
  setTrafficLights(visible: boolean, at: Point): void {
    if (!mac) return
    this.win.setWindowButtonVisibility(visible)
    if (visible) this.win.setWindowButtonPosition(at)
  }

  setAppearance(appearance: 'light' | 'dark' | undefined): void {
    this.appearance = appearance
    this.prompt?.setAppearance(appearance)
    this.syncCaption()
  }

  private syncCaption(): void {
    if (mac || this.ownButtons || this.win.isDestroyed()) return
    const dark = this.overlayMode.kind === 'onboarding'
      ? this.overlayMode.screen !== 'aboard'
      : this.appearance ? this.appearance === 'dark' : nativeTheme.shouldUseDarkColors
    if (dark === this.captionDark) return
    this.captionDark = dark
    this.win.setTitleBarOverlay({ symbolColor: captionSymbols(dark) })
  }

  contentRect(sidebarVisible: boolean, sidebarWidth: number, right: boolean, fullscreenPage: boolean, titleBarLocked: boolean): Rectangle {
    const { width, height } = this.size()
    if (fullscreenPage) return { x: 0, y: 0, width, height }
    const side = sidebarVisible ? sidebarWidth : PAD
    const w = Math.max(100, width - side - PAD)
    const top = Math.max(PAD, this.topBarHeight(titleBarLocked))
    return { x: right ? PAD : side, y: top, width: w, height: Math.max(100, height - top - PAD) }
  }

  get pagesMoving(): 'sliding' | 'jumping' | undefined {
    return this.slide && (this.slide.duration ? 'sliding' : 'jumping')
  }

  /** `painted`: pages out of sight that go on drawing, because a site is being shown them. */
  show(slots: ViewSlot[], painted: View[] = [], order?: SlideOrder): void {
    const next = slots.map((s) => s.view)
    const changed = next.length !== this.shown.length || next.some((view, index) => view !== this.shown[index])
    if (!order && !this.slide?.headsFor(slots)) this.slide?.finish()
    for (const v of this.shown) {
      if (!next.includes(v)) {
        this.stopPointerIn(v)
        this.win.contentView.removeChildView(v)
      }
    }
    for (const view of this.painted) {
      if (!next.includes(view) && !painted.includes(view)) {
        this.stopPointerIn(view)
        this.win.contentView.removeChildView(view)
      }
    }
    for (const view of painted) this.paintOutOfSight(view)
    this.painted = painted
    for (const s of slots) {
      const added = !this.shown.includes(s.view)
      if (added) this.win.contentView.addChildView(s.view)
      if (added || (!order && !this.slide && !sameRect(s.view.getBounds(), s.rect))) s.view.setBounds(s.rect)
    }
    if (order) this.startSlide(slots, order)
    this.shown = next
    if (this.overlayAttached && changed) this.raiseOverlay()
    else this.raiseFloating()
    this.listenForPointer()
  }

  // Chromium draws no page outside every window, and one with a pixel inside draws at full speed: this one is cut off by the round corner.
  private paintOutOfSight(view: View): void {
    const [right, bottom] = this.win.getContentSize()
    const { width, height } = view.getBounds()
    if (!this.painted.includes(view)) this.win.contentView.addChildView(view, 0)
    view.setBorderRadius(8)
    view.setBounds({ x: right - 1, y: bottom - 1, width, height })
  }

  private startSlide(slots: ViewSlot[], order: SlideOrder): void {
    this.slide?.stop()
    const ended = (): void => {
      this.slide = undefined
      order.ended()
    }
    if (slots.every(({ view, rect }) => sameRect(view.getBounds(), rect))) return ended()
    this.slide = new PageSlide(slots, { ...order, ended })
  }

  /** The UI has drawn what the pages will uncover. */
  uncoverSidebar(): void {
    this.slide?.start()
  }

  setTop(view: WebContentsView | undefined, rect?: Rectangle): void {
    if (this.top && this.top !== view) this.win.contentView.removeChildView(this.top)
    const same = this.top === view
    this.top = view
    if (!view) return
    if (rect && (!same || !sameRect(view.getBounds(), rect))) view.setBounds(rect)
    if (!same) this.win.contentView.addChildView(view)
    this.raiseFloating()
    this.listenForPointer()
  }

  /** Keeps overlays, top views and floating UI above the docked AI chat view. */
  syncAiChatLayer(): void {
    if (this.overlayAttached) this.raiseOverlay()
    else {
      if (this.top) this.win.contentView.addChildView(this.top)
      this.raiseFloating()
    }
    this.listenForPointer()
  }

  /** The prompt, the agent bar and the toasts stay above everything else, and a question above those. */
  raiseFloating(): void {
    this.prompt?.raise()
    this.agentBar?.raise()
    this.toasts?.raise()
    this.questions?.raise()
  }

  /** In window coordinates, from mouse events in its own views: on Wayland, `screen` knows neither the cursor nor the window. */
  watchPointer(onMove: ((p: Point) => void) | undefined): void {
    for (const stop of this.pointerStops.values()) stop()
    this.pointerStops.clear()
    this.pointerWatch = onMove
    this.listenForPointer()
  }

  private listenForPointer(): void {
    if (!this.pointerWatch) return
    const listen = (wc: WebContents, origin: () => Point): void => {
      if (this.pointerStops.has(wc) || wc.isDestroyed()) return
      const onMouse = (_e: Electron.Event, m: Electron.MouseInputEvent): void => {
        // Says nothing about where the pointer went, and comes spuriously when views are restacked.
        if (m.type === 'mouseLeave') return
        const o = origin()
        this.pointerWatch?.({ x: o.x + m.x, y: o.y + m.y })
      }
      wc.on('before-mouse-event', onMouse)
      this.pointerStops.set(wc, () => wc.isDestroyed() || wc.off('before-mouse-event', onMouse))
    }
    const walk = (views: View[], origin: () => Point): void => {
      for (const view of views) {
        const at = (): Point => {
          const o = origin()
          const b = view.getBounds()
          return { x: o.x + b.x, y: o.y + b.y }
        }
        if (view instanceof WebContentsView) listen(view.webContents, at)
        walk(view.children, at)
      }
    }
    listen(this.ui, () => ({ x: 0, y: 0 }))
    walk(this.win.contentView.children, () => ({ x: 0, y: 0 }))
  }

  private stopPointerIn(view: View): void {
    if (view instanceof WebContentsView) {
      const stop = this.pointerStops.get(view.webContents)
      if (stop) {
        stop()
        this.pointerStops.delete(view.webContents)
      }
    }
    for (const child of view.children) this.stopPointerIn(child)
  }

  detach(view: View): void {
    this.stopPointerIn(view)
    if (this.shown.includes(view) || this.painted.includes(view)) {
      this.slide?.finish()
      this.win.contentView.removeChildView(view)
      this.shown = this.shown.filter((child) => child !== view)
      this.painted = this.painted.filter((other) => other !== view)
    }
  }

  /** <browser-action-list> measures its anchor inside the view showing the sidebar, not the window. */
  sidebarOrigin(): Point {
    if (!showsPeekingSidebar(this.overlayMode) || !this.overlay) return { x: 0, y: 0 }
    const { x, y } = this.overlay.getBounds()
    return { x, y }
  }

  isShown(view: View): boolean {
    return this.shown.includes(view)
  }

  holds(view: View): boolean {
    return this.win.contentView.children.includes(view)
  }

  get overlayWantsKeyboard(): boolean {
    const mode = this.overlayMode
    return mode.kind === 'peek' ? !!mode.finding : !LEAVES_KEYBOARD_WITH_PAGE.has(mode.kind)
  }

  setOverlay(mode: OverlayMode, rect: Rectangle | undefined): void {
    const sameMode = this.overlayAttached && mode === this.overlayMode
    const welcome = mode.kind === 'onboarding' || this.overlayMode.kind === 'onboarding'
    this.overlayMode = mode
    if (!showsPeekingSidebar(mode)) this.peekingSidebarDrawn = false
    if (welcome && !sameMode) this.syncCaption()
    if (mode.kind === 'none' || !rect) {
      if (this.overlay) {
        this.sendToOverlay(IPC.overlay, mode)
        if (this.overlayAttached) {
          this.win.contentView.removeChildView(this.overlay)
          this.overlayAttached = false
        }
      }
      return
    }
    const view = this.ensureOverlay()
    if (!sameMode) this.sendToOverlay(IPC.overlay, mode)
    if (!sameMode || !sameRect(view.getBounds(), rect)) view.setBounds(rect)
    if (!sameMode) {
      this.overlayAttached = true
      this.raiseOverlay()
    }
    // A question over the panel keeps the keys until it is answered: Esc is its Cancel, not the panel's close.
    if (this.overlayWantsKeyboard && !this.questions?.waiting && (!sameMode || !view.webContents.isFocused())) view.webContents.focus()
  }

  private raiseOverlay(): void {
    if (!this.overlay) return
    // Re-adding an existing child moves it to the top.
    this.win.contentView.addChildView(this.overlay)
    if (this.top) this.win.contentView.addChildView(this.top)
    this.raiseFloating()
    this.listenForPointer()
  }
}
