// Not enableBlockingInSession(): it registers global IPC handlers per session (a second profile throws).
import { ElectronBlocker } from '@ghostery/adblocker-electron'
import { utilityProcess, type HeadersReceivedResponse, type InsertCSSOptions, type IpcMainEvent, type OnBeforeRequestListenerDetails, type OnHeadersReceivedListenerDetails, type Session, type WebContents } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Settings } from '../../shared/types'
import { PAGE_IPC } from '../../shared/ipc'
import { hostOf } from '../../shared/url'
import { handlePage, onPage } from '../core/page-ipc'
import { perf } from '../core/perf'
import { netRulesFor } from './declarative-net-request'

const PRELOAD = createRequire(__filename).resolve('@ghostery/adblocker-electron-preload')
const SCRIPTLETS_PRELOAD = join(__dirname, '../preload/adblock-scriptlets.js')
const FILTERS_MAX_AGE = 24 * 3600_000
const FILTERS_CHECK_INTERVAL = 3600_000
const LONGEST_WAIT_FOR_SAVED_LISTS = 1000
const FRAME_TYPES = ['mainFrame', 'subFrame'] as const

interface SessionHooks {
  before: boolean
  headers: 'none' | 'frames' | 'all'
  preloads: string[]
}

export class AdBlock {
  private engine: ElectronBlocker | undefined
  private waitForSavedLists: Promise<unknown> = Promise.resolve()
  private sessions = new Map<Session, SessionHooks>()
  private blocked = new Map<number, { total: number; hosts: Map<string, number> }>()
  private pendingReloads = new Map<WebContents, NodeJS.Timeout>()
  enabled = true
  allowlist = new Set<string>()

  constructor(
    private cacheFile: string,
    private onChange: () => void
  ) {
    onPage(PAGE_IPC.adblockScriptlets, async (event, url) => {
      await this.waitForSavedLists
      event.returnValue = this.engine && this.activeFor(event.sender, String(url)) ? firstInjection(this.engine, event, String(url)) : []
    })
    // Without `msg` it's the page's first injection, which adblock-scriptlets already did synchronously.
    handlePage(PAGE_IPC.cosmeticFilters, (e, url, msg) => {
      if (msg === undefined || !this.engine || !this.activeFor(e.sender, String(url))) return
      return this.engine.onInjectCosmeticFilters(e as never, String(url), msg as never)
    })
    handlePage(PAGE_IPC.mutationObserverEnabled, async (event) => {
      await this.waitForSavedLists
      return this.engine ? this.engine.onIsMutationObserverEnabled(event) : false
    })
  }

  async load(): Promise<void> {
    const read = this.useSavedLists()
    this.waitForSavedLists = Promise.race([read, sleep(LONGEST_WAIT_FOR_SAVED_LISTS)])
    await read
    await this.keepListsFresh()
  }

  private async useSavedLists(): Promise<boolean> {
    try {
      this.use(ElectronBlocker.deserialize(new Uint8Array(await readFile(this.cacheFile))))
      return true
    } catch {
      return false
    }
  }

  private async keepListsFresh(): Promise<void> {
    const savedAt = this.engine ? await stat(this.cacheFile).then((info) => info.mtimeMs, () => 0) : 0
    const areStale = Date.now() - savedAt >= FILTERS_MAX_AGE
    const areReplaced = areStale && (await buildEngine(this.cacheFile)) && (await this.useSavedLists())
    if (areStale && !areReplaced) console.warn('[adblock] could not download filter lists')
    // YouTube's fixes go stale within days in an app left open.
    setTimeout(() => void this.keepListsFresh(), FILTERS_CHECK_INTERVAL).unref()
  }

  private use(engine: ElectronBlocker): void {
    this.engine = engine
    // Redirects swap an ad script for a harmless stub; they count as blocked too.
    const count = (request: { tabId?: number | string; domain?: string; hostname?: string }) => {
      const id = request.tabId
      if (typeof id !== 'number') return
      const page = this.blocked.get(id) ?? { total: 0, hosts: new Map<string, number>() }
      const host = request.domain || request.hostname || '?'
      page.total++
      page.hosts.set(host, (page.hosts.get(host) ?? 0) + 1)
      this.blocked.set(id, page)
      this.onChange()
    }
    engine.on('request-blocked', count)
    engine.on('request-redirected', count)
  }

  attach(session: Session): void {
    if (this.sessions.has(session)) return
    const state: SessionHooks = {
      before: false,
      headers: 'none',
      preloads: [
        session.registerPreloadScript({ type: 'frame', filePath: PRELOAD }),
        session.registerPreloadScript({ type: 'frame', filePath: SCRIPTLETS_PRELOAD })
      ]
    }
    this.sessions.set(session, state)
    this.refreshSession(session, state)
  }

  detach(session: Session): void {
    const state = this.sessions.get(session)
    if (!state) return
    this.sessions.delete(session)
    for (const id of state.preloads) session.unregisterPreloadScript(id)
    if (state.before) session.webRequest.onBeforeRequest(null)
    if (state.headers !== 'none') session.webRequest.onHeadersReceived(null)
  }

  refresh(session: Session): void {
    const state = this.sessions.get(session)
    if (state) this.refreshSession(session, state)
  }

  private refreshAllSessions(): void {
    for (const [session, state] of this.sessions) this.refreshSession(session, state)
  }

  private refreshSession(session: Session, state: SessionHooks): void {
    const rules = netRulesFor(session)?.ruleState
    const wantBefore = this.enabled || !!rules?.hasRules
    // Ghostery's onHeadersReceived only adds CSP directives on frames.
    const wantHeaders: SessionHooks['headers'] = rules?.hasResponseHeaders ? 'all' : this.enabled ? 'frames' : 'none'

    if (wantBefore !== state.before) {
      state.before = wantBefore
      if (!wantBefore) {
        session.webRequest.onBeforeRequest(null)
      } else {
        // Electron keeps one listener per event: extensions' declarativeNetRequest rules go through this one too.
        session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, async (details, callback) => {
          await this.waitForSavedLists
          const byExtension = netRulesFor(session)?.beforeRequest(details)
          if (byExtension) return callback(byExtension)
          if (!this.engine || !this.activeForRequest(details)) return callback({})
          this.engine.onBeforeRequest(details, callback)
        })
      }
    }

    if (wantHeaders !== state.headers) {
      state.headers = wantHeaders
      if (wantHeaders === 'none') {
        session.webRequest.onHeadersReceived(null)
      } else {
        const filter = wantHeaders === 'frames' ? { urls: ['<all_urls>'], types: [...FRAME_TYPES] } : { urls: ['<all_urls>'] }
        session.webRequest.onHeadersReceived(filter, (details, callback) => {
          perf?.add('response headers hook', 1)
          const netRules = netRulesFor(session)
          const done = netRules ? (response: HeadersReceivedResponse) => callback(netRules.headersReceived(details, response)) : callback
          if (!this.engine || !this.activeForRequest(details)) return done({})
          this.engine.onHeadersReceived(details, done)
        })
      }
    }
  }

  count(wc: WebContents): number {
    return this.blocked.get(wc.id)?.total ?? 0
  }

  blockedHosts(wc: WebContents): { host: string; count: number }[] {
    return [...(this.blocked.get(wc.id)?.hosts ?? [])].map(([host, count]) => ({ host, count })).sort((a, b) => b.count - a.count || a.host.localeCompare(b.host))
  }

  resetCount(wc: WebContents): void {
    if (this.blocked.delete(wc.id)) this.onChange()
  }

  sync(settings: Pick<Settings, 'adblock' | 'adblockAllowlist'>): void {
    const wasEnabled = this.enabled
    this.enabled = settings.adblock
    this.allowlist = new Set(settings.adblockAllowlist)
    if (this.enabled !== wasEnabled) this.refreshAllSessions()
  }

  /** Undefined for a page without a host. */
  toggleSite(settings: Pick<Settings, 'adblock' | 'adblockAllowlist'>, page: WebContents): { allowed: boolean; host: string } | undefined {
    const host = hostOf(page.getURL())
    if (!host) return undefined
    const list = settings.adblockAllowlist
    const allowed = !list.includes(host)
    settings.adblockAllowlist = allowed ? [...list, host] : list.filter((h) => h !== host)
    this.sync(settings)
    this.reloadSoon(page)
    return { allowed, host }
  }

  /** Overlapping reloads (double-clicking the shield) while requests are rewritten can crash Electron. */
  private reloadSoon(page: WebContents): void {
    clearTimeout(this.pendingReloads.get(page))
    this.pendingReloads.set(
      page,
      setTimeout(() => {
        this.pendingReloads.delete(page)
        if (page.isDestroyed()) return
        if (page.isLoading()) page.stop()
        page.reload()
      }, 250)
    )
  }

  isAllowed(url: string): boolean {
    if (!this.allowlist.size) return false
    const host = hostOf(url)
    return !!host && this.allowlist.has(host)
  }

  private activeFor(wc: WebContents | null | undefined, fallbackUrl?: string): boolean {
    if (!this.enabled) return false
    if (!this.allowlist.size) return true
    const page = wc && !wc.isDestroyed() ? wc.getURL() : ''
    return !this.isAllowed(page || fallbackUrl || '')
  }

  private activeForRequest(details: OnBeforeRequestListenerDetails | OnHeadersReceivedListenerDetails): boolean {
    if (!this.enabled) return false
    if (details.resourceType === 'mainFrame') return !this.isAllowed(details.url)
    return this.activeFor(details.webContents, details.referrer)
  }
}

/** Ghostery's first injection: styles go to the page, scriptlets come back for the preload to run before the page's own scripts. */
function firstInjection(engine: ElectronBlocker, e: IpcMainEvent, url: string): string[] {
  const scriptlets: string[] = []
  const sender = { insertCSS: (css: string, options: InsertCSSOptions) => e.sender.insertCSS(css, options), executeJavaScript: (code: string) => scriptlets.push(inOwnBlock(code)) }
  // Async only in name: it calls the sender before returning (it never awaits).
  void engine.onInjectCosmeticFilters({ frameId: e.frameId, processId: e.processId, sender } as never, url)
  return scriptlets
}

// As Ghostery's content script does: at top level each scriptlet's helpers (proxyApplyFn, JSONPath) would overwrite the previous one's, and two Function.prototype.toString proxies then call each other forever.
export function inOwnBlock(scriptlet: string): string {
  return `{\n${scriptlet}\n}`
}

function buildEngine(file: string): Promise<boolean> {
  const child = utilityProcess.fork(join(__dirname, 'adblock-build.js'), [file], { serviceName: 'YARC ad block lists' })
  return new Promise((resolve) => child.once('exit', (code) => resolve(code === 0)))
}
