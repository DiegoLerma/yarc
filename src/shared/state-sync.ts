import type { AppState, ArchivedTab, ID, LiveInfo, Rect } from './types'

export type IncomingAppState = Omit<AppState, 'archive'> & { archive?: ArchivedTab[] }

export interface LivePatch {
  liveSet?: Record<ID, LiveInfo>
  liveDeleted?: ID[]
  peek?: LiveInfo | null
  media?: AppState['media']
  layout?: AppState['layout']
  activeSpaceId?: ID
  activeItemId?: ID | null
  seaMoving?: boolean
  maximized?: boolean
  fullscreen?: boolean
}

export type AppStateFieldKind = 'live' | 'structure' | 'panel' | 'ignored'

/** Compile-time classification of every AppState field so adding a field requires choosing how it syncs. */
export const APP_STATE_FIELDS: Record<keyof AppState, AppStateFieldKind> = {
  version: 'ignored',
  profiles: 'structure',
  spaces: 'structure',
  activeSpaceId: 'live',
  settings: 'structure',
  archive: 'panel',
  littleArc: 'ignored',
  lastSeenVersion: 'ignored',
  seenSpotlights: 'ignored',
  getStartedUsed: 'ignored',
  whatsNewSeenVersion: 'ignored',
  waitingUpdate: 'ignored',
  windows: 'ignored',
  live: 'live',
  downloads: 'structure',
  extensions: 'structure',
  incognito: 'structure',
  platform: 'structure',
  maximized: 'live',
  fullscreen: 'live',
  sidebarReveal: 'structure',
  tabDrag: 'structure',
  newTabOpen: 'structure',
  seaMoving: 'live',
  peek: 'live',
  appVersion: 'structure',
  layout: 'live',
  update: 'structure',
  whatsNew: 'structure',
  sitePermissions: 'panel',
  blockedHosts: 'panel',
  adblockOn: 'structure',
  importChoices: 'panel',
  lastImport: 'panel',
  defaultBrowser: 'panel',
  sidebarEntrance: 'structure',
  tour: 'structure',
  media: 'live',
  historySync: 'structure',
  bends: 'panel',
  agentClients: 'structure',
  agentPaused: 'structure',
  agentConnect: 'panel'
}

export function sameRect(left: Rect | undefined, right: Rect | undefined): boolean {
  if (left === right) return true
  if (!left || !right) return false
  return left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height
}

export function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    for (let index = 0; index < left.length; index++) if (!deepEqual(left[index], right[index])) return false
    return true
  }
  const leftObj = left as Record<string, unknown>
  const rightObj = right as Record<string, unknown>
  const leftKeys = Object.keys(leftObj)
  const rightKeys = Object.keys(rightObj)
  if (leftKeys.length !== rightKeys.length) return false
  for (const key of leftKeys) {
    if (!(key in rightObj) || !deepEqual(leftObj[key], rightObj[key])) return false
  }
  return true
}

export function diffLive(prev: Record<ID, LiveInfo>, next: Record<ID, LiveInfo>): { liveSet?: Record<ID, LiveInfo>; liveDeleted?: ID[] } {
  let liveSet: Record<ID, LiveInfo> | undefined
  for (const [id, info] of Object.entries(next)) {
    if (!deepEqual(prev[id], info)) {
      liveSet ??= {}
      liveSet[id] = info
    }
  }
  let liveDeleted: ID[] | undefined
  for (const id of Object.keys(prev)) {
    if (!(id in next)) {
      liveDeleted ??= []
      liveDeleted.push(id)
    }
  }
  return { liveSet, liveDeleted }
}

function hasId(value: unknown): value is { id: string } {
  return !!value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string'
}

function keepEqual<T>(prev: T, next: T): T {
  if (Object.is(prev, next)) return prev
  if (!prev || !next || typeof prev !== 'object' || typeof next !== 'object') return next
  if (Array.isArray(prev) && Array.isArray(next)) {
    const byId = prev.length > 0 && hasId(prev[0]) ? new Map(prev.filter(hasId).map((item) => [item.id, item])) : undefined
    let changed = prev.length !== next.length
    const out = next.map((item, index) => {
      const existing = byId && hasId(item) ? byId.get(item.id) : prev[index]
      const kept = existing !== undefined ? keepEqual(existing, item) : item
      if (!changed && kept !== prev[index]) changed = true
      return kept
    })
    return (changed ? out : prev) as T
  }
  if (Array.isArray(prev) || Array.isArray(next)) return next
  const prevObj = prev as Record<string, unknown>
  const nextObj = next as Record<string, unknown>
  const nextKeys = Object.keys(nextObj)
  let changed = Object.keys(prevObj).length !== nextKeys.length
  const out: Record<string, unknown> = {}
  for (const key of nextKeys) {
    const hasPrev = Object.prototype.hasOwnProperty.call(prevObj, key)
    const kept = hasPrev ? keepEqual(prevObj[key], nextObj[key]) : nextObj[key]
    if (!changed && (!hasPrev || kept !== prevObj[key])) changed = true
    out[key] = kept
  }
  return (changed ? out : prev) as T
}

export function reconcileState(prev: AppState | undefined, next: IncomingAppState): AppState {
  if (!prev) return { ...next, archive: next.archive ?? [] }
  const incoming: AppState = { ...next, archive: next.archive === undefined ? prev.archive : next.archive }
  return keepEqual(prev, incoming)
}

export function applyLivePatch(prev: AppState | undefined, patch: LivePatch): AppState | undefined {
  if (!prev) return undefined
  let live = prev.live
  if (patch.liveSet || patch.liveDeleted) {
    let liveChanged = false
    const nextLive = { ...prev.live }
    for (const id of patch.liveDeleted ?? []) {
      if (id in nextLive) {
        delete nextLive[id]
        liveChanged = true
      }
    }
    for (const [id, info] of Object.entries(patch.liveSet ?? {})) {
      const kept = id in nextLive ? keepEqual(nextLive[id], info) : info
      if (kept !== nextLive[id]) {
        nextLive[id] = kept
        liveChanged = true
      }
    }
    if (liveChanged) live = nextLive
  }

  const nextActiveSpaceId = patch.activeSpaceId ?? prev.activeSpaceId
  let spaces = prev.spaces
  if (patch.activeItemId !== undefined) {
    const targetActiveItemId = patch.activeItemId ?? undefined
    const index = prev.spaces.findIndex((space) => space.id === nextActiveSpaceId)
    if (index >= 0 && prev.spaces[index].activeItemId !== targetActiveItemId) {
      spaces = prev.spaces.slice()
      spaces[index] = { ...prev.spaces[index], activeItemId: targetActiveItemId }
    }
  }

  const peek = patch.peek === undefined ? prev.peek : patch.peek === null ? undefined : keepEqual(prev.peek, patch.peek)
  const media = patch.media === undefined ? prev.media : keepEqual(prev.media, patch.media)
  const layout = patch.layout === undefined ? prev.layout : keepEqual(prev.layout, patch.layout)
  const seaMoving = patch.seaMoving ?? prev.seaMoving
  const maximized = patch.maximized ?? prev.maximized
  const fullscreen = patch.fullscreen ?? prev.fullscreen

  if (
    live === prev.live &&
    spaces === prev.spaces &&
    nextActiveSpaceId === prev.activeSpaceId &&
    peek === prev.peek &&
    media === prev.media &&
    layout === prev.layout &&
    seaMoving === prev.seaMoving &&
    maximized === prev.maximized &&
    fullscreen === prev.fullscreen
  ) {
    return prev
  }

  return { ...prev, live, spaces, activeSpaceId: nextActiveSpaceId, peek, media, layout, seaMoving, maximized, fullscreen }
}
