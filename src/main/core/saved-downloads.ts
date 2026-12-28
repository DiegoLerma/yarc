import type { DownloadItem, Session } from 'electron'
import { existsSync, renameSync, statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { uptime } from 'node:os'
import type { ID } from '../../shared/types'
import { withoutSignIn } from '../../shared/url.ts'
import { pruneAbandonedTemps, readSavedFile, writeFileAtomic, writeFileAtomicAsync } from './atomic-file.ts'
import type { Download, DownloadHost, DownloadList, Half } from './download-list'
import { NOT_WHOLE, remove } from './downloads.ts'
import { runEvery } from './run-every.ts'

const MOST_SAVED = 200
/** Of the four threads Node has for files, so a folder on a drive that doesn't answer holds up nothing else. */
const LOOKED_AT_TOGETHER = 2
const SAVE_DELAY = 1000
const SHORT_WEB_ADDRESS = /^https?:.{1,4000}$/

/** The part of the downloads list that outlives YARC. */
export class SavedDownloads {
  private rows: Download[]
  private changedProfiles: Set<ID>
  private saveTimer: NodeJS.Timeout | undefined
  private list: DownloadList
  private host: DownloadHost

  constructor(list: DownloadList, host: DownloadHost) {
    this.list = list
    this.host = host
    this.rows = host.profileIds().flatMap((id) => readDownloads(host.profiles().downloadsFile(id), id))
    this.changedProfiles = new Set(list.items.map(({ profileId }) => profileId))
    if (list.items.length) this.saveLater()
  }

  /** From before YARC opened. */
  get earlier(): Download[] {
    const profiles = this.host.profileIds()
    return this.rows.filter(({ profileId }) => profiles.includes(profileId))
  }

  forget(gone: Download[]): void {
    this.rows = this.rows.filter((download) => !gone.includes(download))
    for (const { profileId } of gone) this.saveSoon(profileId)
  }

  /** For the Library, which first of all has to know which files are gone. */
  async lookForFiles(): Promise<void> {
    const files = this.list.all().filter(({ state }) => state === 'completed')
    await aFewAtATime(files, async (download) => {
      download.missing = await stat(download.path).then(() => false, ({ code }: NodeJS.ErrnoException) => code === 'ENOENT')
    })
    this.host.changed()
    await aFewAtATime(files.filter(({ missing }) => !missing), (download) => this.list.fetchIcon(download))
  }

  /** Those that ran when YARC quit. */
  goOn(): void {
    for (const download of this.earlier) if (download.state === 'progressing' && !download.paused) this.askToGoOn(download)
  }

  askToGoOn(download: Download): void {
    const there = bytesThere(download.half!.path)
    if (there === download.total) return void this.list.takeWhole(download)
    if (!there) {
      this.forgetHalf(download)
      return this.list.startOver(download)
    }
    const asked = this.list.expected.get(download.address)?.download
    this.list.change(download, { state: 'progressing', paused: !!asked && asked !== download })
    if (!asked) this.list.fetch(download.address, { download, goesOn: 'asks' })
  }

  /** The site was asked for the file from the start, to see whether it is still the same and because the place it sends to is often good for an hour only. */
  goOnFrom(item: DownloadItem, download: Download): void {
    const failure = whyNotToGoOn(item, download)
    const address = item.getURL()
    setImmediate(() => {
      if (!failure) {
        this.list.expected.set(address, { download, goesOn: 'resumes' })
        return resumeFrom(address, this.host.profiles().get(download.profileId).session, download)
      }
      if (failure === CHANGED) this.forgetHalf(download)
      this.list.change(download, { state: 'interrupted', failure })
      this.host.toast(`Couldn’t download ${download.filename}`, download.id)
    })
  }

  rememberHalf(item: DownloadItem, download: Download): void {
    download.half = halfToGoOnWith(item, download)
  }

  /** Moved away, because Chromium deletes what a stopped download left under its name. */
  keepHalf(item: DownloadItem, download: Download): boolean {
    const half = halfToGoOnWith(item, download)
    if (!half) return false
    const path = freeHalfPath(download.path)
    try {
      renameSync(half.path, path)
      download.half = { ...half, path, kept: true }
      return true
    } catch {
      return false
    }
  }

  forgetHalf(download: Download): void {
    if (download.half?.path.endsWith(NOT_WHOLE)) remove(download.half.path)
    delete download.half
  }

  saveSoon(profileId: ID): void {
    this.changedProfiles.add(profileId)
    this.saveLater()
  }

  saveNow(): void {
    for (const { profileId } of this.list.items) this.changedProfiles.add(profileId)
    runEvery(this.filesToSave().map(([file, text]) => () => writeFileAtomic(file, text)))
  }

  private saveLater(): void {
    this.saveTimer ??= setTimeout(() => void this.save(), SAVE_DELAY)
  }

  private async save(): Promise<void> {
    for (const [file, text] of this.filesToSave()) {
      await writeFileAtomicAsync(file, text).catch((error: NodeJS.ErrnoException) => console.error('[downloads] could not save the list:', error.code))
    }
  }

  private filesToSave(): [string, string][] {
    clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    const changed = this.host.profileIds().filter((id) => this.changedProfiles.has(id))
    const files = changed.flatMap((id): [string, string][] => {
      const file = this.host.profiles().downloadsFile(id)
      return file ? [[file, textToSave(this.list.all().filter(({ profileId }) => profileId === id))]] : []
    })
    this.changedProfiles.clear()
    return files
  }
}

async function aFewAtATime(downloads: Download[], look: (download: Download) => Promise<void>): Promise<void> {
  for (let first = 0; first < downloads.length; first += LOOKED_AT_TOGETHER) await Promise.all(downloads.slice(first, first + LOOKED_AT_TOGETHER).map(look))
}

function readDownloads(file: string | undefined, profileId: ID): Download[] {
  if (!file) return []
  pruneAbandonedTemps(file)
  try {
    const saved = JSON.parse(readSavedFile(file) ?? '[]') as Download[]
    return saved.filter(({ id, path, filename }) => id && path && filename).map((download) => afterRestart({ ...download, profileId }))
  } catch (error) {
    // Never the error itself: one from reading JSON quotes a piece of the file, which names sites.
    console.error('[downloads] could not read the list, starting without it:', (error as Error).name)
    return []
  }
}

function afterRestart(download: Download): Download {
  const { half, state, startedAt, total } = download
  const inOrder = half && (half.kept || (half.path.endsWith(NOT_WHOLE) && !computerRestartedSince(startedAt)))
  const received = inOrder ? bytesThere(half.path) : 0
  if (received && received <= total) return { ...download, received }
  if (half?.path.endsWith(NOT_WHOLE)) remove(half.path)
  const ended = { ...download, half: undefined, paused: false }
  return state === 'progressing' ? { ...ended, state: 'interrupted', failure: 'YARC was closed' } : ended
}

/** After a power cut the end of a file that was being written can be missing or empty. */
const computerRestartedSince = (time: number): boolean => Date.now() - uptime() * 1000 > time

function bytesThere(path: string): number {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}

const textToSave = (downloads: Download[]): string => JSON.stringify(downloads.filter((download, place) => place < MOST_SAVED || download.half).map(toSave))

function toSave({ profileId, timeLeft, missing, ...download }: Download): object {
  const [url, address] = [download.url, download.address].map((link) => (SHORT_WEB_ADDRESS.test(link) ? withoutSignIn(link) : ''))
  const madeByPage = download.url.startsWith('blob:http')
  return { ...download, url: madeByPage ? download.url : url, address }
}

/** What a site has to give for a file to go on: only with one of these can it say that the file is still the same. */
function halfToGoOnWith(item: DownloadItem, { address }: Download): Half | undefined {
  // A weak ETag doesn't promise the same bytes.
  const eTag = item.getETag().startsWith('W/') ? '' : item.getETag()
  const lastModified = item.getLastModifiedTime()
  const canGoOn = (eTag || lastModified) && item.getTotalBytes() > 0 && SHORT_WEB_ADDRESS.test(address)
  return canGoOn ? { path: item.getSavePath(), mimeType: item.getMimeType(), eTag, lastModified } : undefined
}

const CHANGED = 'the file has changed on the site'

function whyNotToGoOn(item: DownloadItem, download: Download): string | undefined {
  // Chromium gives an address nothing answered at a download without a type.
  if (!item.getMimeType()) return 'the connection was lost'
  const now = halfToGoOnWith(item, download)
  // Another kind of file is more often a page to sign in on than the file, changed.
  if (now?.mimeType !== download.half!.mimeType) return 'the site refused it'
  const same = item.getTotalBytes() === download.total && now.eTag === download.half!.eTag && now.lastModified === download.half!.lastModified
  return same ? undefined : CHANGED
}

function resumeFrom(address: string, session: Session, { half, startedAt, total }: Download): void {
  const { path, mimeType, eTag, lastModified } = half!
  session.createInterruptedDownload({ path, urlChain: [address], mimeType, offset: bytesThere(path), length: total, lastModified, eTag, startTime: startedAt / 1000 })
}

function freeHalfPath(whole: string): string {
  for (let copy = 1; ; copy++) if (!existsSync(`${whole}.${copy}${NOT_WHOLE}`)) return `${whole}.${copy}${NOT_WHOLE}`
}
