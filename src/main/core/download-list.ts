import { app, dialog, shell, type BaseWindow, type DownloadItem, type NativeImage, type Session, type WebContents } from 'electron'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { basename, join, parse } from 'node:path'
import type { DownloadItemInfo, ID } from '../../shared/types'
import { hostOf, withoutSignIn } from '../../shared/url'
import { DownloadBurst, isDangerous, markFromInternet, savingProblem, TimeLeft } from './downloads'
import { newId } from './store'

export interface DownloadHost {
  /** `downloadId`: the toast is this download's, the one its next toast replaces and a press opens. */
  toast(text: string, downloadId?: ID): void
  startedByPage(page: WebContents): boolean
  closeOpenedForDownload(page: WebContents): void
  changed(): void
  progressed(): void
  finished?(path: string, unasked: boolean): void
}

const TOASTS: Partial<Record<DownloadItemInfo['state'], string>> = { progressing: 'Downloading', completed: 'Downloaded', interrupted: 'Couldn’t download' }

/** From every window, an incognito one that closed meanwhile too: its downloads go on. */
const unfinished = new Map<DownloadItemInfo, DownloadItem>()

export const runningDownloadNames = (): string[] => [...unfinished.keys()].filter((info) => info.state === 'progressing').map((info) => info.filename)

/** Also those that failed, whose half of the file would stay behind under its full name. */
export function stopDownloads(): void {
  for (const item of unfinished.values()) item.cancel()
}

export class DownloadList {
  items: DownloadItemInfo[] = []
  private burst = new DownloadBurst()
  private icons = new Map<ID, NativeImage>()
  private startOver = new Map<ID, () => void>()
  private startingOverByAddress = new Map<string, DownloadItemInfo>()
  private addressesToAskWhere = new Map<string, string | undefined>()

  constructor(private host: DownloadHost) {}

  watch(session: Session, profileId: ID): void {
    session.on('will-download', (event, item, wc) => {
      const [address] = item.getURLChain()
      const nameToSuggest = this.addressesToAskWhere.get(address)
      const asksWhere = this.addressesToAskWhere.delete(address)
      const site = hostOf(wc && !wc.isDestroyed() ? wc.getURL() : '') || hostOf(item.getURL())
      const unasked = !asksWhere && !!wc && this.host.startedByPage(wc)
      if (wc && !wc.isDestroyed()) this.host.closeOpenedForDownload(wc)
      if (unasked && !this.burst.allow(`${profileId}|${site}`)) {
        event.preventDefault()
        this.host.toast(`Blocked more downloads from ${site || 'this page'}`)
        return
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
      else item.setSavePath(uniquePath(info.path || join(app.getPath('downloads'), info.filename)))
      const startOver = () => {
        this.startingOverByAddress.set(address, info)
        session.downloadURL(address)
      }
      this.follow(item, info, unasked, startOver)
    })
  }

  private follow(item: DownloadItem, info: DownloadItemInfo, unasked: boolean, startOver: () => void): void {
    const timeLeft = new TimeLeft()
    const update = (state: DownloadItemInfo['state']) => {
      const path = item.getSavePath()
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
      if (news && TOASTS[state]) this.host.toast(`${TOASTS[state]} ${info.filename}`, info.id)
      if (news || pausedOrResumed) this.host.changed()
      else this.host.progressed()
    }
    unfinished.set(info, item)
    update('progressing')
    item.on('updated', (_event, state) => update(state))
    item.once('done', (_event, state) => {
      unfinished.delete(info)
      update(state)
      if (state !== 'completed') return void this.startOver.set(info.id, startOver)
      markFromInternet(info.path, info.url)
      this.host.finished?.(info.path, unasked)
      this.fetchIcon(info)
    })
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

function uniquePath(path: string): string {
  const { dir, name, ext } = parse(path)
  let candidate = path
  for (let copy = 1; existsSync(candidate); copy++) candidate = join(dir, `${name} (${copy})${ext}`)
  return candidate
}
