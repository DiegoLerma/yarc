import type { WebContents } from 'electron'
import type { ID } from '../../shared/types'
import type { GuardedRequest } from '../core/page-control'

export interface ApprovedActorSnapshot {
  actor: { client: string; panelSpaceId?: ID }
  epoch: string
  hadRead: boolean
}

export interface PendingNavigation {
  source: 'explicit' | 'page'
  url: string
  method: string
  buckets: Map<string, ApprovedActorSnapshot>
  skipPrompt: boolean
  preApprovedExpiresAt: number
}

function canonicalRequestUrl(url: string): string {
  try {
    const parsed = new URL(url)
    parsed.hash = ''
    return parsed.href
  } catch {
    return url
  }
}

export interface PageBucketActivity {
  client: string
  panelSpaceId?: ID
  lastInput: number
  typed: boolean
  loading: boolean
}

export const grantKey = (panelSpaceId?: ID): string => (panelSpaceId ? `panel:${panelSpaceId}` : 'external')

export function ensurePageBucket(
  pageBuckets: WeakMap<WebContents, Map<string, PageBucketActivity>>,
  lastApp: WeakMap<WebContents, string>,
  page: WebContents,
  panelSpaceId?: ID,
  client?: string
): PageBucketActivity {
  let buckets = pageBuckets.get(page)
  if (!buckets) {
    buckets = new Map()
    pageBuckets.set(page, buckets)
  }
  const key = grantKey(panelSpaceId)
  let entry = buckets.get(key)
  if (!entry) {
    entry = { client: client ?? lastApp.get(page) ?? 'An AI app', panelSpaceId, lastInput: 0, typed: false, loading: false }
    buckets.set(key, entry)
  } else if (client) {
    entry.client = client
  }
  return entry
}

export function syncLastPageActor(
  lastApp: WeakMap<WebContents, string>,
  lastPanelSpace: WeakMap<WebContents, ID>,
  page: WebContents,
  buckets: Map<string, PageBucketActivity> | undefined
): void {
  if (!buckets || buckets.size === 0) {
    lastApp.delete(page)
    lastPanelSpace.delete(page)
    return
  }
  const entries = [...buckets.values()]
  const latest = entries[entries.length - 1]
  lastApp.set(page, latest.client)
  if (latest.panelSpaceId) lastPanelSpace.set(page, latest.panelSpaceId)
  else lastPanelSpace.delete(page)
}

export function affectedPageBuckets(
  pageBuckets: WeakMap<WebContents, Map<string, PageBucketActivity>>,
  page: WebContents,
  navigation: boolean,
  inputEchoMs: number,
  navigationEchoMs: number
): PageBucketActivity[] {
  const buckets = pageBuckets.get(page)
  if (!buckets || buckets.size === 0) return []
  const now = Date.now()
  const affected: PageBucketActivity[] = []
  for (const entry of buckets.values()) {
    const since = now - entry.lastInput
    if (entry.typed || since < inputEchoMs || (navigation && (since < navigationEchoMs || entry.loading))) {
      affected.push(entry)
    }
  }
  return affected
}

export function uniqueActors(lists: Iterable<{ client: string; panelSpaceId?: ID }>[]): { client: string; panelSpaceId?: ID }[] {
  const seen = new Set<string>()
  const actors: { client: string; panelSpaceId?: ID }[] = []
  for (const list of lists) {
    for (const actor of list) {
      const key = grantKey(actor.panelSpaceId)
      if (seen.has(key)) continue
      seen.add(key)
      actors.push(actor)
    }
  }
  return actors
}

/** Tracks in-flight navigations per page for their full lifetime (including redirects) so revocations and original participants stay enforced until the load settles. */
export class PendingNavigationQueue {
  private readonly entries = new WeakMap<WebContents, PendingNavigation[]>()
  private readonly loadEpochs = new WeakMap<WebContents, number>()
  private readonly preApproveTtlMs: number

  constructor(preApproveTtlMs: number) {
    this.preApproveTtlMs = preApproveTtlMs
  }

  loadEpoch(page: WebContents): number {
    return this.loadEpochs.get(page) ?? 0
  }

  hasLive(page: WebContents): boolean {
    return Boolean(this.entries.get(page)?.length)
  }

  attach(
    page: WebContents,
    url: string,
    method: string,
    buckets: Map<string, ApprovedActorSnapshot>,
    skipPrompt: boolean,
    onRelease: () => void
  ): () => void {
    const entry: PendingNavigation = {
      source: 'explicit',
      url: canonicalRequestUrl(url),
      method: method.toUpperCase(),
      buckets: new Map(buckets),
      skipPrompt,
      preApprovedExpiresAt: Date.now() + this.preApproveTtlMs
    }
    const list = this.entries.get(page) ?? []
    list.push(entry)
    this.entries.set(page, list)
    let released = false
    return () => {
      if (released) return
      released = true
      const current = this.entries.get(page)
      if (current) {
        const index = current.indexOf(entry)
        if (index >= 0) current.splice(index, 1)
        if (!current.length) this.entries.delete(page)
      }
      onRelease()
    }
  }

  /** Binds the authorized actors of a page-initiated navigation (click/form submit) independently until `did-stop-loading`, never mutating explicit pre-approvals. */
  trackPageLoad(page: WebContents, buckets: Map<string, ApprovedActorSnapshot>): () => void {
    if (!buckets.size) return () => {}
    const entry: PendingNavigation = { source: 'page', url: '', method: '', buckets: new Map(buckets), skipPrompt: false, preApprovedExpiresAt: 0 }
    const list = this.entries.get(page) ?? []
    list.push(entry)
    this.entries.set(page, list)
    let released = false
    return () => {
      if (released) return
      released = true
      const current = this.entries.get(page)
      if (!current) return
      const index = current.indexOf(entry)
      if (index >= 0) current.splice(index, 1)
      if (!current.length) this.entries.delete(page)
    }
  }

  clearPageLoads(page: WebContents): void {
    this.loadEpochs.set(page, this.loadEpoch(page) + 1)
    const list = this.entries.get(page)
    if (!list?.length) return
    for (let cursor = list.length - 1; cursor >= 0; cursor--) {
      if (list[cursor].source === 'page') list.splice(cursor, 1)
    }
    if (!list.length) this.entries.delete(page)
  }

  /** Returns all original participants bound to live navigations on `page`, and consumes one-shot prompt-skip only for the exact initial URL/method. */
  inspect(
    page: WebContents,
    request: Omit<GuardedRequest, 'canCarryData'>
  ): { required: ApprovedActorSnapshot[]; preApproved?: Map<string, ApprovedActorSnapshot> } | undefined {
    if (!request.navigation) return undefined
    const list = this.entries.get(page)
    if (!list?.length) return undefined
    const required: ApprovedActorSnapshot[] = []
    for (const entry of list) for (const snapshot of entry.buckets.values()) required.push(snapshot)
    const now = Date.now()
    const url = canonicalRequestUrl(request.url)
    const method = request.method.toUpperCase()
    const matched = list.find((entry) => entry.skipPrompt && entry.preApprovedExpiresAt >= now && entry.url === url && entry.method === method)
    if (matched) matched.skipPrompt = false
    return { required, preApproved: matched?.buckets }
  }
}
