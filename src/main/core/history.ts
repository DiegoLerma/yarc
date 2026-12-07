import { chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import type { SyncRecord } from '../../shared/sync'

export interface HistoryEntry {
  url: string
  title: string
  visitCount: number
  lastVisit: number
}

export type RecentVisit = HistoryEntry & { time: number; device: string }

export interface ImportedVisit {
  url: string
  title: string
  time: number
}

const KEEP_FOR = 365 * 864e5
const NON_ASCII = /[^\x00-\x7f]/
/** Prefixed to indexed titles so even 1- and 2-character start-of-title queries form a 3-char FTS5 trigram. */
const FTS_TITLE_SENTINEL = '\x01\x01'
/** Above this many FTS5 matches, walking the rank-ordered covering index stops sooner than fetching and sorting all hits. */
const FTS_PROBE_LIMIT = 1500
const BACKFILL_BATCH = 250
const BACKFILL_DELAY_MS = 5
const BULK_IMPORT_THRESHOLD = 500
const MAX_CACHED_CONTAINING_WORDS = 12

/** Lowercase and strip combining diacritics, matching SQLite FTS5's remove_diacritics 1. */
export function foldText(text: string): string {
  const lowered = text.toLowerCase()
  return NON_ASCII.test(lowered) ? lowered.normalize('NFD').replace(/\p{Diacritic}/gu, '') : lowered
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (match) => `\\${match}`)
}

/** For LIKE … ESCAPE '\\'. */
function contains(text: string): string {
  return `%${escapeLike(text)}%`
}

function ftsPhrase(text: string): string {
  return `"${text.replaceAll('"', '""')}"`
}

function ftsCodePointLength(text: string): number {
  if (!NON_ASCII.test(text)) return text.length
  const base = text.normalize('NFD').replace(/\p{Diacritic}/gu, '')
  let count = 0
  for (const _char of base) count++
  return count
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

export interface Outbox {
  records: DistributiveOmit<SyncRecord, 'seq'>[]
  visitIds: number[]
  lastEventId: number
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** A device whose clock is further ahead than this still syncs, but can't drag this computer's timestamps along. */
export const MAX_CLOCK_SKEW = 24 * 3600_000

/** The tombstone key for "cleared before": real keys are http(s) URLs. */
const CLEAR = ''

export class History {
  private db: DatabaseSync
  /** Pages can still report navigations while the app quits. */
  private closed = false
  private linked = false
  private ftsReady = false
  private backfillTimer: ReturnType<typeof setTimeout> | undefined
  private backfillCursor = ''
  private visitUrlStmt: StatementSync
  private visitRowStmt: StatementSync
  private setTitleStmt: StatementSync
  private startingRankStmt: StatementSync
  private ftsBroadStmt: StatementSync
  private ftsJoinStmt: StatementSync
  private ftsJoinLimitStmt: StatementSync
  private containingRankStmts = new Map<number, StatementSync>()
  onChange: (() => void) | undefined

  /** Without a folder (incognito), it lives in memory. */
  constructor(dir: string | undefined, now = Date.now()) {
    if (dir) mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = dir ? join(dir, 'history.sqlite') : ':memory:'
    this.db = new DatabaseSync(file)
    // SQLite creates it with the default, usually world-readable, mode.
    if (dir) chmodSync(file, 0o600)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS urls (
        url TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        visit_count INTEGER NOT NULL DEFAULT 0,
        last_visit INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY, url TEXT NOT NULL, time INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS visits_time ON visits(time);
      CREATE INDEX IF NOT EXISTS urls_last ON urls(last_visit);
      CREATE INDEX IF NOT EXISTS urls_rank ON urls(visit_count DESC, last_visit DESC, url, title);
    `)
    const columns = this.db.prepare('PRAGMA table_info(visits)').all() as { name: string }[]
    // synced: 0 = made here and not in the sync folder yet, 1 = in the folder (sent, or received from another device).
    if (!columns.some((column) => column.name === 'synced')) this.db.exec('ALTER TABLE visits ADD COLUMN synced INTEGER NOT NULL DEFAULT 0')
    // device: the sync device a received visit came from, '' for a visit made (or imported) here.
    if (!columns.some((column) => column.name === 'device')) this.db.exec("ALTER TABLE visits ADD COLUMN device TEXT NOT NULL DEFAULT ''")
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS visits_device ON visits(device, time);
      CREATE INDEX IF NOT EXISTS visits_unsynced ON visits(id) WHERE synced = 0;
      CREATE INDEX IF NOT EXISTS visits_url ON visits(url);
      CREATE TABLE IF NOT EXISTS sync_events (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL, time INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sync_tombstones (url TEXT PRIMARY KEY, time INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sync_cursors (device TEXT PRIMARY KEY, seq INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sync_files (name TEXT PRIMARY KEY, last INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sync_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `)
    this.removeDuplicateVisits()
    this.prune(now)
    this.initSearchIndex()
    this.visitUrlStmt = this.db.prepare(
      `INSERT INTO urls (url, title, visit_count, last_visit) VALUES (?, ?, 1, ?)
       ON CONFLICT(url) DO UPDATE SET visit_count = visit_count + 1, last_visit = excluded.last_visit,
         title = CASE WHEN excluded.title != '' THEN excluded.title ELSE urls.title END`
    )
    this.visitRowStmt = this.db.prepare('INSERT OR IGNORE INTO visits (url, time) VALUES (?, ?)')
    this.setTitleStmt = this.db.prepare('UPDATE urls SET title = ? WHERE url = ? AND title != ?')
    this.startingRankStmt = this.db.prepare(
      `SELECT url, title, visit_count AS visitCount, last_visit AS lastVisit FROM urls INDEXED BY urls_rank
       WHERE title LIKE ?1 ESCAPE '\\' OR url LIKE 'http://' || ?1 ESCAPE '\\' OR url LIKE 'https://' || ?1 ESCAPE '\\'
         OR url LIKE 'http://www.' || ?1 ESCAPE '\\' OR url LIKE 'https://www.' || ?1 ESCAPE '\\'
       ORDER BY visit_count DESC, last_visit DESC LIMIT 100`
    )
    this.ftsBroadStmt = this.db.prepare('SELECT 1 FROM urls_fts WHERE urls_fts MATCH ? LIMIT 1 OFFSET ?')
    this.ftsJoinStmt = this.db.prepare(
      `SELECT u.url, u.title, u.visit_count AS visitCount, u.last_visit AS lastVisit
       FROM urls_fts f JOIN urls u ON u.url = f.url
       WHERE urls_fts MATCH ?
       ORDER BY u.visit_count DESC, u.last_visit DESC`
    )
    this.ftsJoinLimitStmt = this.db.prepare(
      `SELECT u.url, u.title, u.visit_count AS visitCount, u.last_visit AS lastVisit
       FROM urls_fts f JOIN urls u ON u.url = f.url
       WHERE urls_fts MATCH ?
       ORDER BY u.visit_count DESC, u.last_visit DESC LIMIT ?`
    )
  }

  get searchIndexReady(): boolean {
    return this.ftsReady
  }

  private initSearchIndex(): void {
    // Standalone FTS5 plus an explicit url->rowid map keeps deletes O(log N) and immune to VACUUM rowid shifts.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS urls_fts_id (url TEXT PRIMARY KEY, id INTEGER NOT NULL);
      CREATE VIRTUAL TABLE IF NOT EXISTS urls_fts USING fts5(url, title, tokenize='trigram remove_diacritics 1');
    `)
    this.createFtsTriggers()
    const version = (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    if (version >= 2) {
      this.ftsReady = true
      return
    }
    const unindexed = this.db.prepare('SELECT 1 FROM urls u WHERE NOT EXISTS (SELECT 1 FROM urls_fts_id map WHERE map.url = u.url) LIMIT 1').get()
    if (!unindexed) {
      this.db.exec('PRAGMA user_version = 2')
      this.ftsReady = true
      return
    }
    this.scheduleBackfill()
  }

  private createFtsTriggers(): void {
    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS urls_fts_insert AFTER INSERT ON urls BEGIN
        INSERT INTO urls_fts(url, title) VALUES (NEW.url, char(1, 1) || NEW.title);
        INSERT OR REPLACE INTO urls_fts_id(url, id) VALUES (NEW.url, last_insert_rowid());
      END;
      CREATE TRIGGER IF NOT EXISTS urls_fts_delete AFTER DELETE ON urls BEGIN
        DELETE FROM urls_fts WHERE rowid = (SELECT id FROM urls_fts_id WHERE url = OLD.url);
        DELETE FROM urls_fts_id WHERE url = OLD.url;
      END;
      CREATE TRIGGER IF NOT EXISTS urls_fts_update AFTER UPDATE OF url, title ON urls
        WHEN OLD.url IS NOT NEW.url OR OLD.title IS NOT NEW.title BEGIN
        DELETE FROM urls_fts WHERE rowid = (SELECT id FROM urls_fts_id WHERE url = OLD.url);
        DELETE FROM urls_fts_id WHERE url = OLD.url;
        INSERT INTO urls_fts(url, title) VALUES (NEW.url, char(1, 1) || NEW.title);
        INSERT OR REPLACE INTO urls_fts_id(url, id) VALUES (NEW.url, last_insert_rowid());
      END;
    `)
  }

  private dropFtsTriggers(): void {
    this.db.exec(`
      DROP TRIGGER IF EXISTS urls_fts_insert;
      DROP TRIGGER IF EXISTS urls_fts_delete;
      DROP TRIGGER IF EXISTS urls_fts_update;
    `)
  }

  private scheduleBackfill(): void {
    if (this.closed || this.ftsReady || this.backfillTimer) return
    this.backfillTimer = setTimeout(() => {
      this.backfillTimer = undefined
      this.backfillStep()
    }, BACKFILL_DELAY_MS)
    this.backfillTimer.unref()
  }

  private stopBackfill(): void {
    if (!this.backfillTimer) return
    clearTimeout(this.backfillTimer)
    this.backfillTimer = undefined
  }

  private backfillStep(): void {
    if (this.closed || this.ftsReady) return
    const rows = this.db
      .prepare(
        `SELECT u.url, u.title FROM urls u
         WHERE u.url > ? AND NOT EXISTS (SELECT 1 FROM urls_fts_id map WHERE map.url = u.url)
         ORDER BY u.url LIMIT ?`
      )
      .all(this.backfillCursor, BACKFILL_BATCH) as { url: string; title: string }[]
    if (!rows.length) {
      if (this.backfillCursor !== '') {
        const remaining = this.db.prepare('SELECT 1 FROM urls u WHERE NOT EXISTS (SELECT 1 FROM urls_fts_id map WHERE map.url = u.url) LIMIT 1').get()
        if (remaining) {
          this.backfillCursor = ''
          this.scheduleBackfill()
          return
        }
      }
      this.db.exec('PRAGMA user_version = 2')
      this.ftsReady = true
      this.backfillCursor = ''
      return
    }
    const insertFts = this.db.prepare('INSERT INTO urls_fts(url, title) VALUES (?, ?)')
    const insertId = this.db.prepare('INSERT OR REPLACE INTO urls_fts_id(url, id) VALUES (?, ?)')
    this.transaction(() => {
      for (const row of rows) {
        const result = insertFts.run(row.url, `${FTS_TITLE_SENTINEL}${row.title}`)
        insertId.run(row.url, Number(result.lastInsertRowid))
      }
    })
    this.backfillCursor = rows[rows.length - 1].url
    this.scheduleBackfill()
  }

  private containingStatement(wordCount: number): StatementSync {
    const cached = this.containingRankStmts.get(wordCount)
    if (cached) return cached
    const everyWord = Array.from({ length: wordCount }, () => `(url LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\')`).join(' AND ')
    const stmt = this.db.prepare(
      `SELECT url, title, visit_count AS visitCount, last_visit AS lastVisit FROM urls INDEXED BY urls_rank
       WHERE ${everyWord}
       ORDER BY visit_count DESC, last_visit DESC LIMIT ?`
    )
    if (wordCount <= MAX_CACHED_CONTAINING_WORDS) this.containingRankStmts.set(wordCount, stmt)
    return stmt
  }

  /** Once: before visits were unique, importing a browser again added all its history a second time. */
  private removeDuplicateVisits(): void {
    if ((this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version >= 1) return
    this.transaction(() =>
      this.db.exec(`
        UPDATE urls SET visit_count = MAX(1, visit_count - d.extra)
          FROM (SELECT url, COUNT(*) - COUNT(DISTINCT time) AS extra FROM visits GROUP BY url) d
          WHERE d.url = urls.url AND d.extra > 0;
        DELETE FROM visits WHERE id NOT IN (SELECT MIN(id) FROM visits GROUP BY url, time);
        CREATE UNIQUE INDEX visits_url_time ON visits(url, time);
        PRAGMA user_version = 1;
      `)
    )
  }

  private prune(now: number): void {
    const before = now - KEEP_FOR
    this.db.prepare('DELETE FROM visits WHERE time < ?').run(before)
    this.db.prepare('DELETE FROM urls WHERE last_visit < ? AND url NOT IN (SELECT url FROM visits)').run(before)
  }

  /** Never earlier than anything merged from another device, so a change made here after seeing its deletion sorts after it even if this clock runs behind. */
  now(): number {
    return Math.max(Date.now(), Number(this.meta('clock') ?? 0) + 1)
  }

  visit(url: string, title: string, time = this.now()): void {
    if (this.closed || !/^https?:/.test(url)) return
    this.visitUrlStmt.run(url, title, time)
    this.visitRowStmt.run(url, time)
    this.onChange?.()
  }

  setTitle(url: string, title: string): void {
    if (!title || this.closed) return
    const changed = this.setTitleStmt.run(title, url, title).changes > 0
    if (!changed || !this.linked) return
    this.db.prepare(`DELETE FROM sync_events WHERE kind = 'title' AND url = ?`).run(url)
    this.queue('title', url, title, this.now())
  }

  /** Pages starting with the query come first, then the most visited; the caller ranks them. */
  search(query: string, limit = 100): HistoryEntry[] {
    if (this.closed) return []
    const trimmed = query.trim()
    const words = trimmed.split(/\s+/).filter(Boolean)
    if (!words.length) return []
    const canUseFts = this.ftsReady && !trimmed.includes('\x01') && !trimmed.includes('\x00')
    const foldedQuery = foldText(trimmed)
    const foldedWords = words.map(foldText)
    const ftsWords = words.filter((word) => ftsCodePointLength(word) >= 3)
    const probeLimit = Math.max(FTS_PROBE_LIMIT, limit)

    let starting: HistoryEntry[] | undefined
    let containing: HistoryEntry[] | undefined
    let ftsContainingExpr: string | undefined

    if (canUseFts && ftsWords.length > 0) {
      ftsContainingExpr = ftsWords.map(ftsPhrase).join(' ')
      if (!this.ftsBroadStmt.get(ftsContainingExpr, probeLimit)) {
        const fetched = this.ftsJoinStmt.all(ftsContainingExpr) as unknown as HistoryEntry[]
        const matched = ftsWords.length === words.length ? fetched : fetched.filter((entry) => matchesAllWords(entry, foldedWords))
        starting = matched.filter((entry) => matchesStart(entry, foldedQuery)).slice(0, 100)
        containing = matched.slice(0, limit)
      }
    }

    if (!starting) {
      let startExpr: string | undefined
      if (canUseFts && ftsCodePointLength(trimmed) >= 1) {
        startExpr = [
          `{title}: ${ftsPhrase(`${FTS_TITLE_SENTINEL}${trimmed}`)}`,
          `{url}: ${ftsPhrase(`http://${trimmed}`)}`,
          `{url}: ${ftsPhrase(`https://${trimmed}`)}`,
          `{url}: ${ftsPhrase(`http://www.${trimmed}`)}`,
          `{url}: ${ftsPhrase(`https://www.${trimmed}`)}`
        ].join(' OR ')
        if (!this.ftsBroadStmt.get(startExpr, probeLimit)) {
          starting = (this.ftsJoinStmt.all(startExpr) as unknown as HistoryEntry[]).filter((entry) => matchesStart(entry, foldedQuery)).slice(0, 100)
        }
      }
      if (!starting) {
        starting = this.startingRankStmt.all(`${escapeLike(trimmed)}%`) as unknown as HistoryEntry[]
        // SQLite LIKE is ASCII-only; if FTS saw >probeLimit matches and LIKE missed them, they matched via diacritic/case folding.
        if (starting.length < 100 && startExpr) {
          const folded = (this.ftsJoinStmt.all(startExpr) as unknown as HistoryEntry[]).filter((entry) => matchesStart(entry, foldedQuery)).slice(0, 100)
          if (folded.length > starting.length) starting = folded
        }
      }
    }

    if (!containing) {
      containing = this.containingStatement(words.length).all(...words.flatMap((word) => [contains(word), contains(word)]), limit) as unknown as HistoryEntry[]
      if (containing.length < limit && ftsContainingExpr && ftsWords.length === words.length) {
        const folded = this.ftsJoinLimitStmt.all(ftsContainingExpr, limit) as unknown as HistoryEntry[]
        if (folded.length > containing.length) containing = folded
      }
    }

    const seen = new Set(starting.map((entry) => entry.url))
    return [...starting, ...containing.filter((entry) => !seen.has(entry.url))]
  }

  /** `device`: only that device's visits ('' is this computer's); every device's without it. */
  recent(limit = 200, offset = 0, query = '', device?: string): RecentVisit[] {
    const like = contains(query)
    const fromDevice = device === undefined ? [] : [device]
    return this.db
      .prepare(
        `SELECT v.url, u.title, u.visit_count AS visitCount, u.last_visit AS lastVisit, v.time, v.device FROM visits v
         JOIN urls u ON u.url = v.url
         WHERE (? = '' OR v.url LIKE ? ESCAPE '\\' OR u.title LIKE ? ESCAPE '\\') ${fromDevice.length ? 'AND v.device = ?' : ''}
         ORDER BY v.time DESC LIMIT ? OFFSET ?`
      )
      .all(query, like, like, ...fromDevice, limit, offset) as unknown as RecentVisit[]
  }

  /** The other devices with visits here. */
  devices(): string[] {
    const rows = this.db.prepare("SELECT DISTINCT device FROM visits WHERE device != ''").all() as { device: string }[]
    return rows.map((row) => row.device)
  }

  /** Only visits that came from the sync folder and have no device yet; the caller leaves out the ones this computer made. */
  labelVisits(device: string, visits: { url: string; time: number }[]): void {
    const label = this.db.prepare("UPDATE visits SET device = ? WHERE url = ? AND time = ? AND device = '' AND synced = 1")
    this.transaction(() => {
      for (const visit of visits) label.run(device, visit.url, visit.time)
    })
  }

  /** Returns how many were new: a visit already here (same page, same moment) is skipped. */
  import(visits: ImportedVisit[]): number {
    const insert = this.db.prepare('INSERT OR IGNORE INTO visits (url, time) VALUES (?, ?)')
    const upsert = this.db.prepare(
      `INSERT INTO urls (url, title, visit_count, last_visit) VALUES (?, ?, 1, ?)
       ON CONFLICT(url) DO UPDATE SET visit_count = visit_count + 1,
         last_visit = MAX(last_visit, excluded.last_visit),
         title = CASE WHEN urls.title = '' THEN excluded.title ELSE urls.title END`
    )
    const bulk = visits.length > BULK_IMPORT_THRESHOLD
    let added = 0
    this.transaction(() => {
      if (bulk) this.dropFtsTriggers()
      for (const item of visits) {
        if (!/^https?:/.test(item.url) || !insert.run(item.url, item.time).changes) continue
        upsert.run(item.url, item.title, item.time)
        added++
      }
      if (bulk) {
        if (added > 0) this.syncFtsAfterBulkImport()
        this.createFtsTriggers()
      }
    })
    if (added) this.onChange?.()
    return added
  }

  private syncFtsAfterBulkImport(): void {
    // Drop any indexed entries whose empty title was filled in during import so they are re-indexed below.
    this.db.exec(`
      DELETE FROM urls_fts WHERE rowid IN (
        SELECT map.id FROM urls_fts_id map
        JOIN urls u ON u.url = map.url
        JOIN urls_fts f ON f.rowid = map.id
        WHERE f.title != char(1, 1) || u.title
      );
      DELETE FROM urls_fts_id WHERE NOT EXISTS (SELECT 1 FROM urls_fts f WHERE f.rowid = urls_fts_id.id);
    `)
    if (!this.ftsReady) {
      this.backfillCursor = ''
      return
    }
    const lastRowId = (this.db.prepare('SELECT COALESCE(MAX(rowid), 0) AS max FROM urls_fts').get() as { max: number }).max
    this.db.exec(`
      INSERT INTO urls_fts(url, title)
      SELECT u.url, char(1, 1) || u.title FROM urls u
      WHERE NOT EXISTS (SELECT 1 FROM urls_fts_id map WHERE map.url = u.url)
    `)
    this.db.prepare('INSERT OR IGNORE INTO urls_fts_id(url, id) SELECT url, rowid FROM urls_fts WHERE rowid > ?').run(lastRowId)
  }

  deleteUrl(url: string): void {
    this.transaction(() => {
      this.db.prepare('DELETE FROM visits WHERE url = ?').run(url)
      this.db.prepare('DELETE FROM urls WHERE url = ?').run(url)
      if (!this.linked) return
      const time = this.now()
      this.tombstone(url, time)
      this.db.prepare(`DELETE FROM sync_events WHERE kind = 'title' AND url = ?`).run(url)
      this.queue('delete', url, '', time)
    })
    this.onChange?.()
  }

  clear(): void {
    this.stopBackfill()
    this.transaction(() => {
      this.dropFtsTriggers()
      this.db.exec('DELETE FROM urls_fts; DELETE FROM urls_fts_id; DELETE FROM visits; DELETE FROM urls;')
      this.createFtsTriggers()
      if (!this.ftsReady) this.db.exec('PRAGMA user_version = 2')
      if (!this.linked) return
      const time = this.now()
      this.tombstone(CLEAR, time)
      this.db.exec(`DELETE FROM sync_events WHERE kind != 'clear'`)
      this.queue('clear', '', '', time)
    })
    this.ftsReady = true
    this.backfillCursor = ''
    this.onChange?.()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.stopBackfill()
    this.db.close()
  }

  get isClosed(): boolean {
    return this.closed
  }

  link(folderId: string): void {
    this.transaction(() => {
      if (this.meta('folder') !== folderId) {
        this.forgetSync()
        this.db.exec('UPDATE visits SET synced = 0')
        this.setMeta('folder', folderId)
      }
    })
    this.linked = true
  }

  unlink(): void {
    this.linked = false
    this.transaction(() => this.forgetSync())
  }

  private forgetSync(): void {
    this.db.exec('DELETE FROM sync_events; DELETE FROM sync_tombstones; DELETE FROM sync_cursors; DELETE FROM sync_files;')
    this.db.exec("DELETE FROM sync_meta WHERE key != 'folder'")
  }

  outbox(limit: number): Outbox {
    const visits = this.db
      .prepare(
        `SELECT v.id, v.url, v.time, u.title FROM visits v LEFT JOIN urls u ON u.url = v.url
         WHERE v.synced = 0 ORDER BY v.id LIMIT ?`
      )
      .all(limit) as { id: number; url: string; time: number; title: string | null }[]
    const events = this.db.prepare('SELECT id, kind, url, title, time FROM sync_events ORDER BY id LIMIT ?').all(Math.max(0, limit - visits.length)) as {
      id: number
      kind: 'title' | 'delete' | 'clear'
      url: string
      title: string
      time: number
    }[]
    const records: Outbox['records'] = visits.map((visit) => ({ kind: 'visit', url: visit.url, title: visit.title ?? '', time: visit.time }))
    for (const event of events) {
      if (event.kind === 'title') records.push({ kind: 'title', url: event.url, title: event.title, time: event.time })
      else if (event.kind === 'delete') records.push({ kind: 'delete', url: event.url, time: event.time })
      else records.push({ kind: 'clear', time: event.time })
    }
    return { records, visitIds: visits.map((visit) => visit.id), lastEventId: events.at(-1)?.id ?? 0 }
  }

  markSent(outbox: Outbox): void {
    const mark = this.db.prepare('UPDATE visits SET synced = 1 WHERE id = ?')
    this.transaction(() => {
      for (const id of outbox.visitIds) mark.run(id)
      this.db.prepare('DELETE FROM sync_events WHERE id <= ?').run(outbox.lastEventId)
    })
  }

  cursor(device: string): number {
    const row = this.db.prepare('SELECT seq FROM sync_cursors WHERE device = ?').get(device) as { seq: number } | undefined
    return row?.seq ?? 0
  }

  /** The devices whose records were applied here. */
  receivedFrom(): string[] {
    const rows = this.db.prepare('SELECT device FROM sync_cursors WHERE seq > 0').all() as { device: string }[]
    return rows.map((row) => row.device)
  }

  readFiles(): Map<string, number> {
    const rows = this.db.prepare('SELECT name, last FROM sync_files').all() as { name: string; last: number }[]
    return new Map(rows.map((row) => [row.name, row.last]))
  }

  rememberFile(name: string, last: number): void {
    this.db.prepare('INSERT OR REPLACE INTO sync_files (name, last) VALUES (?, ?)').run(name, last)
  }

  forgetFiles(names: string[]): void {
    const del = this.db.prepare('DELETE FROM sync_files WHERE name = ?')
    for (const name of names) del.run(name)
  }

  applyRemote(device: string, records: SyncRecord[], last: number): void {
    if (this.closed) return
    let cursor = this.cursor(device)
    if (last <= cursor) return
    const upsertUrl = this.db.prepare(
      `INSERT INTO urls (url, title, visit_count, last_visit) VALUES (?, ?, 1, ?)
       ON CONFLICT(url) DO UPDATE SET visit_count = visit_count + 1,
         title = CASE WHEN excluded.title != '' AND excluded.last_visit >= urls.last_visit THEN excluded.title ELSE urls.title END,
         last_visit = MAX(urls.last_visit, excluded.last_visit)`
    )
    const sameVisit = this.db.prepare('SELECT 1 FROM visits WHERE time = ? AND url = ?')
    const insertVisit = this.db.prepare('INSERT INTO visits (url, time, synced, device) VALUES (?, ?, 1, ?)')
    const tombstoneTime = this.db.prepare('SELECT MAX(time) AS time FROM sync_tombstones WHERE url IN (?, ?)')
    let latest = 0
    // A device whose date is years ahead would otherwise remove every later visit, on every device.
    const horizon = Date.now() + MAX_CLOCK_SKEW
    const removedUntil = (time: number) => Math.min(time, horizon)
    this.transaction(() => {
      for (const record of records) {
        if (record.seq <= cursor) continue
        cursor = record.seq
        latest = Math.max(latest, record.time)
        switch (record.kind) {
          case 'visit': {
            if (!/^https?:/.test(record.url)) break
            const dead = (tombstoneTime.get(record.url, CLEAR) as { time: number | null }).time
            if (dead !== null && dead >= record.time) break
            if (sameVisit.get(record.time, record.url)) break
            upsertUrl.run(record.url, record.title, record.time)
            insertVisit.run(record.url, record.time, device)
            break
          }
          case 'title':
            if (record.title) this.db.prepare('UPDATE urls SET title = ? WHERE url = ? AND last_visit <= ?').run(record.title, record.url, record.time)
            break
          case 'delete':
            this.tombstone(record.url, removedUntil(record.time))
            this.db.prepare('DELETE FROM visits WHERE url = ? AND time <= ?').run(record.url, removedUntil(record.time))
            this.refreshUrl(record.url)
            break
          case 'clear':
            this.tombstone(CLEAR, removedUntil(record.time))
            this.db.prepare('DELETE FROM visits WHERE time <= ?').run(removedUntil(record.time))
            this.refreshAllUrls()
            break
        }
      }
      this.db.prepare('INSERT OR REPLACE INTO sync_cursors (device, seq) VALUES (?, ?)').run(device, last)
      // Another device's clock may run ahead: follow it, so local changes made after seeing its records sort after them.
      if (latest <= Date.now() + MAX_CLOCK_SKEW && latest > Number(this.meta('clock') ?? 0)) this.setMeta('clock', String(latest))
    })
  }

  tombstones(): { url: Map<string, number>; clear: number } {
    const rows = this.db.prepare('SELECT url, time FROM sync_tombstones').all() as { url: string; time: number }[]
    const url = new Map(rows.filter((row) => row.url !== CLEAR).map((row) => [row.url, row.time]))
    return { url, clear: rows.find((row) => row.url === CLEAR)?.time ?? 0 }
  }

  meta(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM sync_meta WHERE key = ?').get(key) as { value: string } | undefined
    return row?.value
  }

  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)').run(key, value)
  }

  private queue(kind: 'title' | 'delete' | 'clear', url: string, title: string, time: number): void {
    this.db.prepare('INSERT INTO sync_events (kind, url, title, time) VALUES (?, ?, ?, ?)').run(kind, url, title, time)
    this.onChange?.()
  }

  private tombstone(url: string, time: number): void {
    this.db.prepare('INSERT INTO sync_tombstones (url, time) VALUES (?, ?) ON CONFLICT(url) DO UPDATE SET time = MAX(time, excluded.time)').run(url, time)
  }

  private refreshUrl(url: string): void {
    const row = this.db.prepare('SELECT COUNT(*) AS count, MAX(time) AS last FROM visits WHERE url = ?').get(url) as { count: number; last: number | null }
    if (row.count === 0) this.db.prepare('DELETE FROM urls WHERE url = ?').run(url)
    else this.db.prepare('UPDATE urls SET visit_count = ?, last_visit = ? WHERE url = ?').run(row.count, row.last, url)
  }

  private refreshAllUrls(): void {
    this.db.exec(`
      DELETE FROM urls WHERE url NOT IN (SELECT url FROM visits);
      UPDATE urls SET visit_count = (SELECT COUNT(*) FROM visits v WHERE v.url = urls.url),
        last_visit = (SELECT MAX(time) FROM visits v WHERE v.url = urls.url);
    `)
  }

  private transaction(work: () => void): void {
    if (this.db.isTransaction) return work()
    this.db.exec('BEGIN')
    try {
      work()
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }
}
