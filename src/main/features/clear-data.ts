import { counted, rangeStart, type Clearable, type ClearKind, type ClearRange } from '../../shared/clear-data'
import type { Browser } from '../browser'
import { logError } from '../core/log'

export async function clearable(browser: Browser, range: ClearRange): Promise<Clearable> {
  const { profileId } = browser.space
  const since = rangeStart(range)
  return {
    pages: browser.profiles.history(profileId).pagesSince(since),
    archivedTabs: browser.tabs.archivedSince(profileId, since).length,
    cacheBytes: await browser.profiles.cacheSize(profileId)
  }
}

export async function clearData(browser: Browser, range: ClearRange, kinds: ClearKind[]): Promise<void> {
  if (browser.incognito) return
  const window = browser.cur
  const { profileId } = browser.space
  const since = rangeStart(range)
  let said = 'Cleared browsing data'
  let partialError = false
  try {
    if (kinds.includes('history')) {
      const history = browser.profiles.history(profileId)
      if (kinds.length === 1) said = `Cleared ${counted(history.pagesSince(since), 'page')}`
      if (range === 'all') history.clear()
      else history.clearSince(since)
      // Electron has no times for the pages behind Back, so all of them go, whatever the range.
      browser.forgetBackAndForward(profileId)
      await browser.downloads.load()
      browser.downloads.clear((download) => download.profileId === profileId && download.startedAt >= since)
      if (browser.aiChat) {
        try {
          await browser.aiChat.clearProfile(profileId, since)
        } catch (error) {
          logError('clearing AI chat history', error)
          partialError = true
        }
      }
    }
    if (kinds.includes('archive')) browser.tabs.clearArchived(profileId, since)
    await browser.profiles.clearSiteData(profileId, { cookies: kinds.includes('cookies'), cache: kinds.includes('cache') })
  } catch (error) {
    logError('clearing browsing data', error)
    partialError = true
  }
  if (partialError) said = 'Couldn’t clear everything. Try again.'
  browser.resumeIn(window, () => browser.toast(said))
}
