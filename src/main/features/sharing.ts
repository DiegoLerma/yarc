import type { View, WebContents } from 'electron'
import { setTimeout as sleep } from 'node:timers/promises'
import { findItem, spaceItems, tabTitle } from '../../shared/tree'
import type { ID, ShareSource, TabItem } from '../../shared/types'
import type { Browser } from '../browser'
import { pageAnswers } from '../core/page-scripts'
import { SharePicker, type ShareHost } from '../core/share-picker'
import type { LiveTab } from '../core/tab'
import { captureSource, stopCaptures } from '../core/tab-captures'

const LOOK_EVERY_MS = 250
const DRAWN_WITHIN_MS = 10_000
const DRAWN_CHECK_MS = 20
const STARTS_WITHIN_MS = 3000
const STARTS_LATE_WITHIN_MS = 30_000
const STOPS_WITHIN_MS = 3000
const STOP_CHECK_MS = 50

interface Share {
  tab: LiveTab
  asker: WebContents
  site: string
  looks?: NodeJS.Timeout
  source?: string
  started: boolean
  /** A site that is busy when you pick may start much later: from then on its share waits without a mark. */
  startsBy: number
  marked: boolean
  inWindow: boolean
}

export class Sharing implements ShareHost {
  readonly picker = new SharePicker(this)
  private readonly browser: Browser
  private shares: Share[] = []

  constructor(browser: Browser) {
    this.browser = browser
  }

  showPicker: ShareHost['showPicker'] = (mode, asker) => this.browser.showSharePicker(mode, asker)

  startsCapturing = (asker: WebContents): void => this.browser.profiles.markCapturing(asker)

  tabsFor(profileId: ID, asker: WebContents | undefined): ShareSource[] {
    const { state } = this.browser
    const items = new Map<ID, TabItem>()
    for (const space of state.spaces) if (space.profileId === profileId) for (const item of spaceItems(state, space)) items.set(item.id, item)
    const askerId = asker && this.browser.itemIdFor(asker)
    return [...items.values()]
      .filter((item) => item.id !== askerId)
      .sort((first, second) => second.lastActive - first.lastActive)
      .map((item) => ({ kind: 'tab', id: item.id, name: tabTitle(item), url: item.url, favicon: item.favicon }))
  }

  async shareTab(id: ID, asker: WebContents, site: string): Promise<WebContents | undefined> {
    const item = findItem(this.browser.state, id)?.item
    if (!item) return undefined
    const tab = this.browser.liveInBackground(item)
    tab.seen()
    const share: Share = { tab, asker, site, started: false, startsBy: Infinity, marked: true, inWindow: true }
    // Chromium tells nobody when a page starts or stops capturing another.
    share.looks = setInterval(() => this.look(share), LOOK_EVERY_MS)
    this.shares.push(share)
    this.browser.relayoutAll()
    if (!tab.wc.getURL()) await firstPage(tab.wc)
    const isReady = !tab.destroyed && (await isReadyToShow(tab.wc))
    if (isReady) this.look(share)
    else this.end([share])
    const isOver = !this.shares.includes(share)
    if (isOver) return undefined
    share.source = captureSource(tab.wc)
    share.startsBy = Date.now() + STARTS_WITHIN_MS
    return tab.wc
  }

  sitesSeeing(id: ID): string | undefined {
    const sites = this.shares.filter(({ tab, marked }) => marked && tab.itemId === id).map(({ site }) => site)
    return [...new Set(sites)].join(' and ') || undefined
  }

  /** The tab that is shared and the one that shows it to others: without either the share ends. */
  needs(id: ID): boolean {
    return this.shares.some(({ tab, asker }) => tab.itemId === id || this.browser.itemIdFor(asker) === id)
  }

  views(): View[] {
    return [...new Set(this.shares.filter(({ tab, inWindow }) => inWindow && !tab.destroyed).map(({ tab }) => tab.view))]
  }

  async stop(id: ID): Promise<void> {
    const shares = this.shares.filter(({ tab }) => tab.itemId === id)
    for (const share of shares) this.look(share)
    for (const { asker, source } of shares) if (source) void stopCaptures(asker, source)
    const stillSeen = () => shares.some(siteSees)
    const givesUpAt = Date.now() + STOPS_WITHIN_MS
    while (stillSeen() && Date.now() < givesUpAt) await sleep(STOP_CHECK_MS)
    // A page that hangs lets go of nothing and may still start: with a new page in the tab there is nothing to show it.
    if (stillSeen() || shares.some(({ source, started }) => source && !started)) this.browser.sleepLive(id)
    this.end(shares)
  }

  private look(share: Share): void {
    const { tab, asker, started, startsBy } = share
    const seen = siteSees(share)
    if (tab.destroyed || asker.isDestroyed() || (started && !seen)) return this.end([share])
    share.started ||= seen
    const marked = seen || Date.now() < startsBy
    // Back in the window only after the site started, a page may stay without a picture too (docs/electron-notes.md, section 15).
    const inWindow = seen || Date.now() < startsBy + STARTS_LATE_WITHIN_MS
    if (share.started !== started || marked !== share.marked) tab.wc.setBackgroundThrottling(true)
    if (marked === share.marked && inWindow === share.inWindow) return
    Object.assign(share, { marked, inWindow })
    this.browser.relayoutAll()
  }

  private end(over: Share[]): void {
    for (const { looks, tab } of over) {
      clearInterval(looks)
      if (!tab.destroyed) tab.wc.setBackgroundThrottling(true)
    }
    this.shares = this.shares.filter((share) => !over.includes(share))
    this.browser.relayoutAll()
  }
}

const siteSees = ({ tab, source }: Share): boolean => !!source && !tab.destroyed && tab.wc.isBeingCaptured()

function firstPage(wc: WebContents): Promise<void> {
  return new Promise((resolve) => {
    wc.once('did-navigate', () => resolve())
    wc.once('did-fail-load', () => resolve())
    wc.once('destroyed', () => resolve())
  })
}

// Until Electron 46, a site that captures a page before a window first drew it may never get a picture of it (docs/electron-notes.md, section 15).
async function isReadyToShow(wc: WebContents): Promise<boolean> {
  // Chromium draws nothing of a covered window, except for a page that isn't throttled or that a site captures.
  wc.setBackgroundThrottling(false)
  let ready = false
  // Chromium also gives the last picture of a page that hangs. A busy page may answer an earlier look late.
  const look = () =>
    wc
      .capturePage(undefined, { stayHidden: true })
      .then(() => pageAnswers(wc))
      .then(() => void (ready = true))
      .catch(() => sleep(DRAWN_CHECK_MS))
  const givesUpAt = Date.now() + DRAWN_WITHIN_MS
  while (!ready && !wc.isDestroyed() && !wc.isCrashed() && Date.now() < givesUpAt) await Promise.race([look(), sleep(LOOK_EVERY_MS)])
  return ready && !wc.isDestroyed() && !wc.isCrashed()
}
