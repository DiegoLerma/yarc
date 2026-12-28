import { foldText } from '../../shared/text.ts'
import type { SearchResult } from '../../shared/types'
import type { HistoryEntry } from '../core/history'
import type { LearnedPick } from '../core/picks'
import { wordsThatCount, type SaidAs } from './command-words.ts'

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

/** A setting is found by its words only: "settings" would find all of them by their titles. */
interface CommandCandidate {
  source: 'command' | 'settings'
  result: SearchResult
  saidAs: SaidAs
}

export type Candidate =
  | CommandCandidate
  | { source: 'tab'; result: SearchResult; loaded: boolean; visitCount: number }
  | HistoryCandidate
  | { source: 'archive'; result: SearchResult }
  | { source: 'canvas'; result: SearchResult }

interface Ranked {
  candidate: Candidate
  match: Match
  score: number
  takesEnter?: boolean
  byOtherWords?: boolean
}

type RankedHistory = Ranked & { candidate: HistoryCandidate }

const isFromHistory = (row: Ranked): row is RankedHistory => row.candidate.source === 'history'
const isPage = (row: Ranked): row is RankedHistory => isFromHistory(row) && row.candidate.result.kind === 'history'

const isCommand = (candidate: Candidate): candidate is CommandCandidate => candidate.source === 'command' || candidate.source === 'settings'

function bestMatch(result: SearchResult, query: ParsedQuery): { match: Match; length: number } {
  const byName = { match: matchParsed(result.title, query), length: result.title.length }
  // A past search matches on what was searched, not on the engine's URL.
  if (!result.url || result.kind === 'pastSearch') return byName
  const url = bareUrl(result.url)
  const byUrl = matchParsed(url, query)
  return byUrl > byName.match ? { match: byUrl, length: url.length } : byName
}

const OWN_BASE = 500
const HISTORY_BASE = 200
const WEAK_COMMAND_BASE = 100
const FEWEST_LETTERS_OF_A_NAME = 3
const FEWEST_LETTERS_OF_A_HINT = 5
const BELOW_PAGES_THAT_START_THE_SAME = Match.start * 1000 + 50
const JUST_BELOW_MATCHING_WORDS = Match.letters * 1000 + 900
const STRONG_COMMAND_COVERAGE = 0.5
const MIN_COMMAND_TOP_HIT = 4

function isStrongCommand(title: string, query: ParsedQuery): boolean {
  if (!title.startsWith(query.text)) return false
  return title === query.text || (query.text.length >= MIN_COMMAND_TOP_HIT && query.text.length >= title.length * STRONG_COMMAND_COVERAGE)
}

function scoreByTitle(title: string, query: ParsedQuery): { match: Match; score: number } {
  const found = matchParsed(title, query)
  const match = found === Match.inside ? Match.letters : found
  const coverage = Math.min(1, query.text.length / title.length)
  const within = match === Match.start && !isStrongCommand(title, query) ? WEAK_COMMAND_BASE + coverage * 100 : OWN_BASE + coverage * 200 + 30
  return { match, score: match * 1000 + within }
}

function scoreByOtherWords(title: string, names: string[], onlyFinds: string, query: ParsedQuery): number {
  if (query.text.length < FEWEST_LETTERS_OF_A_NAME) return 0
  if (names.includes(query.text)) return BELOW_PAGES_THAT_START_THE_SAME + 1
  if (names.some((name) => name.startsWith(query.text))) return BELOW_PAGES_THAT_START_THE_SAME
  const isTooShort = query.text.length < FEWEST_LETTERS_OF_A_HINT && !onlyFinds.split(' ').includes(query.text)
  if (!query.hasSpace && isTooShort) return 0
  const words = query.hasSpace ? `${title} ${names.join(' ')} ${onlyFinds}` : onlyFinds
  return query.words.every((word) => startsAWord(words, word)) ? JUST_BELOW_MATCHING_WORDS : 0
}

/** A first word alone ("zoom", "dark", "switch") is more often a search. */
function clearlyMeans(title: string, names: string[], query: ParsedQuery): boolean {
  if (names.includes(query.text)) return true
  if (!query.hasSpace) return !title.includes(' ') && isStrongCommand(title, query)
  return query.text.length >= MIN_COMMAND_TOP_HIT && [title, ...names].some((name) => name.startsWith(query.text))
}

function rankCommand(candidate: CommandCandidate, query: ParsedQuery): Ranked | undefined {
  const title = wordsThatCount(candidate.result.title)
  const { names, onlyFinds } = candidate.saidAs
  const byTitle = candidate.source === 'settings' ? { match: Match.none, score: 0 } : scoreByTitle(title, query)
  const otherScore = scoreByOtherWords(title, names, onlyFinds, query)
  const byOtherWords = otherScore > byTitle.score
  const match = byOtherWords ? Match.words : byTitle.match
  return match === Match.none ? undefined : { candidate, match, score: Math.max(byTitle.score, otherScore), takesEnter: clearlyMeans(title, names, query), byOtherWords }
}

function rankOne(candidate: Exclude<Candidate, CommandCandidate>, query: ParsedQuery, now: number): Ranked | undefined {
  const { match, length } = bestMatch(candidate.result, query)
  if (match === Match.none) return undefined
  const coverage = Math.min(1, query.rawLength / Math.max(1, length))
  let within = 0
  switch (candidate.source) {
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

function scoreByUse({ candidate, match }: RankedHistory, now: number): number {
  return Math.min(match, Match.words) * 1000 + (match + frecency(candidate.visitCount, candidate.lastVisit, now)) * 25
}

function sortHistoryInItsPlaces(ranked: Ranked[], now: number): Ranked[] {
  const mostUsedFirst = ranked.filter(isFromHistory).sort((first, second) => scoreByUse(second, now) - scoreByUse(first, now))
  return ranked.map((row) => (isFromHistory(row) ? mostUsedFirst.shift()! : row))
}

function rankAll(candidates: Candidate[], query: ParsedQuery, now: number): Ranked[] {
  if (!query.text) return []
  const said = parseQuery(wordsThatCount(query.text))
  const ranked = candidates.map((candidate) => (isCommand(candidate) ? rankCommand(candidate, said) : rankOne(candidate, query, now))).filter((row) => row !== undefined)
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
    const { candidate, match } = row
    if (isCommand(candidate)) return row.takesEnter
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
const FEW_COMMANDS = 2
const MOST_COMMANDS_ABOVE_THE_SEARCH = 4

function rowsAfterSuggestions(ranked: Ranked[]): Set<Ranked> {
  const isLettersOnly = ({ match }: Ranked) => match === Match.letters
  const commands = ranked.filter((row) => isCommand(row.candidate) && !isLettersOnly(row))
  const byOtherWords = commands.filter((row) => row.byOtherWords && !row.takesEnter)
  const crowding = byOtherWords.slice(Math.max(0, FEW_COMMANDS - (commands.length - byOtherWords.length)))
  return new Set([...ranked.filter(isLettersOnly), ...crowding])
}

/** The renderer adds the search engine's suggestions after these. */
export function arrange(query: string, typed: SearchResult, candidates: Candidate[], now = Date.now(), picks: LearnedPick[] = []): SearchResult[] {
  const parsed = parseQuery(query)
  const ranked = rankAll(candidates, parsed, now)
  const picked = rowPickedBefore(picks, typed, ranked)
  const top: SearchResult = picked ? { ...picked, pickedBefore: true } : (topHit(candidates, ranked, parsed, typed, now) ?? typed)
  const meant = ranked.filter((row) => row.takesEnter).map(({ candidate }) => candidate.result)
  const alsoMeant = meant.some(({ id }) => id === top.id) ? meant.filter(({ id }) => id !== top.id) : []
  const aboveSearch = [top, ...alsoMeant.slice(0, MOST_COMMANDS_ABOVE_THE_SEARCH - 1)]
  const last = rowsAfterSuggestions(ranked)
  const others = ranked
    .filter(({ candidate: { source, result } }) => source === 'tab' || !result.url || result.url !== typed.url)
    .map((row): SearchResult => (last.has(row) ? { ...row.candidate.result, farFetched: true } : row.candidate.result))
  return [...aboveSearch, ...[typed, ...others].filter((row) => !aboveSearch.some(({ id }) => id === row.id))].slice(0, MOST_ROWS)
}

function isRootOf(url: string | undefined, page: string | undefined): boolean {
  if (!url || !page) return false
  const root = URL.parse(url)
  return !!root && root.pathname === '/' && !root.search && !root.hash && root.origin === URL.parse(page)?.origin
}
