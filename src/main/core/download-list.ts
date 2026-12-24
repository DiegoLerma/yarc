import { app, dialog, shell, type BaseWindow, type DownloadItem, type NativeImage, type WebContents } from 'electron'
import { existsSync, renameSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { basename, join, parse } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { counted } from '../../shared/clear-data'
import { permissionOrigin, SEVERAL_DOWNLOADS, siteName } from '../../shared/permissions'
import type { DownloadItemInfo, ID } from '../../shared/types'
import { hostOf, withoutSignIn } from '../../shared/url'
import { DownloadBurst, isDangerous, markFromInternet, savingProblem, TimeLeft } from './downloads'
import type { ProfileRuntime, Profiles } from './profiles'
import { newId } from './store'

export interface DownloadHost {
  /** `downloadId`: the toast is this download's, the one its next toast replaces and a press opens. */
  toast(text: string, downloadId?: ID): void
  /** Before a page saves many files; none for a file the person asked for. */
  pageToAsk(page: WebContents): WebContents | undefined
  closeOpenedForDownload(page: WebContents): void
  changed(): void
  progressed(): void
  finished?(path: string, unasked: boolean): void
}

const TOASTS: Partial<Record<DownloadItemInfo['state'], string>> = { progressing: 'Downloading', completed: 'Downloaded', interrupted: 'Couldn’t download' }

/** From every window, an incognito one that closed meanwhile too: its downloads go on. */
const unfinished = new Map<DownloadItemInfo, DownloadItem>()
/** For the answer to whether their site may save so many. */
const waiting = new Set<DownloadItem>()
const MOST_WAITING = 200
const NOT_WHOLE = '.yarcdownload'
const NAMING_ATTEMPTS = 20
const NAME_AGAIN_MS = 100

export const runningDownloadNames = (): string[] => [...unfinished.keys()].filter((info) => info.state === 'progressing').map((info) => info.filename)

/** Also those that failed, whose half of the file would stay behind under its full name. */
export function stopDownloads(): void {
  for (const item of unfinished.values()) item.cancel()
  for (const item of waiting) throwAway(item)
}

export class DownloadList {
  items: DownloadItemInfo[] = []
  private burst = new DownloadBurst()
  private icons = new Map<ID, NativeImage>()
  private startOver = new Map<ID, () => void>()
  private startingOverByAddress = new Map<string, DownloadItemInfo>()
  private addressesToAskWhere = new Map<string, string | undefined>()
  private toldTogether = new Map<string, number>()

  constructor(private host: DownloadHost) {}

  watch({ id: profileId, session }: ProfileRuntime, profiles: Profiles): void {
    session.on('will-download', (event, item, wc) => {
      const [address] = item.getURLChain()
      const nameToSuggest = this.addressesToAskWhere.get(address)
      const asksWhere = this.addressesToAskWhere.delete(address)
      const page = wc?.isDestroyed() ? undefined : wc
      const asker = page && !asksWhere && !item.hasUserGesture() ? this.host.pageToAsk(page) : undefined
      const site = permissionOrigin(page?.getURL() ?? '') || permissionOrigin(item.getInitiatorOrigin()) || permissionOrigin(item.getURL())
      if (page) this.host.closeOpenedForDownload(page)
      const oneOfMany = !!asker && !this.burst.allow(`${profileId}|${site}`)
      const allowed = !oneOfMany || profiles.permissionQueue.decided(profileId, site, SEVERAL_DOWNLOADS, undefined, asker.id)
      if (allowed === false || (!allowed && (!site || waiting.size === MOST_WAITING))) {
        event.preventDefault()
        return this.tellTogether('Didn’t download', site)
      }
      const info: DownloadItemInfo = this.startingOverByAddress.get(address) ?? {
        id: newId(),
        filename: item.getFilename(),
        path: '',
        url: withoutSignIn(item.getURL()),
        state: 'progressing',
        received: 0,
        total: 0,
        startedAt: Date.now()
      }
      this.startingOverByAddress.delete(address)
      const suggestion = nameToSuggest && { defaultPath: join(app.getPath('downloads'), basename(nameToSuggest)) }
      // Without a path Electron asks where, with the name the site gives the file filled in.
      if (asksWhere) item.setSaveDialogOptions({ title: 'Save As', ...suggestion })
      else item.setSavePath(freePath(info.path || join(app.getPath('downloads'), info.filename), allowed ? '' : NOT_WHOLE))
      const startOver = () => {
        this.startingOverByAddress.set(address, info)
        session.downloadURL(address)
      }
      if (oneOfMany && allowed) this.tellTogether('Downloading', site)
      if (allowed) return this.follow(item, info, { unasked: !!asker, oneOfMany }, startOver)
      waiting.add(item)
      // Not in the event: Chromium starts a download only after `will-download`, and may not be asked for more while it reports.
      item.once('updated', () => setImmediate(() => waiting.has(item) && item.pause()))
      profiles.askForSeveralDownloads(profileId, asker!, site, (yes) => {
        waiting.delete(item)
        this.tellTogether(yes ? 'Downloading' : 'Didn’t download', site)
        if (!yes) return throwAway(item)
        if (item.getState() === 'interrupted' && !item.canResume()) return startOver()
        item.resume()
        this.follow(item, info, { unasked: true, oneOfMany }, startOver)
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

  private follow(item: DownloadItem, info: DownloadItemInfo, { unasked, oneOfMany }: { unasked: boolean; oneOfMany: boolean }, startOver: () => void): void {
    const timeLeft = new TimeLeft()
    const update = (state: DownloadItemInfo['state'], path = withoutNotWhole(item.getSavePath())) => {
      const placeNotChosen = !path && state !== 'interrupted'
      if (placeNotChosen) return
      const listed = this.items.includes(info)
      const news = !listed || info.state !== state
      const paused = item.isPaused()
      const pausedOrResumed = !!info.paused !== paused
      const [received, total] = [item.getReceivedBytes(), item.getTotalBytes()]
      Object.assign(info, { path, state, received, total, paused, timeLeft: timeLeft.inWords(total - received, item.getCurrentBytesPerSecond()) })
      if (path) info.filename = basename(path)
      if (!listed) this.items.unshift(info)
      if (news && state === 'interrupted') info.failure = item.canResume() ? (path && savingProblem(path, total - received)) || 'the connection was lost' : 'the site refused it'
      if (news && TOASTS[state] && (!oneOfMany || state === 'interrupted')) this.host.toast(`${TOASTS[state]} ${info.filename}`, info.id)
      if (news || pausedOrResumed) this.host.changed()
      else this.host.progressed()
    }
    const finish = async (state: DownloadItemInfo['state']) => {
      const path = state === 'completed' ? await nameWhole(item.getSavePath()) : undefined
      unfinished.delete(info)
      update(state, path)
      if (state !== 'completed') return void this.startOver.set(info.id, startOver)
      markFromInternet(info.path, info.url)
      this.host.finished?.(info.path, unasked)
      this.fetchIcon(info)
    }
    unfinished.set(info, item)
    if (item.getState() === 'completed') return void finish('completed')
    update('progressing')
    item.on('updated', (_event, state) => update(state))
    item.once('done', (_event, state) => void finish(state))
  }

  saveAs(page: WebContents, url: string, nameToSuggest?: string): void {
    this.addressesToAskWhere.set(url, nameToSuggest)
    page.downloadURL(url)
  }

  /** For a file YARC made itself. Resolves to what kept it from being saved, if anything did. */
  async keep(path: string, madeFrom: string, contents: Buffer): Promise<string | undefined> {
    const problem = savingProblem(path, contents.length)
    if (problem) return problem
    try {
      await writeFile(path, contents)
    } catch {
      return 'the file is open in another app or can’t be changed'
    }
    const size = contents.length
    const info: DownloadItemInfo = { id: newId(), filename: basename(path), path, url: withoutSignIn(madeFrom), state: 'completed', received: size, total: size, startedAt: Date.now() }
    this.items.unshift(info)
    this.fetchIcon(info)
    this.host.toast(`Saved ${info.filename}`, info.id)
    this.host.changed()
    return undefined
  }

  private fetchIcon({ id, path }: DownloadItemInfo): void {
    void app.getFileIcon(path).then((icon) => this.icons.set(id, icon), () => undefined)
  }

  private unfinishedItem(id: ID): DownloadItem | undefined {
    const info = this.items.find((candidate) => candidate.id === id)
    return info && unfinished.get(info)
  }

  pause(id: ID): void {
    this.unfinishedItem(id)?.pause()
  }

  cancel(id: ID): void {
    this.unfinishedItem(id)?.cancel()
  }

  /** On from where it stopped when that can be done, else from the start, in the same row. */
  resume(id: ID): void {
    const item = this.unfinishedItem(id)
    if (item?.canResume()) return item.resume()
    const startOver = this.startOver.get(id)
    this.startOver.delete(id)
    startOver?.()
  }

  async open(id: ID, reveal: boolean | undefined, win: BaseWindow): Promise<void> {
    const d = this.items.find((x) => x.id === id)
    if (!d) return
    if (reveal) return shell.showItemInFolder(d.path)
    if (d.state !== 'completed') return
    if (isDangerous(d.filename)) {
      const from = hostOf(d.url)
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        title: 'YARC',
        noLink: true,
        message: `Open “${d.filename}”?`,
        detail: `This kind of file can run programs on your computer${from ? `. It came from ${from}` : ''}. Only open it if you trust where it came from.`,
        buttons: ['Cancel', 'Open'],
        defaultId: 0,
        cancelId: 0
      })
      if (response !== 1) return
    }
    void shell.openPath(d.path)
  }

  /** Synchronous, so the drag starts while the button is still down; the icon was fetched when the download finished. */
  drag(id: ID, page: WebContents): void {
    const d = this.items.find((x) => x.id === id)
    const icon = this.icons.get(id)
    if (d?.state !== 'completed' || !icon || !existsSync(d.path)) return
    page.startDrag({ file: d.path, icon })
  }

  clearFinished(): void {
    for (const info of this.items) if (info.state === 'interrupted') this.cancel(info.id)
    const cleared = this.items.filter((info) => info.state !== 'progressing')
    this.items = this.items.filter((info) => info.state === 'progressing')
    for (const { id } of cleared) for (const kept of [this.icons, this.startOver]) kept.delete(id)
    this.host.changed()
  }
}

function isTaken(path: string): boolean {
  const isPath = (item: DownloadItem) => item.getSavePath().toLowerCase() === path.toLowerCase()
  return existsSync(path) || [...unfinished.values(), ...waiting].some(isPath)
}

/** `ending` comes after the name while the file isn't whole; the name itself has to be free as well. */
function freePath(path: string, ending = ''): string {
  const { dir, name, ext } = parse(path)
  let candidate = path
  for (let copy = 1; isTaken(candidate) || isTaken(candidate + ending); copy++) candidate = join(dir, `${name} (${copy})${ext}`)
  return candidate + ending
}

const withoutNotWhole = (path: string): string => (path.endsWith(NOT_WHOLE) ? path.slice(0, -NOT_WHOLE.length) : path)

/** Virus scanners on Windows hold a new file for a moment. One that is never let go keeps the name it has. */
async function nameWhole(path: string): Promise<string> {
  for (let attempt = 1; path.endsWith(NOT_WHOLE) && attempt <= NAMING_ATTEMPTS; attempt++) {
    const whole = freePath(withoutNotWhole(path))
    try {
      renameSync(path, whole)
      return whole
    } catch {
      await sleep(NAME_AGAIN_MS)
    }
  }
  return path
}

/** Chromium leaves behind what it has of a paused download. */
function throwAway(item: DownloadItem): void {
  item.cancel()
  rmSync(item.getSavePath(), { force: true })
}
