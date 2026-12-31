import type { BrowserWindow, Event, Input, Rectangle, WebContents, WebContentsView } from 'electron'
import type { AiChatDelta, AiChatOp, AiChatUpdate, AiChatViewState } from '../../shared/ai-chat'
import { IPC } from '../../shared/ipc'
import { sameRect } from '../../shared/state-sync'
import { handleUi } from './ui-origin'
import { uiView } from './ui-view'

const views = new Map<number, AiChatView>()
const CRASH_WINDOW_MS = 30_000
const MAX_AUTO_RECOVERIES = 2

export class AiChatView {
  private view: WebContentsView | undefined
  private state: AiChatViewState | undefined
  private lastPayload: string | undefined
  private attached = false
  private ready = false
  private recentCrashes: number[] = []
  private readonly win: BrowserWindow
  private readonly onOp: (op: AiChatOp) => boolean | Promise<boolean>
  private readonly onInput: (event: Event, input: Input) => void
  private readonly onGone?: (stopRecovering: boolean) => void
  private readonly onSync?: () => void

  constructor(
    win: BrowserWindow,
    onOp: (op: AiChatOp) => boolean | Promise<boolean>,
    onInput: (event: Event, input: Input) => void,
    onGone?: (stopRecovering: boolean) => void,
    onSync?: () => void
  ) {
    this.win = win
    this.onOp = onOp
    this.onInput = onInput
    this.onGone = onGone
    this.onSync = onSync
    AiChatView.registerIpc()
  }

  get webContents(): WebContents | undefined {
    return this.view && !this.view.webContents.isDestroyed() ? this.view.webContents : undefined
  }

  get isAttached(): boolean {
    return this.attached
  }

  private resetView(target: WebContentsView): void {
    if (this.view !== target) return
    if (this.attached && !this.win.isDestroyed()) this.win.contentView.removeChildView(target)
    this.view = undefined
    this.attached = false
    this.ready = false
    this.lastPayload = undefined
  }

  private ensureView(): WebContentsView {
    if (this.view && !this.view.webContents.isDestroyed()) return this.view
    const view = uiView('ai-chat')
    view.setBackgroundColor('#00000000')
    const wc = view.webContents
    const id = wc.id
    views.set(id, this)
    wc.on('before-input-event', this.onInput)
    wc.on('render-process-gone', () => {
      const wasAttached = this.attached
      views.delete(id)
      this.resetView(view)
      if (!wc.isDestroyed()) wc.close()
      if (!wasAttached || this.win.isDestroyed()) return
      const now = Date.now()
      this.recentCrashes = this.recentCrashes.filter((stamp) => now - stamp < CRASH_WINDOW_MS)
      this.recentCrashes.push(now)
      this.onGone?.(this.recentCrashes.length > MAX_AUTO_RECOVERIES)
    })
    wc.once('destroyed', () => {
      views.delete(id)
      this.resetView(view)
    })
    this.win.once('closed', () => {
      if (!wc.isDestroyed()) wc.close()
    })
    this.view = view
    return view
  }

  show(rect: Rectangle, state: AiChatViewState | undefined, focus = false): void {
    if (this.win.isDestroyed()) return
    const view = this.ensureView()
    if (state) this.state = state
    if (!this.attached || !sameRect(view.getBounds(), rect)) view.setBounds(rect)
    if (!this.attached) {
      this.attached = true
      this.win.contentView.addChildView(view)
    }
    if (state) this.send()
    if (focus) view.webContents.focus()
  }

  push(state: AiChatViewState | undefined, force = false): void {
    if (!state) return
    this.state = state
    this.send(force)
  }

  sendDelta(delta: AiChatDelta): void {
    const wc = this.view?.webContents
    if (!this.ready || !wc || wc.isDestroyed()) return
    this.lastPayload = undefined
    wc.send(IPC.aiChat, delta satisfies AiChatUpdate)
  }

  hide(): void {
    if (!this.attached || !this.view) return
    this.attached = false
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(this.view)
  }

  private send(force = false): void {
    const wc = this.view?.webContents
    if (!this.ready || !this.state || !wc || wc.isDestroyed()) return
    const serialized = JSON.stringify(this.state)
    if (!force && serialized === this.lastPayload) return
    this.lastPayload = serialized
    wc.send(IPC.aiChat, { kind: 'state', state: this.state } satisfies AiChatUpdate)
  }

  private handle(op: AiChatOp): boolean | Promise<boolean> {
    if (!op || typeof op !== 'object' || typeof op.kind !== 'string') return false
    if (op.kind === 'sync') {
      this.ready = true
      if (this.onSync) this.onSync()
      else this.send(true)
      return true
    }
    return this.onOp(op)
  }

  private static ipcReady = false

  private static registerIpc(): void {
    if (AiChatView.ipcReady) return
    AiChatView.ipcReady = true
    handleUi(IPC.aiChatOp, (event, op: AiChatOp) => views.get(event.sender.id)?.handle(op) ?? false)
  }
}
