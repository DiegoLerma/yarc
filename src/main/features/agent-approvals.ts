import type { WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { approvalNeeded, siteOf, type AgentAnswer, type AgentApproval, type AgentGrants } from '../../shared/agent'
import type { ID } from '../../shared/types'
import { guardRequests, isGuarded, unguard, type GuardedRequest } from '../core/page-control'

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
  private readonly asking: { approval: AgentApproval; resolve: (allowed: boolean) => void }[] = []
  private lastInput = new WeakMap<WebContents, number>()
  private readonly guarded = new Set<WebContents>()
  private typed = new WeakSet<WebContents>()
  private appLoading = new WeakSet<WebContents>()
  private readonly loadsTracked = new WeakSet<WebContents>()
  /** A question about a page's request names the app that acted there last, not the one that first did. */
  private readonly lastApp = new WeakMap<WebContents, string>()
  private readonly lastPanelSpace = new WeakMap<WebContents, ID>()
  private panelSpacesOnPage = new WeakMap<WebContents, Map<ID, string>>()
  private externalOnPage = new WeakMap<WebContents, string>()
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

  denyForPanel(spaceId: ID, liftGuards = true): void {
    const key = this.grantKey(spaceId)
    this.bumpBucketEpoch(key)
    this.grantsByKey.delete(key)
    this.visitedByKey.delete(key)
    // Keep `hasReadByKey` sticky for this Space until a full reset so stopping or lowering access never relaxes navigation checks.
    if (liftGuards) {
      for (const page of [...this.guarded]) {
        const spaces = this.panelSpacesOnPage.get(page)
        const wasLastPanel = this.lastPanelSpace.get(page) === spaceId
        if (!wasLastPanel && !spaces?.has(spaceId)) continue
        spaces?.delete(spaceId)
        if (wasLastPanel) this.lastPanelSpace.delete(page)
        if (!wasLastPanel) continue
        if (spaces && spaces.size > 0) {
          const [fallbackSpace, fallbackClient] = [...spaces.entries()][spaces.size - 1]
          this.lastPanelSpace.set(page, fallbackSpace)
          this.lastApp.set(page, fallbackClient)
          continue
        }
        const externalClient = this.externalOnPage.get(page)
        if (externalClient) {
          this.lastApp.set(page, externalClient)
          continue
        }
        unguard(page)
        this.guarded.delete(page)
        this.lastInput.delete(page)
        this.typed.delete(page)
        this.appLoading.delete(page)
      }
    }
    const ids = this.asking.filter((entry) => entry.approval.panelSpaceId === spaceId).map((entry) => entry.approval.id)
    for (const id of ids) this.answer(id, 'deny')
    if (ids.length === 0) this.changed()
  }

  read(panelSpaceId?: ID): void {
    this.hasReadByKey.add(this.grantKey(panelSpaceId))
  }

  inputSent(page: WebContents): void {
    this.lastInput.set(page, Date.now())
  }

  /** What the app typed stays in the page, which can send it whenever it likes: its requests are checked until it navigates away. */
  typedInto(page: WebContents): void {
    if (this.typed.has(page)) return
    this.typed.add(page)
    const forget = (_event: unknown, _url: string, _code: number, _status: string) => {
      this.typed.delete(page)
      page.removeListener('did-navigate', forget)
    }
    page.on('did-navigate', forget)
  }

  private grantKey(panelSpaceId?: ID): string {
    return panelSpaceId ? `panel:${panelSpaceId}` : 'external'
  }

  private grantsFor(panelSpaceId?: ID): AgentGrants {
    const key = this.grantKey(panelSpaceId)
    let grants = this.grantsByKey.get(key)
    if (!grants) {
      grants = { sites: new Set(), everythingUntil: 0 }
      this.grantsByKey.set(key, grants)
    }
    return grants
  }

  private visitedFor(panelSpaceId?: ID): Set<string> {
    const key = this.grantKey(panelSpaceId)
    let visited = this.visitedByKey.get(key)
    if (!visited) {
      visited = new Set()
      this.visitedByKey.set(key, visited)
    }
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
    this.externalOnPage = new WeakMap()
    for (const page of [...this.guarded]) {
      const spaces = this.panelSpacesOnPage.get(page)
      if (spaces && spaces.size > 0) {
        if (!this.lastPanelSpace.has(page)) {
          const [fallbackSpace, fallbackClient] = [...spaces.entries()][spaces.size - 1]
          this.lastPanelSpace.set(page, fallbackSpace)
          this.lastApp.set(page, fallbackClient)
        }
        continue
      }
      unguard(page)
      this.guarded.delete(page)
      this.lastInput.delete(page)
      this.typed.delete(page)
      this.appLoading.delete(page)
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
    this.lastInput = new WeakMap()
    this.typed = new WeakSet()
    this.appLoading = new WeakSet()
    this.panelSpacesOnPage = new WeakMap()
    this.externalOnPage = new WeakMap()
    for (const page of this.guarded) unguard(page)
    this.guarded.clear()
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
    currentSite?: string
  ): Promise<boolean> {
    const site = siteOf(request.url)
    const isSafeNav = request.navigation && !request.secretField && ['GET', 'HEAD', 'OPTIONS'].includes(request.method.toUpperCase())
    if (panelSpaceId && isSafeNav && currentSite && site === currentSite) return true
    const key = this.grantKey(panelSpaceId)
    const visited = this.visitedFor(panelSpaceId)
    const action = approvalNeeded(request, { grants: this.grantsFor(panelSpaceId), visited, hasRead: this.hasReadByKey.has(key), now: Date.now() })
    const allowed = !action || (await this.ask({ id: randomUUID(), client, action, site, panelSpaceId }))
    if (allowed && request.navigation && site) visited.add(site)
    return allowed
  }

  private sinceInput(page: WebContents): number {
    return Date.now() - (this.lastInput.get(page) ?? 0)
  }

  /** The app whose input is behind what the page does now, if any: a tab it opens is the app's too. */
  actingIn(page: WebContents): string | undefined {
    if (!isGuarded(page) || !(this.typed.has(page) || this.sinceInput(page) < INPUT_ECHO_MS)) return undefined
    return this.lastApp.get(page)
  }

  private recordActor(page: WebContents, client: string, panelSpaceId?: ID): void {
    this.lastApp.set(page, client)
    if (panelSpaceId) {
      this.lastPanelSpace.set(page, panelSpaceId)
      let spaces = this.panelSpacesOnPage.get(page)
      if (!spaces) {
        spaces = new Map()
        this.panelSpacesOnPage.set(page, spaces)
      }
      spaces.delete(panelSpaceId)
      spaces.set(panelSpaceId, client)
    } else {
      this.lastPanelSpace.delete(page)
      this.externalOnPage.set(page, client)
    }
  }

  /** Holds the page's requests; those right after the app's input are checked like its own. */
  async guard(page: WebContents, client: string, panelSpaceId?: ID): Promise<boolean> {
    if (isGuarded(page)) {
      this.recordActor(page, client, panelSpaceId)
      return true
    }
    const epoch = this.epochFor(panelSpaceId)
    const since = () => this.sinceInput(page)
    this.trackLoads(page, since)
    const theApps = (request: GuardedRequest) =>
      this.typed.has(page) || since() < INPUT_ECHO_MS || (request.navigation && (since() < NAVIGATION_ECHO_MS || this.appLoading.has(page)))
    const watching = await guardRequests(page, (request) => {
      if (!request.canCarryData || !theApps(request)) return Promise.resolve(true)
      const panelSpace = this.lastPanelSpace.get(page)
      const currentSite = panelSpace && !page.isDestroyed() ? siteOf(page.getURL()) : undefined
      return this.allow(request, this.lastApp.get(page) ?? client, panelSpace, currentSite)
    })
    // A guard set up across a reset stays (the next reset lifts it) rather than being lifted under a call that already relies on it; the reset forgot what the app did, so it holds nothing until the app acts again.
    if (watching && !this.guarded.has(page)) {
      this.guarded.add(page)
      page.once('destroyed', () => this.guarded.delete(page))
    }
    if (!watching || epoch !== this.epochFor(panelSpaceId) || !isGuarded(page)) return false
    this.recordActor(page, client, panelSpaceId)
    return true
  }

  private trackLoads(page: WebContents, sinceInput: () => number): void {
    if (this.loadsTracked.has(page)) return
    this.loadsTracked.add(page)
    page.on('did-start-loading', () => {
      if (sinceInput() < NAVIGATION_ECHO_MS) this.appLoading.add(page)
    })
    page.on('did-stop-loading', () => this.appLoading.delete(page))
  }

  private ask(approval: AgentApproval): Promise<boolean> {
    return new Promise((resolve) => {
      this.asking.push({ approval, resolve })
      setTimeout(() => this.answer(approval.id, 'deny'), ANSWER_WAIT_MS)
      this.changed()
    })
  }
}
