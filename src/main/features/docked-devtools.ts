import type { Event, Input, WebContentsView } from 'electron'
import { devtoolsViewFor } from '../core/page-devtools'
import type { LiveTab } from '../core/tab'

interface Docked {
  view: WebContentsView
  forgetOnTabDestroyed: () => void
}

export class DockedDevtools {
  private docked = new Map<LiveTab, Docked>()

  constructor(
    private onChange: (tab: LiveTab) => void,
    private onInput: (tab: LiveTab, event: Event, input: Input) => void
  ) {}

  viewOf(tab: LiveTab | undefined): WebContentsView | undefined {
    return tab ? this.docked.get(tab)?.view : undefined
  }

  toggle(tab: LiveTab): void {
    if (this.docked.has(tab)) return this.close(tab)
    if (tab.wc.isDevToolsOpened()) return tab.wc.closeDevTools()
    void this.open(tab)
  }

  open(tab: LiveTab): Promise<void> {
    const opened = this.dock(tab)
    this.onChange(tab)
    return opened
  }

  private dock(tab: LiveTab): Promise<void> {
    const view = devtoolsViewFor(tab.wc)
    view.setBorderRadius(8)
    view.webContents.on('before-input-event', (event, input) => this.onInput(tab, event, input))
    const forgetOnTabDestroyed = () => this.forget(tab, view)
    this.docked.set(tab, { view, forgetOnTabDestroyed })
    const opened = new Promise<void>((resolve) => {
      tab.wc.once('devtools-opened', () => resolve())
      tab.wc.once('devtools-closed', () => resolve())
      tab.wc.once('destroyed', () => resolve())
    })
    tab.wc.once('devtools-closed', () => this.forget(tab, view))
    tab.wc.once('destroyed', forgetOnTabDestroyed)
    tab.wc.openDevTools({ mode: 'detach' })
    return opened
  }

  close(tab: LiveTab): void {
    const docked = this.docked.get(tab)
    if (!docked) return
    if (!tab.destroyed) tab.wc.closeDevTools()
    this.forget(tab, docked.view)
  }

  popOut(tab: LiveTab): void {
    const openDetached = (): void => {
      setImmediate(() => !tab.destroyed && tab.wc.openDevTools({ mode: 'detach' }))
    }
    if (!this.docked.has(tab)) return openDetached()
    tab.wc.once('devtools-closed', openDetached)
    this.close(tab)
  }

  // Chromium hit-tests the page as it is laid out now, so inspect before docking narrows it.
  async inspect(tab: LiveTab, x: number, y: number): Promise<void> {
    if (this.docked.has(tab) || tab.wc.isDevToolsOpened()) return tab.wc.inspectElement(x, y)
    await this.dock(tab)
    if (tab.destroyed) return
    tab.wc.inspectElement(x, y)
    this.onChange(tab)
  }

  private forget(tab: LiveTab, view: WebContentsView): void {
    const docked = this.docked.get(tab)
    if (docked?.view !== view) return
    this.docked.delete(tab)
    if (!tab.destroyed) tab.wc.off('destroyed', docked.forgetOnTabDestroyed)
    if (!view.webContents.isDestroyed()) view.webContents.close()
    this.onChange(tab)
  }
}
