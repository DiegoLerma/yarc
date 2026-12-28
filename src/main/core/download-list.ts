import { app, net, shell, type BaseWindow, type DownloadItem, type NativeImage, type Session, type WebContents } from 'electron'
import { existsSync, renameSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { basename, join, parse } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { counted } from '../../shared/clear-data'
import { SEVERAL_DOWNLOADS, siteName } from '../../shared/permissions'
import type { DownloadItemInfo, ID } from '../../shared/types'
import { withoutSignIn } from '../../shared/url'
import { DownloadBurst, markFromInternet, NOT_WHOLE, remove, savingProblem, siteThatSaves, TimeLeft } from './downloads'
import type { ProfileRuntime, Profiles } from './profiles'
import type { SavedDownloads } from './saved-downloads'
import { newId } from './store'

/** What it takes to go on with a file after a restart. */
export interface Half {
  path: string
  mimeType: string
  eTag: string
  lastModified: string
  /** Left in order when YARC quit. */
  kept?: boolean
}

export interface Download extends DownloadItemInfo {
  profileId: ID
  half?: Half
}

export interface DownloadHost {
  /** `downloadId`: the toast is this download's, the one its next toast replaces and a press opens. */
  toast(text: string, downloadId?: ID): void
  /** Before a page saves many files; none for a file the person asked for. */
  pageToAsk(page: WebContents, file: DownloadItem): WebContents | undefined
  closeOpenedForDownload(page: WebContents): void
  changed(): void
  progressed(): void
  finished?(path: string, unasked: boolean): void
  profiles(): Profiles
  profileIds(): ID[]
}

const TOASTS: Partial<Record<DownloadItemInfo['state'], string>> = { progressing: 'Downloading', completed: 'Downloaded', interrupted: 'Couldn’t download' }

/** From every window, an incognito one too. */
const unfinished = new Map<Download, DownloadItem>()
/** For the answer to whether their site may save so many. */
const waiting = new Map<DownloadItem, DownloadList>()
const MOST_WAITING = 200
const NAMING_ATTEMPTS = 20
const NAME_AGAIN_MS = 100
/** A file system takes 255 bytes, and a copy's number and NOT_WHOLE still have to fit. */
const LONGEST_NAME = 230
const ONLINE_ATTEMPTS = 20
const ONLINE_AGAIN_MS = 3000

export class DownloadList {
  /** Since YARC opened. */
  items: Download[] = []
  private saved?: SavedDownloads
  private loading?: Promise<SavedDownloads>
  private burst = new DownloadBurst()
  private icons = new Map<ID, NativeImage>()
  /** With the name and password some have, which stay out of the list. */
  private addresses = new Map<ID, string>()
  readonly expected = new Map<string, { download: Download; goesOn?: 'asks' | 'resumes' }>()
  private addressesToAskWhere = new Map<string, string | undefined>()
  private toldTogether = new Map<string, number>()

  constructor(private host: DownloadHost) {}

  all(): Download[] {
    return [...this.items, ...(this.saved?.earlier ?? [])]
  }

  find(id: ID): Download | undefined {
    return this.all().find((download) => download.id === id)
  }

  watch({ id: profileId, session }: ProfileRuntime): void {
    session.on('will-download', (event, item, wc) => {
      const [address] = item.getURLChain()
      const { download: known, goesOn } = this.expected.get(address) ?? {}
      this.expected.delete(address)
      if (goesOn && (known!.state !== 'progressing' || known!.paused || !known!.half)) return event.preventDefault()
      if (goesOn === 'asks') {
        event.preventDefault()
        return this.saved!.goOnFrom(item, known!)
      }
      const nameToSuggest = this.addressesToAskWhere.get(address)
      const asksWhere = this.addressesToAskWhere.delete(address)
      const page = wc?.isDestroyed() ? undefined : wc
      const asker = page && !asksWhere ? this.host.pageToAsk(page, item) : undefined
      const site = siteThatSaves(item, page)
      if (page) this.host.closeOpenedForDownload(page)
      const oneOfMany = !!asker && !this.burst.allow(profileId, site)
      const allowed = !oneOfMany || this.host.profiles().permissionQueue.decided(profileId, site, SEVERAL_DOWNLOADS, undefined, asker.id)
      if (allowed === false || (!allowed && (!site || waiting.size === MOST_WAITING))) {
        event.preventDefault()
        return this.tellTogether('Didn’t download', site)
      }
      const download: Download = known ?? {
        id: newId(),
        profileId,
        filename: item.getFilename(),
        path: '',
        url: withoutSignIn(item.getURL()),
        address: withoutSignIn(address),
        state: 'progressing',
        received: 0,
        total: 0,
        startedAt: Date.now()
      }
      if (!goesOn) this.addresses.set(download.id, address)
      if (known && !this.items.includes(known)) {
        this.saved?.forget([known])
        this.items.unshift(known)
      }
      const suggestion = nameToSuggest && { defaultPath: join(app.getPath('downloads'), basename(nameToSuggest)) }
      const whole = asksWhere ? undefined : goesOn ? download.path : freePath(download.path || join(app.getPath('downloads'), download.filename))
      // Without a path Electron asks where, with the name the site gives the file filled in.
      if (!whole) item.setSaveDialogOptions({ title: 'Save As', ...suggestion })
      else item.setSavePath(goesOn ? download.half!.path : whole + NOT_WHOLE)
      const follow = () => this.follow(item, download, { whole, unasked: !!asker, oneOfMany })
      if (oneOfMany && allowed) this.tellTogether('Downloading', site)
      if (allowed) {
        follow()
        return goesOn && item.resume()
      }
      waiting.set(item, this)
      // Not in the event: Chromium starts a download only after `will-download`, and may not be asked for more while it reports.
      item.once('updated', () => setImmediate(() => waiting.has(item) && item.pause()))
      this.host.profiles().askForSeveralDownloads(profileId, asker!, site, (yes) => {
        waiting.delete(item)
        this.tellTogether(yes ? 'Downloading' : 'Didn’t download', site)
        if (!yes) return throwAway(item)
        if (item.getState() === 'interrupted' && !item.canResume()) return this.startOver(download)
        item.resume()
        follow()
      })
    })
  }

  /** Said once for all the files that one answer, or one moment, decided about. */
  private tellTogether(what: string, site: string): void {
    const told = `${what}|${site}`
    const files = (this.toldTogether.get(told) ?? 0) + 1
    this.toldTogether.set(told, files)
    if (files > 1) return
    setImmediate(() => {
      this.host.toast(`${what} ${counted(this.toldTogether.get(told)!, 'more file')} from ${siteName(site) || 'this page'}`)
      this.toldTogether.delete(told)
    })
  }

  private follow(item: DownloadItem, download: Download, { whole, unasked, oneOfMany }: { whole?: string; unasked: boolean; oneOfMany: boolean }): void {
    const timeLeft = new TimeLeft()
    const update = (state: DownloadItemInfo['state'], path = whole ?? item.getSavePath()) => {
      const placeNotChosen = !path && state !== 'interrupted'
      if (placeNotChosen) return
      const listed = this.items.includes(download)
      const news = !listed || download.state !== state
      const paused = item.isPaused()
      const pausedOrResumed = !!download.paused !== paused
      const [received, total] = [item.getReceivedBytes(), item.getTotalBytes()]
      Object.assign(download, { path, state, received, total, paused, timeLeft: timeLeft.inWords(total - received, item.getCurrentBytesPerSecond()) })
      if (path) download.filename = basename(path)
      if (!listed) this.items.unshift(download)
      if (news && state === 'interrupted') download.failure = item.canResume() ? (path && savingProblem(path, total - received)) || 'the connection was lost' : 'the site refused it'
      if (news && TOASTS[state] && (!oneOfMany || state === 'interrupted')) this.host.toast(`${TOASTS[state]} ${download.filename}`, download.id)
      if (news || pausedOrResumed) this.changed(download)
      else this.host.progressed()
    }
    const finish = async (state: DownloadItemInfo['state']) => {
      const path = state === 'completed' && whole ? await nameWhole(item.getSavePath(), whole) : undefined
      if (unfinished.get(download) !== item) return
      unfinished.delete(download)
      delete download.half
      if (state !== 'completed') removeHalf(item, download.received)
      update(state, path)
      if (state !== 'completed') return
      markFromInternet(download.path, download.url)
      this.host.finished?.(download.path, unasked)
      void this.fetchIcon(download)
    }
    unfinished.set(download, item)
    if (item.getState() === 'completed') return void finish('completed')
    update('progressing')
    item.on('updated', (_event, state) => update(state))
    item.once('done', (_event, state) => void finish(state))
    const signsIn = (this.addresses.get(download.id) ?? download.address) !== download.address
    if (this.host.profiles().downloadsFile(download.profileId)) void this.load().then((saved) => !signsIn && unfinished.get(download) === item && saved.rememberHalf(item, download))
  }

  async fetchIcon({ id, path }: Download): Promise<void> {
    const icon = this.icons.has(id) ? undefined : await app.getFileIcon(path).catch(() => undefined)
    if (icon) this.icons.set(id, icon)
  }

  saveAs(page: WebContents, url: string, nameToSuggest?: string): void {
    this.addressesToAskWhere.set(url, nameToSuggest)
    page.downloadURL(url)
  }

  /** For a file YARC made itself of what `session` shows. Resolves to what kept it from being saved, if anything did. */
  async keep(path: string, madeFrom: string, session: Session, contents: Buffer): Promise<string | undefined> {
    const problem = savingProblem(path, contents.length)
    if (problem) return problem
    try {
      await writeFile(path, contents)
    } catch {
      return 'the file is open in another app or can’t be changed'
    }
    const profile = this.host.profiles().all().find((candidate) => candidate.session === session)
    if (!profile) return undefined
    const size = contents.length
    const download: Download = { id: newId(), profileId: profile.id, filename: basename(path), path, url: withoutSignIn(madeFrom), address: '', state: 'completed', received: size, total: size, startedAt: Date.now() }
    this.items.unshift(download)
    void this.fetchIcon(download)
    void this.load()
    this.host.toast(`Saved ${download.filename}`, download.id)
    this.changed(download)
    return undefined
  }

  pause(id: ID): void {
    const download = this.find(id)
    const item = download && unfinished.get(download)
    if (item) return item.pause()
    if (download) this.change(download, { paused: true })
  }

  cancel(id: ID): void {
    const download = this.find(id)
    const item = download && unfinished.get(download)
    if (item) return item.cancel()
    if (!download) return
    this.saved?.forgetHalf(download)
    this.change(download, { state: 'cancelled', paused: false })
  }

  /** On from where it stopped when that can be done, else from the start, in the same row. */
  resume(id: ID): void {
    const download = this.find(id)
    if (!download) return
    const item = unfinished.get(download)
    if (item?.canResume()) return item.resume()
    if (download.half) this.saved!.askToGoOn(download)
    else this.startOver(download)
  }

  startOver(download: Download): void {
    this.fetch(this.addresses.get(download.id) ?? download.address, { download })
  }

  fetch(address: string, expected: { download: Download; goesOn?: 'asks' }): void {
    if (!address || !this.host.profileIds().includes(expected.download.profileId)) return
    this.expected.set(address, expected)
    this.host.profiles().get(expected.download.profileId).session.downloadURL(address)
  }

  change(download: Download, changes: Partial<Download>): void {
    Object.assign(download, changes)
    this.changed(download)
  }

  private changed(download: Download): void {
    this.host.changed()
    this.saved?.saveSoon(download.profileId)
  }

  async open(id: ID, reveal: boolean | undefined, win: BaseWindow): Promise<void> {
    const download = this.find(id)
    if (download?.state !== 'completed') return
    if (!existsSync(download.path)) return this.change(download, { missing: true })
    if (reveal) return shell.showItemInFolder(download.path)
    const { openDownload } = await import('./open-download')
    return openDownload(download, win)
  }

  /** Synchronous, so the drag starts while the button is still down; the icon was fetched when the download finished. */
  drag(id: ID, page: WebContents): void {
    const d = this.find(id)
    const icon = this.icons.get(id)
    if (d?.state !== 'completed' || !icon || !existsSync(d.path)) return
    page.startDrag({ file: d.path, icon })
  }

  /** What still runs stays, and so does what can go on. */
  clear(goes: (download: Download) => boolean = () => true): void {
    this.forget(this.all().filter((download) => download.state !== 'progressing' && goes(download)))
  }

  /** Before a profile is deleted. A file that is coming in still does, but not after a restart. */
  leaveProfile(id: ID): void {
    const downloads = this.all().filter(({ profileId }) => profileId === id)
    for (const download of downloads) if (unfinished.has(download)) delete download.half
    this.forget(downloads.filter((download) => !unfinished.has(download)))
  }

  private forget(gone: Download[]): void {
    for (const download of gone) {
      const item = unfinished.get(download)
      unfinished.delete(download)
      if (item) throwAway(item, download.received)
      this.saved?.forgetHalf(download)
      for (const kept of [this.icons, this.addresses]) kept.delete(download.id)
    }
    this.items = this.items.filter((download) => !gone.includes(download))
    this.saved?.forget(gone)
    this.host.changed()
  }

  /** What would stop now; one that is paused and can go on after a restart loses nothing by it. */
  running(): { name: string; goesOn: boolean }[] {
    return this.items.flatMap((download) => {
      const item = download.state === 'progressing' && unfinished.get(download)
      if (!item) return []
      return download.half && item.isPaused() ? [] : [{ name: download.filename, goesOn: !!download.half }]
    })
  }

  /** What can go on later is kept for then. */
  stop(): void {
    for (const download of this.items) {
      const item = unfinished.get(download)
      if (!item) continue
      unfinished.delete(download)
      if (download.half && this.saved!.keepHalf(item, download)) item.cancel()
      else throwAway(item, download.received)
    }
    for (const [item, list] of waiting) if (list === this) throwAway(item)
    this.saved?.saveNow()
  }

  /** Just after it starts, a computer is often not on the internet yet. */
  async goOn(): Promise<void> {
    const saved = await this.load()
    for (let attempt = 1; !net.isOnline() && attempt <= ONLINE_ATTEMPTS; attempt++) await sleep(ONLINE_AGAIN_MS)
    saved.goOn()
  }

  /** For a file that was all there when YARC stopped, but didn't have its name yet. */
  async takeWhole(download: Download): Promise<void> {
    const path = await nameWhole(download.half!.path, download.path)
    delete download.half
    this.change(download, { state: 'completed', paused: false, path, filename: basename(path) })
    markFromInternet(path, download.url)
    this.host.toast(`${TOASTS.completed} ${download.filename}`, download.id)
  }

  /** What YARC kept from before a restart; its code is only there once something is downloaded or looked at. */
  load(): Promise<SavedDownloads> {
    return (this.loading ??= import('./saved-downloads').then(({ SavedDownloads }) => (this.saved = new SavedDownloads(this, this.host))))
  }
}

function isTaken(path: string): boolean {
  const isPath = (item: DownloadItem) => item.getSavePath().toLowerCase() === path.toLowerCase()
  return existsSync(path) || [...unfinished.values(), ...waiting.keys()].some(isPath)
}

function freePath(path: string): string {
  const { dir, name, ext } = parse(path)
  const short = Buffer.from(name).subarray(0, LONGEST_NAME - Buffer.byteLength(ext)).toString().replace(/\uFFFD+$/, '')
  let candidate = join(dir, short + ext)
  for (let copy = 1; isTaken(candidate) || isTaken(candidate + NOT_WHOLE); copy++) candidate = join(dir, `${short} (${copy})${ext}`)
  return candidate
}

/** Virus scanners on Windows hold a new file for a moment. One that is never let go keeps the name it has. */
async function nameWhole(path: string, wanted: string): Promise<string> {
  for (let attempt = 1; attempt <= NAMING_ATTEMPTS; attempt++) {
    const whole = existsSync(wanted) ? freePath(wanted) : wanted
    try {
      renameSync(path, whole)
      return whole
    } catch {
      await sleep(NAME_AGAIN_MS)
    }
  }
  return path
}

function throwAway(item: DownloadItem, received = 0): void {
  item.cancel()
  removeHalf(item, received)
}

/** Chromium leaves it behind when the download was paused. Until its first byte comes, a place chosen with Save As still has the file that was there. */
function removeHalf(item: DownloadItem, received: number): void {
  const path = item.getSavePath()
  if (received || path.endsWith(NOT_WHOLE)) remove(path)
}
