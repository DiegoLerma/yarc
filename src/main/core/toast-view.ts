// Its own view, above the tabs, Peek and the overlay, so a toast shows whatever is open and never closes it.
import type { BrowserWindow, Event, Input, Rectangle, WebContentsView } from 'electron'
import { IPC, type ToastMessage, type ToastOp, type ToastPress } from '../../shared/ipc'
import { handleUi } from './ui-origin'
import { uiView } from './ui-view'

const views = new Map<number, ToastView>()

export class ToastView {
  private view: WebContentsView | undefined
  private ready = false
  private waiting: ToastMessage[] = []
  private size = { width: 0, height: 0 }
  private area: Rectangle | undefined
  private sentWidth = 0
  private attached = false

  constructor(
    private win: BrowserWindow,
    private onShortcut: (e: Event, input: Input) => void,
    private onPress: (press: ToastPress) => void,
    private onGone: () => void
  ) {
    ToastView.registerIpc()
  }

  private createView(): WebContentsView {
    const view = uiView('toast')
    view.setBackgroundColor('#00000000')
    const wc = view.webContents
    const id = wc.id
    views.set(id, this)
    wc.once('destroyed', () => views.delete(id))
    wc.on('before-input-event', this.onShortcut)
    this.win.once('closed', () => {
      if (!wc.isDestroyed()) wc.close()
    })
    return view
  }

  show(toast: ToastMessage, pageArea: Rectangle): void {
    if (this.win.isDestroyed()) return
    this.view ??= this.createView()
    this.setArea(pageArea)
    if (!this.ready) return void this.waiting.push(toast)
    this.view.webContents.send(IPC.toast, toast)
  }

  setTheme(theme: ToastMessage['theme']): void {
    for (const toast of this.waiting) toast.theme = theme
    if (this.ready && this.view && !this.view.webContents.isDestroyed()) this.view.webContents.send(IPC.toast, { theme })
  }

  place(pageArea: Rectangle): void {
    this.setArea(pageArea)
    this.fit()
  }

  private setArea(pageArea: Rectangle): void {
    this.area = pageArea
    this.sendWidth()
  }

  private sendWidth(): void {
    if (!this.ready || !this.view || !this.area || this.area.width === this.sentWidth) return
    this.sentWidth = this.area.width
    this.view.webContents.send(IPC.toastRoom, this.sentWidth)
  }

  raise(): void {
    if (this.attached && this.view) this.win.contentView.addChildView(this.view)
  }

  private fit(): void {
    const view = this.view
    if (!view || this.win.isDestroyed()) return
    const area = this.area
    if (!area || !this.size.width || !this.size.height) {
      if (!this.attached) return
      this.attached = false
      this.win.contentView.removeChildView(view)
      return this.onGone()
    }
    const width = Math.min(Math.ceil(this.size.width), area.width)
    const height = Math.min(Math.ceil(this.size.height), area.height)
    view.setBounds({ x: Math.round(area.x + (area.width - width) / 2), y: area.y + area.height - height, width, height })
    if (this.attached) return
    this.attached = true
    this.win.contentView.addChildView(view)
  }

  private op(op: ToastOp): void {
    switch (op.kind) {
      case 'sync':
        this.ready = true
        this.sendWidth()
        for (const toast of this.waiting.splice(0)) this.view?.webContents.send(IPC.toast, toast)
        return
      case 'press':
        return this.onPress(op.press)
      case 'size':
        this.size = { width: op.width, height: op.height }
        return this.fit()
    }
  }

  private static ipcReady = false

  private static registerIpc(): void {
    if (ToastView.ipcReady) return
    ToastView.ipcReady = true
    handleUi(IPC.toastOp, (e, op: ToastOp) => views.get(e.sender.id)?.op(op))
  }
}
