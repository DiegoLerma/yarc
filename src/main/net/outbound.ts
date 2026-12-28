// Every request a feature makes that isn't a page's own: what goes out, to whom, with whose cookies. A song's picture is in song-artwork.ts, which loads on first use; updates and sync have their own folders.
import { net, type Session } from 'electron'
import { AI_SITE_LIST } from '../../shared/ai-sites'
import type { SearchEngine } from '../../shared/types'
import { SEARCH_ENGINES } from '../../shared/url'

/** `incognito`: asked through its in-memory session, never the default one. */
export async function searchSuggestions(engine: SearchEngine, query: string, incognito?: Session): Promise<string[]> {
  const endpoint = SEARCH_ENGINES[engine].suggestUrl.replace('%s', encodeURIComponent(query))
  try {
    const res = await (incognito ?? net).fetch(endpoint, { signal: AbortSignal.timeout(1500) })
    const data = (await res.json()) as [string, string[]]
    return (data[1] ?? []).filter((suggestion) => suggestion.toLowerCase() !== query.toLowerCase()).slice(0, 5)
  } catch {
    return []
  }
}

/** The list AI hints mark sites from, asked for without cookies. */
export function aiSiteList(): Promise<Response> {
  return net.fetch(AI_SITE_LIST.url, { credentials: 'omit', signal: AbortSignal.timeout(30_000) })
}

/** A live folder's source, with the space's profile session: its cookies, nothing of YARC's. */
export function liveSource(session: Session, url: string, accept: string, timeoutMs: number): Promise<Response> {
  return session.fetch(url, { headers: { Accept: accept }, credentials: 'include', signal: AbortSignal.timeout(timeoutMs) })
}

/** With the page's session, so images behind a login work. */
export function imageOnPage(session: Session, url: string, pageUrl: string): Promise<Response> {
  return session.fetch(url, { headers: { Referer: pageUrl } })
}
