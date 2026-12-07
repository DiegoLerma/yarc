import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { performance } from 'node:perf_hooks'
import { foldText, foldedOrNull } from '../../shared/text.ts'
import type { HistoryEntry } from './history.ts'
import { logError } from './log.ts'

/** Prefixed to indexed titles so even 1- and 2-character start-of-title queries form a 3-char FTS5 trigram. */
const FTS_TITLE_SENTINEL = '\x01\x01'
/** Above this many FTS5 matches, walking the rank-ordered index stops sooner than fetching and sorting all hits. */
const FTS_PROBE_LIMIT = 1500
const BACKFILL_BATCH = 200
const BACKFILL_MIN_DELAY_MS = 25
const BACKFILL_MAX_DELAY_MS = 200
const BACKFILL_TARGET_MS = 8
const MAX_CACHED_CONTAINING_WORDS = 12

export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (match) => `\\${match}`)
}

export function containsLike(text: string): string {
  return `%${escapeLike(text)}%`
}

function ftsPhrase(text: string): string {
  return `"${text.replaceAll('"', '""')}"`
}

function ftsCodePointLength(text: string): number {
  const folded = foldText(text)
  return [...folded].length
}

function matchesStart(entry: HistoryEntry, foldedQuery: string): boolean {
  if (foldText(entry.title).startsWith(foldedQuery)) return true
  const noScheme = foldText(entry.url).replace(/^https?:\/\//, '')
  return noScheme.startsWith(foldedQuery) || (noScheme.startsWith('www.') && noScheme.startsWith(foldedQuery, 4))
}

function matchesAllWords(entry: HistoryEntry, foldedWords: string[]): boolean {
  const foldedUrl = foldText(entry.url)
  const foldedTitle = foldText(entry.title)
  return foldedWords.every((word) => foldedUrl.includes(word) || foldedTitle.includes(word))
}

export class HistorySearchIndex {
  private readonly db: DatabaseSync
  private readonly runTransaction: (work: () => void) => void
  private readonly isClosed: () => boolean
  private ready = false
  private backfillTimer: ReturnType<typeof setTimeout> | undefined
  private backfillCursor = ''
  private startingRankStmt: StatementSync
  private ftsBroadStmt!: StatementSync
  private ftsJoinStmt!: StatementSync
  private containingRankStmts = new Map<string, StatementSync>()

  constructor(db: DatabaseSync, runTransaction: (work: () => void) => void, isClosed: () => boolean) {
    this.db = db
    this.runTransaction = runTransaction
    this.isClosed = isClosed
    // Standalone FTS5 plus an explicit url->rowid map keeps deletes O(log N) and immune to VACUUM rowid shifts.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS urls_fts_id (url TEXT PRIMARY KEY, id INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS urls_fold_dirty (url TEXT PRIMARY KEY) WITHOUT ROWID;
    `)
    this.createFtsTable()
    this.createTriggers()
    this.reconcileDirtyFolds()
    this.startingRankStmt = this.db.prepare(
      `SELECT url, title, visit_count AS visitCount, last_visit AS lastVisit FROM urls INDEXED BY urls_rank
       WHERE COALESCE(fold_title, title) LIKE ?1 ESCAPE '\\'
         OR COALESCE(fold_url, url) LIKE 'http://' || ?1 ESCAPE '\\'
         OR COALESCE(fold_url, url) LIKE 'https://' || ?1 ESCAPE '\\'
         OR COALESCE(fold_url, url) LIKE 'http://www.' || ?1 ESCAPE '\\'
         OR COALESCE(fold_url, url) LIKE 'https://www.' || ?1 ESCAPE '\\'
       ORDER BY visit_count DESC, last_visit DESC LIMIT 100`
    )
    this.prepareFtsStatements()

    const version = (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    if (version >= 2) {
      this.ready = true
      return
    }
    const unindexed = this.db.prepare('SELECT 1 FROM urls u WHERE NOT EXISTS (SELECT 1 FROM urls_fts_id map WHERE map.url = u.url) LIMIT 1').get()
    if (!unindexed) {
      this.db.exec('PRAGMA user_version = 2')
      this.ready = true
      return
    }
    this.scheduleBackfill(BACKFILL_MIN_DELAY_MS)
  }

  private createFtsTable(): void {
    this.db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS urls_fts USING fts5(url, title, tokenize='trigram remove_diacritics 1')")
    // Scrub deleted trigrams on user deletes/clears (automatic 1-year expiry pauses this to keep startup fast).
    this.db.exec("INSERT INTO urls_fts(urls_fts, rank) VALUES('secure-delete', 1)")
  }

  /** Temporarily pause FTS5 secure-delete during automatic 1-year expiry so daily pruning stays fast without rebuilding the index. */
  withoutSecureDelete(work: () => void): void {
    this.db.exec("INSERT INTO urls_fts(urls_fts, rank) VALUES('secure-delete', 0)")
    try {
      work()
    } finally {
      this.db.exec("INSERT INTO urls_fts(urls_fts, rank) VALUES('secure-delete', 1)")
    }
  }

  createTriggers(): void {
    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS urls_fts_insert AFTER INSERT ON urls BEGIN
        INSERT INTO urls_fts(url, title) VALUES (NEW.url, char(1, 1) || NEW.title);
        INSERT OR REPLACE INTO urls_fts_id(url, id) VALUES (NEW.url, last_insert_rowid());
      END;
      CREATE TRIGGER IF NOT EXISTS urls_fts_delete AFTER DELETE ON urls BEGIN
        DELETE FROM urls_fts WHERE rowid = (SELECT id FROM urls_fts_id WHERE url = OLD.url);
        DELETE FROM urls_fts_id WHERE url = OLD.url;
        DELETE FROM urls_fold_dirty WHERE url = OLD.url;
      END;
      CREATE TRIGGER IF NOT EXISTS urls_fts_update AFTER UPDATE OF url, title ON urls
        WHEN OLD.url IS NOT NEW.url OR OLD.title IS NOT NEW.title BEGIN
        DELETE FROM urls_fts WHERE rowid = (SELECT id FROM urls_fts_id WHERE url = OLD.url);
        DELETE FROM urls_fts_id WHERE url = OLD.url;
        INSERT INTO urls_fts(url, title) VALUES (NEW.url, char(1, 1) || NEW.title);
        INSERT OR REPLACE INTO urls_fts_id(url, id) VALUES (NEW.url, last_insert_rowid());
      END;
      CREATE TRIGGER IF NOT EXISTS urls_fold_dirty_insert AFTER INSERT ON urls
        WHEN (NEW.fold_title IS NULL AND NEW.title GLOB '*[^' || char(1) || '-' || char(127) || ']*')
          OR (NEW.fold_url IS NULL AND NEW.url GLOB '*[^' || char(1) || '-' || char(127) || ']*') BEGIN
        INSERT OR IGNORE INTO urls_fold_dirty(url) VALUES (NEW.url);
      END;
      CREATE TRIGGER IF NOT EXISTS urls_fold_dirty_update AFTER UPDATE OF url, title ON urls
        WHEN (OLD.title IS NOT NEW.title AND OLD.fold_title IS NEW.fold_title AND (NEW.fold_title IS NOT NULL OR NEW.title GLOB '*[^' || char(1) || '-' || char(127) || ']*'))
          OR (OLD.url IS NOT NEW.url AND OLD.fold_url IS NEW.fold_url AND (NEW.fold_url IS NOT NULL OR NEW.url GLOB '*[^' || char(1) || '-' || char(127) || ']*')) BEGIN
        INSERT OR IGNORE INTO urls_fold_dirty(url) VALUES (NEW.url);
      END;
    `)
  }

  dropTriggers(): void {
    this.db.exec(`
      DROP TRIGGER IF EXISTS urls_fts_insert;
      DROP TRIGGER IF EXISTS urls_fts_delete;
      DROP TRIGGER IF EXISTS urls_fts_update;
      DROP TRIGGER IF EXISTS urls_fold_dirty_insert;
      DROP TRIGGER IF EXISTS urls_fold_dirty_update;
    `)
  }

  private reconcileDirtyFolds(): void {
    const dirty = this.db
      .prepare(
        `SELECT u.url, u.title, u.fold_url AS foldUrl, u.fold_title AS foldTitle
         FROM urls_fold_dirty dirty JOIN urls u ON u.url = dirty.url`
      )
      .all() as { url: string; title: string; foldUrl: string | null; foldTitle: string | null }[]
    if (!dirty.length) {
      this.db.exec('DELETE FROM urls_fold_dirty')
      return
    }
    const updateFold = this.db.prepare('UPDATE urls SET fold_url = ?, fold_title = ? WHERE url = ?')
    this.runTransaction(() => {
      for (const row of dirty) {
        const foldUrl = foldedOrNull(row.url)
        const foldTitle = foldedOrNull(row.title)
        if (foldUrl !== row.foldUrl || foldTitle !== row.foldTitle) updateFold.run(foldUrl, foldTitle, row.url)
      }
      this.db.exec('DELETE FROM urls_fold_dirty')
    })
  }

  private prepareFtsStatements(): void {
    this.ftsBroadStmt = this.db.prepare('SELECT 1 FROM urls_fts WHERE urls_fts MATCH ? LIMIT 1 OFFSET ?')
    this.ftsJoinStmt = this.db.prepare(
      `SELECT u.url, u.title, u.visit_count AS visitCount, u.last_visit AS lastVisit
       FROM urls_fts f JOIN urls u ON u.url = f.url
       WHERE urls_fts MATCH ?
       ORDER BY u.visit_count DESC, u.last_visit DESC`
    )
  }

  reset(hasRemainingRows: boolean): void {
    this.dropTriggers()
    this.db.exec('DROP TABLE IF EXISTS urls_fts; DELETE FROM urls_fts_id; DELETE FROM urls_fold_dirty;')
    this.createFtsTable()
    this.createTriggers()
    this.prepareFtsStatements()
    this.db.exec(hasRemainingRows ? 'PRAGMA user_version = 1' : 'PRAGMA user_version = 2')
  }

  syncState(): void {
    const version = (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    if (version >= 2) {
      this.stopBackfill()
      this.ready = true
      this.backfillCursor = ''
    } else {
      this.ready = false
      this.backfillCursor = ''
      this.scheduleBackfill(BACKFILL_MIN_DELAY_MS)
    }
  }

  syncBulkImport(touched: Set<string>): void {
    if (!touched.size) return
    const hasIndexedRows = !!this.db.prepare('SELECT 1 FROM urls_fts_id LIMIT 1').get()
    if (!hasIndexedRows && this.ready) {
      this.db.exec(`
        INSERT INTO urls_fts(url, title) SELECT url, char(1, 1) || title FROM urls;
        INSERT INTO urls_fts_id(url, id) SELECT url, rowid FROM urls_fts;
      `)
      return
    }
    const selectUrl = this.db.prepare('SELECT title FROM urls WHERE url = ?')
    const selectMap = this.db.prepare('SELECT id FROM urls_fts_id WHERE url = ?')
    const selectFtsTitle = this.db.prepare('SELECT title FROM urls_fts WHERE rowid = ?')
    const deleteFts = this.db.prepare('DELETE FROM urls_fts WHERE rowid = ?')
    const insertFts = this.db.prepare('INSERT INTO urls_fts(url, title) VALUES (?, ?)')
    const upsertMap = this.db.prepare('INSERT OR REPLACE INTO urls_fts_id(url, id) VALUES (?, ?)')
    for (const url of touched) {
      const row = selectUrl.get(url) as { title: string } | undefined
      if (!row) continue
      const sentinelTitle = `${FTS_TITLE_SENTINEL}${row.title}`
      const existing = selectMap.get(url) as { id: number } | undefined
      if (existing) {
        const indexed = selectFtsTitle.get(existing.id) as { title: string } | undefined
        if (indexed?.title === sentinelTitle) continue
        deleteFts.run(existing.id)
        const inserted = insertFts.run(url, sentinelTitle)
        upsertMap.run(url, Number(inserted.lastInsertRowid))
      } else if (this.ready) {
        const inserted = insertFts.run(url, sentinelTitle)
        upsertMap.run(url, Number(inserted.lastInsertRowid))
      } else {
        this.backfillCursor = ''
      }
    }
  }

  stopBackfill(): void {
    if (!this.backfillTimer) return
    clearTimeout(this.backfillTimer)
    this.backfillTimer = undefined
  }

  private scheduleBackfill(delayMs: number): void {
    if (this.isClosed() || this.ready || this.backfillTimer) return
    this.backfillTimer = setTimeout(() => {
      this.backfillTimer = undefined
      this.backfillStep()
    }, delayMs)
    this.backfillTimer.unref?.()
  }

  private backfillStep(): void {
    if (this.isClosed() || this.ready) return
    try {
      const started = performance.now()
      const rows = this.db
        .prepare(
          `SELECT u.url, u.title, u.fold_url AS foldUrl, u.fold_title AS foldTitle FROM urls u
           WHERE u.url > ? AND NOT EXISTS (SELECT 1 FROM urls_fts_id map WHERE map.url = u.url)
           ORDER BY u.url LIMIT ?`
        )
        .all(this.backfillCursor, BACKFILL_BATCH) as { url: string; title: string; foldUrl: string | null; foldTitle: string | null }[]
      if (!rows.length) {
        if (this.backfillCursor !== '') {
          const remaining = this.db.prepare('SELECT 1 FROM urls u WHERE NOT EXISTS (SELECT 1 FROM urls_fts_id map WHERE map.url = u.url) LIMIT 1').get()
          if (remaining) {
            this.backfillCursor = ''
            this.scheduleBackfill(BACKFILL_MIN_DELAY_MS)
            return
          }
        }
        this.db.exec('PRAGMA user_version = 2')
        this.ready = true
        this.backfillCursor = ''
        return
      }
      const updateFold = this.db.prepare('UPDATE urls SET fold_url = ?, fold_title = ? WHERE url = ?')
      const insertFts = this.db.prepare('INSERT INTO urls_fts(url, title) VALUES (?, ?)')
      const insertId = this.db.prepare('INSERT OR REPLACE INTO urls_fts_id(url, id) VALUES (?, ?)')
      this.runTransaction(() => {
        for (const row of rows) {
          const foldUrl = foldedOrNull(row.url)
          const foldTitle = foldedOrNull(row.title)
          if (foldUrl !== row.foldUrl || foldTitle !== row.foldTitle) updateFold.run(foldUrl, foldTitle, row.url)
          const inserted = insertFts.run(row.url, `${FTS_TITLE_SENTINEL}${row.title}`)
          insertId.run(row.url, Number(inserted.lastInsertRowid))
        }
      })
      this.backfillCursor = rows[rows.length - 1].url
      const elapsed = performance.now() - started
      const nextDelay = elapsed > BACKFILL_TARGET_MS ? Math.min(BACKFILL_MAX_DELAY_MS, Math.round(elapsed * 4)) : BACKFILL_MIN_DELAY_MS
      this.scheduleBackfill(nextDelay)
    } catch (err) {
      logError('history search backfill', err)
    }
  }

  private containingStatement(wordCount: number, withRaw = false): StatementSync {
    const cacheKey = `${wordCount}:${withRaw ? 1 : 0}`
    const cached = this.containingRankStmts.get(cacheKey)
    if (cached) return cached
    const wordClause = withRaw
      ? `(COALESCE(fold_url, url) LIKE ? ESCAPE '\\' OR COALESCE(fold_title, title) LIKE ? ESCAPE '\\' OR COALESCE(fold_url, url) LIKE ? ESCAPE '\\' OR COALESCE(fold_title, title) LIKE ? ESCAPE '\\')`
      : `(COALESCE(fold_url, url) LIKE ? ESCAPE '\\' OR COALESCE(fold_title, title) LIKE ? ESCAPE '\\')`
    const everyWord = Array.from({ length: wordCount }, () => wordClause).join(' AND ')
    const stmt = this.db.prepare(
      `SELECT url, title, visit_count AS visitCount, last_visit AS lastVisit FROM urls INDEXED BY urls_rank
       WHERE ${everyWord}
       ORDER BY visit_count DESC, last_visit DESC LIMIT ?`
    )
    if (wordCount <= MAX_CACHED_CONTAINING_WORDS) this.containingRankStmts.set(cacheKey, stmt)
    return stmt
  }

  search(query: string, limit = 100): HistoryEntry[] {
    if (this.isClosed()) return []
    const trimmed = query.trim()
    const words = trimmed.split(/\s+/).filter(Boolean)
    if (!words.length) return []

    const canUseFts = this.ready && !trimmed.includes('\x01') && !trimmed.includes('\x00')
    const foldedQuery = foldText(trimmed)
    const foldedWords = words.map(foldText).filter(Boolean)
    if (!foldedQuery || !foldedWords.length) return []
    const ftsWords = words.filter((word) => ftsCodePointLength(word) >= 3)
    const probeLimit = Math.max(FTS_PROBE_LIMIT, limit)

    // Selective 3+-char queries resolve both starting and containing in a single FTS5 lookup.
    if (canUseFts && ftsWords.length > 0) {
      const expr = ftsWords.map(ftsPhrase).join(' ')
      if (!this.ftsBroadStmt.get(expr, probeLimit)) {
        const fetched = this.ftsJoinStmt.all(expr) as unknown as HistoryEntry[]
        const matched = ftsWords.length === foldedWords.length ? fetched : fetched.filter((entry) => matchesAllWords(entry, foldedWords))
        const starting = matched.filter((entry) => matchesStart(entry, foldedQuery)).slice(0, 100)
        const containing = matched.slice(0, limit)
        return mergeSearchResults(starting, containing)
      }
    }

    const starting = this.searchStarting(trimmed, foldedQuery, canUseFts, probeLimit)
    const containing = this.searchContaining(words, foldedWords, limit)
    return mergeSearchResults(starting, containing)
  }

  private searchContaining(words: string[], foldedWords: string[], limit: number): HistoryEntry[] {
    const withRaw = !this.ready && words.some((word) => foldedOrNull(word) !== null)
    const params = withRaw
      ? words.flatMap((word, index) => [containsLike(foldedWords[index]), containsLike(foldedWords[index]), containsLike(word), containsLike(word)])
      : foldedWords.flatMap((word) => [containsLike(word), containsLike(word)])
    return this.containingStatement(foldedWords.length, withRaw).all(...params, limit) as unknown as HistoryEntry[]
  }

  private searchStarting(trimmed: string, foldedQuery: string, canUseFts: boolean, probeLimit: number): HistoryEntry[] {
    if (canUseFts && ftsCodePointLength(trimmed) >= 1) {
      const startExpr = [
        `{title}: ${ftsPhrase(`${FTS_TITLE_SENTINEL}${trimmed}`)}`,
        `{url}: ${ftsPhrase(`http://${trimmed}`)}`,
        `{url}: ${ftsPhrase(`https://${trimmed}`)}`,
        `{url}: ${ftsPhrase(`http://www.${trimmed}`)}`,
        `{url}: ${ftsPhrase(`https://www.${trimmed}`)}`
      ].join(' OR ')
      if (!this.ftsBroadStmt.get(startExpr, probeLimit)) {
        return (this.ftsJoinStmt.all(startExpr) as unknown as HistoryEntry[]).filter((entry) => matchesStart(entry, foldedQuery)).slice(0, 100)
      }
    }
    const foldedMatches = this.startingRankStmt.all(`${escapeLike(foldedQuery)}%`) as unknown as HistoryEntry[]
    if (!this.ready && foldedOrNull(trimmed) !== null) {
      const rawMatches = this.startingRankStmt.all(`${escapeLike(trimmed)}%`) as unknown as HistoryEntry[]
      return mergeSearchResults(foldedMatches, rawMatches)
        .sort((first, second) => second.visitCount - first.visitCount || second.lastVisit - first.lastVisit)
        .slice(0, 100)
    }
    return foldedMatches
  }
}

function mergeSearchResults(starting: HistoryEntry[], containing: HistoryEntry[]): HistoryEntry[] {
  const seen = new Set(starting.map((entry) => entry.url))
  return [...starting, ...containing.filter((entry) => !seen.has(entry.url))]
}
