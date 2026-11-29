import type { HistoryRow } from '../../shared/ipc'
import { spaceItems } from '../../shared/tree'
import type { Browser } from '../browser'
import type { RecentVisit } from '../core/history'

function hostOf(url: string): string | undefined {
  return URL.canParse(url) ? new URL(url).host : undefined
}

/** Icons come from what the sidebar and the archive already hold for the same site: no request is made for them. */
export function withFavicons(browser: Browser, visits: RecentVisit[]): HistoryRow[] {
  const state = browser.store.state
  const iconOfHost = new Map<string, string>()
  for (const { url, favicon } of [...state.spaces.flatMap((space) => spaceItems(state, space)), ...state.archive]) {
    const host = hostOf(url)
    if (host && favicon && !iconOfHost.has(host)) iconOfHost.set(host, favicon)
  }
  return visits.map((visit) => ({ ...visit, favicon: iconOfHost.get(hostOf(visit.url) ?? '') }))
}
