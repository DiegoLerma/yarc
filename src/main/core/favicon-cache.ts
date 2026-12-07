import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs'
import { readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { walkPinned } from '../../shared/tree.ts'
import type { PersistedState } from '../../shared/types.ts'

export const FAVICON_URL_PREFIX = 'yarc://favicon/'
export const FAVICON_MAX_BYTES = 16_000
export const FAVICON_PRUNE_GRACE_MS = 7 * 24 * 3600_000

const MAX_MEMORY_ENTRIES = 512
const STALE_TEMP_MS = 3600_000
const FAVICON_KEY_PATTERN = /^([0-9a-f]{64})\.(png|ico|svg|webp|gif|jpg)$/
const DATA_IMAGE_PATTERN = /^data:(image\/[a-z0-9.+-]+)((?:;[^,]*)?),([\s\S]*)$/i

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  gif: 'image/gif',
  jpg: 'image/jpeg'
}

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
  'image/svg+xml': 'svg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg'
}

export interface CachedFavicon {
  mime: string
  body: Buffer
}

export function parseFaviconKey(key: string): { key: string; mime: string } | undefined {
  const match = FAVICON_KEY_PATTERN.exec(key)
  if (!match) return undefined
  return { key: `${match[1]}.${match[2]}`, mime: EXT_TO_MIME[match[2]] }
}

export function faviconKeyOf(url: string | undefined): string | undefined {
  if (!url?.startsWith(FAVICON_URL_PREFIX)) return undefined
  return parseFaviconKey(url.slice(FAVICON_URL_PREFIX.length))?.key
}

export function parseDataImageUrl(dataUrl: string): { mime: string; ext: string; body: Buffer } | undefined {
  const match = DATA_IMAGE_PATTERN.exec(dataUrl)
  if (!match) return undefined
  const rawMime = match[1].toLowerCase()
  const ext = MIME_TO_EXT[rawMime]
  if (!ext) return undefined
  const params = match[2].toLowerCase().split(';').filter(Boolean)
  const isBase64 = params.includes('base64')
  let body: Buffer
  if (isBase64) {
    body = Buffer.from(match[3], 'base64')
  } else {
    try {
      body = Buffer.from(decodeURIComponent(match[3]), 'utf8')
    } catch {
      body = Buffer.from(match[3], 'utf8')
    }
  }
  if (!body.length || body.length > FAVICON_MAX_BYTES) return undefined
  return { mime: EXT_TO_MIME[ext], ext, body }
}

/**
 * Keeps favicons as content-addressed files outside `state.json` and IPC snapshots.
 * Never instantiate for incognito windows: incognito keeps data URLs in memory only.
 */
export class FaviconCache {
  private readonly memory = new Map<string, CachedFavicon>()
  private readonly onDisk = new Set<string>()
  private readonly touchedDuringPrune = new Set<string>()
  private pruning = false
  private dirReady = false
  private nextTempSequence = 0
  readonly dir: string

  constructor(dir: string) {
    this.dir = dir
  }

  storeBuffer(mime: string, body: Buffer): string | undefined {
    const ext = MIME_TO_EXT[mime.toLowerCase()]
    if (!ext || !body.length || body.length > FAVICON_MAX_BYTES) return undefined
    const normalizedMime = EXT_TO_MIME[ext]
    const hash = createHash('sha256').update(body).digest('hex')
    const key = `${hash}.${ext}`
    if (this.pruning) this.touchedDuringPrune.add(key)
    if (!this.writeIfMissing(key, body)) return undefined
    this.remember(key, { mime: normalizedMime, body })
    return `${FAVICON_URL_PREFIX}${key}`
  }

  /** Replaces an allowlisted `data:image/...` URI with its `yarc://favicon/` URL, or returns the input unchanged. */
  storeDataUrl(favicon: string): string {
    if (!/^data:/i.test(favicon)) return favicon
    const parsed = parseDataImageUrl(favicon)
    if (!parsed) return favicon
    return this.storeBuffer(parsed.mime, parsed.body) ?? favicon
  }

  async read(key: string): Promise<CachedFavicon | undefined> {
    const parsed = parseFaviconKey(key)
    if (!parsed) return undefined
    const cached = this.recall(parsed.key)
    if (cached) return cached
    try {
      const body = await readFile(join(this.dir, parsed.key))
      if (!body.length || body.length > FAVICON_MAX_BYTES) return undefined
      const entry = { mime: parsed.mime, body }
      this.onDisk.add(parsed.key)
      this.remember(parsed.key, entry)
      return entry
    } catch {
      return undefined
    }
  }

  /** Re-hydrates a `yarc://favicon/` URL back to a self-contained `data:` URI for sync or portable canvases. */
  toDataUrl(favicon: string | undefined): string | undefined {
    if (!favicon) return undefined
    if (!favicon.startsWith(FAVICON_URL_PREFIX)) return favicon
    const parsed = parseFaviconKey(favicon.slice(FAVICON_URL_PREFIX.length))
    if (!parsed) return undefined
    const cached = this.recall(parsed.key)
    if (cached) return `data:${cached.mime};base64,${cached.body.toString('base64')}`
    try {
      const body = readFileSync(join(this.dir, parsed.key))
      if (!body.length || body.length > FAVICON_MAX_BYTES) return undefined
      const entry = { mime: parsed.mime, body }
      this.onDisk.add(parsed.key)
      this.remember(parsed.key, entry)
      return `data:${entry.mime};base64,${entry.body.toString('base64')}`
    } catch {
      return undefined
    }
  }

  /** Moves any inline `data:image/...` favicons in `state` into this cache. Returns whether anything changed. */
  externalizeState(state: PersistedState): boolean {
    let changed = false
    const visit = (item: { favicon?: string }): void => {
      if (!item.favicon || !/^data:/i.test(item.favicon)) return
      const next = this.storeDataUrl(item.favicon)
      if (next !== item.favicon) {
        item.favicon = next
        changed = true
      }
    }
    for (const profile of state.profiles) for (const favorite of profile.favorites) visit(favorite)
    for (const space of state.spaces) {
      for (const node of walkPinned(space.pinned)) if (node.kind === 'tab') visit(node)
      for (const tab of space.today) visit(tab)
    }
    for (const archived of state.archive) visit(archived)
    return changed
  }

  /** Re-embeds cached favicons into `state` as `data:` URIs (for rollback compatibility). */
  inlineState(state: PersistedState): boolean {
    let changed = false
    const visit = (item: { favicon?: string }): void => {
      if (!item.favicon?.startsWith(FAVICON_URL_PREFIX)) return
      const dataUrl = this.toDataUrl(item.favicon)
      if (dataUrl && dataUrl !== item.favicon) {
        item.favicon = dataUrl
        changed = true
      }
    }
    for (const profile of state.profiles) for (const favorite of profile.favorites) visit(favorite)
    for (const space of state.spaces) {
      for (const node of walkPinned(space.pinned)) if (node.kind === 'tab') visit(node)
      for (const tab of space.today) visit(tab)
    }
    for (const archived of state.archive) visit(archived)
    return changed
  }

  /** Removes unreferenced cache files older than `graceMs`, plus abandoned temp files. */
  async prune(referencedUrls: Iterable<string>, graceMs = FAVICON_PRUNE_GRACE_MS, now = Date.now()): Promise<number> {
    if (this.pruning) return 0
    this.pruning = true
    this.touchedDuringPrune.clear()
    try {
      const keep = new Set<string>()
      for (const url of referencedUrls) {
        const key = faviconKeyOf(url)
        if (key) keep.add(key)
      }
      let names: string[]
      try {
        names = await readdir(this.dir)
      } catch {
        return 0
      }
      let removed = 0
      for (const name of names) {
        const filePath = join(this.dir, name)
        if (name.endsWith('.tmp')) {
          try {
            const info = await stat(filePath)
            if (now - info.mtimeMs > STALE_TEMP_MS) await rm(filePath, { force: true })
          } catch {}
          continue
        }
        if (!parseFaviconKey(name) || keep.has(name) || this.touchedDuringPrune.has(name)) continue
        try {
          const info = await stat(filePath)
          if (now - info.mtimeMs <= graceMs || this.touchedDuringPrune.has(name)) continue
          this.onDisk.delete(name)
          await rm(filePath, { force: true })
          if (this.touchedDuringPrune.has(name)) {
            const restored = this.memory.get(name)
            if (restored) this.writeIfMissing(name, restored.body)
            continue
          }
          this.memory.delete(name)
          removed++
        } catch {}
      }
      return removed
    } finally {
      this.pruning = false
      this.touchedDuringPrune.clear()
    }
  }

  private writeIfMissing(key: string, body: Buffer): boolean {
    if (this.onDisk.has(key)) return true
    const filePath = join(this.dir, key)
    if (existsSync(filePath)) {
      this.onDisk.add(key)
      return true
    }
    try {
      if (!this.dirReady) {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 })
        this.dirReady = true
      }
      const tempFile = `${filePath}.${process.pid}.${++this.nextTempSequence}.tmp`
      const fd = openSync(tempFile, 'w', 0o600)
      try {
        writeSync(fd, body)
      } catch (err) {
        closeSync(fd)
        rmSync(tempFile, { force: true })
        throw err
      }
      closeSync(fd)
      try {
        renameSync(tempFile, filePath)
      } catch (err) {
        rmSync(tempFile, { force: true })
        throw err
      }
      this.onDisk.add(key)
      return true
    } catch {
      return false
    }
  }

  private remember(key: string, entry: CachedFavicon): void {
    this.memory.delete(key)
    this.memory.set(key, entry)
    if (this.memory.size > MAX_MEMORY_ENTRIES) {
      const oldest = this.memory.keys().next().value
      if (oldest !== undefined) this.memory.delete(oldest)
    }
  }

  private recall(key: string): CachedFavicon | undefined {
    const entry = this.memory.get(key)
    if (!entry) return undefined
    this.memory.delete(key)
    this.memory.set(key, entry)
    return entry
  }
}
