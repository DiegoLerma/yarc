// Its own view over the page, top centre of every main window: what AI apps are doing is always in sight, whatever the sidebar and overlay show.
import type { BrowserWindow, Rectangle, WebContentsView } from 'electron'
import type { AgentBarOp, AgentBarState } from '../../shared/agent'
import { IPC } from '../../shared/ipc'
import { handleUi } from './ui-origin'
import { uiView } from './ui-view'

/** Wide enough to lay the bar out; once measured, the view shrinks to it, so the page around it keeps its clicks. */
const VIEW_WIDTH = 540
/** A page can't get the second click of a double-click it asked for to land on Allow. */
const ALLOW_DELAY_MS = 500

const views = new Map<number, AgentBarView>()

export class AgentBarView {
  private view: WebContentsView | undefined
  private state: AgentBarState | undefined
  private page: Rectangle = { x: 0, y: 0, width: 0, height: 0 }
  private size = { width: VIEW_WIDTH, height: 0 }
  private attached = false
  private ready = false
  private approvalShownAt = 0
  private readonly win: BrowserWindow
  private readonly onOp: (op: AgentBarOp) => void
  private readonly focusPage: () => void

  constructor(win: BrowserWindow, onOp: (op: AgentBarOp) => void, focusPage: () => void) {
    this.win = win
    this.onOp = onOp
    this.focusPage = focusPage
    AgentBarView.registerIpc()
  }

  private createView(): WebContentsView {
    const view = uiView('agent-bar')
    view.setBackgroundColor('#00000000')
    const wc = view.webContents
    const id = wc.id
    views.set(id, this)
    wc.once('destroyed', () => views.delete(id))
    this.win.once('closed', () => {
      if (!wc.isDestroyed()) wc.close()
    })
    return view
  }

  /** `page`: the window's page area. A question covers it, dimmed, so it can't go unseen; otherwise the bar sits at its top centre. */
  show(state: AgentBarState | undefined, page: Rectangle): void {
    if (this.win.isDestroyed()) return
    if (this.state?.approval && !state?.approval && this.view?.webContents.isFocused()) this.focusPage()
    if (!state) return this.hide()
    this.view ??= this.createView()
    if (state.approval && state.approval.id !== this.state?.approval?.id) this.approvalShownAt = Date.now()
    const asking = !!state.approval && !this.state?.approval
    this.state = state
    this.page = page
    this.send()
    this.place()
    if (asking) this.view.webContents.focus()
  }

  raise(): void {
    if (this.attached && this.view) this.win.contentView.addChildView(this.view)
  }

  private hide(): void {
    if (!this.state) return
    this.state = undefined
    this.send()
    if (!this.attached || !this.view) return
    this.attached = false
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(this.view)
  }

  private send(): void {
    const wc = this.view?.webContents
    if (this.ready && wc && !wc.isDestroyed()) wc.send(IPC.agentBar, this.state ?? null)
  }

  private place(): void {
    if (!this.view || !this.state || this.win.isDestroyed()) return
    if (this.state.approval) this.view.setBounds(this.page)
    else if (this.size.height) {
      const { width, height } = this.size
      this.view.setBounds({ x: Math.round(this.page.x + this.page.width / 2 - width / 2), y: Math.round(this.page.y), width: Math.ceil(width), height: Math.ceil(height) })
    } else return
    if (!this.attached) {
      this.attached = true
      this.win.contentView.addChildView(this.view)
    }
  }

  private op(op: AgentBarOp): void {
    if (op.kind === 'sync') {
      this.ready = true
      return this.send()
    }
    if (op.kind === 'size') {
      this.size = { width: Math.min(VIEW_WIDTH, Math.max(1, op.width)), height: op.height }
      return this.place()
    }
    if (op.kind === 'answer' && op.answer !== 'deny' && Date.now() - this.approvalShownAt < ALLOW_DELAY_MS) return
    this.onOp(op)
  }

  private static ipcReady = false

  private static registerIpc(): void {
    if (AgentBarView.ipcReady) return
    AgentBarView.ipcReady = true
    handleUi(IPC.agentBarOp, (event, op: AgentBarOp) => views.get(event.sender.id)?.op(op))
  }
}
