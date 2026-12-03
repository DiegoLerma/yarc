// The assistant's side panel, right of the page in a main window (features/assistant.ts). The browser places it with the page views.
import type { BrowserWindow, WebContents, WebContentsView } from 'electron'
import type { AssistantOp, AssistantState } from '../../shared/assistant'
import { IPC } from '../../shared/ipc'
import { handleUi } from './ui-origin'
import { uiView } from './ui-view'

const views = new Map<number, AssistantView>()
/** As in the bar: a click meant for something else can't land on Allow. */
const ALLOW_DELAY_MS = 500

export class AssistantView {
  private created: WebContentsView | undefined
  private ready = false
  private state: AssistantState | undefined
  private approvalShownAt = 0
  private readonly win: BrowserWindow
  private readonly onOp: (op: AssistantOp) => void
  private readonly wire: (wc: WebContents) => void

  constructor(win: BrowserWindow, onOp: (op: AssistantOp) => void, wire: (wc: WebContents) => void) {
    this.win = win
    this.onOp = onOp
    this.wire = wire
    AssistantView.registerIpc()
  }

  get view(): WebContentsView {
    if (this.created) return this.created
    const view = uiView('assistant')
    const wc = view.webContents
    const id = wc.id
    views.set(id, this)
    wc.once('destroyed', () => views.delete(id))
    this.win.once('closed', () => {
      if (!wc.isDestroyed()) wc.close()
    })
    this.wire(wc)
    this.created = view
    return view
  }

  focus(): void {
    this.view.webContents.focus()
  }

  /** Says whether it brings a new question. */
  show(state: AssistantState): boolean {
    const asking = !!state.approval && state.approval.id !== this.state?.approval?.id
    if (asking) this.approvalShownAt = Date.now()
    this.state = state
    const wc = this.created?.webContents
    if (this.ready && wc && !wc.isDestroyed()) wc.send(IPC.assistant, state)
    return asking
  }

  private op(op: AssistantOp): void {
    if (op.kind === 'answer' && op.answer !== 'deny' && Date.now() - this.approvalShownAt < ALLOW_DELAY_MS) return
    if (op.kind !== 'sync') return this.onOp(op)
    this.ready = true
    if (this.state) this.show(this.state)
  }

  private static ipcReady = false

  private static registerIpc(): void {
    if (AssistantView.ipcReady) return
    AssistantView.ipcReady = true
    handleUi(IPC.assistantOp, (event, op: AssistantOp) => views.get(event.sender.id)?.op(op))
  }
}
