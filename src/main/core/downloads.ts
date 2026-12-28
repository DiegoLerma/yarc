import type { DownloadItem, WebContents, WebFrameMain } from 'electron'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, rmSync, statfsSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { permissionOrigin } from '../../shared/permissions.ts'
import { shownSite } from './shown-site.ts'

/** Until a file is whole its name ends in this, so that what a crash leaves behind never looks like the file. */
export const NOT_WHOLE = '.yarcdownload'

export function remove(path: string): void {
  try {
    rmSync(path, { force: true })
  } catch (error) {
    console.warn('[downloads] could not remove what was left of a file:', (error as NodeJS.ErrnoException).code)
  }
}

export const macQuarantine = (): string => `0081;${Math.floor(Date.now() / 1000).toString(16)};YARC;`

/** So Gatekeeper, SmartScreen and Office's Protected View apply. */
export function markFromInternet(path: string, url: string): void {
  if (!existsSync(path)) return
  if (process.platform === 'darwin') {
    execFile('xattr', ['-p', 'com.apple.quarantine', path], (missing) => {
      if (!missing) return
      execFile('xattr', ['-w', 'com.apple.quarantine', macQuarantine(), path], (err) => err && console.warn('[downloads] quarantine failed', err.message))
    })
  } else if (process.platform === 'win32') {
    const stream = `${path}:Zone.Identifier`
    if (existsSync(stream)) return
    const host = /^https?:/i.test(url) ? `\r\nHostUrl=${url}` : ''
    try {
      writeFileSync(stream, `[ZoneTransfer]\r\nZoneId=3${host}\r\n`)
    } catch (err) {
      console.warn('[downloads] Mark of the Web failed', (err as Error).message)
    }
  }
}

/** What on this computer keeps a file from being saved at `path`: Electron only says that a download failed, not why. */
export function savingProblem(path: string, missingBytes: number): string | undefined {
  const folder = dirname(path)
  const probe = join(folder, `.yarc-${randomUUID()}`)
  try {
    writeFileSync(probe, '')
    rmSync(probe)
    const { bavail, bsize } = statfsSync(folder)
    return bavail * bsize < missingBytes ? 'there isn’t enough space for it' : undefined
  } catch {
    return 'YARC can’t save files in that folder'
  }
}

const SPEED_SETTLES_IN_MS = 5000
const WEIGHT_OF_A_NEW_SPEED = 0.1

/** How long a download still takes, from a speed smoothed so that the answer doesn't jump about. */
export class TimeLeft {
  private speed = 0
  private movingSince = 0
  private now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  /** Nothing while the speed settles: at the start, after a pause and after a new connection. */
  inWords(missingBytes: number, bytesPerSecond: number): string | undefined {
    if (!this.speed) this.movingSince = this.now()
    const settling = this.now() - this.movingSince < SPEED_SETTLES_IN_MS
    this.speed = settling || !bytesPerSecond ? bytesPerSecond : this.speed + (bytesPerSecond - this.speed) * WEIGHT_OF_A_NEW_SPEED
    if (settling || !this.speed || missingBytes <= 0) return undefined
    const minutes = Math.round(missingBytes / this.speed / 60)
    if (minutes < 1) return 'under a minute left'
    return minutes < 90 ? `${minutes} min left` : `${Math.round(minutes / 60)} hours left`
  }
}

/** A frame's own, not that of the page around it. */
export function siteThatSaves(file: DownloadItem, page: WebContents | undefined): string {
  const origin = file.getInitiatorOrigin()
  // All Chromium says of a sandboxed frame.
  if (origin === 'null') return page ? sandboxedSite(page.mainFrame) : ''
  return permissionOrigin(origin) || permissionOrigin(page?.getURL() ?? '') || permissionOrigin(file.getURL())
}

/** None when the page has sandboxed frames from several sites, or one whose address names none. */
function sandboxedSite(page: WebFrameMain): string {
  const frames = page.isDestroyed() ? [] : page.framesInSubtree.filter((frame) => !frame.isDestroyed() && frame.url && frame.origin === 'null')
  const [site = '', another] = new Set(frames.map(siteBehind))
  return another === undefined ? site : ''
}

/** The page around an about: frame wrote what is in it. A blob: address names its maker, a data: one nobody: any frame can go there by itself. */
const siteBehind = (frame: WebFrameMain | null): string =>
  frame?.url.startsWith('about:') ? siteBehind(frame.parent) : permissionOrigin(frame?.url.replace(/^blob:/, '') ?? '')

const BURST_MAX = 3
const BURST_MS = 10_000

export class DownloadBurst {
  private recent = new Map<string, number[]>()
  private now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  /** All names under the one somebody registered, and all ports, count together: a page can have a frame of each. */
  allow(profileId: string, origin: string): boolean {
    const site = `${profileId}|${shownSite(origin)?.owner.replace(/:\d+$/, '') ?? origin}`
    const now = this.now()
    const times = (this.recent.get(site) ?? []).filter((t) => now - t < BURST_MS)
    if (times.length >= BURST_MAX) {
      this.recent.set(site, times)
      return false
    }
    times.push(now)
    this.recent.set(site, times)
    return true
  }
}
