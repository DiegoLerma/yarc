// Pure state reconciliation and lightweight live patches shared between main and UI renderers.
import type { PageProblem } from './page-problems'
import type { AppState, ArchivedTab, ID, LiveInfo, PinnedCanvas, PinnedFolder, PinnedNode, Profile, Rect, Space, Split, SplitNode, TabItem } from './types'

/** Full state snapshot sent over IPC; `archive` is omitted while Library already holds the same list. */
export type IncomingAppState = Omit<AppState, 'archive'> & { archive?: ArchivedTab[] }

/** Small delta sent over IPC.live when structural state (tabs, spaces, settings) did not change. */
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

export function sameRect(a: Rect | undefined, b: Rect | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

function sameProblem(a: PageProblem | undefined, b: PageProblem | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.kind === b.kind && a.host === b.host && a.code === b.code
}

export function sameLiveInfo(a: LiveInfo | undefined, b: LiveInfo | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.wcId === b.wcId &&
    a.url === b.url &&
    a.title === b.title &&
    a.favicon === b.favicon &&
    a.loading === b.loading &&
    a.audible === b.audible &&
    a.muted === b.muted &&
    a.playing === b.playing &&
    a.canGoBack === b.canGoBack &&
    a.canGoForward === b.canGoForward &&
    a.zoom === b.zoom &&
    a.blocked === b.blocked &&
    a.shielded === b.shielded &&
    a.barColor === b.barColor &&
    a.bends === b.bends &&
    a.bendsAttention === b.bendsAttention &&
    a.agent === b.agent &&
    sameProblem(a.problem, b.problem)
  )
}

export function diffLive(prev: Record<ID, LiveInfo>, next: Record<ID, LiveInfo>): { liveSet?: Record<ID, LiveInfo>; liveDeleted?: ID[] } {
  let liveSet: Record<ID, LiveInfo> | undefined
  for (const [id, info] of Object.entries(next)) {
    if (!sameLiveInfo(prev[id], info)) {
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

function sameStrings(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false
  return true
}

export function sameMedia(a: AppState['media'] | undefined, b: AppState['media'] | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.floating === b.floating && sameStrings(a.cards, b.cards) && sameStrings(a.videos, b.videos)
}

export function sameLayout(a: AppState['layout'] | undefined, b: AppState['layout'] | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.splitId !== b.splitId || !sameRect(a.content, b.content)) return false
  if (a.views.length !== b.views.length) return false
  for (let index = 0; index < a.views.length; index++) {
    const left = a.views[index]
    const right = b.views[index]
    if (left.id !== right.id || left.elsewhere !== right.elsewhere || !sameRect(left.rect, right.rect) || !sameRect(left.bar, right.bar)) return false
  }
  const leftDevtools = a.devtools ?? []
  const rightDevtools = b.devtools ?? []
  if (leftDevtools.length !== rightDevtools.length) return false
  for (let index = 0; index < leftDevtools.length; index++) {
    const left = leftDevtools[index]
    const right = rightDevtools[index]
    if (left.id !== right.id || !sameRect(left.bar, right.bar) || !sameRect(left.rect, right.rect)) return false
  }
  return true
}

function sameTabItem(a: TabItem, b: TabItem): boolean {
  return (
    a.id === b.id &&
    a.url === b.url &&
    a.title === b.title &&
    a.favicon === b.favicon &&
    a.savedUrl === b.savedUrl &&
    a.savedTitle === b.savedTitle
  )
}

function sameCanvas(a: PinnedCanvas, b: PinnedCanvas): boolean {
  return a.id === b.id && a.name === b.name && a.lastActive === b.lastActive && a.temporary === b.temporary
}

function sameSplitNode(a: SplitNode, b: SplitNode): boolean {
  if ('itemId' in a) return 'itemId' in b && a.itemId === b.itemId
  if ('itemId' in b) return false
  if (a.dir !== b.dir || a.sizes.length !== b.sizes.length || a.children.length !== b.children.length) return false
  for (let index = 0; index < a.sizes.length; index++) if (a.sizes[index] !== b.sizes[index]) return false
  for (let index = 0; index < a.children.length; index++) if (!sameSplitNode(a.children[index], b.children[index])) return false
  return true
}

function sameSplits(a: Split[], b: Split[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index++) {
    if (a[index].id !== b[index].id || !sameSplitNode(a[index].root, b[index].root)) return false
  }
  return true
}

function reconcileTabList(prev: TabItem[], next: TabItem[]): TabItem[] {
  const byId = new Map(prev.map((item) => [item.id, item]))
  let changed = prev.length !== next.length
  const out = next.map((item, index) => {
    const existing = byId.get(item.id)
    const kept = existing && sameTabItem(existing, item) ? existing : item
    if (!changed && kept !== prev[index]) changed = true
    return kept
  })
  return changed ? out : prev
}

function sameLiveSource(a: PinnedFolder['live'], b: PinnedFolder['live']): boolean {
  if (a === b) return true
  if (!a || !b || a.kind !== b.kind) return false
  return a.kind === 'github' ? a.query === (b as typeof a).query : a.url === (b as typeof a).url
}

function reconcilePinnedList(prev: PinnedNode[], next: PinnedNode[]): PinnedNode[] {
  const byId = new Map(prev.map((node) => [node.id, node]))
  let changed = prev.length !== next.length
  const out = next.map((node, index) => {
    const existing = byId.get(node.id)
    let kept: PinnedNode = node
    if (existing && existing.kind === node.kind) {
      if (node.kind === 'tab' && existing.kind === 'tab') {
        if (sameTabItem(existing, node)) kept = existing
      } else if (node.kind === 'canvas' && existing.kind === 'canvas') {
        if (sameCanvas(existing, node)) kept = existing
      } else if (node.kind === 'folder' && existing.kind === 'folder') {
        const children = reconcilePinnedList(existing.children, node.children)
        if (
          children === existing.children &&
          existing.name === node.name &&
          existing.open === node.open &&
          existing.liveError === node.liveError &&
          sameLiveSource(existing.live, node.live)
        ) {
          kept = existing
        } else if (children !== node.children) {
          kept = { ...node, children }
        }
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
    const splits = sameSplits(existing.splits, space.splits) ? existing.splits : space.splits
    const sameScalars =
      existing.name === space.name &&
      existing.emoji === space.emoji &&
      existing.color === space.color &&
      existing.color2 === space.color2 &&
      existing.appearance === space.appearance &&
      existing.background === space.background &&
      existing.profileId === space.profileId &&
      existing.activeItemId === space.activeItemId &&
      existing.agentAccess === space.agentAccess
    const kept = sameScalars && pinned === existing.pinned && today === existing.today && splits === existing.splits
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
    const pinnedExtensions = sameStrings(existing.pinnedExtensions, profile.pinnedExtensions) ? existing.pinnedExtensions : profile.pinnedExtensions
    const sameScalars = existing.name === profile.name && existing.syncKey === profile.syncKey && existing.syncHistory === profile.syncHistory
    const kept = sameScalars && favorites === existing.favorites && pinnedExtensions === existing.pinnedExtensions
      ? existing
      : { ...profile, favorites, pinnedExtensions }
    if (!changed && kept !== prev[index]) changed = true
    return kept
  })
  return changed ? out : prev
}

function reconcileLiveMap(prev: Record<ID, LiveInfo>, next: Record<ID, LiveInfo>): Record<ID, LiveInfo> {
  const prevKeys = Object.keys(prev)
  const nextKeys = Object.keys(next)
  let changed = prevKeys.length !== nextKeys.length
  const out: Record<ID, LiveInfo> = {}
  for (const id of nextKeys) {
    const existing = prev[id]
    const incoming = next[id]
    const kept = existing && sameLiveInfo(existing, incoming) ? existing : incoming
    if (!changed && kept !== existing) changed = true
    out[id] = kept
  }
  return changed ? out : prev
}

/** Merges a full snapshot into the previous renderer state while preserving object identity of unchanged subtrees. */
export function reconcileState(prev: AppState | undefined, next: IncomingAppState): AppState {
  if (!prev) return { ...next, archive: next.archive ?? [] }
  const spaces = reconcileSpaces(prev.spaces, next.spaces)
  const profiles = reconcileProfiles(prev.profiles, next.profiles)
  const live = reconcileLiveMap(prev.live, next.live)
  const layout = sameLayout(prev.layout, next.layout) ? prev.layout : next.layout
  const media = sameMedia(prev.media, next.media) ? prev.media : next.media
  const peek = sameLiveInfo(prev.peek, next.peek) ? prev.peek : next.peek
  const archive = next.archive === undefined ? prev.archive : next.archive
  return { ...next, spaces, profiles, live, layout, media, peek, archive }
}

/** Applies a lightweight live/layout/selection delta to the current renderer state. */
export function applyLivePatch(prev: AppState | undefined, patch: LivePatch): AppState | undefined {
  if (!prev) return undefined
  let live = prev.live
  if (patch.liveSet || patch.liveDeleted) {
    let liveChanged = false
    const nextLive = { ...prev.live }
    if (patch.liveDeleted) {
      for (const id of patch.liveDeleted) {
        if (id in nextLive) {
          delete nextLive[id]
          liveChanged = true
        }
      }
    }
    if (patch.liveSet) {
      for (const [id, info] of Object.entries(patch.liveSet)) {
        if (!sameLiveInfo(nextLive[id], info)) {
          nextLive[id] = info
          liveChanged = true
        }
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

  const peek = patch.peek === undefined ? prev.peek : patch.peek === null ? undefined : sameLiveInfo(prev.peek, patch.peek) ? prev.peek : patch.peek
  const media = patch.media === undefined || sameMedia(prev.media, patch.media) ? prev.media : patch.media
  const layout = patch.layout === undefined || sameLayout(prev.layout, patch.layout) ? prev.layout : patch.layout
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

interface TabStruct {
  id: ID
  url: string
  title: string
  favicon?: string
  savedUrl?: string
  savedTitle?: string
}

type PinnedStruct =
  | (TabStruct & { kind: 'tab' })
  | { kind: 'canvas'; id: ID; name: string; lastActive: number; temporary?: boolean }
  | { kind: 'folder'; id: ID; name: string; open: boolean; live?: PinnedFolder['live']; liveError?: string; children: PinnedStruct[] }

interface SpaceStruct {
  id: ID
  name: string
  emoji?: string
  color: string
  color2?: string
  appearance?: Space['appearance']
  background?: Space['background']
  profileId: ID
  agentAccess?: Space['agentAccess']
  pinned: PinnedStruct[]
  today: TabStruct[]
  splits: Split[]
}

interface ProfileStruct {
  id: ID
  name: string
  syncKey?: string
  syncHistory?: boolean
  pinnedExtensions?: string[]
  favorites: TabStruct[]
}

/** Immutable mirror of the structural UI fields outside LivePatch, keeping string references without copying favicon bytes. */
export interface StructureSnapshot {
  spaces: SpaceStruct[]
  profiles: ProfileStruct[]
  meta: string
}

function copyTab(item: TabItem): TabStruct {
  return { id: item.id, url: item.url, title: item.title, favicon: item.favicon, savedUrl: item.savedUrl, savedTitle: item.savedTitle }
}

function copyPinned(node: PinnedNode): PinnedStruct {
  if (node.kind === 'tab') return { kind: 'tab', ...copyTab(node) }
  if (node.kind === 'canvas') return { kind: 'canvas', id: node.id, name: node.name, lastActive: node.lastActive, temporary: node.temporary }
  return {
    kind: 'folder',
    id: node.id,
    name: node.name,
    open: node.open,
    live: node.live ? { ...node.live } : undefined,
    liveError: node.liveError,
    children: node.children.map(copyPinned)
  }
}

function copySplitNode(node: SplitNode): SplitNode {
  if ('itemId' in node) return { itemId: node.itemId }
  return { dir: node.dir, sizes: node.sizes.slice(), children: node.children.map(copySplitNode) }
}

function copySplits(splits: Split[]): Split[] {
  return splits.map((split) => ({ id: split.id, root: copySplitNode(split.root) as Split['root'] }))
}

export function captureStructure(snap: AppState): StructureSnapshot {
  return {
    spaces: snap.spaces.map((space) => ({
      id: space.id,
      name: space.name,
      emoji: space.emoji,
      color: space.color,
      color2: space.color2,
      appearance: space.appearance,
      background: space.background,
      profileId: space.profileId,
      agentAccess: space.agentAccess,
      pinned: space.pinned.map(copyPinned),
      today: space.today.map(copyTab),
      splits: copySplits(space.splits)
    })),
    profiles: snap.profiles.map((profile) => ({
      id: profile.id,
      name: profile.name,
      syncKey: profile.syncKey,
      syncHistory: profile.syncHistory,
      pinnedExtensions: profile.pinnedExtensions?.slice(),
      favorites: profile.favorites.map(copyTab)
    })),
    meta: JSON.stringify({
      settings: snap.settings,
      downloads: snap.downloads,
      extensions: snap.extensions,
      incognito: snap.incognito,
      platform: snap.platform,
      appVersion: snap.appVersion,
      sidebarReveal: snap.sidebarReveal,
      tabDrag: snap.tabDrag,
      newTabOpen: snap.newTabOpen,
      sidebarEntrance: snap.sidebarEntrance,
      tour: snap.tour,
      update: snap.update,
      whatsNew: snap.whatsNew,
      adblockOn: snap.adblockOn,
      historySync: snap.historySync,
      agentClients: snap.agentClients,
      agentPaused: snap.agentPaused
    })
  }
}

function sameTabStruct(a: TabStruct, b: TabStruct): boolean {
  return a.id === b.id && a.url === b.url && a.title === b.title && a.favicon === b.favicon && a.savedUrl === b.savedUrl && a.savedTitle === b.savedTitle
}

function sameTabStructs(a: TabStruct[], b: TabStruct[]): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index++) if (!sameTabStruct(a[index], b[index])) return false
  return true
}

function samePinnedStructs(a: PinnedStruct[], b: PinnedStruct[]): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index++) {
    const left = a[index]
    const right = b[index]
    if (left.kind !== right.kind) return false
    if (left.kind === 'tab' && right.kind === 'tab') {
      if (!sameTabStruct(left, right)) return false
    } else if (left.kind === 'canvas' && right.kind === 'canvas') {
      if (left.id !== right.id || left.name !== right.name || left.lastActive !== right.lastActive || left.temporary !== right.temporary) return false
    } else if (left.kind === 'folder' && right.kind === 'folder') {
      if (
        left.id !== right.id ||
        left.name !== right.name ||
        left.open !== right.open ||
        left.liveError !== right.liveError ||
        !sameLiveSource(left.live, right.live) ||
        !samePinnedStructs(left.children, right.children)
      ) {
        return false
      }
    }
  }
  return true
}

export function sameStructure(a: StructureSnapshot, b: StructureSnapshot): boolean {
  if (a.meta !== b.meta || a.spaces.length !== b.spaces.length || a.profiles.length !== b.profiles.length) return false
  for (let index = 0; index < a.spaces.length; index++) {
    const left = a.spaces[index]
    const right = b.spaces[index]
    if (
      left.id !== right.id ||
      left.name !== right.name ||
      left.emoji !== right.emoji ||
      left.color !== right.color ||
      left.color2 !== right.color2 ||
      left.appearance !== right.appearance ||
      left.background !== right.background ||
      left.profileId !== right.profileId ||
      left.agentAccess !== right.agentAccess ||
      !sameTabStructs(left.today, right.today) ||
      !samePinnedStructs(left.pinned, right.pinned) ||
      !sameSplits(left.splits, right.splits)
    ) {
      return false
    }
  }
  for (let index = 0; index < a.profiles.length; index++) {
    const left = a.profiles[index]
    const right = b.profiles[index]
    if (
      left.id !== right.id ||
      left.name !== right.name ||
      left.syncKey !== right.syncKey ||
      left.syncHistory !== right.syncHistory ||
      !sameStrings(left.pinnedExtensions, right.pinnedExtensions) ||
      !sameTabStructs(left.favorites, right.favorites)
    ) {
      return false
    }
  }
  return true
}
