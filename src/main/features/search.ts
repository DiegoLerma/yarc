import { MAX_ROWS } from '../../shared/command-bar-rows'
import { GET_STARTED_SECTION, stillToStart } from '../../shared/get-started'
import { commandTitle } from '../../shared/keymap'
import { findItem, spaceCanvases, spaceItems, tabTitle } from '../../shared/tree'
import type { SearchResult, TabItem } from '../../shared/types'
import { SEARCH_ENGINES } from '../../shared/url'
import type { Browser } from '../browser'
import type { History } from '../core/history'
import { searchSuggestions } from '../net/outbound'
import { barCommands } from './bar-commands'
import { withFavicons } from './history-rows'
import { addressesIn, mayAskForSuggestions } from './pasted-addresses'
import { arrange, historyCandidates, rememberedAs, rowKey, wasPicked, type Candidate } from './search-rank'
import { addsHttps, isNetworkFolder, NETWORK_FOLDER_REFUSED, toUrl, unlikelyAddress } from './typed-address'

export function search(browser: Browser, raw: string): SearchResult[] {
  const query = raw.trim()
  const state = browser.store.state
  const blank = browser.cur?.blank
  const active = browser.store.activeSpace

  // Only the active space (or Blank Window): other spaces usually run other profiles, so a result never pulls you into one.
  const favorites = new Set(state.profiles.flatMap((profile) => profile.favorites))
  const heldElsewhere = blank ? undefined : browser.heldTabIds()
  const pickingSplit = !blank && browser.window.overlayMode.kind === 'command' && browser.window.overlayMode.target === 'split'
  const tabSource = blank
    ? blank.held.flatMap((id) => {
        const item = findItem(state, id)?.item
        return item ? [item] : []
      })
    : spaceItems(state, active).filter((item) => !heldElsewhere?.has(item.id) || (!pickingSplit && (favorites.has(item) || !!item.savedUrl)))
  const tabResult = (item: TabItem): SearchResult => ({
    kind: favorites.has(item) ? 'favorite' : item.savedUrl ? 'pinned' : 'tab',
    id: `tab:${item.id}`,
    title: tabTitle(item, browser.live.get(item.id)?.wc.getTitle()),
    subtitle: item.url,
    url: item.url,
    favicon: item.favicon,
    target: item.id,
    spaceId: active.id
  })
  if (!query) return [...recentTabsOffScreen(browser).slice(0, MAX_ROWS).map(tabResult), ...(blank ? [] : getStarted(browser))]

  const { history } = browser.profiles.get(active.profileId)
  const picks = history.picks.matching(query)
  const onScreen = tabsOnScreen(browser)
  const wasPickedBefore = (row: SearchResult) => picks.some((pick) => wasPicked(pick, row))
  const found = history.search(query)
  const visitCounts = new Map(found.map(({ url, visitCount }) => [url, visitCount]))
  const tabs = tabSource
    .map((item) => ({ source: 'tab' as const, result: tabResult(item), loaded: browser.live.has(item.id), visitCount: visitCounts.get(item.url) ?? 0 }))
    .filter(({ result }) => !onScreen.has(result.target) || wasPickedBefore(result))

  const typed = typedRow(query, SEARCH_ENGINES[state.settings.searchEngine].name)

  const canvases: Candidate[] = blank
    ? []
    : spaceCanvases(active).map((canvas) => ({
        source: 'canvas',
        result: { kind: 'canvas', id: `canvas:${canvas.id}`, title: canvas.name, subtitle: 'Canvas', target: canvas.id, spaceId: active.id }
      }))

  const openUrls = new Set(tabs.map((tab) => tab.result.url))
  const spaceIds = new Set(state.spaces.map((space) => space.id))
  const candidates: Candidate[] = [...barCommands(browser), ...tabs, ...canvases]
  const pickedUrls = new Set(picks.map((pick) => pick.target))
  const pickedPagesFirst = found.sort((first, second) => Number(pickedUrls.has(second.url)) - Number(pickedUrls.has(first.url)))
  candidates.push(...historyCandidates(pickedPagesFirst, query, openUrls))
  if (!blank) {
    for (const archived of state.archive) {
      if ((archived.spaceId !== active.id && spaceIds.has(archived.spaceId)) || (archived.url && openUrls.has(archived.url))) continue
      candidates.push({
        source: 'archive',
        result: { kind: 'archive', id: `arch:${archived.id}`, title: archived.title, subtitle: `Archived · ${archived.url}`, url: archived.url, favicon: archived.favicon, target: archived.id }
      })
    }
  }
  const rows = withFavicons(browser, arrange(query, typed, candidates, Date.now(), picks)).map((row, index) => {
    const isOrdinarySearch = index === 0 && !row.pickedBefore && row.id === typed.id
    return isOrdinarySearch ? row : { ...row, rememberAs: rememberedAs(row) }
  })
  const unlikely = unlikelyAddress(query)
  const addresses = addressesIn(query)
  const alsoAnAddress = addresses.length ? addressesRow(addresses) : unlikely && { ...addressRow(unlikely), addedHttps: true }
  if (alsoAnAddress) rows.splice(rows.findIndex((row) => row.id === typed.id) + 1, 0, alsoAnAddress)
  return rows
}

export function removeSuggestion(history: History, typed: string, row: SearchResult): void {
  row.rememberAs?.forEach((target) => history.picks.forget(target))
  if (row.kind !== 'history' && row.kind !== 'pastSearch') return
  const found = history.search(typed, Number.MAX_SAFE_INTEGER)
  const page = found.find((entry) => entry.url === row.url) ?? { url: row.url ?? '', title: row.title }
  const key = row.kind === 'pastSearch' ? row.id : rowKey(page)
  const inThatRow = found.filter((entry) => rowKey(entry) === key)
  history.deleteUrl(...inThatRow.map((entry) => entry.url))
}

const addressRow = (url: string): SearchResult => ({ kind: 'url', id: `url:${url}`, title: url, subtitle: 'Open URL', url })

function addressesRow(addresses: string[]): SearchResult {
  const urls = addresses.map((address) => toUrl(address)!)
  if (urls.length === 1) return { ...addressRow(urls[0]), id: 'addresses', addedHttps: addsHttps(addresses[0]) }
  const hosts = new Set(urls.map((url) => new URL(url).host.replace(/^www\./, '')))
  return { kind: 'command', id: 'addresses', title: `Open ${urls.length} Pages`, subtitle: [...hosts].join(', '), icon: 'layers', action: { type: 'openPages', addresses } }
}

function typedRow(query: string, engineName: string): SearchResult {
  if (isNetworkFolder(query)) return { ...addressRow(query), subtitle: NETWORK_FOLDER_REFUSED }
  const url = toUrl(query)
  if (!url) return { kind: 'suggestion', id: `search:${query}`, title: query, subtitle: `Search ${engineName}`, url: query }
  return /^file:/i.test(url) ? { ...addressRow(url), title: query, subtitle: 'Open File' } : { ...addressRow(url), addedHttps: addsHttps(query) }
}

export async function suggest(browser: Browser, query: string): Promise<string[]> {
  const q = query.trim()
  if (!mayAskForSuggestions(q)) return []
  // Incognito asks through its own in-memory session, never the default one.
  return searchSuggestions(browser.store.state.settings.searchEngine, q, browser.incognito ? browser.profiles.get(browser.space.profileId).session : undefined)
}

const tabsOnScreen = (browser: Browser) => new Set<string | undefined>(browser.cur.layout.views.map((view) => view.id))

function recentTabsOffScreen(browser: Browser): TabItem[] {
  const { mru } = browser.tabs
  const recency = new Map(mru.map((id, index) => [id, index]))
  const position = (item: TabItem) => recency.get(item.id) ?? (browser.live.has(item.id) ? mru.length : mru.length + 1)
  const onScreen = tabsOnScreen(browser)
  return spaceItems(browser.store.state, browser.store.activeSpace)
    .filter((item) => !onScreen.has(item.id))
    .sort((first, second) => position(first) - position(second) || second.lastActive - first.lastActive)
}

function getStarted(browser: Browser): SearchResult[] {
  if (browser.incognito) return []
  const state = browser.store.state
  const toStart = stillToStart(state.getStartedUsed ?? [], { isDefaultBrowser: browser.defaultBrowser?.isYarc, spaceCount: state.spaces.length })
  return toStart.map((id) => ({ kind: 'command', id: `cmd:${id}`, title: commandTitle(id), target: id, section: GET_STARTED_SECTION }))
}
