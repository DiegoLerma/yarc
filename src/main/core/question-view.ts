// Its own view over the whole window, above the page, the panels and the toasts: a question waits for its answer, and nothing under it takes a click.
import { webContents, type BrowserWindow, type WebContents, type WebContentsView } from 'electron'
import { IPC, type AskedQuestion, type QuestionOp } from '../../shared/ipc'
import { handleUi } from './ui-origin'
import { uiView } from './ui-view'

const READY_WITHIN_MS = 4000
const views = new Map<number, QuestionView>()

export interface QuestionHost {
  /** A question started or stopped waiting: what else wants the window's keys (a permission prompt) holds back, or may come. */
  waitingChanged(): void
  /** The card couldn't be shown, so the question was answered no. */
  failed(): void
}

export class QuestionView {
  private view: WebContentsView | undefined
  private ready = false
  private shown = false
  private asking: { question: AskedQuestion; answer: (yes: boolean) => void; focusedBefore: WebContents | null; giveUp: NodeJS.Timeout } | undefined
  private lastId = 0
  private readonly win: BrowserWindow
  private readonly host: QuestionHost

  constructor(win: BrowserWindow, host: QuestionHost) {
    this.win = win
    this.host = host
    QuestionView.registerIpc()
    win.on('resize', () => this.fit())
    win.once('closed', () => this.discard())
  }

  get waiting(): boolean {
    return !!this.asking
  }

  /** One at a time: asked while another waits, it is answered no. */
  ask(question: Omit<AskedQuestion, 'id'>): Promise<boolean> {
    if (this.win.isDestroyed() || this.asking) return Promise.resolve(false)
    this.view ??= this.createView()
    return new Promise((resolve) => {
      // The card only takes the window once its page can show it; a page that never gets there must not leave the window covered.
      const giveUp = setTimeout(() => this.fail('its page was not ready in time'), READY_WITHIN_MS)
      this.asking = { question: { ...question, id: ++this.lastId }, answer: resolve, focusedBefore: webContents.getFocusedWebContents(), giveUp }
      this.host.waitingChanged()
      if (this.ready) this.present()
    })
  }

  setTheme(theme: AskedQuestion['theme']): void {
    if (!this.asking) return
    this.asking.question.theme = theme
    if (this.shown && this.view && !this.view.webContents.isDestroyed()) this.view.webContents.send(IPC.question, this.asking.question)
  }

  raise(): void {
    if (this.shown && this.view) this.win.contentView.addChildView(this.view)
  }

  private createView(): WebContentsView {
    const view = uiView('question')
    view.setBackgroundColor('#00000000')
    const wc = view.webContents
    const id = wc.id
    views.set(id, this)
    wc.once('destroyed', () => views.delete(id))
    // Not for a view already thrown away: closing it ends its process too.
    const ours = () => this.view?.webContents === wc
    wc.on('render-process-gone', (_event, details) => ours() && this.fail(`its page stopped (${details.reason})`))
    wc.on('did-fail-load', (_event, code, description, _url, isMainFrame) => ours() && isMainFrame && this.fail(`its page didn't load (${description || code})`))
    return view
  }

  private present(): void {
    const view = this.view
    if (!view || !this.asking || this.win.isDestroyed()) return
    clearTimeout(this.asking.giveUp)
    this.fit()
    this.shown = true
    this.win.contentView.addChildView(view)
    view.webContents.send(IPC.question, this.asking.question)
    view.webContents.focus()
  }

  private fit(): void {
    if (!this.view || this.win.isDestroyed()) return
    const [width, height] = this.win.getContentSize()
    this.view.setBounds({ x: 0, y: 0, width, height })
  }

  private answered(yes: boolean): void {
    const asking = this.asking
    if (!asking) return
    this.asking = undefined
    clearTimeout(asking.giveUp)
    const view = this.view
    if (view && this.shown && !this.win.isDestroyed()) {
      if (!view.webContents.isDestroyed()) view.webContents.send(IPC.question, null)
      this.win.contentView.removeChildView(view)
      // Back to where the keys went before: the panel that asked, or the page.
      const back = asking.focusedBefore
      if (back && !back.isDestroyed()) back.focus()
      else this.win.webContents.focus()
    }
    this.shown = false
    asking.answer(yes)
    this.host.waitingChanged()
  }

  /** The answer is no, and the view is thrown away: the next question gets a new one. */
  private fail(why: string): void {
    const wasAsking = this.waiting
    console.error('[question] the card could not be shown:', why)
    this.discard()
    if (wasAsking) this.host.failed()
  }

  private discard(): void {
    this.answered(false)
    const view = this.view
    this.view = undefined
    this.ready = false
    if (!view) return
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view)
    if (!view.webContents.isDestroyed()) view.webContents.close()
  }

  private op(op: QuestionOp, sender: WebContents): void {
    if (op.kind === 'ready') {
      // A view thrown away can still be heard from until Electron says it is destroyed: its ready isn't the new view's.
      if (sender !== this.view?.webContents) return
      this.ready = true
      return this.present()
    }
    if (op.kind === 'answer' && op.id === this.asking?.question.id) this.answered(op.yes === true)
  }

  private static ipcReady = false

  private static registerIpc(): void {
    if (QuestionView.ipcReady) return
    QuestionView.ipcReady = true
    handleUi(IPC.questionOp, (event, op: QuestionOp) => views.get(event.sender.id)?.op(op, event.sender))
  }
}
