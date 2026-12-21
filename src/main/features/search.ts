import { GET_STARTED_SECTION, stillToStart } from '../../shared/get-started'
import { BINDINGS, commandTitle } from '../../shared/keymap'
import { findItem, spaceCanvases, spaceItems, tabTitle } from '../../shared/tree'
import type { SearchResult } from '../../shared/types'
import { SEARCH_ENGINES, toUrl } from '../../shared/url'
import type { Browser } from '../browser'
import { searchSuggestions } from '../net/outbound'
import { isAllowedBlankCommand } from './blank-state'
import { arrange, historyCandidates, type Candidate } from './search-rank'

export function search(browser: Browser, raw: string): SearchResult[] {
  const query = raw.trim()
  const state = browser.store.state
  const blank = browser.cur?.blank
  const active = blank ? (browser.store.space(blank.homeSpaceId) ?? browser.store.activeSpace) : browser.store.activeSpace
  const live = browser.live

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
  const tabs: Candidate[] = []
  for (const item of tabSource) {
    const title = tabTitle(item, live.get(item.id)?.wc.getTitle())
    const url = item.url
    const isFav = favorites.has(item)
    const result: SearchResult = {
      kind: isFav ? 'favorite' : item.savedUrl ? 'pinned' : 'tab',
      id: `tab:${item.id}`,
      title,
      subtitle: url,
      url,
      favicon: item.favicon,
      target: item.id,
      spaceId: active.id
    }
    tabs.push({ source: 'tab', result, loaded: live.has(item.id) })
  }
  if (!query) {
    const weight = (candidate: Candidate) => (candidate.source === 'tab' && candidate.loaded ? 1 : 0)
    return [...(blank ? [] : getStarted(browser)), ...[...tabs].sort((first, second) => weight(second) - weight(first)).slice(0, 8).map((candidate) => candidate.result)]
  }

  const url = toUrl(query)
  const typed: SearchResult = url
    ? { kind: 'url', id: `url:${url}`, title: url, subtitle: 'Open URL', url }
    : {
        kind: 'suggestion',
        id: `search:${query}`,
        title: query,
        subtitle: `Search ${SEARCH_ENGINES[state.settings.searchEngine].name}`,
        url: query
      }

  const commands: Candidate[] = []
  for (const binding of BINDINGS) {
    if (!binding.palette || (binding.id === 'lockTitleBar' && !browser.window.ownButtons)) continue
    if (blank && !isAllowedBlankCommand(binding.id)) continue
    if (!blank && binding.id === 'returnTabToSpace') continue
    const title =
      binding.id === 'installUpdate'
        ? browser.updater.actionTitle()
        : binding.id === 'lockTitleBar' && state.settings.titleBarLocked
          ? 'Unlock Title Bar'
          : binding.id === 'openTabInNewWindow' && browser.incognito
            ? 'Open Tab in New Window'
            : binding.id === 'openTabInNewWindow' && blank
              ? 'Move Tab to New Blank Window'
              : binding.title
    if (title) commands.push({ source: 'command', alias: binding.alias, result: { kind: 'command', id: `cmd:${binding.id}`, title, target: binding.id } })
  }
  if (!blank) {
    for (const space of state.spaces) {
      const title = `Switch to ${space.emoji ?? ''} ${space.name}`.replace(/\s+/g, ' ')
      commands.push({ source: 'command', result: { kind: 'command', id: `space:${space.id}`, title, target: `space:${space.id}` } })
    }
  }

  const canvases: Candidate[] = blank
    ? []
    : spaceCanvases(active).map((canvas) => ({
        source: 'canvas',
        result: { kind: 'canvas', id: `canvas:${canvas.id}`, title: canvas.name, subtitle: 'Canvas', target: canvas.id, spaceId: active.id }
      }))

  const profileId = blank ? blank.profileId : active.profileId
  const history = historyCandidates(browser.profiles.get(profileId).history.search(query), query)

  const openUrls = new Set([typed.url, ...tabs.map((tab) => tab.result.url)])
  const spaceIds = new Set(state.spaces.map((space) => space.id))
  const candidates: Candidate[] = [...commands, ...tabs, ...canvases]
  for (const entry of history) {
    if (!entry.result.url || !openUrls.has(entry.result.url)) candidates.push(entry)
  }
  if (!blank) {
    for (const archived of state.archive) {
      if ((archived.spaceId !== active.id && spaceIds.has(archived.spaceId)) || (archived.url && openUrls.has(archived.url))) continue
      candidates.push({
        source: 'archive',
        result: { kind: 'archive', id: `arch:${archived.id}`, title: archived.title, subtitle: `Archived · ${archived.url}`, url: archived.url, favicon: archived.favicon, target: archived.id }
      })
    }
  }
  return arrange(query, typed, candidates)
}

export async function suggest(browser: Browser, query: string): Promise<string[]> {
  const q = query.trim()
  if (!q || toUrl(q)) return []
  // Incognito asks through its own in-memory session, never the default one.
  return searchSuggestions(browser.store.state.settings.searchEngine, q, browser.incognito ? browser.profiles.get(browser.space.profileId).session : undefined)
}

function getStarted(browser: Browser): SearchResult[] {
  if (browser.incognito) return []
  const state = browser.store.state
  const toStart = stillToStart(state.getStartedUsed ?? [], { isDefaultBrowser: browser.defaultBrowser.isYarc, spaceCount: state.spaces.length })
  return toStart.map((id) => ({ kind: 'command', id: `cmd:${id}`, title: commandTitle(id), target: id, section: GET_STARTED_SECTION }))
}
