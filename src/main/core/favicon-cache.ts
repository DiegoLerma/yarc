import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { itemsWithFavicon } from '../../shared/tree.ts'
import type { PersistedState } from '../../shared/types.ts'

export const FAVICON_URL_PREFIX = 'yarc://favicon/'
export const FAVICON_MAX = 16_000
export const FAVICON_PRUNE_GRACE_MS = 3600_000
export const FAVICON_MAX_NEW_PER_PRUNE = 1_000

const MAX_MEMORY_ENTRIES = 512
const FAVICON_KEY_PATTERN = /^([0-9a-f]{64})\.(png|ico|svg|webp|gif|jpg)$/
const DATA_IMAGE_PATTERN = /^data:(image\/[a-z0-9.+-]+)((?:;[^,]*)?),([\s\S]*)$/i

export const FAVICON_EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  gif: 'image/gif',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg'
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
  return { key: `${match[1]}.${match[2]}`, mime: FAVICON_EXT_TO_MIME[match[2]] }
}

export function faviconKeyOf(url: string | undefined): string | undefined {
  if (!url?.startsWith(FAVICON_URL_PREFIX)) return undefined
  return parseFaviconKey(url.slice(FAVICON_URL_PREFIX.length))?.key
}

// decodeURIComponent throws on raw binary escapes and literal '%' in SVGs.
const decodeRawPercentBytes = (payload: string): Buffer =>
  Buffer.from(
    Buffer.from(payload, 'utf8')
      .toString('latin1')
      .replace(/%([0-9a-f]{2})/gi, (_full, hex) => String.fromCharCode(parseInt(hex, 16))),
    'latin1'
  )

export function parseDataImageUrl(dataUrl: string): { mime: string; ext: string; body: Buffer } | undefined {
  const match = DATA_IMAGE_PATTERN.exec(dataUrl)
  if (!match) return undefined
  const ext = MIME_TO_EXT[match[1].toLowerCase()]
  if (!ext) return undefined
  const params = match[2].toLowerCase().split(';').filter(Boolean)
  const decoded = decodeRawPercentBytes(match[3])
  const body = params.includes('base64') ? Buffer.from(decoded.toString('latin1'), 'base64') : decoded
  if (!body.length || body.length > FAVICON_MAX) return undefined
  return { mime: FAVICON_EXT_TO_MIME[ext], ext, body }
}

/** Not for incognito: incognito windows keep data URLs in memory only. */
export class FaviconCache {
  private readonly memory = new Map<string, CachedFavicon>()
  private readonly onDisk = new Set<string>()
  private readonly maxNewPerPrune: number
  private writtenSincePrune = 0
  private dirReady = false
  readonly dir: string

  constructor(dir: string, maxNewPerPrune = FAVICON_MAX_NEW_PER_PRUNE) {
    this.dir = dir
    this.maxNewPerPrune = maxNewPerPrune
  }

  storeBuffer(mime: string, body: Buffer): string | undefined {
    const ext = MIME_TO_EXT[mime.toLowerCase()]
    if (!ext || !body.length || body.length > FAVICON_MAX) return undefined
    const normalizedMime = FAVICON_EXT_TO_MIME[ext]
    const key = `${createHash('sha256').update(body).digest('hex')}.${ext}`
    if (!this.writeIfMissing(key, body)) return undefined
    this.remember(key, { mime: normalizedMime, body })
    return `${FAVICON_URL_PREFIX}${key}`
  }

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
      return this.cacheDiskBody(parsed, await readFile(join(this.dir, parsed.key)))
    } catch {
      return undefined
    }
  }

  /** For sync records and portable canvases, which cannot resolve another machine's cache. */
  toDataUrl(favicon: string | undefined): string | undefined {
    if (!favicon) return undefined
    if (!favicon.startsWith(FAVICON_URL_PREFIX)) return favicon
    const parsed = parseFaviconKey(favicon.slice(FAVICON_URL_PREFIX.length))
    if (!parsed) return undefined
    let entry = this.recall(parsed.key)
    if (!entry) {
      try {
        entry = this.cacheDiskBody(parsed, readFileSync(join(this.dir, parsed.key)))
      } catch {
        return undefined
      }
    }
    return entry ? `data:${entry.mime};base64,${entry.body.toString('base64')}` : undefined
  }

  externalizeState(state: PersistedState): boolean {
    let changed = false
    for (const item of itemsWithFavicon(state)) {
      if (!item.favicon || !/^data:/i.test(item.favicon)) continue
      const next = this.storeDataUrl(item.favicon)
      if (next !== item.favicon) {
        item.favicon = next
        changed = true
      }
    }
    return changed
  }

  /** Synchronous so a concurrent storeBuffer cannot race an unlink. */
  prune(referencedUrls: Iterable<string>, graceMs = FAVICON_PRUNE_GRACE_MS, now = Date.now()): number {
    this.writtenSincePrune = 0
    const keep = new Set<string>()
    for (const url of referencedUrls) {
      const key = faviconKeyOf(url)
      if (key) keep.add(key)
    }
    let names: string[]
    try {
      names = readdirSync(this.dir)
    } catch {
      return 0
    }
    let removed = 0
    for (const name of names) {
      const filePath = join(this.dir, name)
      if (name.endsWith('.tmp')) {
        if (isOlderThan(filePath, now, graceMs)) removeFile(filePath)
        continue
      }
      if (!parseFaviconKey(name) || keep.has(name)) continue
      if (!isOlderThan(filePath, now, graceMs) || !removeFile(filePath)) continue
      this.onDisk.delete(name)
      this.memory.delete(name)
      removed++
    }
    return removed
  }

  private cacheDiskBody(parsed: { key: string; mime: string }, body: Buffer): CachedFavicon | undefined {
    if (!body.length || body.length > FAVICON_MAX) return undefined
    const entry = { mime: parsed.mime, body }
    this.remember(parsed.key, entry)
    return entry
  }

  private writeIfMissing(key: string, body: Buffer): boolean {
    if (this.onDisk.has(key)) return true
    const filePath = join(this.dir, key)
    if (hasCachedFile(filePath)) {
      this.onDisk.add(key)
      return true
    }
    if (this.writtenSincePrune >= this.maxNewPerPrune) return false
    const tempFile = `${filePath}.tmp`
    try {
      if (!this.dirReady) {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 })
        this.dirReady = true
      }
      // No fsync: icons are a rebuildable cache, and per-icon fsync stalls first-launch migration by 700ms–seconds.
      writeFileSync(tempFile, body, { mode: 0o600 })
      renameSync(tempFile, filePath)
      this.onDisk.add(key)
      this.writtenSincePrune++
      return true
    } catch {
      removeFile(tempFile)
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

function hasCachedFile(filePath: string): boolean {
  try {
    return statSync(filePath).size > 0
  } catch {
    return false
  }
}

function isOlderThan(filePath: string, now: number, graceMs: number): boolean {
  try {
    return now - statSync(filePath).mtimeMs > graceMs
  } catch {
    return false
  }
}

function removeFile(filePath: string): boolean {
  try {
    rmSync(filePath, { force: true })
    return true
  } catch {
    return false
  }
}
