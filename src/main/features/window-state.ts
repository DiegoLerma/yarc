// The state's `activeSpaceId`, `activeItemId`, `splits` and `sidebarVisible` are always the current window's (docs/multi-window.md).
import { paneIds, removeFromSplits, removePane, splitOf } from '../../shared/split.ts'
import { sameRect } from '../../shared/state-sync.ts'
import { findItem, spaceCanvases, spaceItems } from '../../shared/tree.ts'
import type { ID, PersistedState, Rect, Space, Split, TabItem, WindowView } from '../../shared/types'

export interface ScreenPoint {
  x: number
  y: number
}

export function viewFromState(state: PersistedState, id: ID): WindowView {
  const view: WindowView = { id, activeSpaceId: state.activeSpaceId, selected: {}, splits: {}, sidebarVisible: state.settings.sidebarVisible, aiChatVisible: !!state.settings.aiChatVisible }
  captureView(state, view)
  return view
}

export function newView(id: ID, spaceId: ID, bounds?: Rect): WindowView {
  return { id, activeSpaceId: spaceId, selected: {}, splits: {}, sidebarVisible: true, aiChatVisible: false, bounds }
}

export function captureView(state: PersistedState, view: WindowView): void {
  view.activeSpaceId = state.activeSpaceId
  view.selected = {}
  view.splits = {}
  for (const space of state.spaces) {
    if (space.activeItemId) view.selected[space.id] = space.activeItemId
    if (space.splits.length) view.splits[space.id] = space.splits
  }
  view.sidebarVisible = state.settings.sidebarVisible
  view.aiChatVisible = !!state.settings.aiChatVisible
}

export function applyView(state: PersistedState, view: WindowView): void {
  state.activeSpaceId = spaceOf(state, view)
  for (const space of state.spaces) {
    space.activeItemId = selectedIn(state, space, view)
    space.splits = splitsIn(state, space, view)
  }
  state.settings.sidebarVisible = view.sidebarVisible
  state.settings.aiChatVisible = !!view.aiChatVisible
}

export function stateForView<T extends PersistedState>(state: T, view: WindowView): T {
  return {
    ...state,
    activeSpaceId: spaceOf(state, view),
    spaces: state.spaces.map((space) => ({ ...space, activeItemId: selectedIn(state, space, view), splits: splitsIn(state, space, view) })),
    settings: { ...state.settings, sidebarVisible: view.sidebarVisible, aiChatVisible: !!view.aiChatVisible }
  }
}

export function inAnyView(views: WindowView[], id: ID): boolean {
  return views.some(
    (view) => Object.values(view.selected).includes(id) || Object.values(view.splits).some((list) => list.some((split) => paneIds(split.root).includes(id)))
  )
}

export function shownInSpace(state: PersistedState, views: readonly WindowView[], spaceId: ID): Set<ID> {
  const shown = new Set<ID>()
  const space = state.spaces.find((candidate) => candidate.id === spaceId)
  if (!space) return shown
  for (const view of views) {
    if (spaceOf(state, view) !== spaceId) continue
    const active = selectedIn(state, space, view)
    if (!active) continue
    shown.add(active)
    const split = splitOf(splitsIn(state, space, view), active)
    if (split) for (const paneId of paneIds(split.root)) shown.add(paneId)
  }
  return shown
}

export function cascade(from: Rect, area: Rect, step = 22): Rect {
  const width = Math.min(from.width, area.width)
  const height = Math.min(from.height, area.height)
  let x = from.x + step
  let y = from.y + step
  if (x < area.x || x + width > area.x + area.width) x = area.x
  if (y < area.y || y + height > area.y + area.height) y = area.y
  return { x, y, width, height }
}

export function targetSpaceForTab(state: PersistedState, tabId: ID, originSpaceId: ID): ID | undefined {
  const found = findItem(state, tabId)
  if (!found) return undefined
  if (found.loc.kind !== 'favorite') return found.loc.spaceId
  const profileId = found.loc.profileId
  const originSpace = state.spaces.find((space) => space.id === originSpaceId)
  if (originSpace?.profileId === profileId) return originSpace.id
  return state.spaces.find((space) => space.profileId === profileId)?.id
}

export interface DetachedOriginInput {
  space: Space
  tabId: ID
  visibleItems: readonly TabItem[]
  liveIds: ReadonlySet<ID>
  shownElsewhere: ReadonlySet<ID>
  mru: readonly ID[]
}

export interface DetachedOriginResult {
  changed: boolean
  splits: Split[]
  activeItemId: ID | undefined
}

export function detachedOriginState(input: DetachedOriginInput): DetachedOriginResult {
  const { space, tabId, visibleItems, liveIds, shownElsewhere, mru } = input
  const activeId = space.activeItemId
  const split = splitOf(space.splits, tabId)
  const wasActive = activeId === tabId
  if (!wasActive && !split) return { changed: false, splits: space.splits, activeItemId: activeId }
  const partner = split ? paneIds(split.root).find((paneId) => paneId !== tabId) : undefined
  const splits = split ? removeFromSplits(space.splits, tabId) : space.splits
  if (!wasActive) return { changed: true, splits, activeItemId: activeId }
  if (partner) return { changed: true, splits, activeItemId: partner }
  const available = new Set(visibleItems.map((item) => item.id))
  available.delete(tabId)
  const recent = mru.find((id) => available.has(id) && liveIds.has(id) && !shownElsewhere.has(id))
  if (recent) return { changed: true, splits, activeItemId: recent }
  const fallback = space.today.find((item) => item.id !== tabId && !shownElsewhere.has(item.id))?.id
  return { changed: true, splits, activeItemId: fallback }
}

export const DETACH_DROP_MARGIN = 28

export function isPointOutsideAllWindows(point: ScreenPoint, windowRects: readonly Rect[], margin = DETACH_DROP_MARGIN): boolean {
  if (windowRects.length === 0) return false
  return windowRects.every(
    (rect) =>
      point.x < rect.x - margin ||
      point.x > rect.x + rect.width + margin ||
      point.y < rect.y - margin ||
      point.y > rect.y + rect.height + margin
  )
}

export function detachedBounds(params: { originBounds: Rect; originWorkArea: Rect; workAreas: readonly Rect[]; dropPoint?: ScreenPoint }): Rect {
  const { originBounds, originWorkArea, workAreas, dropPoint } = params
  if (dropPoint) {
    const targetArea = nearestWorkArea(workAreas, dropPoint) ?? originWorkArea
    const width = Math.min(originBounds.width, targetArea.width)
    const height = Math.min(originBounds.height, targetArea.height)
    return clampToWorkArea({ x: dropPoint.x - width / 2, y: dropPoint.y - 24, width, height }, targetArea)
  }
  if (workAreas.length === 2) {
    const otherArea = workAreas.find((area) => !sameRect(area, originWorkArea))
    if (otherArea) return centerInWorkArea(originBounds, otherArea)
  }
  return cascade(originBounds, originWorkArea)
}

function clampToWorkArea(rect: Rect, area: Rect): Rect {
  const width = Math.min(rect.width, area.width)
  const height = Math.min(rect.height, area.height)
  const x = Math.round(Math.min(Math.max(rect.x, area.x), area.x + area.width - width))
  const y = Math.round(Math.min(Math.max(rect.y, area.y), area.y + area.height - height))
  return { x, y, width, height }
}

function centerInWorkArea(size: Pick<Rect, 'width' | 'height'>, area: Rect): Rect {
  const width = Math.min(size.width, area.width)
  const height = Math.min(size.height, area.height)
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height
  }
}

function nearestWorkArea(workAreas: readonly Rect[], point: ScreenPoint): Rect | undefined {
  if (!workAreas.length) return undefined
  let best = workAreas[0]
  let bestDistance = distanceToRect(best, point)
  for (const area of workAreas.slice(1)) {
    const candidate = distanceToRect(area, point)
    if (candidate < bestDistance) {
      best = area
      bestDistance = candidate
    }
  }
  return best
}

function distanceToRect(rect: Rect, point: ScreenPoint): number {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width))
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height))
  return Math.hypot(dx, dy)
}

export function spaceOf(state: PersistedState, view: WindowView): ID {
  return state.spaces.some((space) => space.id === view.activeSpaceId) ? view.activeSpaceId : state.spaces[0].id
}

export function selectedIn(state: PersistedState, space: Space, view: WindowView): ID | undefined {
  const id = view.selected[space.id]
  if (!id) return undefined
  return spaceItems(state, space).some((item) => item.id === id) || spaceCanvases(space).some((canvas) => canvas.id === id) ? id : undefined
}

export function splitsIn(state: PersistedState, space: Space, view: WindowView): Split[] {
  const list = view.splits[space.id]
  if (!list?.length) return []
  const here = new Set(spaceItems(state, space).map((item) => item.id))
  return list.flatMap((split) => {
    let root: Split['root'] | undefined = split.root
    for (const id of paneIds(split.root)) if (root && !here.has(id)) root = removePane(root, id)
    if (!root || paneIds(root).length < 2) return []
    return root === split.root ? [split] : [{ ...split, root }]
  })
}
