// What the lock in the address field opens: everything about the site you are on, and forgetting it.
import { permissionOrigin } from '../../shared/permissions'
import type { ID, Rect } from '../../shared/types'
import type { Browser } from '../browser'
import { findPdfViewer } from '../core/page-scripts'
import { shownSite } from '../core/shown-site'
import type { LiveTab } from '../core/tab'
import { forgettingSite } from './questions'

export async function openSitePanel(browser: Browser, anchor: Rect | undefined): Promise<void> {
  if (browser.cur.peek) browser.expandPeek()
  const window = browser.cur
  const tab = browser.activeTab()
  if (!tab || !shownSite(tab.address)) return
  const origin = permissionOrigin(tab.address)
  const corner = browser.sidebarOrigin(browser.window.win) ?? { x: 0, y: 0 }
  const cookies = await browser.profiles.countCookies(tab.profileId, origin)
  browser.resumeIn(window, () => {
    if (browser.activeTab() !== tab) return
    browser.setOverlay({ kind: 'site', itemId: tab.itemId, profileId: tab.profileId, origin, cookies, pdf: !!findPdfViewer(tab.wc), anchor: anchor && { ...anchor, x: anchor.x + corner.x, y: anchor.y + corner.y } })
  })
}

/** Cookies don't know ports. */
const siteAt = (address: string): string | undefined => shownSite(address)?.owner.replace(/:\d+$/, '')

const isInProfile = (tab: LiveTab, profileId: ID): boolean => !tab.destroyed && tab.profileId === profileId

function openPages(browser: Browser, profileId: ID): LiveTab[] {
  const peeks = browser.wins.flatMap((window) => window.peek?.tab ?? [])
  const littles = browser.openLittles().flatMap((little) => little.liveTab ?? [])
  return [...browser.live.values(), ...peeks, ...littles].filter((tab) => isInProfile(tab, profileId))
}

export async function forgetSite(browser: Browser, profileId: ID, origin: string): Promise<void> {
  const page = permissionOrigin(origin) === origin ? shownSite(origin) : undefined
  const site = page && siteAt(origin)
  if (!site || !browser.store.profile(profileId)) return
  const window = browser.cur
  const isOnSite = (tab: LiveTab) => isInProfile(tab, profileId) && siteAt(tab.address) === site
  const pagesOfSite = () => openPages(browser, profileId).filter(isOnSite)
  const losesText = pagesOfSite().some((tab) => tab.mayHoldText)
  if (!(await browser.ask(forgettingSite(site, page.before + page.owner, losesText, !!browser.closedPages?.some(isOnSite))))) return
  const ended = pagesOfSite()
  // First, because pages save again while they are being closed.
  for (const tab of ended) await tab.endPage()
  browser.closedPages?.endThose(isOnSite)
  browser.tabs.forgetClosedPages(profileId, (address) => siteAt(address) === site)
  await browser.profiles.forgetSite(profileId, origin)
  for (const tab of openPages(browser, profileId)) if (ended.includes(tab) || (tab.hasEndedFrame && !tab.mayHoldText)) browser.media.reloadQuietlyIfOutOfSight(tab)
  browser.resumeIn(window, () => {
    browser.setOverlay({ kind: 'none' })
    browser.toast(`${site} is forgotten`)
  })
}
