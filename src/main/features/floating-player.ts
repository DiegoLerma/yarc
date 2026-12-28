import { BaseWindow, screen, type BaseWindowConstructorOptions, type Rectangle, type View, type WebContents, type WebContentsView } from 'electron'
import { IPC, type FloatOp, type FloatProgress, type FloatState } from '../../shared/ipc'
import { sameRect } from '../../shared/state-sync'
import type { ID } from '../../shared/types'
import { FLOAT_MIN_WIDTH, floatingBounds, videoRatio } from './floating-layout'
import { liftVideo, lowerVideo, mediaProgress, seekMedia, skipMedia, styleFloatingVideo, toggleMedia, unmuteMedia, type VideoSize } from '../core/page-scripts'
import type { LiveTab } from '../core/tab'
import { uiView } from '../core/ui-view'

const mac = process.platform === 'darwin'

export interface FloatingHost {
  takeFromWindows(view: View): void
  backToTab(id: ID): void
  minimizeFloating(): void
  closeFloating(): void
  muteFloating(muted: boolean): void
  leaveFloating(step: 1 | -1): void
}

export interface FloatAnchor {
  win: Rectangle
  sidebarRight: boolean
}

const players = new Map<number, FloatingPlayer>()

export class FloatingPlayer {
  private win: BaseWindow | undefined
  private controls: WebContentsView | undefined
  private tab: LiveTab | undefined
  private cssKey: string | undefined
  private progress: FloatProgress | undefined
  private ready = false
  private openedAt: Rectangle | undefined
  private usersPlace: Rectangle | undefined
  private drag: { dx: number; dy: number; width: number; height: number } | undefined
  private latestOpen = 0
  private keepLifted: ReturnType<typeof setInterval> | undefined

  constructor(private host: FloatingHost) {
  }

  get tabId(): ID | undefined {
    return this.tab?.itemId
  }

  get view(): WebContentsView | undefined {
    return this.tab?.view
  }

  get window(): BaseWindow | undefined {
    return this.win && !this.win.isDestroyed() ? this.win : undefined
  }

  get controlsShown(): WebContents | undefined {
    return this.window?.isVisible() ? this.controls?.webContents : undefined
  }

  focus(step: 1 | -1): void {
    this.window?.focus()
    this.controls?.webContents.focus()
    this.controls?.webContents.send(IPC.focusArea, { step, entering: true })
  }

  /** `wanted` is asked again once the page answered, in case the user went back to the tab meanwhile. */
  async open(tab: LiveTab, anchor: FloatAnchor, wanted: () => boolean): Promise<boolean> {
    const attempt = ++this.latestOpen
    const wc = tab.wc
    let key: string | undefined
    try {
      key = await styleFloatingVideo(wc)
    } catch {
      return false
    }
    const size = await liftVideo(wc)
    if (!size || attempt !== this.latestOpen || !wanted() || wc.isDestroyed()) {
      void lowerVideo(wc)
      if (!wc.isDestroyed()) void wc.removeInsertedCSS(key).catch(() => {})
      return false
    }
    this.release()
    this.tab = tab
    this.cssKey = key
    this.show(anchor, size)
    this.keepLifted = setInterval(() => {
      if (this.tab === tab && !tab.destroyed) void liftVideo(tab.wc)
    }, 1000)
    return true
  }

  release(): LiveTab | undefined {
    const tab = this.tab
    this.tab = undefined
    this.progress = undefined
    this.drag = undefined
    clearInterval(this.keepLifted)
    this.keepLifted = undefined
    const win = this.window
    if (win?.isVisible()) {
      const bounds = win.getBounds()
      if (!sameRect(bounds, this.openedAt)) this.usersPlace = bounds
      win.hide()
    }
    if (win && tab) win.contentView.removeChildView(tab.view)
    if (tab && !tab.destroyed) {
      void lowerVideo(tab.wc)
      if (this.cssKey) void tab.wc.removeInsertedCSS(this.cssKey).catch(() => {})
    }
    this.cssKey = undefined
    this.update()
    return tab
  }

  /** Once no window is left. Until then the panel is hidden and reused: on macOS a GPU frame reaching a destroyed panel crashes Chromium. */
  dispose(): void {
    this.release()
    const win = this.window
    const controls = this.controls
    if (win && controls) win.contentView.removeChildView(controls)
    if (controls && !controls.webContents.isDestroyed()) controls.webContents.close()
    win?.destroy()
    this.win = undefined
    this.controls = undefined
    this.ready = false
  }

  update(): void {
    if (!this.ready || !this.controls || this.controls.webContents.isDestroyed()) return
    const { tab, progress } = this
    const state: FloatState | undefined = tab && { title: tab.info().title, playing: tab.playing, muted: tab.muted || !!progress?.muted, progress }
    this.controls.webContents.send(IPC.float, state)
  }

  private async askProgress(): Promise<void> {
    const tab = this.tab
    const progress = tab && (await mediaProgress(tab.wc))
    if (!progress || this.tab !== tab) return
    this.progress = progress
    this.update()
  }

  private async toggleSound(tab: LiveTab): Promise<void> {
    const silent = tab.muted || !!this.progress?.muted
    this.host.muteFloating(!silent)
    if (silent) await unmuteMedia(tab.wc)
    await this.askProgress()
  }

  private show(anchor: FloatAnchor, size: VideoSize): void {
    const ratio = videoRatio(size.width, size.height)
    const area = screen.getDisplayMatching(this.usersPlace ?? anchor.win).workArea
    const bounds = floatingBounds({ win: anchor.win, area, ratio, sidebarRight: anchor.sidebarRight, last: this.usersPlace })
    const narrowest = Math.min(FLOAT_MIN_WIDTH, bounds.width)
    const win = this.window ?? this.create()
    win.setAspectRatio(ratio)
    win.setMinimumSize(narrowest, Math.round(narrowest / ratio))
    win.setBounds(bounds)
    const tab = this.tab!
    this.host.takeFromWindows(tab.view)
    tab.view.setBorderRadius(0)
    win.contentView.addChildView(tab.view, 0)
    this.layout()
    this.update()
    win.showInactive()
    this.openedAt = win.getBounds()
  }

  private create(): BaseWindow {
    const options: BaseWindowConstructorOptions = {
      show: false,
      frame: false,
      resizable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: true,
      roundedCorners: true,
      backgroundColor: '#000000',
      title: 'Floating Player'
    }
    // A panel floats over other apps, full-screen ones too, and a click on it doesn't pull YARC forward.
    if (mac) options.type = 'panel'
    const win = new BaseWindow(options)
    this.win = win
    // On Windows Electron puts 'floating' just under the taskbar, which isn't topmost while a full-screen app runs, so the player fell behind YARC.
    win.setAlwaysOnTop(true, mac ? 'floating' : 'pop-up-menu')
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })

    const controls = uiView('float')
    controls.setBackgroundColor('#00000000')
    this.controls = controls
    players.set(controls.webContents.id, this)
    const id = controls.webContents.id
    controls.webContents.once('destroyed', () => players.delete(id))
    win.contentView.addChildView(controls)

    win.on('resize', () => this.layout())
    return win
  }

  private layout(): void {
    const win = this.window
    if (!win) return
    const [width, height] = win.getContentSize()
    const rect = { x: 0, y: 0, width, height }
    this.tab?.view.setBounds(rect)
    this.controls?.setBounds(rect)
  }

  op(op: FloatOp): void {
    const tab = this.tab
    switch (op.kind) {
      case 'sync':
        this.ready = true
        return this.update()
      case 'progress':
        return void this.askProgress()
      case 'back':
        if (tab) this.host.backToTab(tab.itemId)
        return
      case 'minimize':
        return this.host.minimizeFloating()
      case 'close':
        return this.host.closeFloating()
      case 'toggle':
        if (tab) void toggleMedia(tab.wc)
        return
      case 'mute':
        if (tab) void this.toggleSound(tab)
        return
      case 'skip':
        if (tab) void skipMedia(tab.wc, op.seconds).then(() => this.askProgress())
        return
      case 'seek':
        if (tab) void seekMedia(tab.wc, op.time)
        return
      case 'leave':
        return this.host.leaveFloating(op.step < 0 ? -1 : 1)
      case 'drag':
        return this.dragTo(op.phase, op.x, op.y)
    }
  }

  /** x, y: the pointer's screen position. */
  private dragTo(phase: 'start' | 'move' | 'end', x: number, y: number): void {
    const win = this.window
    if (!win) return
    if (phase === 'start') {
      const b = win.getBounds()
      this.drag = { dx: x - b.x, dy: y - b.y, width: b.width, height: b.height }
      return
    }
    const d = this.drag
    if (!d) return
    // setBounds, not setPosition: Windows grows a moving window by a pixel at fractional scales.
    win.setBounds({ x: Math.round(x - d.dx), y: Math.round(y - d.dy), width: d.width, height: d.height })
    if (phase === 'end') this.drag = undefined
  }
}

export const floatingPlayerOf = (controlsId: number): FloatingPlayer | undefined => players.get(controlsId)
