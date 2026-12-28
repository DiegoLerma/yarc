// Electron never writes session cookies to the Cookies database, so Microsoft/Entra logins were gone after a quit (docs/electron-notes.md section 10).
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Cookie, CookiesSetDetails, Session } from 'electron'
import { pruneAbandonedTemps, readSavedFile, removeSavedFile, writeFileAtomic, writeFileAtomicAsync } from './atomic-file.ts'

export interface EncryptedCookies {
  /** Itself encrypted by the system. */
  key: string
  data: string
}

export interface Cipher {
  encrypt(text: string): EncryptedCookies
  decrypt(saved: EncryptedCookies | string): Promise<string>
}

export function cookieKey(c: Pick<Cookie, 'name' | 'domain' | 'path'>): string {
  return `${c.name}\n${c.domain ?? ''}\n${c.path ?? '/'}`
}

export function setDetailsFor(c: Cookie): CookiesSetDetails {
  const domain = c.domain ?? ''
  let host = domain.replace(/^\./, '')
  if (host.includes(':') && !host.startsWith('[')) host = `[${host}]`
  const path = c.path || '/'
  const details: CookiesSetDetails = {
    url: `${c.secure ? 'https' : 'http'}://${host}${path}`,
    name: c.name,
    value: c.value,
    path,
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
    sameSite: c.sameSite
  }
  // Without a domain the cookie is host-only, as __Host- cookies must be.
  if (!c.hostOnly) details.domain = domain
  return details
}

export class SessionCookieJar {
  private cookies = new Map<string, Cookie>()

  /** Returns whether the jar changed. */
  apply(cookie: Cookie, removed: boolean): boolean {
    const key = cookieKey(cookie)
    // A session cookie replaced by one with an expiry is no longer ours to keep.
    if (removed || !cookie.session) return this.cookies.delete(key)
    this.cookies.set(key, cookie)
    return true
  }

  list(): Cookie[] {
    return [...this.cookies.values()]
  }
}

interface SavedFile {
  version: 1
  /** A string when saved before December 2026: the system encrypted the cookies themselves. */
  cookies: Cookie[] | EncryptedCookies | string
}

export function encodeCookies(cookies: Cookie[], cipher?: Cipher): string {
  const file: SavedFile = { version: 1, cookies: cipher ? cipher.encrypt(JSON.stringify(cookies)) : cookies }
  return JSON.stringify(file)
}

/** None if it can't be read (another version, another machine's key). */
export async function decodeCookies(text: string, cipher?: Cipher): Promise<Cookie[]> {
  try {
    const file = JSON.parse(text) as SavedFile
    if (file.version !== 1) return []
    if (Array.isArray(file.cookies)) return file.cookies
    if (!cipher) return []
    const cookies = JSON.parse(await cipher.decrypt(file.cookies)) as unknown
    return Array.isArray(cookies) ? (cookies as Cookie[]) : []
  } catch (err) {
    // Not the error itself: one from reading JSON quotes a piece of the file.
    console.warn('[cookies] could not read the saved session cookies, starting without them:', (err as Error).name)
    return []
  }
}

const SAVE_DELAY = 2000

/** Never for incognito profiles: their cookies must go when the window closes. */
export class SessionCookies {
  private jar = new SessionCookieJar()
  private changes = 0
  private savedChanges = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private stopped = false
  private readonly session: Session
  private readonly file: string
  private readonly cipher: Cipher | undefined
  private readonly onChanged = (_e: unknown, cookie: Cookie, _cause: string, removed: boolean) => {
    if (this.jar.apply(cookie, removed)) this.changed()
  }

  constructor(session: Session, file: string, cipher?: Cipher) {
    this.session = session
    this.file = file
    this.cipher = cipher
    session.cookies.on('changed', this.onChanged)
  }

  /** Call before the profile's pages load. */
  async restore(): Promise<void> {
    const saved = await this.readSaved()
    if (this.stopped) return
    let refused = 0
    await Promise.all(
      saved.map(async (c) => {
        try {
          await this.session.cookies.set(setDetailsFor(c))
          // Kept even if the change event comes after a quick quit.
          this.jar.apply({ ...c, session: true }, false)
        } catch {
          refused++
        }
      })
    )
    if (refused) console.warn(`[cookies] ${refused} of ${saved.length} session cookies could not be restored`)
  }

  private async readSaved(): Promise<Cookie[]> {
    pruneAbandonedTemps(this.file)
    try {
      const text = readSavedFile(this.file)
      return text === undefined ? [] : await decodeCookies(text, this.cipher)
    } catch (err) {
      console.error('[cookies] could not open the saved session cookies, leaving the file as it is:', (err as NodeJS.ErrnoException).code)
      this.stopped = true
      return []
    }
  }

  /** Synchronous: it runs as the app quits, and overtakes a save still on its way. */
  save(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.savedChanges === this.changes || this.stopped) return
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileAtomic(this.file, encodeCookies(this.jar.list(), this.cipher))
      this.savedChanges = this.changes
    } catch (err) {
      console.error('Could not save session cookies', err)
    }
  }

  private async saveInBackground(): Promise<void> {
    this.timer = undefined
    const { changes } = this
    try {
      if (await writeFileAtomicAsync(this.file, encodeCookies(this.jar.list(), this.cipher))) this.savedChanges = changes
    } catch (err) {
      console.error('Could not save session cookies', err)
    }
  }

  forget(): void {
    this.stopped = true
    clearTimeout(this.timer)
    this.session.cookies.off('changed', this.onChanged)
    removeSavedFile(this.file)
  }

  private changed(): void {
    this.changes++
    if (!this.timer && !this.stopped) this.timer = setTimeout(() => void this.saveInBackground(), SAVE_DELAY)
  }
}
