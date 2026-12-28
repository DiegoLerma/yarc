import { app, safeStorage, session, webContents, type ClearDataOptions, type IpcMainEvent, type NavigationHistory, type OnBeforeSendHeadersListenerDetails, type Session, type WebContents } from 'electron'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeFileAtomic } from './atomic-file'
import { createCookieCipher, unavailableCipher } from './cookie-cipher'
import { externalSchemeAllowed } from './external-link-info'
import { isEmptyFile, siteForFiles, type FileUse } from './file-access'
import { History } from './history'
import { bendPages } from './page-bends'
import { onPage } from './page-ipc'
import { PDF_VIEWER } from './page-scripts'
import { PermissionQueue, type MediaType } from './permission-queue'
import { runEvery } from './run-every'
import { hearOfSaveDialogs } from './save-dialogs'
import { markWhatIsSaved } from './saved-files'
import { SessionCookies, type Cipher } from './session-cookies'
import { registeredName } from './shown-site'
import { SiteDecisions } from './site-permissions'
import { spellingLanguages } from './spelling-languages'
import { swipeToNavigate } from './swipe-nav'
import { TabHistories } from './tab-histories'
import { servePractice } from './ui-origin'
import { clientHintsFor, IDENTITY_URLS, userAgentFor } from './useragent'
import { PAGE_IPC } from '../../shared/ipc'
import { externalSchemeOf, PERMISSION_KEYS, permissionOrigin, SEVERAL_DOWNLOADS } from '../../shared/permissions'
import type { ID } from '../../shared/types'
import { originOf } from '../../shared/url'

export interface ProfileRuntime {
  id: ID
  session: Session
  history: History
}

/** display-capture: a page can only ask after a click, and the screen picker it opens is the user's consent (share-picker.ts). */
const AUTO_GRANT = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'display-capture', 'screen-wake-lock', 'storage-access'])
const PROMPT = new Set(['media', 'geolocation', 'notifications', 'midi', 'midiSysex', 'clipboard-read', 'idle-detection', 'hid', 'serial', 'usb', 'window-management'])
const MEDIA_VETO_MS = 60 * 60_000
const SITE_DATA: NonNullable<ClearDataOptions['dataTypes']> = ['cookies', 'localStorage', 'indexedDB', 'serviceWorkers', 'fileSystems', 'webSQL', 'backgroundFetch']

/** Electron's check can't say "ask", and Meet never requests on "denied"; only permissions.query omits securityOrigin. */
const ASK_ON_REQUEST = new Set(['media'])

const mayAskToNotify = new WeakMap<Session, (event: IpcMainEvent) => boolean>()
onPage(PAGE_IPC.mayAskToNotify, (event) => {
  event.returnValue = mayAskToNotify.get(event.sender.session)?.(event)
})

function crossOrigin(url: string, embedding: string | undefined): boolean {
  if (!embedding) return false
  return originOf(url) !== originOf(embedding)
}

const tabsShowing = (site: string, ses: Session): WebContents[] =>
  webContents.getAllWebContents().filter((page) => !page.isDestroyed() && page.session === ses && siteForFiles(page.getURL()) === site)

const frameMayUse = (site: string, { isDirectory, fileAccessType, filePath }: FileUse): boolean =>
  !isDirectory && (fileAccessType === 'readable' || (site === PDF_VIEWER && isEmptyFile(filePath)))

/** Not on macOS: the Keychain would ask for the login password after every update (docs/electron-notes.md section 8). */
async function systemCookieCipher(): Promise<Cipher | undefined> {
  if (process.platform === 'darwin' || !(await safeStorage.isAsyncEncryptionAvailable())) return undefined
  return createCookieCipher({
    encrypt: (text) => safeStorage.encryptStringAsync(text),
    decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result
  })
}

// Not `clear()`: Electron ignores it while the page is being reloaded.
function forgetPagesAround(history: NavigationHistory): void {
  for (let index = history.length() - 1; index >= 0; index--) history.removeEntryAtIndex(index)
}

export class Profiles {
  private runtimes = new Map<ID, ProfileRuntime>()
  readonly permissionQueue: PermissionQueue
  private siteDecisions = new Map<ID, SiteDecisions>()
  private watched = new WeakSet<WebContents>()
  private activeMediaPages = new Map<number, number>()
  private sessionCookies = new Map<ID, SessionCookies>()
  private cookieCipher: Cipher | undefined = unavailableCipher(new Error('the cookie encryption is not ready yet'))
  private spellChecked = new WeakSet<Session>()
  /** Opened on their own too: history sync reads every profile's history without starting its session. */
  private histories = new Map<ID, History>()
  readonly tabHistories: TabHistories | undefined

  constructor(
    private onCreated: (rt: ProfileRuntime) => void,
    private incognito: boolean,
    onPermissionsChanged: () => void,
    private askForAnotherFolder: (page: WebContents | null) => Promise<boolean>,
    private isInSight: (page: WebContents) => boolean
  ) {
    this.permissionQueue = new PermissionQueue((id) => this.decisions(id), onPermissionsChanged)
    this.tabHistories = incognito ? undefined : new TabHistories(join(app.getPath('userData'), 'tab-histories.json'))
  }

  static partition(id: ID): string {
    return `persist:profile-${id}`
  }

  dir(id: ID): string {
    return join(app.getPath('userData'), 'Profiles', id)
  }

  decisions(id: ID): SiteDecisions {
    let d = this.siteDecisions.get(id)
    if (d) return d
    if (this.incognito) d = new SiteDecisions()
    else {
      const file = this.permissionsFile(id)
      let stored: unknown
      try {
        stored = JSON.parse(readFileSync(file, 'utf8'))
      } catch (err) {
        // Not the error itself: one from reading JSON quotes a piece of the file, which names sites.
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[profiles] could not read the saved site permissions, starting without them:', (err as NodeJS.ErrnoException).code ?? (err as Error).name)
      }
      d = new SiteDecisions(stored, (data) => {
        try {
          mkdirSync(this.dir(id), { recursive: true, mode: 0o700 })
          writeFileAtomic(file, JSON.stringify(data))
        } catch (err) {
          console.error('Saving site permissions failed', err)
        }
      })
    }
    this.siteDecisions.set(id, d)
    return d
  }

  /** False for a setting the settings page can't make. */
  setSitePermission(profileId: ID, origin: string, key: string, setting: 'allow' | 'block' | 'reset'): boolean {
    if (typeof origin !== 'string' || typeof key !== 'string') return false
    const externalScheme = externalSchemeOf(key)
    const validKey = externalScheme
      ? externalSchemeAllowed(externalScheme) && origin.startsWith('https://')
      : (PERMISSION_KEYS as readonly string[]).includes(key)
    const settable = permissionOrigin(origin) === origin && validKey && ['allow', 'block'].includes(setting)
    if (setting !== 'reset' && !settable) return false
    const decisions = this.decisions(profileId)
    if (setting === 'reset') decisions.reset(origin, key)
    else decisions.set(origin, key, setting)
    this.permissionQueue.settle()
    return true
  }

  downloadsFile(id: ID): string | undefined {
    return this.incognito ? undefined : join(this.dir(id), 'downloads.json')
  }

  private permissionsFile(id: ID): string {
    return join(this.dir(id), 'permissions.json')
  }

  /** Before any session cookies are kept. On Linux it can wait for the user to unlock the keyring. */
  async prepareCookieEncryption(): Promise<void> {
    this.cookieCipher = await systemCookieCipher().catch(unavailableCipher)
  }

  /** Before its pages load. */
  async restoreSessionCookies(ids: ID[]): Promise<void> {
    if (this.incognito) return
    await Promise.all(ids.map((id) => this.keepSessionCookies(id).restore()))
  }

  private keepSessionCookies(id: ID): SessionCookies {
    let kept = this.sessionCookies.get(id)
    if (!kept) {
      kept = new SessionCookies(this.sessionOf(id), join(this.dir(id), 'session-cookies.json'), this.cookieCipher)
      this.sessionCookies.set(id, kept)
    }
    return kept
  }

  // The languages are chosen in the tick that makes the session: Chromium crashes when they change as a new profile's dictionary download ends.
  private sessionOf(id: ID): Session {
    const ses = session.fromPartition(this.incognito ? `incognito-${id}` : Profiles.partition(id))
    if (!this.spellChecked.has(ses)) {
      this.spellChecked.add(ses)
      ses.setSpellCheckerLanguages(spellingLanguages(app.getPreferredSystemLanguages(), ses.availableSpellCheckerLanguages))
    }
    return ses
  }

  get(id: ID): ProfileRuntime {
    let rt = this.runtimes.get(id)
    if (rt) return rt
    const ses = this.sessionOf(id)
    if (!this.incognito) this.keepSessionCookies(id)
    ses.setUserAgent(app.userAgentFallback)
    listenBeforeSendHeaders(ses)
    swipeToNavigate(ses)
    bendPages(ses)
    servePractice(ses)
    this.permissions(ses, id)
    rt = { id, session: ses, history: this.history(id) }
    this.runtimes.set(id, rt)
    this.onCreated(rt)
    return rt
  }

  history(id: ID): History {
    let opened = this.histories.get(id)
    if (!opened) {
      opened = new History(this.incognito ? undefined : this.dir(id))
      this.histories.set(id, opened)
    }
    return opened
  }

  forgetBackAndForward(id: ID): void {
    const cleared = this.sessionOf(id)
    for (const page of webContents.getAllWebContents()) if (page.session === cleared) forgetPagesAround(page.navigationHistory)
    this.tabHistories?.forgetProfile(id)
  }

  cacheSize(id: ID): Promise<number> {
    return this.sessionOf(id).getCacheSize()
  }

  async clearSiteData(id: ID, chosen: { cookies: boolean; cache: boolean }): Promise<void> {
    if (this.incognito) return
    if (chosen.cookies) {
      this.forgetSessionCookies(id)
      this.keepSessionCookies(id)
    }
    const dataTypes = [...(chosen.cookies ? SITE_DATA : []), ...(chosen.cache ? (['cache'] as const) : [])]
    // Not clearStorageData: that wipes what extensions keep too. No types at all would mean every type.
    if (dataTypes.length) await this.sessionOf(id).clearData({ dataTypes })
  }

  /** Those `forgetSite` takes away. */
  async countCookies(id: ID, origin: string): Promise<number> {
    const site = `.${registeredName(new URL(origin).hostname)}`
    // Electron's own `domain` filter leaves out the cookies of a name under the site.
    const cookies = await this.sessionOf(id).cookies.get({})
    return cookies.filter(({ domain }) => `.${domain}`.endsWith(site)).length
  }

  /** Chromium takes the cookies of the whole site (example.com and every name under it), and the rest of this name alone, with or without www. and https. */
  async forgetSite(id: ID, origin: string): Promise<void> {
    const name = new URL(origin).host.replace(/^www\./, '')
    const origins = [`https://${name}`, `https://www.${name}`, `http://${name}`, `http://www.${name}`].filter((one) => URL.canParse(one))
    await this.sessionOf(id).clearData({ dataTypes: [...SITE_DATA, 'cache'], origins, originMatchingMode: 'third-parties-included' })
  }

  private forgetSessionCookies(id: ID): void {
    this.keepSessionCookies(id).forget()
    this.sessionCookies.delete(id)
  }

  all(): ProfileRuntime[] {
    return [...this.runtimes.values()]
  }

  /** Its folders go at the next launch (purgeDeleted), when no session has them open. */
  async remove(id: ID): Promise<void> {
    this.siteDecisions.delete(id)
    this.histories.get(id)?.close()
    this.histories.delete(id)
    const rt = this.runtimes.get(id)
    this.runtimes.delete(id)
    if (this.incognito) return void (await rt?.session.clearData())
    this.tabHistories?.forgetProfile(id)
    for (const file of [this.permissionsFile(id), this.downloadsFile(id)!]) rmSync(file, { force: true })
    this.forgetSessionCookies(id)
    Profiles.markDeleted(id)
    await (rt?.session ?? session.fromPartition(Profiles.partition(id))).clearData()
  }

  private static deletedFile(): string {
    return join(app.getPath('userData'), 'Profiles', 'deleted.json')
  }

  private static markDeleted(id: ID): void {
    const file = Profiles.deletedFile()
    let ids: string[] = []
    try {
      const stored: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (Array.isArray(stored)) ids = stored.filter((x): x is string => typeof x === 'string')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[profiles] could not read which profiles still wait to be removed', err)
    }
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      writeFileSync(file, JSON.stringify([...new Set([...ids, id])]), { mode: 0o600 })
    } catch (err) {
      console.error('[profiles] could not note the deleted profile', err)
    }
  }

  /** At launch, before any session. */
  static purgeDeleted(): void {
    const file = Profiles.deletedFile()
    let ids: unknown
    try {
      ids = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      return
    }
    const userData = app.getPath('userData')
    for (const id of Array.isArray(ids) ? ids : []) {
      if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) continue
      rmSync(join(userData, 'Partitions', `profile-${id}`), { recursive: true, force: true })
      rmSync(join(userData, 'Profiles', id), { recursive: true, force: true })
    }
    rmSync(file, { force: true })
  }

  mayNotify(id: ID, url: string): boolean {
    const site = permissionOrigin(url)
    return !!site && this.decisions(id).answer(site, 'notifications') === true
  }

  hasActiveMediaGrant(wcId: number, now = Date.now()): boolean {
    const grantedAt = this.activeMediaPages.get(wcId)
    return grantedAt !== undefined && now - grantedAt < MEDIA_VETO_MS
  }

  mayStillCapture(wcId: number): boolean {
    return this.activeMediaPages.has(wcId)
  }

  renewMediaGrant(wcId: number, now = Date.now()): void {
    if (this.activeMediaPages.has(wcId)) this.activeMediaPages.set(wcId, now)
  }

  markCapturing(wc: WebContents): void {
    this.activeMediaPages.set(wc.id, Date.now())
    this.cancelRequestsOnLeave(wc)
  }

  closeAll(): void {
    runEvery([...this.histories.values()].map((history) => () => history.close()))
    for (const kept of this.sessionCookies.values()) kept.save()
    this.tabHistories?.flush()
  }

  private permissions(ses: Session, profileId: ID): void {
    const { files } = this.decisions(profileId)
    hearOfSaveDialogs(ses, {
      closed: (page, site, fileName) => {
        this.cancelRequestsOnLeave(page)
        return files.saveDialogClosed(site, page.id, fileName)
      },
      chosenFileAskedAbout: (page, dialog, alreadyAllowed) => {
        const found = files.allowChosen(dialog, page.id, alreadyAllowed)
        this.permissionQueue.settle()
        return found
      }
    })
    // Without an answer the page can't open another dialog until it reloads.
    ses.on('file-system-access-restricted', (_event, { webContents: page }, answer) => {
      void this.askForAnotherFolder(page).then((chooseAnother) => answer(chooseAnother ? 'tryAgain' : 'deny'))
    })
    // A frame's permission is the top-level page's: the prompt names the site the user is on (a frame still needs the page's `allow`).
    ses.setPermissionCheckHandler((wc, permission, origin, details) => {
      if (AUTO_GRANT.has(permission)) return true
      if (permission === 'fileSystem') {
        const file = details as FileUse
        const allowed = this.mayUseFile(ses, profileId, siteForFiles(origin), file)
        if (allowed && file.fileAccessType === 'writable') markWhatIsSaved(file)
        return allowed
      }
      if (permission === 'notifications' && crossOrigin(origin, (details as { embeddingOrigin?: string }).embeddingOrigin)) return false
      const top = permissionOrigin(wc && !details.isMainFrame ? wc.getURL() : origin)
      if (!top) return false
      const type = (details as { mediaType?: string }).mediaType
      const media = type === 'video' || type === 'audio' ? [type as MediaType] : undefined
      const askOnRequest = ASK_ON_REQUEST.has(permission) && details.securityOrigin === undefined
      return this.permissionQueue.decided(profileId, top, permission, media, wc?.id) ?? askOnRequest
    })
    mayAskToNotify.set(ses, ({ sender, senderFrame }) => this.permissionQueue.decided(profileId, permissionOrigin(senderFrame?.origin ?? ''), 'notifications', undefined, sender.id) === undefined)
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      if (AUTO_GRANT.has(permission)) return callback(true)
      if (permission === 'fileSystem' && wc) return this.folderChosen(wc, profileId, details as unknown as FileUse, callback)
      if (!PROMPT.has(permission) || !wc) return callback(false)
      // Meet inside Gmail would otherwise ask on every launch.
      if (permission === 'notifications' && !details.isMainFrame && crossOrigin(details.requestingUrl, wc.getURL())) return callback(false)
      const top = permissionOrigin(details.isMainFrame ? details.requestingUrl : wc.getURL())
      if (!top) return callback(false)
      const requested = (details as { mediaTypes?: string[] }).mediaTypes ?? []
      const mediaTypes = requested.filter((t): t is MediaType => t === 'video' || t === 'audio')
      this.cancelRequestsOnLeave(wc)
      const done = (allowed: boolean) => {
        if (allowed && permission === 'media') this.markCapturing(wc)
        callback(allowed)
      }
      this.permissionQueue.request({ profileId, wcId: wc.id, origin: top, permission, mediaTypes: permission === 'media' ? mediaTypes : undefined }, done)
    })
  }

  askForSeveralDownloads(profileId: ID, page: WebContents, origin: string, answered: (allowed: boolean) => void): void {
    this.cancelRequestsOnLeave(page)
    this.permissionQueue.request({ profileId, wcId: page.id, origin, permission: SEVERAL_DOWNLOADS }, answered)
  }

  private fileQuestion?: NodeJS.Immediate

  // Electron's check can't wait for an answer: the page is refused while the question comes up.
  private mayUseFile(ses: Session, profileId: ID, origin: string, file: FileUse): boolean {
    if (!origin) return false
    const { files } = this.decisions(profileId)
    const tellsWhichWasChosen = files.noticeAskedAbout(origin, file)
    const tabs = tabsShowing(origin, ses)
    const tab = tabs.find((page) => page.isFocused()) ?? tabs.find(this.isInSight) ?? tabs[0]
    if (!tab) return frameMayUse(origin, file)
    this.cancelRequestsOnLeave(tab)
    const known = files.decided(origin, file)
    // The question waits until Electron is done: in a rename it checks the folder right after the new name, which nobody gave the page.
    if (file.isDirectory && file.fileAccessType === 'writable') clearImmediate(this.fileQuestion)
    if (known === undefined && !tellsWhichWasChosen)
      this.fileQuestion = setImmediate(() => {
        if (!tab.isDestroyed()) this.permissionQueue.request({ profileId, wcId: tab.id, origin, permission: 'fileSystem', file, pageMustTryAgain: true }, () => {})
      })
    return known ?? false
  }

  // Chromium asks for writing first, then for reading, and gives the page the folder at the second answer: that waits for the first.
  private folderChosen(wc: WebContents, profileId: ID, folder: FileUse, callback: (allowed: boolean) => void): void {
    const origin = siteForFiles(wc.getURL())
    if (!origin) return callback(false)
    this.cancelRequestsOnLeave(wc)
    this.decisions(profileId).files.note(origin, { ...folder, fileAccessType: 'readable' }, true)
    const writing = { profileId, wcId: wc.id, origin, permission: 'fileSystem', file: { ...folder, fileAccessType: 'writable' as const } }
    if (folder.fileAccessType === 'writable') return this.permissionQueue.request(writing, callback)
    if (!this.permissionQueue.joinWaiting(writing, () => callback(true))) callback(true)
  }

  cancelRequestsOnLeave(wc: WebContents): void {
    if (this.watched.has(wc)) return
    this.watched.add(wc)
    const id = wc.id
    wc.on('did-start-navigation', (details) => {
      // The address of the next file starts one too, and the page stays.
      if (details.isMainFrame && !details.isSameDocument) this.permissionQueue.cancel(id, SEVERAL_DOWNLOADS, 'extension')
    })
    wc.on('did-navigate', () => this.pageLeft(id))
    wc.once('destroyed', () => this.pageLeft(id))
  }

  private pageLeft(wcId: number): void {
    this.permissionQueue.cancel(wcId)
    this.activeMediaPages.delete(wcId)
    for (const [id, decisions] of this.siteDecisions) {
      decisions.pageLeft(wcId)
      for (const site of decisions.files.allowedBySite.keys()) {
        const [tab] = tabsShowing(site, this.sessionOf(id))
        if (tab) this.cancelRequestsOnLeave(tab)
        else decisions.files.allowedBySite.delete(site)
      }
    }
  }
}

type HeaderRewrite = (details: OnBeforeSendHeadersListenerDetails, headers: Record<string, string>) => Record<string, string> | undefined

/** A session has one onBeforeSendHeaders listener: site identity rules, plus extensions' header rules while they have any (they cost every request a trip to main). */
export function listenBeforeSendHeaders(ses: Session, extensions?: HeaderRewrite): void {
  const urls = extensions ? ['<all_urls>'] : IDENTITY_URLS
  ses.webRequest.onBeforeSendHeaders({ urls }, (details, callback) => {
    // Chrome sends its client hints before its other headers.
    const hints = clientHintsFor(details.url, process.versions.chrome, process.platform)
    const mainFrame = details.resourceType === 'mainFrame'
    const agent = mainFrame ? details.webContents?.getUserAgent() : details.requestHeaders['User-Agent']
    const ua = userAgentFor(details.url, ses.getUserAgent(), process.versions.chrome, process.versions.electron, agent, mainFrame)
    const headers = { ...hints, ...details.requestHeaders, 'User-Agent': ua }
    callback({ requestHeaders: extensions?.(details, headers) ?? headers })
  })
}
