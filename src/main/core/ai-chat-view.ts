// Docked AI chat sidebar view: created lazily per main window and destroyed with it.
import type { BrowserWindow, Event, Input, Rectangle, WebContents, WebContentsView } from 'electron'
import type { AiChatOp, AiChatViewState } from '../../shared/ai-chat'
import { IPC } from '../../shared/ipc'
import { sameRect } from '../../shared/state-sync'
import { handleUi } from './ui-origin'
import { uiView } from './ui-view'

const views = new Map<number, AiChatView>()

export class AiChatView {
  private view: WebContentsView | undefined
  private state: AiChatViewState | undefined
  private lastPayload: string | undefined
  private attached = false
  private ready = false
  private readonly win: BrowserWindow
  private readonly onOp: (op: AiChatOp) => void | Promise<void>
  private readonly onInput: (event: Event, input: Input) => void

  constructor(win: BrowserWindow, onOp: (op: AiChatOp) => void | Promise<void>, onInput: (event: Event, input: Input) => void) {
    this.win = win
    this.onOp = onOp
    this.onInput = onInput
    AiChatView.registerIpc()
  }

  get webContents(): WebContents | undefined {
    return this.view && !this.view.webContents.isDestroyed() ? this.view.webContents : undefined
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
      views.delete(id)
      this.resetView(view)
      if (!wc.isDestroyed()) wc.close()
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
    this.send()
    if (focus) view.webContents.focus()
  }

  push(state: AiChatViewState | undefined): void {
    if (!state) return
    this.state = state
    this.send()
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
    wc.send(IPC.aiChat, this.state)
  }

  private handle(op: AiChatOp): void | Promise<void> {
    if (!op || typeof op !== 'object' || typeof op.kind !== 'string') return
    if (op.kind === 'sync') {
      this.ready = true
      this.send(true)
      return
    }
    return this.onOp(op)
  }

  private static ipcReady = false

  private static registerIpc(): void {
    if (AiChatView.ipcReady) return
    AiChatView.ipcReady = true
    handleUi(IPC.aiChatOp, (event, op: AiChatOp) => views.get(event.sender.id)?.handle(op))
  }
}
