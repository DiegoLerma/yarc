import { siteName, type SitePermissionRow } from '../../shared/permissions.ts'
import { FileAccess } from './file-access.ts'

export type SiteSetting = 'allow' | 'block'

export type MediaType = 'video' | 'audio'

export const NOT_NOWS_BEFORE_QUIET = 3
export const QUIET_FOR = 7 * 24 * 60 * 60 * 1000

export interface SitePermissionsFile {
  version: 1
  settings: { [origin: string]: { [permissionKey: string]: SiteSetting } }
  notNow: { [origin: string]: { [permissionKey: string]: { count: number; quietUntil?: number } } }
}

/** Camera and microphone are separate, so allowing the microphone doesn't give away the camera. */
export function keysFor(permission: string, mediaTypes?: MediaType[]): string[] {
  if (permission !== 'media') return [permission]
  const types = mediaTypes?.length ? mediaTypes : (['video', 'audio'] as const)
  return types.map((t) => `media:${t}`)
}

/** A map without a prototype: an origin or key like "__proto__" is just a key. */
const dict = <T>(): Record<string, T> => Object.create(null) as Record<string, T>

export class SiteDecisions {
  readonly files = new FileAccess()
  private data: SitePermissionsFile
  private refusedOnPage = new Map<number, Set<string>>()
  private save: (data: SitePermissionsFile) => void
  private now: () => number

  constructor(stored?: unknown, save: (data: SitePermissionsFile) => void = () => {}, now: () => number = Date.now) {
    this.data = normalize(stored)
    this.save = save
    this.now = now
  }

  /** undefined = ask. */
  answer(origin: string, key: string, wcId?: number): boolean | undefined {
    const setting = this.data.settings[origin]?.[key]
    if (setting) return setting === 'allow'
    if (wcId !== undefined && this.refusedOnPage.get(wcId)?.has(`${origin}|${key}`)) return false
    const quietUntil = this.data.notNow[origin]?.[key]?.quietUntil
    if (quietUntil === undefined) return undefined
    if (quietUntil > this.now()) return false
    this.drop('notNow', origin, key)
    this.save(this.data)
    return undefined
  }

  set(origin: string, key: string, setting: SiteSetting): void {
    ;(this.data.settings[origin] ??= dict())[key] = setting
    this.drop('notNow', origin, key)
    this.save(this.data)
  }

  notNow(origin: string, key: string, wcId: number): void {
    this.refusedOnPage.set(wcId, (this.refusedOnPage.get(wcId) ?? new Set()).add(`${origin}|${key}`))
    const entry = ((this.data.notNow[origin] ??= dict())[key] ??= { count: 0 })
    entry.count++
    if (entry.count >= NOT_NOWS_BEFORE_QUIET) {
      entry.count = 0
      entry.quietUntil = this.now() + QUIET_FOR
    }
    this.save(this.data)
  }

  reset(origin: string, key: string): void {
    this.drop('settings', origin, key)
    this.drop('notNow', origin, key)
    for (const refused of this.refusedOnPage.values()) refused.delete(`${origin}|${key}`)
    this.save(this.data)
  }

  pageLeft(wcId: number): void {
    this.refusedOnPage.delete(wcId)
    this.files.pageLeft(wcId)
  }

  list(): SitePermissionRow[] {
    const rows: SitePermissionRow[] = []
    for (const [origin, keys] of Object.entries(this.data.settings)) {
      for (const [key, setting] of Object.entries(keys)) rows.push({ origin, key, setting })
    }
    const now = this.now()
    for (const [origin, keys] of Object.entries(this.data.notNow)) {
      for (const [key, { quietUntil }] of Object.entries(keys)) {
        if (this.data.settings[origin]?.[key]) continue
        rows.push(quietUntil !== undefined && quietUntil > now ? { origin, key, setting: 'quiet', until: quietUntil } : { origin, key, setting: 'notNow' })
      }
    }
    return rows.sort((a, b) => siteName(a.origin).localeCompare(siteName(b.origin)) || a.origin.localeCompare(b.origin) || a.key.localeCompare(b.key))
  }

  private drop(part: 'settings' | 'notNow', origin: string, key: string): void {
    const keys = this.data[part][origin]
    if (!keys) return
    delete keys[key]
    if (!Object.keys(keys).length) delete this.data[part][origin]
  }
}

function normalize(stored: unknown): SitePermissionsFile {
  const empty: SitePermissionsFile = { version: 1, settings: dict(), notNow: dict() }
  if (!stored || typeof stored !== 'object') return empty
  const raw = stored as Partial<SitePermissionsFile>
  for (const [origin, keys] of Object.entries(raw.settings ?? {})) {
    for (const [key, setting] of Object.entries(keys ?? {})) {
      if (setting === 'allow' || setting === 'block') (empty.settings[origin] ??= dict())[key] = setting
    }
  }
  for (const [origin, keys] of Object.entries(raw.notNow ?? {})) {
    for (const [key, entry] of Object.entries(keys ?? {})) {
      if (!entry || typeof entry.count !== 'number') continue
      const clean: { count: number; quietUntil?: number } = { count: entry.count }
      if (typeof entry.quietUntil === 'number') clean.quietUntil = entry.quietUntil
      ;(empty.notNow[origin] ??= dict())[key] = clean
    }
  }
  return empty
}
