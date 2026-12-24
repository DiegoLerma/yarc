import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { foldText, foldedOrNull } from '../../shared/text.ts'
import type { HistoryEntry } from './history.ts'

const MAX_CACHED_CONTAINING_WORDS = 12
const FEW_PAGES = 2000
// SQLite refuses a condition of more than a thousand parts.
const MOST_WORDS = 100
const NON_ASCII_GLOB = `'*[^' || char(1) || '-' || char(127) || ']*'`

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (match) => `\\${match}`)
}

function containsLike(text: string): string {
  return `%${escapeLike(text)}%`
}

function matchesStart(entry: HistoryEntry, foldedQuery: string): boolean {
  if (foldText(entry.title).startsWith(foldedQuery)) return true
  const foldedUrl = foldText(entry.url)
  if (!/^https?:\/\//.test(foldedUrl)) return false
  const noScheme = foldedUrl.replace(/^https?:\/\//, '')
  return noScheme.startsWith(foldedQuery) || (noScheme.startsWith('www.') && noScheme.startsWith(foldedQuery, 4))
}

function containsEveryWord({ url, title }: HistoryEntry, foldedWords: string[]): boolean {
  const folded = foldText(`${url}\n${title}`)
  return foldedWords.every((word) => folded.includes(word))
}

const COLUMNS = 'url, title, visit_count AS visitCount, last_visit AS lastVisit'
const MOST_VISITED = 'ORDER BY visit_count DESC, last_visit DESC'
const TITLE = 'COALESCE(fold_title, title)'
const ADDRESS_AND_TITLE = `COALESCE(fold_url, url) || char(10) || ${TITLE}`
const everyWord = (wordCount: number) => Array.from({ length: wordCount }, () => `${ADDRESS_AND_TITLE} LIKE ? ESCAPE '\\'`).join(' AND ')
// SQLite finds a BETWEEN in the index of the addresses; for a LIKE it would read every page.
const startsAfter = (prefix: string) => `url BETWEEN '${prefix}' || ?1 AND '${prefix}' || ?1 || char(0x10FFFF)`
const hasNoWww = (scheme: string) => `url NOT BETWEEN '${scheme}www.' AND '${scheme}www/'`
const ADDRESS_STARTS = ['https://', 'http://']
  .flatMap((scheme) => [`${startsAfter(scheme)} AND ${hasNoWww(scheme)}`, startsAfter(`${scheme}www.`)])
  .join(' OR ')

function addressItself(typed: string): string[] {
  const address = typed.replace(/\/$/, '')
  return ['https://', 'https://www.', 'http://', 'http://www.'].flatMap((start) => [start + address, `${start}${address}/`])
}

export class HistorySearchIndex {
  private readonly db: DatabaseSync
  private readonly isClosed: () => boolean
  private readonly beyondLimitStmt: StatementSync
  private readonly addressesStmt: StatementSync
  private readonly changesStmt: StatementSync
  private lastCompleteSearch: { query: string; changes: number; entries: HistoryEntry[] } | undefined
  private readonly containingRankStmts = new Map<string, StatementSync>()

  constructor(db: DatabaseSync, runTransaction: (work: () => void) => void, isClosed: () => boolean) {
    this.db = db
    this.isClosed = isClosed
    const columns = this.db.prepare('PRAGMA table_info(urls)').all() as { name: string }[]
    // SQLite LIKE only folds ASCII case, so non-ASCII rows store a pre-folded copy.
    if (!columns.some((column) => column.name === 'fold_url')) this.db.exec('ALTER TABLE urls ADD COLUMN fold_url TEXT')
    if (!columns.some((column) => column.name === 'fold_title')) this.db.exec('ALTER TABLE urls ADD COLUMN fold_title TEXT')
    const version = (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    if (version < 2) {
      const rows = this.db
        .prepare(`SELECT url, title FROM urls WHERE url GLOB ${NON_ASCII_GLOB} OR title GLOB ${NON_ASCII_GLOB}`)
        .all() as { url: string; title: string }[]
      const updateFold = this.db.prepare('UPDATE urls SET fold_url = ?, fold_title = ? WHERE url = ?')
      runTransaction(() => {
        for (const row of rows) updateFold.run(foldedOrNull(row.url), foldedOrNull(row.title), row.url)
        this.db.exec('PRAGMA user_version = 2')
      })
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS urls_rank ON urls(visit_count DESC, last_visit DESC, url, title, fold_url, fold_title)')
    this.changesStmt = this.db.prepare('SELECT total_changes() AS changes')
    this.beyondLimitStmt = this.db.prepare(
      `SELECT * FROM (SELECT ${COLUMNS} FROM urls WHERE ${ADDRESS_STARTS} ${MOST_VISITED} LIMIT 100)
       UNION ALL SELECT * FROM (SELECT ${COLUMNS} FROM urls INDEXED BY urls_rank WHERE ${TITLE} LIKE ?2 ESCAPE '\\' ${MOST_VISITED} LIMIT 100)
       UNION ALL SELECT ${COLUMNS} FROM urls WHERE url IN (SELECT target FROM picks WHERE substr(?1, 1, length(typed)) = typed OR substr(typed, 1, length(?1)) = ?1)`
    )
    this.addressesStmt = this.db.prepare(`SELECT ${COLUMNS} FROM urls WHERE url IN (SELECT value FROM json_each(?))`)
  }

  private containingStatement(wordCount: number): StatementSync {
    const key = String(wordCount)
    const cached = this.containingRankStmts.get(key)
    if (cached) return cached
    const stmt = this.db.prepare(`SELECT ${COLUMNS} FROM urls INDEXED BY urls_rank WHERE ${everyWord(wordCount)} ${MOST_VISITED} LIMIT ?`)
    if (wordCount <= MAX_CACHED_CONTAINING_WORDS) this.containingRankStmts.set(key, stmt)
    return stmt
  }

  // SQLite looks up the page of each visit one by one, so for a rare word finding its pages first is a hundred times faster.
  visitsWithEveryWord(query: string): { visits: string; where: string; values: string[] } {
    const values = foldText(query).split(/\s+/).filter(Boolean).slice(0, MOST_WORDS).map(containsLike)
    if (!values.length) return { visits: 'visits', where: 'TRUE', values }
    const where = everyWord(values.length)
    const pages = this.db.prepare(`SELECT url FROM urls INDEXED BY urls_rank WHERE ${where} LIMIT ${FEW_PAGES}`).all(...values)
    if (pages.length === FEW_PAGES) return { visits: 'visits', where, values }
    return { visits: 'visits INDEXED BY visits_url', where: 'url IN (SELECT value FROM json_each(?))', values: [JSON.stringify(pages.map((page) => page.url))] }
  }

  search(query: string, limit = 100): HistoryEntry[] {
    if (this.isClosed() || limit <= 0) return []
    const trimmed = query.trim()
    const words = trimmed.split(/\s+/).filter(Boolean).slice(0, MOST_WORDS)
    if (!words.length) return []

    const foldedQuery = foldText(trimmed)
    const foldedWords = words.map(foldText).filter(Boolean)
    if (!foldedQuery || !foldedWords.length) return []

    const { changes } = this.changesStmt.get() as { changes: number }
    const last = this.lastCompleteSearch
    const onlyNarrowsLast = last?.changes === changes && foldedQuery.startsWith(last.query)
    const containing = onlyNarrowsLast
      ? last.entries.filter((entry) => containsEveryWord(entry, foldedWords)).slice(0, limit)
      : (this.containingStatement(foldedWords.length).all(...foldedWords.map(containsLike), limit) as unknown as HistoryEntry[])
    const isComplete = containing.length < limit
    if (isComplete) this.lastCompleteSearch = { query: foldedQuery, changes, entries: containing }
    const typedAddress = this.addressesStmt.all(JSON.stringify([...addressItself(trimmed), ...addressItself(foldedQuery)])) as unknown as HistoryEntry[]
    const beyondLimit = isComplete ? [] : (this.beyondLimitStmt.all(foldedQuery, `${escapeLike(foldedQuery)}%`) as unknown as HistoryEntry[])
    const starting = containing.filter((entry) => matchesStart(entry, foldedQuery))
    return [...new Map([...starting, ...beyondLimit, ...containing, ...typedAddress].map((entry) => [entry.url, entry])).values()]
  }
}
