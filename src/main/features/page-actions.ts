import { clipboard, type WebContents } from 'electron'
import type { Action } from '../../shared/actions'
import { withoutTracking } from '../../shared/url'
import { findPdfViewer, zoomPdf } from '../core/page-scripts'
import type { LiveTab } from '../core/tab'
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

function leavesPage(wc: WebContents, { type }: PageAction): boolean {
  return type === 'reload' || (type === 'back' && wc.navigationHistory.canGoBack()) || (type === 'forward' && wc.navigationHistory.canGoForward())
}

export async function runPageAction(tab: LiveTab, a: PageAction): Promise<string | undefined> {
  const { wc } = tab
  if (tab.hung && leavesPage(wc, a)) await tab.endHungPage()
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
