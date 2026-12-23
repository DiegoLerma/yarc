import type { Result } from 'electron'
import { IPC } from '../../shared/ipc'
import type { LiveTab } from '../core/tab'
import type { MainWindow } from '../core/window'
import { runPageAction, type PageAction } from './page-actions'

/** What a window's find bar looks for, always in the page under the bar, so its count is never another page's. */
export class PageSearch {
  private readonly window: MainWindow
  private tab: LiveTab | undefined
  private query = ''
  private pageStillLoading = false

  constructor(window: MainWindow) {
    this.window = window
  }

  find(tab: LiveTab, action: Extract<PageAction, { type: 'find' }>): void {
    if (tab !== this.tab) this.stop('clearSelection')
    void runPageAction(tab, action)
    this.tab = action.query ? tab : undefined
    this.query = action.query
    this.pageStillLoading = false
  }

  moveTo(tab: LiveTab): void {
    if (this.tab && this.tab !== tab) this.startOver(tab)
  }

  tabChanged(tab: LiveTab, navigated = false): void {
    if (this.tab === tab && (navigated || (this.pageStillLoading && !tab.wc.isLoading()))) this.startOver(tab)
  }

  found(tab: LiveTab, { matches, activeMatchOrdinal }: Result): void {
    const mayStillComeUp = !matches && this.pageStillLoading
    if (this.tab === tab && !mayStillComeUp) this.window.sendToOverlay(IPC.find, { matches, active: activeMatchOrdinal })
  }

  stop(leaving: 'keepSelection' | 'clearSelection' = 'keepSelection'): void {
    if (this.tab && !this.tab.destroyed) this.tab.wc.stopFindInPage(leaving)
    this.tab = undefined
  }

  private startOver(tab: LiveTab): void {
    this.stop('clearSelection')
    this.window.sendToOverlay(IPC.find, {})
    this.find(tab, { type: 'find', query: this.query })
    this.pageStillLoading = tab.wc.isLoading()
  }
}
