import { clipboard, type WebContents, type WebFrameMain } from 'electron'
import type { Action } from '../../shared/actions'
import { withoutTracking } from '../../shared/url'
import type { Browser } from '../browser'
import { findPdfViewer, zoomPdf } from '../core/page-scripts'
import type { LiveTab } from '../core/tab'
import type { Question } from './questions'
import type { WayToSave } from './save-page'
import { nextZoom } from './zoom-steps'

export type PageAction = Extract<Action, { type: 'back' | 'forward' | 'reload' | 'stop' | 'copyUrl' | 'devtools' | 'find' }>

export async function zoomPage(wc: WebContents, delta: 1 | -1 | 0): Promise<string | undefined> {
  const viewer = findPdfViewer(wc)
  const pdfPercent = viewer && (await zoomPdf(viewer, delta).catch(() => undefined))
  if (pdfPercent) return `Zoom ${pdfPercent}%`
  if (wc.isDestroyed()) return
  const percent = nextZoom(Math.round(wc.getZoomFactor() * 100), delta)
  wc.setZoomFactor(percent / 100)
  const pdfMayNotHaveZoomed = !!viewer
  return pdfMayNotHaveZoomed ? undefined : `Zoom ${percent}%`
}

const littleWindowWith = (browser: Browser, tab: LiveTab) => browser.openLittles().find((little) => little.liveTab === tab)

/** A Little Window says it itself: the main windows may be minimised or closed. */
function say(browser: Browser, tab: LiveTab, askedIn: Browser['cur'], said: string): void {
  const little = littleWindowWith(browser, tab)
  if (little) little.toast(said)
  else browser.resumeIn(askedIn, () => browser.toast(said))
}

export async function savePage(browser: Browser, tab: LiveTab, as: WayToSave, clickedFrame?: WebFrameMain | null): Promise<void> {
  const askedIn = browser.cur
  const { win: window } = littleWindowWith(browser, tab) ?? browser.window
  const ask = (question: Question) => new Promise<boolean>((resolve) => browser.inWin(askedIn, () => resolve(browser.ask(question))))
  const { save } = await import('./save-page')
  const said = await save({ downloads: browser.downloads, wc: tab.wc, window, sentFormTo: tab.sentFormTo, clickedFrame, backToPage: () => tab.backToPage(), ask }, as)
  if (said) say(browser, tab, askedIn, said)
}

export const readerTitle = (browser: Browser): string => (browser.activeTab()?.reader === 'open' ? 'Close Reader' : 'Read This Page')

export async function toggleReader(browser: Browser, tab: LiveTab): Promise<void> {
  tab.wc.focus()
  if (tab.reader === 'open') return tab.backToPage()
  const askedIn = browser.cur
  const { read } = await import('./reader')
  const said = await read(browser, tab).catch(() => undefined)
  if (said) say(browser, tab, askedIn, said)
}

function leavesPage(wc: WebContents, { type }: PageAction): boolean {
  return type === 'reload' || (type === 'back' && wc.navigationHistory.canGoBack()) || (type === 'forward' && wc.navigationHistory.canGoForward())
}

export async function runPageAction(tab: LiveTab, a: PageAction): Promise<string | undefined> {
  const { wc } = tab
  if (tab.hung && leavesPage(wc, a)) await tab.endProcess()
  switch (a.type) {
    case 'back':
      return void (wc.navigationHistory.canGoBack() && wc.navigationHistory.goBack())
    case 'forward':
      return void (wc.navigationHistory.canGoForward() && wc.navigationHistory.goForward())
    case 'reload':
      return void tab.reload(a.hard)
    case 'stop':
      return void tab.stop()
    case 'copyUrl': {
      const url = withoutTracking(tab.address)
      clipboard.writeText(a.markdown ? `[${wc.getTitle()}](${url})` : url)
      return a.markdown ? 'Copied URL as Markdown' : 'Copied URL'
    }
    case 'devtools':
      return void (wc.isDevToolsOpened() ? wc.closeDevTools() : wc.openDevTools({ mode: 'detach' }))
    case 'find':
      if (!a.query) return void wc.stopFindInPage('clearSelection')
      // Electron's findNext means a new search, not the next match.
      return void wc.findInPage(a.query, { forward: a.step !== -1, findNext: !a.step })
  }
}
