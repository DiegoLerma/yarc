import { spaceItems } from '../../shared/tree'
import type { Browser } from '../browser'

const hostInAddress = (url = ''): string | undefined => url.split('/', 3)[2]

/** Icons come from what the sidebar and the archive already hold for the same site: no request is made for them. */
export function withFavicons<Row extends { url?: string; favicon?: string }>(browser: Browser, rows: Row[]): Row[] {
  const state = browser.store.state
  const iconOfHost = new Map<string, string>()
  for (const { url, favicon } of [...state.spaces.flatMap((space) => spaceItems(state, space)), ...state.archive]) {
    const host = hostInAddress(url)
    if (host && favicon && !iconOfHost.has(host)) iconOfHost.set(host, favicon)
  }
  return rows.map((row) => ({ ...row, favicon: row.favicon ?? iconOfHost.get(hostInAddress(row.url) ?? '') }))
}
