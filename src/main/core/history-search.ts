import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { foldText, foldedOrNull } from '../../shared/text.ts'
import type { HistoryEntry } from './history.ts'

const MAX_CACHED_CONTAINING_WORDS = 12
const NON_ASCII_GLOB = `'*[^' || char(1) || '-' || char(127) || ']*'`

export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (match) => `\\${match}`)
}

export function containsLike(text: string): string {
  return `%${escapeLike(text)}%`
}

function matchesStart(entry: HistoryEntry, foldedQuery: string): boolean {
  if (foldText(entry.title).startsWith(foldedQuery)) return true
  const foldedUrl = foldText(entry.url)
  if (!/^https?:\/\//.test(foldedUrl)) return false
  const noScheme = foldedUrl.replace(/^https?:\/\//, '')
  return noScheme.startsWith(foldedQuery) || (noScheme.startsWith('www.') && noScheme.startsWith(foldedQuery, 4))
}

function mergeSearchResults(starting: HistoryEntry[], containing: HistoryEntry[]): HistoryEntry[] {
  const seen = new Set(starting.map((entry) => entry.url))
  return [...starting, ...containing.filter((entry) => !seen.has(entry.url))]
}

export class HistorySearchIndex {
  private readonly db: DatabaseSync
  private readonly isClosed: () => boolean
  private readonly startingRankStmt: StatementSync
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
    this.startingRankStmt = this.db.prepare(
      `SELECT url, title, visit_count AS visitCount, last_visit AS lastVisit FROM urls INDEXED BY urls_rank
       WHERE COALESCE(fold_title, title) LIKE ?1 ESCAPE '\\'
          OR COALESCE(fold_url, url) LIKE 'http://' || ?1 ESCAPE '\\'
          OR COALESCE(fold_url, url) LIKE 'https://' || ?1 ESCAPE '\\'
          OR COALESCE(fold_url, url) LIKE 'http://www.' || ?1 ESCAPE '\\'
          OR COALESCE(fold_url, url) LIKE 'https://www.' || ?1 ESCAPE '\\'
       ORDER BY visit_count DESC, last_visit DESC LIMIT 100`
    )
  }

  private containingStatement(wordCount: number): StatementSync {
    const key = String(wordCount)
    const cached = this.containingRankStmts.get(key)
    if (cached) return cached
    const everyWord = Array.from({ length: wordCount }, () => `(COALESCE(fold_url, url) LIKE ? ESCAPE '\\' OR COALESCE(fold_title, title) LIKE ? ESCAPE '\\')`).join(' AND ')
    const stmt = this.db.prepare(
      `SELECT url, title, visit_count AS visitCount, last_visit AS lastVisit FROM urls INDEXED BY urls_rank
       WHERE ${everyWord}
       ORDER BY visit_count DESC, last_visit DESC LIMIT ?`
    )
    if (wordCount <= MAX_CACHED_CONTAINING_WORDS) this.containingRankStmts.set(key, stmt)
    return stmt
  }

  search(query: string, limit = 100): HistoryEntry[] {
    if (this.isClosed() || limit <= 0) return []
    const trimmed = query.trim()
    const words = trimmed.split(/\s+/).filter(Boolean)
    if (!words.length) return []

    const foldedQuery = foldText(trimmed)
    const foldedWords = words.map(foldText).filter(Boolean)
    if (!foldedQuery || !foldedWords.length) return []

    const params = foldedWords.flatMap((word) => [containsLike(word), containsLike(word)])
    const containing = this.containingStatement(foldedWords.length).all(...params, limit) as unknown as HistoryEntry[]
    if (containing.length < limit) {
      const starting = containing.filter((entry) => matchesStart(entry, foldedQuery))
      return mergeSearchResults(starting, containing)
    }
    const starting = this.startingRankStmt.all(`${escapeLike(foldedQuery)}%`) as unknown as HistoryEntry[]
    return mergeSearchResults(starting, containing)
  }
}
