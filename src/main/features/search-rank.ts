import { foldText } from '../../shared/text.ts'
import type { SearchResult } from '../../shared/types'
import type { HistoryEntry } from '../core/history'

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

/** A search engine's results pages become the searches, once each. */
export function historyCandidates(entries: HistoryEntry[], query: string): Candidate[] {
  const pages: Candidate[] = []
  const searches = new Map<string, Extract<Candidate, { source: 'history' }>>()
  for (const h of entries) {
    const searched = searchedFor(h.url)
    if (!searched) {
      const result: SearchResult = { kind: 'history', id: `hist:${h.url}`, title: h.title || h.url, subtitle: h.url, url: h.url }
      pages.push({ source: 'history', result, visitCount: h.visitCount, lastVisit: h.lastVisit })
      continue
    }
    const key = searched.toLowerCase()
    const alreadyTheSecondRow = key === query.toLowerCase()
    if (alreadyTheSecondRow) continue
    const known = searches.get(key)
    if (known) {
      known.visitCount += h.visitCount
      known.lastVisit = Math.max(known.lastVisit, h.lastVisit)
    } else {
      searches.set(key, {
        source: 'history',
        result: { kind: 'pastSearch', id: `past:${key}`, title: searched, url: searched },
        visitCount: h.visitCount,
        lastVisit: h.lastVisit
      })
    }
  }
  return [...pages, ...searches.values()]
}

const DAY = 864e5

/** 0 to about 12. */
export function frecency(visitCount: number, lastVisit: number, now: number): number {
  const days = (now - lastVisit) / DAY
  const recency = days < 4 ? 1 : days < 14 ? 0.7 : days < 31 ? 0.5 : days < 90 ? 0.3 : 0.1
  return Math.log2(1 + visitCount) * recency
}

export type Candidate =
  | { source: 'command'; result: SearchResult; alias?: string }
  | { source: 'tab'; result: SearchResult; loaded: boolean }
  | { source: 'history'; result: SearchResult; visitCount: number; lastVisit: number }
  | { source: 'archive'; result: SearchResult }
  | { source: 'canvas'; result: SearchResult }
  | { source: 'settings'; result: SearchResult; names: string }

interface Ranked {
  candidate: Candidate
  match: Match
  score: number
}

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
  return match < Match.words ? undefined : { candidate, match, score: JUST_BELOW_MATCHING_WORDS + match }
}

function rankOne(candidate: Candidate, query: ParsedQuery, now: number): Ranked | undefined {
  if (candidate.source === 'settings') return rankSettingsSection(candidate, query)
  const { match, length, matched } = bestMatch(candidate.result, query, aliasOf(candidate))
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
  return { candidate, match, score: match * 1000 + within }
}

function rankParsed(candidates: Candidate[], query: ParsedQuery, now: number): Candidate[] {
  if (!query.text) return []
  const matched: Ranked[] = []
  for (const candidate of candidates) {
    const ranked = rankOne(candidate, query, now)
    if (ranked) matched.push(ranked)
  }
  matched.sort((first, second) => second.score - first.score)
  return matched.map(({ candidate, match }) => (match === Match.letters ? { ...candidate, result: { ...candidate.result, lettersOnly: true } } : candidate))
}

export function rank(candidates: Candidate[], query: string, now = Date.now()): Candidate[] {
  return rankParsed(candidates, parseQuery(query), now)
}

function isTopHitParsed(candidate: Candidate, query: ParsedQuery, typedUrl: boolean): boolean {
  if (!query.text) return false
  const { result } = candidate
  if (candidate.source === 'command') {
    const { match, matched } = bestMatch(result, query, candidate.alias)
    return isCommandTopHit(match, matched, query)
  }
  if (candidate.source === 'tab' || candidate.source === 'canvas') return bestMatch(result, query).match === Match.start
  if (candidate.source !== 'history' || typedUrl || result.kind === 'pastSearch' || !result.url || query.hasSpace) return false
  return foldText(bareUrl(result.url)).startsWith(query.text)
}

/** Above "Search for …". */
export function isTopHit(candidate: Candidate, query: string, typedUrl: boolean): boolean {
  return isTopHitParsed(candidate, parseQuery(query), typedUrl)
}

/** The renderer adds the search engine's suggestions after these. */
export function arrange(query: string, typed: SearchResult, candidates: Candidate[], now = Date.now(), limit = 20): SearchResult[] {
  const parsed = parseQuery(query)
  const ranked = rankParsed(candidates, parsed, now)
  const best = ranked.find((item) => isTopHitParsed(item, parsed, typed.kind === 'url'))
  if (!best) return [typed, ...ranked.map((item) => item.result)].slice(0, limit)
  // Typing a site's name completes to the site itself when it was visited, not to its busiest page.
  const top =
    (best.source === 'history' &&
      ranked.find((item) => item.source === 'history' && isTopHitParsed(item, parsed, false) && isRootOf(item.result.url, best.result.url))) ||
    best
  const rest = ranked.filter((item) => item !== top).map((item) => item.result)
  return [top.result, typed, ...rest].slice(0, limit)
}

function isRootOf(url: string | undefined, page: string | undefined): boolean {
  if (!url || !page) return false
  const root = URL.parse(url)
  return !!root && root.pathname === '/' && !root.search && !root.hash && root.origin === URL.parse(page)?.origin
}
