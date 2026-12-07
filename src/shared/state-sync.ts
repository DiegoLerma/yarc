import type { AppState, ArchivedTab, ID, LiveInfo, PinnedNode, Profile, Rect, Space, TabItem } from './types'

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

function equalIgnoring(left: object, right: object, skipKeys: readonly string[]): boolean {
  const leftObj = left as Record<string, unknown>
  const rightObj = right as Record<string, unknown>
  const keys = new Set([...Object.keys(leftObj), ...Object.keys(rightObj)])
  for (const key of keys) {
    if (skipKeys.includes(key)) continue
    if (!deepEqual(leftObj[key], rightObj[key])) return false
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

function reconcileTabList(prev: TabItem[], next: TabItem[]): TabItem[] {
  const byId = new Map(prev.map((item) => [item.id, item]))
  let changed = prev.length !== next.length
  const out = next.map((item, index) => {
    const existing = byId.get(item.id)
    const kept = existing && equalIgnoring(existing, item, ['lastActive']) ? existing : item
    if (!changed && kept !== prev[index]) changed = true
    return kept
  })
  return changed ? out : prev
}

function reconcilePinnedList(prev: PinnedNode[], next: PinnedNode[]): PinnedNode[] {
  const byId = new Map(prev.map((node) => [node.id, node]))
  let changed = prev.length !== next.length
  const out = next.map((node, index) => {
    const existing = byId.get(node.id)
    let kept: PinnedNode = node
    if (existing && existing.kind === node.kind) {
      if (node.kind === 'tab' && existing.kind === 'tab') {
        if (equalIgnoring(existing, node, ['lastActive'])) kept = existing
      } else if (node.kind === 'canvas' && existing.kind === 'canvas') {
        if (deepEqual(existing, node)) kept = existing
      } else if (node.kind === 'folder' && existing.kind === 'folder') {
        const children = reconcilePinnedList(existing.children, node.children)
        if (children === existing.children && equalIgnoring(existing, node, ['children'])) kept = existing
        else if (children !== node.children) kept = { ...node, children }
      }
    }
    if (!changed && kept !== prev[index]) changed = true
    return kept
  })
  return changed ? out : prev
}

function reconcileSpaces(prev: Space[], next: Space[]): Space[] {
  const byId = new Map(prev.map((space) => [space.id, space]))
  let changed = prev.length !== next.length
  const out = next.map((space, index) => {
    const existing = byId.get(space.id)
    if (!existing) {
      changed = true
      return space
    }
    const pinned = reconcilePinnedList(existing.pinned, space.pinned)
    const today = reconcileTabList(existing.today, space.today)
    const splits = deepEqual(existing.splits, space.splits) ? existing.splits : space.splits
    const kept =
      pinned === existing.pinned && today === existing.today && splits === existing.splits && equalIgnoring(existing, space, ['pinned', 'today', 'splits'])
        ? existing
        : { ...space, pinned, today, splits }
    if (!changed && kept !== prev[index]) changed = true
    return kept
  })
  return changed ? out : prev
}

function reconcileProfiles(prev: Profile[], next: Profile[]): Profile[] {
  const byId = new Map(prev.map((profile) => [profile.id, profile]))
  let changed = prev.length !== next.length
  const out = next.map((profile, index) => {
    const existing = byId.get(profile.id)
    if (!existing) {
      changed = true
      return profile
    }
    const favorites = reconcileTabList(existing.favorites, profile.favorites)
    const pinnedExtensions = deepEqual(existing.pinnedExtensions, profile.pinnedExtensions) ? existing.pinnedExtensions : profile.pinnedExtensions
    const kept =
      favorites === existing.favorites && pinnedExtensions === existing.pinnedExtensions && equalIgnoring(existing, profile, ['favorites', 'pinnedExtensions'])
        ? existing
        : { ...profile, favorites, pinnedExtensions }
    if (!changed && kept !== prev[index]) changed = true
    return kept
  })
  return changed ? out : prev
}

function reconcileLiveMap(prev: Record<ID, LiveInfo>, next: Record<ID, LiveInfo>): Record<ID, LiveInfo> {
  const nextKeys = Object.keys(next)
  let changed = Object.keys(prev).length !== nextKeys.length
  const out: Record<ID, LiveInfo> = {}
  for (const id of nextKeys) {
    const existing = prev[id]
    const incoming = next[id]
    const kept = existing && deepEqual(existing, incoming) ? existing : incoming
    if (!changed && kept !== existing) changed = true
    out[id] = kept
  }
  return changed ? out : prev
}

export function reconcileState(prev: AppState | undefined, next: IncomingAppState): AppState {
  if (!prev) return { ...next, archive: next.archive ?? [] }
  const spaces = reconcileSpaces(prev.spaces, next.spaces)
  const profiles = reconcileProfiles(prev.profiles, next.profiles)
  const live = reconcileLiveMap(prev.live, next.live)
  const layout = deepEqual(prev.layout, next.layout) ? prev.layout : next.layout
  const media = deepEqual(prev.media, next.media) ? prev.media : next.media
  const peek = deepEqual(prev.peek, next.peek) ? prev.peek : next.peek
  const archive = next.archive === undefined ? prev.archive : next.archive
  return { ...next, spaces, profiles, live, layout, media, peek, archive }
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
      if (!deepEqual(nextLive[id], info)) {
        nextLive[id] = info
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

  const peek = patch.peek === undefined ? prev.peek : patch.peek === null ? undefined : deepEqual(prev.peek, patch.peek) ? prev.peek : patch.peek
  const media = patch.media === undefined || deepEqual(prev.media, patch.media) ? prev.media : patch.media
  const layout = patch.layout === undefined || deepEqual(prev.layout, patch.layout) ? prev.layout : patch.layout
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
