import type { ToastPress } from '../../shared/ipc'
import type { ID, TabItem } from '../../shared/types'
import type { Browser } from '../browser'
import type { LiveTab } from '../core/tab'

export const KEPT_FOR_MS = 5 * 60_000
export const MOST_KEPT = 3
const HANGS_AFTER_MS = 5_000
const NO_SIDEBAR_TAB = 'closed'

interface ClosedPage {
  tab: LiveTab
  window: Browser['cur']
  wasMuted: boolean
  timer: NodeJS.Timeout
}

type ClosedPagesBrowser = Pick<Browser, 'live' | 'devtools' | 'forgetSleep' | 'profiles' | 'resumeIn' | 'toast'>

export class ClosedPages {
  private readonly pages = new Map<ID, ClosedPage>()
  private readonly browser: ClosedPagesBrowser

  constructor(browser: ClosedPagesBrowser) {
    this.browser = browser
  }

  async keep(id: ID, tab: LiveTab, window: Browser['cur']): Promise<void> {
    if (tab.destroyed) return
    tab.itemId = NO_SIDEBAR_TAB
    this.pages.set(id, { tab, window, wasMuted: tab.wc.isAudioMuted(), timer: setTimeout(() => this.end(id), KEPT_FOR_MS) })
    tab.wc.setAudioMuted(true)
    this.browser.devtools.close(tab)
    if (this.pages.size > MOST_KEPT) this.end([...this.pages.keys()][0])
    const typed = await Promise.race([tab.putAway(), new Promise<undefined>((resolve) => setTimeout(resolve, HANGS_AFTER_MS, undefined))])
    const stillClosed = () => this.pages.get(id)?.tab === tab
    const mayBeKept = typed?.text && !typed.password && stillClosed()
    // Frozen, so a closed page can't take up the camera, notify or open anything.
    const kept = mayBeKept && (await tab.setFrozen(true).then(() => true, () => false))
    if (!stillClosed()) return
    if (!kept) return this.end(id)
    // Frozen first: many pages start a failed upload again at once.
    tab.stopWithFrames()
  }

  offerUndo(id: ID, step?: number): void {
    const page = this.pages.get(id)
    if (!page) return
    const leftTheSidebar = step !== undefined
    const press: ToastPress = leftTheSidebar ? { kind: 'undo', step } : { kind: 'activate', id }
    this.browser.resumeIn(page.window, () => this.browser.toast('Closed a page you were writing in', { press }))
  }

  takeBack(item: TabItem, profileId: ID | undefined): LiveTab | undefined {
    const { tab, wasMuted } = this.forget(item.id) ?? {}
    if (!tab || tab.destroyed) return undefined
    if (tab.profileId !== profileId) return void tab.destroy()
    tab.wc.setAudioMuted(!!wasMuted)
    void tab.setFrozen(false).catch(() => {})
    tab.itemId = item.id
    item.url = tab.address
    this.browser.forgetSleep(item.id)
    this.browser.live.set(item.id, tab)
    this.browser.profiles.tabHistories?.tabChanged(tab)
    return tab
  }

  some(isMeant: (tab: LiveTab) => boolean): boolean {
    return [...this.pages.values()].some(({ tab }) => isMeant(tab))
  }

  end(id: ID): void {
    this.forget(id)?.tab.destroy()
  }

  private forget(id: ID): ClosedPage | undefined {
    const page = this.pages.get(id)
    clearTimeout(page?.timer)
    this.pages.delete(id)
    return page
  }

  endThose(isMeant: (tab: LiveTab) => boolean): void {
    for (const [id, { tab }] of [...this.pages]) if (isMeant(tab)) this.end(id)
  }

  endAll(): void {
    this.endThose(() => true)
  }
}
