import type { WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { approvalNeeded, siteOf, type AgentAnswer, type AgentApproval, type AgentGrants } from '../../shared/agent'
import { guardRequests, isGuarded, unguard, type GuardedRequest } from '../core/page-control'

/** Requests this soon after the app's click or keystroke count as the app's. */
const INPUT_ECHO_MS = 1500
/** A page load starting this soon after the app's input is the app's, and so is each redirect until it stops loading: an allowed site's redirector must not carry what the app read on to a new one. */
const NAVIGATION_ECHO_MS = 10_000
const ANSWER_WAIT_MS = 120_000
const EVERYTHING_FOR_MS = 30 * 60_000

interface PendingApproval {
  approval: AgentApproval
  askedAt: number
  timer: ReturnType<typeof setTimeout>
  resolve: (allowed: boolean) => void
}

/** Shared across every approval bucket in one run of YARC: tab ownership and whether any AI session has read page data. */
export interface AgentGuardState {
  readonly pageOwners: WeakMap<WebContents, AgentApprovals>
  hasRead: boolean
}

export class AgentApprovals {
  private grants: AgentGrants = { sites: new Set(), everythingUntil: 0 }
  private readonly visited = new Set<string>()
  private readonly asking: PendingApproval[] = []
  private lastInput = new WeakMap<WebContents, number>()
  private readonly guarded = new Set<WebContents>()
  private readonly installingCount = new Map<WebContents, number>()
  private readonly cleanups = new Map<WebContents, Set<() => void>>()
  private typed = new WeakSet<WebContents>()
  private readonly pendingRelease = new Set<WebContents>()
  private readonly releaseTimers = new Map<WebContents, ReturnType<typeof setTimeout>>()
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private appLoading = new WeakSet<WebContents>()
  private readonly loadsTracked = new WeakSet<WebContents>()
  /** A question about a page's request names the app that acted there last, not the one that first did. */
  private readonly lastApp = new WeakMap<WebContents, string>()
  /** A guard that finishes setting up after the session ended is lifted again. */
  private session = 0
  private disposed = false
  private readonly changed: () => void
  private readonly shared: AgentGuardState

  constructor(changed: () => void, shared: AgentGuardState) {
    this.changed = changed
    this.shared = shared
  }

  /** Changes when the session ends: work started before it must not go on. */
  get epoch(): number {
    return this.session
  }

  get current(): AgentApproval | undefined {
    return this.asking[0]?.approval
  }

  get currentAskedAt(): number | undefined {
    return this.asking[0]?.askedAt
  }

  /** True while this bucket still has active protection on `page`, even if DevTools detached the debugger in between. */
  private holds(page: WebContents): boolean {
    if ((this.installingCount.get(page) ?? 0) > 0) return true
    if (!this.guarded.has(page)) return false
    return this.typed.has(page) || this.appLoading.has(page) || this.sinceInput(page) < NAVIGATION_ECHO_MS || this.asking.length > 0
  }

  isBusyElsewhere(page: WebContents): boolean {
    const owner = this.shared.pageOwners.get(page)
    return !!owner && owner !== this && owner.holds(page)
  }

  owns(page: WebContents): boolean {
    return this.shared.pageOwners.get(page) === this && this.guarded.has(page) && isGuarded(page)
  }

  read(): void {
    this.shared.hasRead = true
  }

  inputSent(page: WebContents): void {
    this.lastInput.set(page, Date.now())
  }

  /** What the app typed stays in the page, which can send it whenever it likes: its requests are checked until it navigates away. */
  typedInto(page: WebContents): void {
    if (this.typed.has(page)) return
    this.typed.add(page)
    const remove = this.listen(page, 'did-navigate', () => {
      this.typed.delete(page)
      remove()
      if (this.pendingRelease.has(page)) this.releasePage(page)
    })
  }

  private clearPendingRelease(page: WebContents): void {
    this.pendingRelease.delete(page)
    const timer = this.releaseTimers.get(page)
    if (timer) {
      clearTimeout(timer)
      this.releaseTimers.delete(page)
    }
  }

  private retryPendingReleases(): void {
    for (const page of [...this.pendingRelease]) this.releasePage(page)
  }

  /** Releases one tab's guard once this bucket no longer needs to protect it (e.g. when a tab moves to another space, or after idle handoff). */
  releasePage(page: WebContents): void {
    if (this.shared.pageOwners.get(page) !== this) {
      this.clearPendingRelease(page)
      return
    }
    if (page.isDestroyed()) {
      this.clearPendingRelease(page)
      this.guarded.delete(page)
      this.lastInput.delete(page)
      this.shared.pageOwners.delete(page)
      return
    }
    if ((this.installingCount.get(page) ?? 0) > 0 || this.asking.length > 0 || this.typed.has(page) || this.appLoading.has(page)) {
      this.pendingRelease.add(page)
      return
    }
    const echoRemaining = NAVIGATION_ECHO_MS - this.sinceInput(page)
    if (echoRemaining > 0) {
      this.pendingRelease.add(page)
      const existing = this.releaseTimers.get(page)
      if (existing) clearTimeout(existing)
      const timer = setTimeout(() => {
        this.releaseTimers.delete(page)
        this.releasePage(page)
      }, echoRemaining)
      timer.unref()
      this.releaseTimers.set(page, timer)
      return
    }
    this.clearPendingRelease(page)
    unguard(page)
    this.guarded.delete(page)
    this.lastInput.delete(page)
    this.shared.pageOwners.delete(page)
  }

  reset(): void {
    this.session++
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
    for (const timer of this.releaseTimers.values()) clearTimeout(timer)
    this.releaseTimers.clear()
    this.pendingRelease.clear()
    for (const pending of this.asking.splice(0)) {
      clearTimeout(pending.timer)
      pending.resolve(false)
    }
    this.grants = { sites: new Set(), everythingUntil: 0 }
    this.visited.clear()
    this.lastInput = new WeakMap()
    this.typed = new WeakSet()
    this.appLoading = new WeakSet()
    for (const page of this.guarded) {
      if (this.shared.pageOwners.get(page) === this && !this.installingCount.has(page)) {
        unguard(page)
        this.shared.pageOwners.delete(page)
      }
    }
    this.guarded.clear()
    this.changed()
  }

  dispose(): void {
    this.disposed = true
    this.reset()
    for (const page of [...this.cleanups.keys()]) this.dropListeners(page)
  }

  answer(id: string, answer: AgentAnswer): boolean {
    const index = this.asking.findIndex((entry) => entry.approval.id === id)
    if (index < 0) return false
    const [{ approval, timer, resolve }] = this.asking.splice(index, 1)
    clearTimeout(timer)
    if (answer === 'site' && approval.site) this.grants.sites.add(approval.site)
    if (answer === 'everything') this.grants.everythingUntil = Date.now() + EVERYTHING_FOR_MS
    resolve(answer !== 'deny')
    if (!this.asking.length && this.pendingRelease.size && !this.retryTimer) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined
        if (!this.disposed && !this.asking.length) this.retryPendingReleases()
      }, 0)
      this.retryTimer.unref()
    }
    this.changed()
    return true
  }

  async allow(request: Omit<GuardedRequest, 'canCarryData'> & { secretField?: boolean }, client: string): Promise<boolean> {
    if (this.disposed) return false
    const site = siteOf(request.url)
    const action = approvalNeeded(request, { grants: this.grants, visited: this.visited, hasRead: this.shared.hasRead, now: Date.now() })
    const allowed = !action || (await this.ask({ id: randomUUID(), client, action, site }))
    if (allowed && request.navigation && site) this.visited.add(site)
    return allowed
  }

  private sinceInput(page: WebContents): number {
    return Date.now() - (this.lastInput.get(page) ?? 0)
  }

  /** The app whose input is behind what the page does now, if any: a tab it opens is the app's too. */
  actingIn(page: WebContents): string | undefined {
    if (!this.owns(page) || !(this.typed.has(page) || this.sinceInput(page) < INPUT_ECHO_MS)) return undefined
    return this.lastApp.get(page)
  }

  /** Holds the page's requests; those right after the app's input are checked like its own. */
  async guard(page: WebContents, client: string): Promise<boolean> {
    if (this.disposed) return false
    const prev = this.shared.pageOwners.get(page)
    if (prev && prev !== this) {
      if (prev.holds(page)) return false
      prev.releasePage(page)
      if (this.shared.pageOwners.get(page) && this.shared.pageOwners.get(page) !== this) return false
    }
    this.lastApp.set(page, client)
    if (this.owns(page)) {
      this.clearPendingRelease(page)
      return true
    }
    this.clearPendingRelease(page)
    this.shared.pageOwners.set(page, this)
    this.installingCount.set(page, (this.installingCount.get(page) ?? 0) + 1)
    const session = this.session
    const since = () => this.sinceInput(page)
    this.trackLoads(page, since)
    const theApps = (request: GuardedRequest) =>
      this.typed.has(page) || since() < INPUT_ECHO_MS || (request.navigation && (since() < NAVIGATION_ECHO_MS || this.appLoading.has(page)))
    let watching = false
    try {
      watching = await guardRequests(page, (request) =>
        request.canCarryData && theApps(request) ? this.allow(request, this.lastApp.get(page) ?? client) : Promise.resolve(true)
      )
    } finally {
      const remaining = (this.installingCount.get(page) ?? 1) - 1
      if (remaining <= 0) this.installingCount.delete(page)
      else this.installingCount.set(page, remaining)
    }
    if (this.disposed) {
      if (watching && this.shared.pageOwners.get(page) === this) {
        unguard(page)
        if (!this.installingCount.has(page) && !this.guarded.has(page)) this.shared.pageOwners.delete(page)
      }
      return false
    }
    // A guard set up across a reset stays (the next reset lifts it) rather than being lifted under a call that already relies on it; the reset forgot what the app did, so it holds nothing until the app acts again.
    if (watching && !page.isDestroyed() && !this.guarded.has(page)) {
      this.guarded.add(page)
    }
    if (!watching && this.shared.pageOwners.get(page) === this && !this.installingCount.has(page) && !this.guarded.has(page)) {
      this.shared.pageOwners.delete(page)
    }
    if (!this.installingCount.has(page) && this.pendingRelease.has(page)) {
      this.releasePage(page)
    }
    return watching && session === this.session && this.owns(page)
  }

  private trackLoads(page: WebContents, sinceInput: () => number): void {
    if (this.loadsTracked.has(page)) return
    this.loadsTracked.add(page)
    this.listen(page, 'did-start-loading', () => {
      if (sinceInput() < NAVIGATION_ECHO_MS) this.appLoading.add(page)
    })
    this.listen(page, 'did-stop-loading', () => {
      this.appLoading.delete(page)
      if (this.pendingRelease.has(page)) this.releasePage(page)
    })
  }

  private listen(page: WebContents, event: string, listener: (...args: unknown[]) => void): () => void {
    if (page.isDestroyed()) return () => {}
    page.on(event as never, listener as never)
    let list = this.cleanups.get(page)
    if (!list) {
      list = new Set()
      this.cleanups.set(page, list)
      const onDestroy = () => {
        this.clearPendingRelease(page)
        this.guarded.delete(page)
        if (this.shared.pageOwners.get(page) === this) this.shared.pageOwners.delete(page)
        this.dropListeners(page)
      }
      page.once('destroyed', onDestroy)
      list.add(() => page.removeListener('destroyed', onDestroy))
    }
    const remove = () => {
      page.removeListener(event as never, listener as never)
      list.delete(remove)
    }
    list.add(remove)
    return remove
  }

  private dropListeners(page: WebContents): void {
    const list = this.cleanups.get(page)
    if (!list) return
    this.cleanups.delete(page)
    for (const remove of list) remove()
  }

  private ask(approval: AgentApproval): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.answer(approval.id, 'deny'), ANSWER_WAIT_MS)
      timer.unref()
      this.asking.push({ approval, askedAt: Date.now(), timer, resolve })
      this.changed()
    })
  }
}
