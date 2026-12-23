import { MAX_ROWS } from '../../shared/command-bar-rows'
import { GET_STARTED_SECTION, stillToStart } from '../../shared/get-started'
import { BINDINGS, commandTitle } from '../../shared/keymap'
import { SETTINGS_SECTIONS } from '../../shared/settings-list'
import { spaceCanvases, spaceItems, tabTitle } from '../../shared/tree'
import type { SearchResult, TabItem } from '../../shared/types'
import { SEARCH_ENGINES } from '../../shared/url'
import type { Browser } from '../browser'
import { searchSuggestions } from '../net/outbound'
import { arrange, historyCandidates, type Candidate } from './search-rank'
import { isNetworkFolder, NETWORK_FOLDER_REFUSED, toUrl, unlikelyAddress } from './typed-address'

export function search(browser: Browser, raw: string): SearchResult[] {
  const query = raw.trim()
  const state = browser.store.state
  const active = browser.store.activeSpace

  // Only the active space: other spaces usually run other profiles, so a result never pulls you into one.
  const favorites = new Set(state.profiles.flatMap((profile) => profile.favorites))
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
  if (!query) return [...recentTabsOffScreen(browser).slice(0, MAX_ROWS).map(tabResult), ...getStarted(browser)]

  const tabs = spaceItems(state, active).map((item): Candidate => ({ source: 'tab', result: tabResult(item), loaded: browser.live.has(item.id) }))

  const typed = typedRow(query, SEARCH_ENGINES[state.settings.searchEngine].name)

  const commands: Candidate[] = []
  for (const b of BINDINGS) {
    if (!b.palette || (b.id === 'lockTitleBar' && !browser.window.ownButtons) || (b.id === 'clearData' && browser.incognito)) continue
    const title = b.id === 'installUpdate' ? browser.updater.actionTitle() : b.id === 'lockTitleBar' && state.settings.titleBarLocked ? 'Unlock Title Bar' : b.title
    if (title) commands.push({ source: 'command', alias: b.alias, result: { kind: 'command', id: `cmd:${b.id}`, title, target: b.id } })
  }
  for (const space of state.spaces) {
    if (space.id === active.id) continue
    const title = `Switch to ${space.emoji ?? ''} ${space.name}`.replace(/\s+/g, ' ')
    commands.push({ source: 'command', result: { kind: 'command', id: `space:${space.id}`, title, target: `space:${space.id}` } })
  }

  const commandTitles = new Set(commands.map((command) => command.result.title))
  const sections: Candidate[] = SETTINGS_SECTIONS.map(({ id, label, alsoCalled }) => ({
    source: 'settings' as const,
    names: `${label} ${alsoCalled}`,
    result: { kind: 'command' as const, id: `settings:${id}`, title: `Settings: ${label}`, target: `settings:${id}` }
  })).filter((section) => !commandTitles.has(section.result.title))

  const canvases: Candidate[] = spaceCanvases(active).map((canvas) => ({
    source: 'canvas',
    result: { kind: 'canvas', id: `canvas:${canvas.id}`, title: canvas.name, subtitle: 'Canvas', target: canvas.id, spaceId: active.id }
  }))

  const history = historyCandidates(browser.profiles.get(active.profileId).history.search(query), query)

  const openUrls = new Set([typed.url, ...tabs.map((tab) => tab.result.url)])
  const spaceIds = new Set(state.spaces.map((space) => space.id))
  const candidates: Candidate[] = [...commands, ...tabs, ...canvases, ...sections]
  for (const entry of history) {
    if (!entry.result.url || !openUrls.has(entry.result.url)) candidates.push(entry)
  }
  for (const archived of state.archive) {
    if ((archived.spaceId !== active.id && spaceIds.has(archived.spaceId)) || (archived.url && openUrls.has(archived.url))) continue
    candidates.push({
      source: 'archive',
      result: { kind: 'archive', id: `arch:${archived.id}`, title: archived.title, subtitle: `Archived · ${archived.url}`, url: archived.url, favicon: archived.favicon, target: archived.id }
    })
  }
  const rows = arrange(query, typed, candidates)
  const unlikely = unlikelyAddress(query)
  if (unlikely) rows.splice(rows.indexOf(typed) + 1, 0, addressRow(unlikely))
  return rows
}

const addressRow = (url: string): SearchResult => ({ kind: 'url', id: `url:${url}`, title: url, subtitle: 'Open URL', url })

function typedRow(query: string, engineName: string): SearchResult {
  if (isNetworkFolder(query)) return { ...addressRow(query), subtitle: NETWORK_FOLDER_REFUSED }
  const url = toUrl(query)
  if (!url) return { kind: 'suggestion', id: `search:${query}`, title: query, subtitle: `Search ${engineName}`, url: query }
  return /^file:/i.test(url) ? { ...addressRow(url), title: query, subtitle: 'Open File' } : addressRow(url)
}

export async function suggest(browser: Browser, query: string): Promise<string[]> {
  const q = query.trim()
  if (!q || toUrl(q) || isNetworkFolder(q)) return []
  // Incognito asks through its own in-memory session, never the default one.
  return searchSuggestions(browser.store.state.settings.searchEngine, q, browser.incognito ? browser.profiles.get(browser.space.profileId).session : undefined)
}

function recentTabsOffScreen(browser: Browser): TabItem[] {
  const { mru } = browser.tabs
  const recency = new Map(mru.map((id, index) => [id, index]))
  const position = (item: TabItem) => recency.get(item.id) ?? (browser.live.has(item.id) ? mru.length : mru.length + 1)
  const onScreen = new Set(browser.cur.layout.views.map((view) => view.id))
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
