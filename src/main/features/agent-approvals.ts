import type { WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { approvalNeeded, siteOf, type AgentAnswer, type AgentApproval, type AgentGrants } from '../../shared/agent'
import type { ID } from '../../shared/types'
import { guardRequests, isGuarded, unguard, type GuardCommit, type GuardedRequest } from '../core/page-control'
import {
  affectedPageBuckets,
  ensurePageBucket,
  grantKey,
  PendingNavigationQueue,
  syncLastPageActor,
  uniqueActors,
  type ApprovedActorSnapshot,
  type PageBucketActivity
} from './agent-nav-queue'

/** Requests this soon after the app's click or keystroke count as the app's. */
const INPUT_ECHO_MS = 1500
/** A page load starting this soon after the app's input is the app's, and so is each redirect until it stops loading: an allowed site's redirector must not carry what the app read on to a new one. */
const NAVIGATION_ECHO_MS = 10_000
const ANSWER_WAIT_MS = 120_000
const EVERYTHING_FOR_MS = 30 * 60_000

export class AgentApprovals {
  private grantsByKey = new Map<string, AgentGrants>()
  private readonly visitedByKey = new Map<string, Set<string>>()
  private readonly hasReadByKey = new Set<string>()
  private readonly bucketEpochs = new Map<string, number>()
  private readonly asking: { approval: AgentApproval; resolve: (allowed: boolean) => void; pageLoad?: { page: WebContents; loadEpoch: number } }[] = []
  private readonly guarded = new Set<WebContents>()
  private readonly loadsTracked = new WeakSet<WebContents>()
  private readonly navTracked = new WeakSet<WebContents>()
  /** Per-page actor provenance: each bucket keeps its own typed/input/loading flags so a later actor never relaxes an earlier actor's restrictions. */
  private pageBuckets = new WeakMap<WebContents, Map<string, PageBucketActivity>>()
  private readonly pendingNavs = new PendingNavigationQueue(NAVIGATION_ECHO_MS)
  private readonly deferredUnguard = new WeakSet<WebContents>()
  private readonly pendingGuardCallers = new WeakMap<WebContents, Set<() => boolean>>()
  private lastApp = new WeakMap<WebContents, string>()
  private lastPanelSpace = new WeakMap<WebContents, ID>()
  /** A guard that finishes setting up after the session ended is lifted again. */
  private session = 0
  private readonly changed: () => void

  constructor(changed: () => void) {
    this.changed = changed
  }

  /** Changes when the session or bucket ends: work started before it must not go on. */
  epochFor(panelSpaceId?: ID): string {
    return `${this.session}:${this.bucketEpochs.get(this.grantKey(panelSpaceId)) ?? 0}`
  }

  private bumpBucketEpoch(key: string): void {
    this.bucketEpochs.set(key, (this.bucketEpochs.get(key) ?? 0) + 1)
  }

  get current(): AgentApproval | undefined {
    return this.asking[0]?.approval
  }

  forPanel(spaceId: ID): AgentApproval | undefined {
    return this.asking.find((entry) => entry.approval.panelSpaceId === spaceId)?.approval
  }

  panelSpaceFor(page: WebContents): ID | undefined {
    return this.lastPanelSpace.get(page)
  }

  private ensureBucket(page: WebContents, panelSpaceId?: ID, client?: string): PageBucketActivity {
    return ensurePageBucket(this.pageBuckets, this.lastApp, page, panelSpaceId, client)
  }

  private syncLastActor(page: WebContents, buckets: Map<string, PageBucketActivity> | undefined): void {
    syncLastPageActor(this.lastApp, this.lastPanelSpace, page, buckets)
  }

  denyForPanel(spaceId: ID, liftGuards = true): void {
    const key = this.grantKey(spaceId)
    this.bumpBucketEpoch(key)
    this.grantsByKey.delete(key)
    this.visitedByKey.delete(key)
    // Keep `hasReadByKey` sticky for this Space until a full reset so stopping or lowering access never relaxes navigation checks.
    if (liftGuards) {
      for (const page of [...this.guarded]) {
        const buckets = this.pageBuckets.get(page)
        const wasLastPanel = this.lastPanelSpace.get(page) === spaceId
        if (!wasLastPanel && !buckets?.has(key)) continue
        buckets?.delete(key)
        if (!buckets || buckets.size === 0) {
          this.teardownPageGuard(page)
        } else if (wasLastPanel) {
          this.syncLastActor(page, buckets)
        }
      }
    }
    const ids = this.asking.filter((entry) => entry.approval.panelSpaceId === spaceId).map((entry) => entry.approval.id)
    for (const id of ids) this.answer(id, 'deny')
    if (ids.length === 0) this.changed()
  }

  read(panelSpaceId?: ID): void {
    this.hasReadByKey.add(this.grantKey(panelSpaceId))
  }

  inputSent(page: WebContents, panelSpaceId: ID | undefined): void {
    this.ensureBucket(page, panelSpaceId).lastInput = Date.now()
  }

  /** What the app typed stays in the page, which can send it whenever it likes: its requests are checked until it navigates away. */
  typedInto(page: WebContents, panelSpaceId: ID | undefined): void {
    this.ensureBucket(page, panelSpaceId).typed = true
    if (this.navTracked.has(page)) return
    this.navTracked.add(page)
    page.on('did-navigate', () => {
      const buckets = this.pageBuckets.get(page)
      if (!buckets) return
      for (const entry of buckets.values()) entry.typed = false
    })
  }

  private grantKey(panelSpaceId?: ID): string {
    return grantKey(panelSpaceId)
  }

  private grantsFor(panelSpaceId?: ID): AgentGrants {
    const key = grantKey(panelSpaceId)
    const existing = this.grantsByKey.get(key)
    if (existing) return existing
    const grants: AgentGrants = { sites: new Set(), everythingUntil: 0 }
    this.grantsByKey.set(key, grants)
    return grants
  }

  private visitedFor(panelSpaceId?: ID): Set<string> {
    const key = grantKey(panelSpaceId)
    const existing = this.visitedByKey.get(key)
    if (existing) return existing
    const visited = new Set<string>()
    this.visitedByKey.set(key, visited)
    return visited
  }

  /** Resets only external AI-app approvals, grants, read/visit state, and guards without disturbing active panel sessions. */
  resetExternal(): void {
    const key = this.grantKey()
    this.bumpBucketEpoch(key)
    for (let cursor = this.asking.length - 1; cursor >= 0; cursor--) {
      if (this.asking[cursor].approval.panelSpaceId) continue
      const [removed] = this.asking.splice(cursor, 1)
      removed.resolve(false)
    }
    this.grantsByKey.delete(key)
    this.visitedByKey.delete(key)
    this.hasReadByKey.delete(key)
    for (const page of [...this.guarded]) {
      const buckets = this.pageBuckets.get(page)
      buckets?.delete(key)
      if (buckets && buckets.size > 0) {
        if (!this.lastPanelSpace.has(page)) this.syncLastActor(page, buckets)
        continue
      }
      this.teardownPageGuard(page)
    }
    this.changed()
  }

  reset(): void {
    this.session++
    this.bucketEpochs.clear()
    this.asking.splice(0).forEach(({ resolve }) => resolve(false))
    this.grantsByKey.clear()
    this.visitedByKey.clear()
    this.hasReadByKey.clear()
    this.pageBuckets = new WeakMap()
    this.lastApp = new WeakMap()
    this.lastPanelSpace = new WeakMap()
    for (const page of [...this.guarded]) this.teardownPageGuard(page)
    this.changed()
  }

  answer(id: string, answer: AgentAnswer): void {
    const index = this.asking.findIndex((entry) => entry.approval.id === id)
    if (index < 0) return
    const [{ approval, resolve }] = this.asking.splice(index, 1)
    const grants = this.grantsFor(approval.panelSpaceId)
    if (answer === 'site' && approval.site) grants.sites.add(approval.site)
    if (answer === 'everything') grants.everythingUntil = Date.now() + EVERYTHING_FOR_MS
    resolve(answer !== 'deny')
    const sameBucket = (candidate: AgentApproval) => this.grantKey(candidate.panelSpaceId) === this.grantKey(approval.panelSpaceId)
    if (answer === 'everything') {
      for (let cursor = this.asking.length - 1; cursor >= 0; cursor--) {
        if (!sameBucket(this.asking[cursor].approval)) continue
        const [matched] = this.asking.splice(cursor, 1)
        matched.resolve(true)
      }
    } else if (answer === 'site' && approval.site) {
      for (let cursor = this.asking.length - 1; cursor >= 0; cursor--) {
        const candidate = this.asking[cursor].approval
        if (candidate.site !== approval.site || !sameBucket(candidate)) continue
        const [matched] = this.asking.splice(cursor, 1)
        matched.resolve(true)
      }
    }
    this.changed()
  }

  async allow(
    request: Omit<GuardedRequest, 'canCarryData'> & { secretField?: boolean },
    client: string,
    panelSpaceId?: ID,
    recordVisit = true,
    pageLoad?: { page: WebContents; loadEpoch: number }
  ): Promise<boolean> {
    const site = siteOf(request.url)
    const key = this.grantKey(panelSpaceId)
    const visited = this.visitedFor(panelSpaceId)
    const action = approvalNeeded(request, { grants: this.grantsFor(panelSpaceId), visited, hasRead: this.hasReadByKey.has(key), now: Date.now() })
    const allowed = !action || (await this.ask({ id: randomUUID(), client, action, site, panelSpaceId }, pageLoad))
    if (allowed && recordVisit && request.navigation && site) visited.add(site)
    return allowed
  }

  private affectedBuckets(page: WebContents, navigation: boolean): PageBucketActivity[] {
    return affectedPageBuckets(this.pageBuckets, page, navigation, INPUT_ECHO_MS, NAVIGATION_ECHO_MS)
  }

  private teardownPageGuard(page: WebContents): void {
    this.pageBuckets.delete(page)
    this.lastApp.delete(page)
    this.lastPanelSpace.delete(page)
    if (this.pendingNavs.hasLive(page)) {
      this.deferredUnguard.add(page)
      try { if (!page.isDestroyed()) (page as { stop?: () => void }).stop?.() } catch {}
      return
    }
    this.deferredUnguard.delete(page)
    unguard(page)
    this.guarded.delete(page)
  }

  snapshotPageActors(page: WebContents, fallbackClient: string, initiatingSpaceId?: ID): Map<string, ApprovedActorSnapshot> {
    const snapshot = new Map<string, ApprovedActorSnapshot>()
    const add = (client: string, panelSpaceId?: ID) => {
      const key = this.grantKey(panelSpaceId)
      if (!snapshot.has(key)) snapshot.set(key, { actor: { client, panelSpaceId }, epoch: this.epochFor(panelSpaceId), hadRead: this.hasReadByKey.has(key) })
    }
    add(fallbackClient, initiatingSpaceId)
    for (const actor of this.affectedBuckets(page, true)) add(actor.client || fallbackClient, actor.panelSpaceId)
    return snapshot
  }

  private finalizeDeferredUnguard(page: WebContents): void {
    if (!this.deferredUnguard.has(page) || this.pendingNavs.hasLive(page) || this.pageBuckets.get(page)?.size) return
    this.deferredUnguard.delete(page)
    unguard(page)
    this.guarded.delete(page)
  }

  attachPreApprovedNavigation(page: WebContents, url: string, method: string, buckets: Map<string, ApprovedActorSnapshot>, skipPrompt = true): () => void {
    return this.pendingNavs.attach(page, url, method, buckets, skipPrompt, () => this.finalizeDeferredUnguard(page))
  }

  private snapshotStillValid(entries: Iterable<ApprovedActorSnapshot>): boolean {
    for (const { actor, epoch, hadRead } of entries) {
      if (this.epochFor(actor.panelSpaceId) !== epoch) return false
      if (!hadRead && this.hasReadByKey.has(this.grantKey(actor.panelSpaceId))) return false
    }
    return true
  }

  private async authorizeActors(
    getActors: () => { client: string; panelSpaceId?: ID }[],
    request: Omit<GuardedRequest, 'canCarryData'>,
    fallbackClient: string,
    preApproved?: Map<string, ApprovedActorSnapshot>,
    required?: ApprovedActorSnapshot[],
    pageLoad?: { page: WebContents; loadEpoch: number }
  ): Promise<Map<string, ApprovedActorSnapshot> | undefined> {
    const observed = new Map<string, ApprovedActorSnapshot>()
    const approved = new Map<string, ApprovedActorSnapshot>()
    const stillValid = () =>
      this.snapshotStillValid(observed.values()) &&
      (!required || this.snapshotStillValid(required)) &&
      (!pageLoad || (!pageLoad.page.isDestroyed() && this.pendingNavs.loadEpoch(pageLoad.page) === pageLoad.loadEpoch))
    const snapshotActors = () => {
      for (const actor of getActors()) {
        const key = this.grantKey(actor.panelSpaceId)
        if (!observed.has(key)) observed.set(key, { actor, epoch: this.epochFor(actor.panelSpaceId), hadRead: this.hasReadByKey.has(key) })
      }
    }
    for (;;) {
      snapshotActors()
      if (!stillValid()) return undefined
      const pending = [...observed.entries()].filter(([key]) => !approved.has(key))
      if (!pending.length) return approved
      for (const [key, entry] of pending) {
        if (!stillValid()) return undefined
        const pre = preApproved?.get(key)
        if (pre && pre.epoch === entry.epoch && (pre.hadRead || !entry.hadRead)) {
          approved.set(key, entry)
          continue
        }
        const allowed = await this.allow(request, entry.actor.client || fallbackClient, entry.actor.panelSpaceId, false, pageLoad)
        if (!allowed || !stillValid()) return undefined
        approved.set(key, entry)
      }
    }
  }

  async authorizeSingleNavigation(request: Omit<GuardedRequest, 'canCarryData'>, client: string, panelSpaceId?: ID): Promise<Map<string, ApprovedActorSnapshot> | undefined> {
    const key = this.grantKey(panelSpaceId)
    const epoch = this.epochFor(panelSpaceId)
    const hadRead = this.hasReadByKey.has(key)
    const allowed = await this.allow(request, client, panelSpaceId, false)
    if (!allowed || this.epochFor(panelSpaceId) !== epoch || (!hadRead && this.hasReadByKey.has(key))) return undefined
    return new Map([[key, { actor: { client, panelSpaceId }, epoch, hadRead }]])
  }

  async authorizeNavigation(
    page: WebContents,
    request: Omit<GuardedRequest, 'canCarryData'>,
    fallbackClient: string,
    initiatingSpaceId?: ID,
    includeInitiator = false
  ): Promise<Map<string, ApprovedActorSnapshot> | undefined> {
    const getActors = () => uniqueActors([
      includeInitiator ? [{ client: fallbackClient, panelSpaceId: initiatingSpaceId }] : [],
      this.affectedBuckets(page, true)
    ])
    const approved = await this.authorizeActors(getActors, request, fallbackClient)
    if (!approved || !this.snapshotStillValid(approved.values())) return undefined
    for (const actor of getActors()) if (!approved.has(this.grantKey(actor.panelSpaceId))) return undefined
    return approved
  }

  /** Checks a navigation against the initiating bucket plus active buckets on `page`, deferring `visited` until the intercepted request is released. */
  async allowForNavigation(page: WebContents, request: Omit<GuardedRequest, 'canCarryData'>, client: string, panelSpaceId?: ID): Promise<(() => void) | undefined> {
    const buckets = await this.authorizeNavigation(page, request, client, panelSpaceId, true)
    return buckets ? this.attachPreApprovedNavigation(page, request.url, request.method, buckets) : undefined
  }

  /** Authorizes a page request and returns a synchronous commit hook run immediately before `Fetch.continueRequest` so revocations or ended loads never race release or `visited`. */
  private async preparePageRequest(page: WebContents, request: Omit<GuardedRequest, 'canCarryData'>, fallbackClient: string): Promise<false | GuardCommit> {
    const pageLoad = request.navigation ? { page, loadEpoch: this.pendingNavs.loadEpoch(page) } : undefined
    const navContext = this.pendingNavs.inspect(page, request)
    const required = navContext?.required
    if (required && !this.snapshotStillValid(required)) return false
    const getActors = () => uniqueActors([
      required ? required.map((entry) => entry.actor) : [],
      this.affectedBuckets(page, request.navigation)
    ])
    const approved = await this.authorizeActors(getActors, request, fallbackClient, navContext?.preApproved, required, pageLoad)
    if (!approved) return false
    let releasePageLoad: (() => void) | undefined
    const stillApproved = () => {
      if (page.isDestroyed()) return false
      if (pageLoad && this.pendingNavs.loadEpoch(page) !== pageLoad.loadEpoch) return false
      if (!this.snapshotStillValid(approved.values())) return false
      if (required && !this.snapshotStillValid(required)) return false
      for (const actor of getActors()) if (!approved.has(this.grantKey(actor.panelSpaceId))) return false
      return true
    }
    return {
      allow: () => {
        if (!stillApproved()) return false
        if (request.navigation && approved.size) releasePageLoad = this.pendingNavs.trackPageLoad(page, approved)
        return true
      },
      onContinued: () => {
        if (!request.navigation || !stillApproved()) return
        const site = siteOf(request.url)
        if (site) for (const { actor } of approved.values()) this.visitedFor(actor.panelSpaceId).add(site)
      },
      onFailed: () => {
        releasePageLoad?.()
        releasePageLoad = undefined
        this.finalizeDeferredUnguard(page)
      }
    }
  }

  /** Checks a request against every bucket whose input or typed data is still active on `page`, failing closed if any bucket is revoked mid-wait. */
  async allowForPage(page: WebContents, request: Omit<GuardedRequest, 'canCarryData'>, fallbackClient: string): Promise<boolean> {
    const commit = await this.preparePageRequest(page, request, fallbackClient)
    if (!commit || !commit.allow()) return false
    commit.onContinued?.()
    return true
  }

  /** Copies active actor buckets from an opener tab onto a tab its page opened so every affected bucket still guards the first request. */
  inheritActors(opener: WebContents, target: WebContents): void {
    const actors = this.affectedBuckets(opener, true)
    const now = Date.now()
    for (const actor of actors) {
      const copied = this.ensureBucket(target, actor.panelSpaceId, actor.client)
      copied.lastInput = now
      if (actor.typed) this.typedInto(target, actor.panelSpaceId)
    }
  }

  /** The app whose input is behind what the page does now, if any: a tab it opens is the app's too. */
  actingIn(page: WebContents): string | undefined {
    if (!isGuarded(page)) return undefined
    const active = this.affectedBuckets(page, false)
    if (!active.length) return undefined
    return this.lastApp.get(page) ?? active[active.length - 1].client
  }

  private recordActor(page: WebContents, client: string, panelSpaceId?: ID): void {
    this.deferredUnguard.delete(page)
    const entry = this.ensureBucket(page, panelSpaceId, client)
    const buckets = this.pageBuckets.get(page)!
    const key = this.grantKey(panelSpaceId)
    // Move to the end so iteration order reflects most recent actor while keeping every prior bucket's typed/input flags.
    buckets.delete(key)
    buckets.set(key, entry)
    this.lastApp.set(page, client)
    if (panelSpaceId) this.lastPanelSpace.set(page, panelSpaceId)
    else this.lastPanelSpace.delete(page)
  }

  private hasLiveGuardCaller(page: WebContents): boolean {
    const callers = this.pendingGuardCallers.get(page)
    return !!callers && [...callers].some((isLive) => isLive())
  }

  /** Holds the page's requests; those right after an app's input or typing are checked against every affected bucket. */
  async guard(page: WebContents, client: string, panelSpaceId?: ID): Promise<boolean> {
    if (isGuarded(page)) {
      this.recordActor(page, client, panelSpaceId)
      return true
    }
    const epoch = this.epochFor(panelSpaceId)
    this.trackLoads(page)
    const isCallerLive = () => epoch === this.epochFor(panelSpaceId)
    const callers = this.pendingGuardCallers.get(page) ?? new Set<() => boolean>()
    this.pendingGuardCallers.set(page, callers)
    callers.add(isCallerLive)
    let watching = false
    try {
      watching = await guardRequests(
        page,
        (request) => (request.canCarryData ? this.preparePageRequest(page, request, client) : Promise.resolve(true)),
        () => this.hasLiveGuardCaller(page)
      )
    } finally {
      callers.delete(isCallerLive)
      if (!callers.size) this.pendingGuardCallers.delete(page)
    }
    // A guard already running Fetch.enable across a reset stays until the next reset (while one still queued behind a drain aborts before Fetch.enable).
    if (watching && !page.isDestroyed()) this.guarded.add(page)
    if (!watching || !isCallerLive() || !isGuarded(page)) return false
    this.recordActor(page, client, panelSpaceId)
    return true
  }

  private trackLoads(page: WebContents): void {
    if (this.loadsTracked.has(page)) return
    this.loadsTracked.add(page)
    const cancelLoadPrompts = () => {
      const stale = this.asking.filter((entry) => entry.pageLoad?.page === page).map((entry) => entry.approval.id)
      for (const id of stale) this.answer(id, 'deny')
    }
    page.on('did-start-loading', () => {
      const buckets = this.pageBuckets.get(page)
      if (!buckets) return
      const now = Date.now()
      const active = new Map<string, ApprovedActorSnapshot>()
      for (const [key, entry] of buckets) {
        if (now - entry.lastInput < NAVIGATION_ECHO_MS) entry.loading = true
        if (entry.typed || entry.loading) {
          active.set(key, { actor: { client: entry.client, panelSpaceId: entry.panelSpaceId }, epoch: this.epochFor(entry.panelSpaceId), hadRead: this.hasReadByKey.has(key) })
        }
      }
      if (active.size) this.pendingNavs.trackPageLoad(page, active)
    })
    page.on('did-stop-loading', () => {
      this.pendingNavs.clearPageLoads(page)
      const buckets = this.pageBuckets.get(page)
      if (buckets) for (const entry of buckets.values()) entry.loading = false
      cancelLoadPrompts()
      this.finalizeDeferredUnguard(page)
    })
    page.once('destroyed', () => {
      this.guarded.delete(page)
      this.pendingNavs.clearPageLoads(page)
      cancelLoadPrompts()
    })
  }

  private ask(approval: AgentApproval, pageLoad?: { page: WebContents; loadEpoch: number }): Promise<boolean> {
    return new Promise((resolve) => {
      this.asking.push({ approval, resolve, pageLoad })
      setTimeout(() => this.answer(approval.id, 'deny'), ANSWER_WAIT_MS).unref()
      this.changed()
    })
  }
}
