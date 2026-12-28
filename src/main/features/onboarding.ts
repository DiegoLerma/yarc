import { markGetStartedUsed } from '../../shared/get-started'
import { walkPinned } from '../../shared/tree'
import type { Browser } from '../browser'
import type { ImportOutcome } from '../importers'

const SIDEBAR_ARRIVES_MS = 1000

/** Ids, not totals: an import on a new install replaces its untouched first space. */
function sidebarIds(browser: Browser): Record<'spaces' | 'pinnedTabs' | 'bends', Set<string>> {
  const pinnedTabs = browser.state.spaces.flatMap((space) => [...walkPinned(space.pinned)].filter((node) => node.kind === 'tab').map((node) => node.id))
  return { spaces: new Set(browser.state.spaces.map((space) => space.id)), pinnedTabs: new Set(pinnedTabs), bends: new Set(browser.bends.all().map((bend) => bend.id)) }
}

const newSince = (before: Set<string>, after: Set<string>) => [...after].filter((id) => !before.has(id)).length

/** The welcome's import: no toast, since All aboard says what came over. */
export async function importForWelcome(browser: Browser, ids: string[]): Promise<void> {
  const window = browser.cur
  const chosen = browser.imports.chosen(ids)
  const before = sidebarIds(browser)
  const { importChoices } = await import('../importers')
  const outcomes = await importChoices(browser, chosen)
  browser.historySync?.profilesChanged()
  const after = sidebarIds(browser)
  const counts = { spaces: newSince(before.spaces, after.spaces), pinnedTabs: newSince(before.pinnedTabs, after.pinnedTabs), bends: newSince(before.bends, after.bends) }
  const browsersWhere = (matches: (outcome: ImportOutcome) => boolean | undefined) => [...new Set(outcomes.filter(matches).map((outcome) => outcome.browser))]
  const browsers = browsersWhere((outcome) => !outcome.failed)
  const arc = browsers.includes('Arc')
  browser.lastImport = {
    ...counts,
    history: outcomes.some((outcome) => outcome.visits),
    browsers,
    arc,
    failedBrowsers: browsersWhere((outcome) => outcome.failed),
    browsersWithUnreadHistory: browsersWhere((outcome) => outcome.historyUnread)
  }
  if (browsers.length) markGetStartedUsed(browser.state, 'importArc')
  browser.changed()
  browser.inWin(window, () => {
    if (browser.window.overlayMode.kind === 'onboarding') browser.setOverlay({ kind: 'onboarding', screen: 'aboard' }, false)
  })
}

export function finishOnboarding(browser: Browser, tour: boolean): void {
  const { overlayMode } = browser.window
  const reachedTheEnd = overlayMode.kind === 'onboarding' && overlayMode.screen === 'aboard'
  if (reachedTheEnd && !browser.lastImport?.failedBrowsers.length) markGetStartedUsed(browser.state, 'importArc')
  if (reachedTheEnd || tour) markGetStartedUsed(browser.state, 'tour')
  browser.changed()
  browser.lastImport = undefined
  browser.sidebarArrivesUntil = Date.now() + SIDEBAR_ARRIVES_MS
  if (!tour) return browser.setOverlay({ kind: 'none' })
  browser.practice.start()
}
