import { foldText } from '../../shared/text.ts'
import type { SearchResult } from '../../shared/types'
import type { HistoryEntry } from '../core/history'
import type { LearnedPick } from '../core/picks'

export const Match = {
  none: 0,
  /** "stg" in "Settings"; only shown when nothing better fills the bar. */
  letters: 1,
  inside: 2,
  /** In any order: "future bar" in "Bar of the Future". */
  words: 3,
  wordStart: 4,
  start: 5
} as const
export type Match = (typeof Match)[keyof typeof Match]

const WORD_BREAK = /[\s/.\-_:?=&#|·,()[\]@+]/

function startsAWord(text: string, part: string): boolean {
  for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + 1)) {
    if (i === 0 || WORD_BREAK.test(text[i - 1])) return true
  }
  return false
}

interface ParsedQuery {
  text: string
  rawLength: number
  words: string[]
  letters: string
  hasSpace: boolean
}

function parseQuery(query: string): ParsedQuery {
  const trimmed = query.trim()
  const text = foldText(trimmed).replace(/\s+/g, ' ')
  const words = text ? text.split(' ') : []
  return {
    text,
    rawLength: trimmed.length,
    words,
    letters: text.replace(/ /g, ''),
    hasSpace: words.length > 1
  }
}

function hasLettersInOrder(text: string, letters: string): boolean {
  let offset = 0
  for (const char of letters) {
    const found = text.indexOf(char, offset)
    if (found < 0) return false
    offset = found + char.length
  }
  return true
}

function matchParsed(text: string, query: ParsedQuery): Match {
  if (!query.text) return Match.none
  const folded = foldText(text)
  if (folded.startsWith(query.text)) return Match.start
  if (startsAWord(folded, query.text)) return Match.wordStart
  if (query.words.length > 1 && query.words.every((word) => startsAWord(folded, word))) return Match.words
  if (query.words.every((word) => folded.includes(word))) return Match.inside
  if (query.letters.length > 2 && hasLettersInOrder(folded, query.letters)) return Match.letters
  return Match.none
}

export function matchText(text: string, query: string): Match {
  return matchParsed(text, parseQuery(query))
}

export const bareUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, '')
const foldAddress = (address = ''): string => foldText(bareUrl(address)).replace(/\/$/, '')

export function searchedFor(url: string): string | undefined {
  const u = URL.parse(url)
  if (!u) return undefined
  const host = u.hostname.replace(/^www\./, '')
  const path = u.pathname
  const isResultsPage =
    (/^google\.[a-z.]+$/.test(host) && path === '/search') ||
    (host === 'bing.com' && path === '/search') ||
    (host === 'duckduckgo.com' && path === '/') ||
    (host === 'kagi.com' && path === '/search') ||
    (host === 'search.brave.com' && path === '/search')
  if (!isResultsPage) return undefined
  return u.searchParams.get('q')?.trim() || undefined
}

export function rowKey({ url, title }: { url: string; title: string }): string {
  const searched = searchedFor(url)
  if (searched) return `past:${searched.toLowerCase()}`
  if (!title) return url
  const address = URL.parse(url)
  const withoutQuery = address ? address.host + address.pathname : url
  return `${title} ${withoutQuery}`
}

export function historyCandidates(entries: HistoryEntry[], query: string, openUrls = new Set<string | undefined>()): Candidate[] {
  const rows = new Map<string, HistoryCandidate>()
  const alreadyShown = new Set([`past:${query.toLowerCase()}`, ...entries.filter((entry) => openUrls.has(entry.url)).map(rowKey)])
  for (const entry of entries) {
    const { url, title, visitCount, lastVisit } = entry
    const key = rowKey(entry)
    const known = rows.get(key)
    if (known) {
      known.visitCount += visitCount
      known.lastVisit = Math.max(known.lastVisit, lastVisit)
      known.addresses.push(url)
    } else if (!alreadyShown.has(key) || (foldAddress(url) === foldAddress(query) && !openUrls.has(url))) {
      const searched = searchedFor(url)
      const result: SearchResult = searched
        ? { kind: 'pastSearch', id: key, title: searched, url: searched }
        : { kind: 'history', id: `hist:${url}`, title: title || url, subtitle: url, url }
      rows.set(key, { source: 'history', result, visitCount, lastVisit, addresses: [url] })
    }
  }
  return [...rows.values()]
}

const DAY = 864e5

/** 0 to about 12. */
export function frecency(visitCount: number, lastVisit: number, now: number): number {
  const days = (now - lastVisit) / DAY
  const recency = days < 4 ? 1 : days < 14 ? 0.7 : days < 31 ? 0.5 : days < 90 ? 0.3 : 0.1
  return Math.log2(1 + visitCount) * recency
}

interface HistoryCandidate {
  source: 'history'
  result: SearchResult
  visitCount: number
  lastVisit: number
  addresses: string[]
}

export type Candidate =
  | { source: 'command'; result: SearchResult; alias?: string }
  | { source: 'tab'; result: SearchResult; loaded: boolean; visitCount: number }
  | HistoryCandidate
  | { source: 'archive'; result: SearchResult }
  | { source: 'canvas'; result: SearchResult }
  | { source: 'settings'; result: SearchResult; names: string }

interface Ranked {
  candidate: Candidate
  match: Match
  matched: string
  score: number
}

type RankedHistory = Ranked & { candidate: HistoryCandidate }

const isFromHistory = (row: Ranked): row is RankedHistory => row.candidate.source === 'history'
const isPage = (row: Ranked): row is RankedHistory => isFromHistory(row) && row.candidate.result.kind === 'history'

function bestMatch(result: SearchResult, query: ParsedQuery, alias?: string): { match: Match; length: number; matched: string } {
  const titleMatch = matchParsed(result.title, query)
  const aliasMatch = alias ? matchParsed(alias, query) : Match.none
  const useAlias = !!alias && (aliasMatch > titleMatch || (aliasMatch === titleMatch && aliasMatch !== Match.none && foldText(alias).length < foldText(result.title).length))
  const byName = useAlias
    ? { match: aliasMatch, length: alias.length, matched: alias }
    : { match: titleMatch, length: result.title.length, matched: result.title }
  // A past search matches on what was searched, not on the engine's URL.
  if (!result.url || result.kind === 'pastSearch') return byName
  const url = bareUrl(result.url)
  const byUrl = matchParsed(url, query)
  return byUrl > byName.match ? { match: byUrl, length: url.length, matched: url } : byName
}

const aliasOf = (candidate: Candidate): string | undefined => (candidate.source === 'command' ? candidate.alias : undefined)

const OWN_BASE = 500
const HISTORY_BASE = 200
const WEAK_COMMAND_BASE = 100
const JUST_BELOW_MATCHING_WORDS = Match.letters * 1000 + 900
const STRONG_COMMAND_COVERAGE = 0.5
const MIN_COMMAND_TOP_HIT = 4

function commandCoverage(matched: string, query: ParsedQuery): number {
  return Math.min(1, query.text.length / Math.max(1, foldText(matched).length))
}

function isStrongCommand(match: Match, matched: string, query: ParsedQuery): boolean {
  if (match !== Match.start) return false
  const coverage = commandCoverage(matched, query)
  return coverage === 1 || (query.text.length >= MIN_COMMAND_TOP_HIT && coverage >= STRONG_COMMAND_COVERAGE)
}

function isCommandTopHit(match: Match, matched: string, query: ParsedQuery): boolean {
  if (isStrongCommand(match, matched, query)) return true
  if (match !== Match.start || query.text.length < MIN_COMMAND_TOP_HIT) return false
  if (query.hasSpace) return true
  const folded = foldText(matched)
  const after = folded[query.text.length]
  return !after || WORD_BREAK.test(after)
}

function rankSettingsSection(candidate: Extract<Candidate, { source: 'settings' }>, query: ParsedQuery): Ranked | undefined {
  const maySaySettingsToo = query.hasSpace
  const match = matchParsed(maySaySettingsToo ? `${candidate.result.title} ${candidate.names}` : candidate.names, query)
  return match < Match.words ? undefined : { candidate, match, matched: '', score: JUST_BELOW_MATCHING_WORDS + match }
}

function rankOne(candidate: Candidate, query: ParsedQuery, now: number): Ranked | undefined {
  if (candidate.source === 'settings') return rankSettingsSection(candidate, query)
  const best = bestMatch(candidate.result, query, aliasOf(candidate))
  const { length, matched } = best
  const match = candidate.source === 'command' && best.match === Match.inside ? Match.letters : best.match
  if (match === Match.none) return undefined
  const coverage = Math.min(1, query.rawLength / Math.max(1, length))
  let within = 0
  switch (candidate.source) {
    case 'command':
      within =
        match === Match.start && !isStrongCommand(match, matched, query)
          ? WEAK_COMMAND_BASE + commandCoverage(matched, query) * 100
          : OWN_BASE + coverage * 200 + 30
      break
    case 'canvas':
      within = OWN_BASE + coverage * 200 + 20
      break
    case 'tab':
      within = OWN_BASE + coverage * 200 + 20 + (candidate.loaded ? 10 : 0)
      break
    case 'history':
      within = HISTORY_BASE + Math.min(250, frecency(candidate.visitCount, candidate.lastVisit, now) * 20)
      break
    case 'archive':
      within = 0
  }
  return { candidate, match, matched, score: match * 1000 + within }
}

function scoreByUse({ candidate, match }: RankedHistory, now: number): number {
  return Math.min(match, Match.words) * 1000 + (match + frecency(candidate.visitCount, candidate.lastVisit, now)) * 25
}

function sortHistoryInItsPlaces(ranked: Ranked[], now: number): Ranked[] {
  const mostUsedFirst = ranked.filter(isFromHistory).sort((first, second) => scoreByUse(second, now) - scoreByUse(first, now))
  return ranked.map((row) => (isFromHistory(row) ? mostUsedFirst.shift()! : row))
}

function rankAll(candidates: Candidate[], query: ParsedQuery, now: number): Ranked[] {
  if (!query.text) return []
  const ranked = candidates.map((candidate) => rankOne(candidate, query, now)).filter((row) => row !== undefined)
  ranked.sort((first, second) => second.score - first.score)
  return sortHistoryInItsPlaces(ranked, now)
}

const VISITED_OFTEN = 4

function addressesIn(candidate: Candidate): (string | undefined)[] {
  if (candidate.source === 'history') return candidate.addresses
  return candidate.source === 'tab' ? [candidate.result.url] : []
}

function topHit(candidates: Candidate[], ranked: Ranked[], query: ParsedQuery, typed: SearchResult, now: number): SearchResult | undefined {
  const pages = ranked.filter(isPage)
  const isAddress = typed.kind === 'url'
  const address = foldAddress(typed.url)
  const visited = isAddress ? candidates.flatMap(addressesIn).map(foldAddress) : []
  const wasVisitedItself = visited.includes(address)
  const isOnTypedSite = (page: string) => !address.includes('/') && page.startsWith(`${address}/`)
  const isVisitedSite = visited.some(isOnTypedSite)
  const mayComplete = !query.hasSpace && !wasVisitedItself && !isVisitedSite
  const isInUse = ({ visitCount, lastVisit }: HistoryCandidate) => visitCount >= VISITED_OFTEN || (!isAddress && now - lastVisit < 3 * DAY)
  const best = ranked.find((row) => {
    const { candidate, match, matched } = row
    if (candidate.source === 'command') return isCommandTopHit(match, matched, query)
    if (candidate.source === 'tab' && isAddress && foldAddress(candidate.result.url) !== address) {
      return match === Match.start && !wasVisitedItself && (candidate.visitCount >= VISITED_OFTEN || isOnTypedSite(foldAddress(candidate.result.url)))
    }
    if (candidate.source === 'tab' || candidate.source === 'canvas') return match === Match.start
    return mayComplete && isPage(row) && isInUse(row.candidate) && foldText(bareUrl(row.candidate.result.url ?? '')).startsWith(query.text)
  })
  const typesPathToo = query.text.includes('/')
  if (!best || !isPage(best) || typesPathToo) return best?.candidate.result
  const homepage = pages.find(({ candidate }) => (!isAddress || isInUse(candidate)) && candidate.addresses.some((page) => isRootOf(page, best.candidate.result.url)))
  return (homepage ?? best).candidate.result
}

const AS_TYPED = 'as typed'

export function rememberedAs({ id, kind, url }: SearchResult): string[] | undefined {
  if (kind === 'url' || id.startsWith('search:')) return [AS_TYPED]
  if (kind === 'suggestion' || kind === 'pastSearch') return undefined
  if (!url) return [id]
  return id.startsWith('tab:') ? [id, url] : [url]
}

export const wasPicked = ({ target }: LearnedPick, row: SearchResult): boolean => !!rememberedAs(row)?.includes(target)

const haveSameHost = (page: string, other = ''): boolean => URL.parse(page)?.host === URL.parse(other)?.host

function rowPickedBefore(picks: LearnedPick[], typed: SearchResult, ranked: Ranked[]): SearchResult | undefined {
  for (const pick of picks) {
    if (pick.forSameText && pick.target === AS_TYPED) return typed
    const found = ranked.find(({ candidate: { result }, match }) => {
      const countsForOtherText = match >= Match.words && result.kind !== 'command' && typed.kind !== 'url'
      const wentToAnotherSite = !!result.url && !picks.some(({ target }) => haveSameHost(target, result.url))
      return wasPicked(pick, result) && !wentToAnotherSite && (pick.forSameText || countsForOtherText)
    })
    if (found) return found.candidate.result
  }
  return undefined
}

const MOST_ROWS = 20

/** The renderer adds the search engine's suggestions after these. */
export function arrange(query: string, typed: SearchResult, candidates: Candidate[], now = Date.now(), picks: LearnedPick[] = []): SearchResult[] {
  const parsed = parseQuery(query)
  const ranked = rankAll(candidates, parsed, now)
  const picked = rowPickedBefore(picks, typed, ranked)
  const top: SearchResult = picked ? { ...picked, pickedBefore: true } : (topHit(candidates, ranked, parsed, typed, now) ?? typed)
  const others = ranked
    .filter(({ candidate: { source, result } }) => source === 'tab' || !result.url || result.url !== typed.url)
    .map(({ candidate, match }): SearchResult => (match === Match.letters ? { ...candidate.result, lettersOnly: true } : candidate.result))
  return [top, ...[typed, ...others].filter((row) => row.id !== top.id)].slice(0, MOST_ROWS)
}

function isRootOf(url: string | undefined, page: string | undefined): boolean {
  if (!url || !page) return false
  const root = URL.parse(url)
  return !!root && root.pathname === '/' && !root.search && !root.hash && root.origin === URL.parse(page)?.origin
}
