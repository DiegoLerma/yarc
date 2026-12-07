// Not enableBlockingInSession(): it registers global IPC handlers per session (a second profile throws).
import { ElectronBlocker } from '@ghostery/adblocker-electron'
import { utilityProcess, type HeadersReceivedResponse, type InsertCSSOptions, type IpcMainEvent, type OnBeforeRequestListenerDetails, type OnHeadersReceivedListenerDetails, type Session, type WebContents } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { Settings } from '../../shared/types'
import { PAGE_IPC } from '../../shared/ipc'
import { hostOf } from '../../shared/url'
import { handlePage, onPage } from '../core/page-ipc'
import { perf } from '../core/perf'
import { netRulesFor, type ExtensionRuleState } from './declarative-net-request'

const PRELOAD = createRequire(__filename).resolve('@ghostery/adblocker-electron-preload')
const SCRIPTLETS_PRELOAD = join(__dirname, '../preload/adblock-scriptlets.js')
const FILTERS_MAX_AGE = 24 * 3600_000
const FILTERS_CHECK_INTERVAL = 3600_000
const FRAME_TYPES = ['mainFrame', 'subFrame'] as const

interface SessionWebRequestState {
  ref?: WeakRef<Session>
  attached: boolean
  hasRules: boolean
  hasResponseHeaders: boolean
  beforeMode: 'none' | 'all'
  headersMode: 'none' | 'frames' | 'all'
}

export class AdBlock {
  private engine: ElectronBlocker | undefined
  private sessionRefs = new Set<WeakRef<Session>>()
  private sessionStates = new WeakMap<Session, SessionWebRequestState>()
  private blocked = new Map<number, { total: number; hosts: Map<string, number> }>()
  private pendingReloads = new Map<WebContents, NodeJS.Timeout>()
  enabled = true
  allowlist = new Set<string>()

  constructor(
    private cacheFile: string,
    private onChange: () => void
  ) {
    onPage(PAGE_IPC.adblockScriptlets, (e, url) => {
      e.returnValue = this.engine && this.activeFor(e.sender, String(url)) ? firstInjection(this.engine, e, String(url)) : []
    })
    // Without `msg` it's the page's first injection, which adblock-scriptlets already did synchronously.
    handlePage(PAGE_IPC.cosmeticFilters, (e, url, msg) => {
      if (msg === undefined || !this.engine || !this.activeFor(e.sender, String(url))) return
      return this.engine.onInjectCosmeticFilters(e as never, String(url), msg as never)
    })
    handlePage(PAGE_IPC.mutationObserverEnabled, (e) =>
      this.engine ? this.engine.onIsMutationObserverEnabled(e) : false
    )
  }

  /** Pages load unfiltered until it's ready. Checked hourly: YouTube's fixes go stale within days in an app left open. */
  async load(): Promise<void> {
    const age = await stat(this.cacheFile).then((info) => Date.now() - info.mtimeMs, () => Infinity)
    const built = age >= FILTERS_MAX_AGE && (await buildEngine(this.cacheFile))
    if (age >= FILTERS_MAX_AGE && !built) console.warn('[adblock] could not download filter lists')
    if (built || !this.engine) {
      const cached = await readFile(this.cacheFile).catch(() => undefined)
      if (cached) this.use(ElectronBlocker.deserialize(new Uint8Array(cached)))
    }
    setTimeout(() => void this.load(), FILTERS_CHECK_INTERVAL).unref()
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
    this.refreshAllSessions()
  }

  attach(session: Session): void {
    let state = this.sessionStates.get(session)
    if (state?.attached) return
    if (!state) {
      const rulesState = netRulesFor(session)?.ruleState
      state = {
        attached: true,
        hasRules: rulesState?.hasRules ?? false,
        hasResponseHeaders: rulesState?.hasResponseHeaders ?? false,
        beforeMode: 'none',
        headersMode: 'none'
      }
      this.sessionStates.set(session, state)
    } else {
      state.attached = true
    }
    state.ref = new WeakRef(session)
    this.sessionRefs.add(state.ref)
    session.registerPreloadScript({ type: 'frame', filePath: PRELOAD })
    session.registerPreloadScript({ type: 'frame', filePath: SCRIPTLETS_PRELOAD })
    this.refreshSession(session, state)
  }

  detach(session: Session): void {
    const state = this.sessionStates.get(session)
    if (!state) return
    this.sessionStates.delete(session)
    if (state.ref) this.sessionRefs.delete(state.ref)
    if (state.beforeMode !== 'none') session.webRequest.onBeforeRequest(null)
    if (state.headersMode !== 'none') session.webRequest.onHeadersReceived(null)
  }

  setExtensionRules(session: Session, rules: ExtensionRuleState): void {
    const existing = this.sessionStates.get(session)
    if (existing) {
      existing.hasRules = rules.hasRules
      existing.hasResponseHeaders = rules.hasResponseHeaders
      if (existing.attached) this.refreshSession(session, existing)
      return
    }
    this.sessionStates.set(session, {
      attached: false,
      hasRules: rules.hasRules,
      hasResponseHeaders: rules.hasResponseHeaders,
      beforeMode: 'none',
      headersMode: 'none'
    })
  }

  private refreshAllSessions(): void {
    for (const ref of this.sessionRefs) {
      const session = ref.deref()
      if (!session) {
        this.sessionRefs.delete(ref)
        continue
      }
      const state = this.sessionStates.get(session)
      if (state?.attached) this.refreshSession(session, state)
    }
  }

  private refreshSession(session: Session, state: SessionWebRequestState): void {
    const adblockActive = this.enabled && !!this.engine
    const wantBefore: SessionWebRequestState['beforeMode'] = adblockActive || state.hasRules ? 'all' : 'none'
    // Ghostery's onHeadersReceived only adds CSP directives on frames; widen to all types only while an extension has responseHeaders rules.
    const wantHeaders: SessionWebRequestState['headersMode'] = state.hasResponseHeaders ? 'all' : adblockActive ? 'frames' : 'none'

    if (wantBefore !== state.beforeMode) {
      state.beforeMode = wantBefore
      if (wantBefore === 'none') {
        session.webRequest.onBeforeRequest(null)
      } else {
        // Electron keeps one listener per event: extensions' declarativeNetRequest rules go through this one too.
        session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
          const byExtension = state.hasRules ? netRulesFor(session)?.beforeRequest(details) : undefined
          if (byExtension) return callback(byExtension)
          if (!this.engine || details.resourceType === 'mainFrame' || !this.activeForRequest(details)) return callback({})
          this.engine.onBeforeRequest(details, callback)
        })
      }
    }

    if (wantHeaders !== state.headersMode) {
      state.headersMode = wantHeaders
      if (wantHeaders === 'none') {
        session.webRequest.onHeadersReceived(null)
      } else if (wantHeaders === 'frames') {
        session.webRequest.onHeadersReceived({ urls: ['<all_urls>'], types: [...FRAME_TYPES] }, (details, callback) => {
          perf?.add('response headers hook', 1)
          if (!this.engine || !this.activeForRequest(details)) return callback({})
          this.engine.onHeadersReceived(details, callback)
        })
      } else {
        session.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (details, callback) => {
          perf?.add('response headers hook', 1)
          const rules = netRulesFor(session)
          const done = rules ? (response: HeadersReceivedResponse) => callback(rules.headersReceived(details, response)) : callback
          if (!this.engine || (details.resourceType !== 'mainFrame' && details.resourceType !== 'subFrame') || !this.activeForRequest(details)) return done({})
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
    if (!this.allowlist.size) return true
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
