import { APP_STATE_FIELDS, deepEqual, diffLive, type IncomingAppState, type LivePatch } from '../../shared/state-sync.ts'
import type { AppState, ArchivedTab, ID, LiveInfo, PinnedNode, Profile, Space, Split, SplitNode, TabItem } from '../../shared/types'

const STRUCTURE_META_KEYS = (Object.keys(APP_STATE_FIELDS) as (keyof AppState)[]).filter(
  (key) => APP_STATE_FIELDS[key] === 'structure' && key !== 'spaces' && key !== 'profiles'
)

type TabStruct = Omit<TabItem, 'lastActive'>
type PinnedStruct =
  | (TabStruct & { kind: 'tab' })
  | Extract<PinnedNode, { kind: 'canvas' }>
  | (Omit<Extract<PinnedNode, { kind: 'folder' }>, 'children'> & { children: PinnedStruct[] })
type SpaceStruct = Omit<Space, 'activeItemId' | 'pinned' | 'today'> & { pinned: PinnedStruct[]; today: TabStruct[] }
type ProfileStruct = Omit<Profile, 'favorites'> & { favorites: TabStruct[] }

interface StructureSnapshot {
  spaces: SpaceStruct[]
  profiles: ProfileStruct[]
  meta: string
}

interface SentViewState {
  live: Record<ID, LiveInfo>
  peek?: LiveInfo
  media: AppState['media']
  layout: AppState['layout']
  activeSpaceId: ID
  activeItemId: ID | null
  seaMoving: boolean
  maximized: boolean
  fullscreen: boolean
}

interface SentArchive {
  items: ArchivedTab[]
  spaceIds: ID[]
}

export interface OverlayPanelSpec {
  archive?: ArchivedTab[]
  panelKey?: string
  alwaysFull?: boolean
}

export type PlannedSend =
  | { kind: 'none' }
  | { kind: 'live'; patch: LivePatch }
  | { kind: 'full'; payload: IncomingAppState }

function copyTab(item: TabItem): TabStruct {
  const { lastActive: _ignored, ...rest } = item
  return rest
}

function copyPinned(node: PinnedNode): PinnedStruct {
  if (node.kind === 'tab') return { ...copyTab(node), kind: 'tab' }
  if (node.kind === 'canvas') return { ...node }
  const { children, live, ...rest } = node
  return { ...rest, live: live ? { ...live } : undefined, children: children.map(copyPinned) }
}

function copySplitNode(node: SplitNode): SplitNode {
  if ('itemId' in node) return { itemId: node.itemId }
  return { dir: node.dir, sizes: node.sizes.slice(), children: node.children.map(copySplitNode) }
}

function copySplits(splits: Split[]): Split[] {
  return splits.map((split) => ({ id: split.id, root: copySplitNode(split.root) as Split['root'] }))
}

export function captureStructure(snap: AppState): StructureSnapshot {
  const metaObject: Record<string, unknown> = {}
  for (const key of STRUCTURE_META_KEYS) metaObject[key] = snap[key]
  return {
    spaces: snap.spaces.map((space) => {
      const { activeItemId: _ignored, pinned, today, splits, ...rest } = space
      return { ...rest, pinned: pinned.map(copyPinned), today: today.map(copyTab), splits: copySplits(splits) }
    }),
    profiles: snap.profiles.map((profile) => {
      const { favorites, pinnedExtensions, ...rest } = profile
      return { ...rest, pinnedExtensions: pinnedExtensions?.slice(), favorites: favorites.map(copyTab) }
    }),
    meta: JSON.stringify(metaObject)
  }
}

function cloneLayout(layout: AppState['layout']): AppState['layout'] {
  return {
    content: { ...layout.content },
    splitId: layout.splitId,
    views: layout.views.map((view) => ({ ...view, rect: { ...view.rect }, bar: view.bar ? { ...view.bar } : undefined })),
    devtools: layout.devtools?.map((docked) => ({ ...docked, bar: { ...docked.bar }, rect: { ...docked.rect } }))
  }
}

function sentViewOf(snap: AppState): SentViewState {
  const space = snap.spaces.find((candidate) => candidate.id === snap.activeSpaceId) ?? snap.spaces[0]
  return {
    live: snap.live,
    peek: snap.peek,
    media: { cards: snap.media.cards.slice(), floating: snap.media.floating, videos: snap.media.videos.slice() },
    layout: cloneLayout(snap.layout),
    activeSpaceId: snap.activeSpaceId,
    activeItemId: space?.activeItemId ?? null,
    seaMoving: snap.seaMoving,
    maximized: snap.maximized,
    fullscreen: snap.fullscreen
  }
}

function buildLivePatch(prev: SentViewState, next: SentViewState): LivePatch | undefined {
  const patch: LivePatch = {}
  const { liveSet, liveDeleted } = diffLive(prev.live, next.live)
  if (liveSet) patch.liveSet = liveSet
  if (liveDeleted) patch.liveDeleted = liveDeleted
  if (!deepEqual(prev.peek, next.peek)) patch.peek = next.peek ?? null
  if (!deepEqual(prev.media, next.media)) patch.media = next.media
  if (!deepEqual(prev.layout, next.layout)) patch.layout = next.layout
  if (prev.activeSpaceId !== next.activeSpaceId) patch.activeSpaceId = next.activeSpaceId
  if (prev.activeItemId !== next.activeItemId || prev.activeSpaceId !== next.activeSpaceId) patch.activeItemId = next.activeItemId
  if (prev.seaMoving !== next.seaMoving) patch.seaMoving = next.seaMoving
  if (prev.maximized !== next.maximized) patch.maximized = next.maximized
  if (prev.fullscreen !== next.fullscreen) patch.fullscreen = next.fullscreen
  return Object.keys(patch).length > 0 ? patch : undefined
}

function sameArchive(sent: SentArchive | undefined, current: ArchivedTab[]): boolean {
  if (!sent || sent.items.length !== current.length) return false
  for (let index = 0; index < current.length; index++) {
    if (sent.items[index] !== current[index] || sent.spaceIds[index] !== current[index].spaceId) return false
  }
  return true
}

const sentArchiveOf = (archive: ArchivedTab[]): SentArchive => ({ items: archive.slice(), spaceIds: archive.map((tab) => tab.spaceId) })

export class StateTarget {
  private structure: StructureSnapshot | undefined
  private view: SentViewState | undefined
  private archive: SentArchive | undefined
  private panelKey: string | undefined

  resetPanel(): void {
    this.archive = undefined
    this.panelKey = undefined
  }

  recordFull(snap: AppState, panel?: OverlayPanelSpec, structure = captureStructure(snap)): void {
    this.structure = structure
    this.view = sentViewOf(snap)
    this.archive = panel?.archive ? sentArchiveOf(panel.archive) : undefined
    this.panelKey = panel?.panelKey
  }

  prepareFull(snap: AppState, panel?: OverlayPanelSpec, structure = captureStructure(snap)): IncomingAppState {
    const archiveUnchanged = !!panel?.archive && sameArchive(this.archive, panel.archive)
    const payload: IncomingAppState = archiveUnchanged ? { ...snap, archive: undefined } : snap
    this.recordFull(snap, panel, structure)
    return payload
  }

  plan(snap: AppState, panel?: OverlayPanelSpec, structure = captureStructure(snap)): PlannedSend {
    const view = sentViewOf(snap)
    const archiveUnchanged = !panel?.archive ? this.archive === undefined : sameArchive(this.archive, panel.archive)
    const panelKeyUnchanged = this.panelKey === panel?.panelKey
    if (this.structure && this.view && !panel?.alwaysFull && archiveUnchanged && panelKeyUnchanged && deepEqual(this.structure, structure)) {
      const patch = buildLivePatch(this.view, view)
      if (!patch) return { kind: 'none' }
      this.view = view
      return { kind: 'live', patch }
    }
    return { kind: 'full', payload: this.prepareFull(snap, panel, structure) }
  }
}
