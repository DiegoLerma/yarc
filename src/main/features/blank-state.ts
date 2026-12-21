import type { Action } from '../../shared/actions.ts'
import type { CommandId } from '../../shared/keymap.ts'
import { appearanceOf, seaNow } from '../../shared/sea.ts'
import { paneIds, removeFromSplits, removePane, splitOf } from '../../shared/split.ts'
import { findItem, profileOfItem } from '../../shared/tree.ts'
import type { AppState, ID, PersistedState, Rect, Space, Split, TabItem } from '../../shared/types.ts'
import { DETACH_DROP_MARGIN, isPointOutsideAllWindows, type ScreenPoint } from './window-state.ts'

export interface BlankWorkspace {
  readonly id: ID
  readonly profileId: ID
  homeSpaceId: ID
  held: ID[]
  activeItemId: ID | undefined
  splits: Split[]
  favoriteOrigins: Map<ID, ID>
}

export function createBlankWorkspace(id: ID, profileId: ID, homeSpaceId: ID, initialTabId: ID, favoriteOriginSpaceId?: ID): BlankWorkspace {
  const favoriteOrigins = new Map<ID, ID>()
  if (favoriteOriginSpaceId) favoriteOrigins.set(initialTabId, favoriteOriginSpaceId)
  return {
    id,
    profileId,
    homeSpaceId,
    held: [initialTabId],
    activeItemId: initialTabId,
    splits: [],
    favoriteOrigins
  }
}

export function allHeldIds(blanks: readonly BlankWorkspace[]): Set<ID> {
  const held = new Set<ID>()
  for (const blank of blanks) for (const id of blank.held) held.add(id)
  return held
}

export function blankHolding(blanks: readonly BlankWorkspace[], id: ID): BlankWorkspace | undefined {
  return blanks.find((blank) => blank.held.includes(id))
}

export function addHeldTab(
  blank: BlankWorkspace,
  id: ID,
  options: { activate?: boolean; favoriteOriginSpaceId?: ID; index?: number } = {}
): void {
  if (options.favoriteOriginSpaceId) blank.favoriteOrigins.set(id, options.favoriteOriginSpaceId)
  const existing = blank.held.indexOf(id)
  if (existing >= 0) {
    if (options.index !== undefined) reorderHeldTab(blank, id, options.index)
  } else if (options.index !== undefined) {
    const clamped = Math.max(0, Math.min(options.index, blank.held.length))
    blank.held.splice(clamped, 0, id)
  } else {
    blank.held.unshift(id)
  }
  if (options.activate !== false || !blank.activeItemId) blank.activeItemId = id
}

export function removeHeldTab(
  blank: BlankWorkspace,
  id: ID,
  options: { mru?: readonly ID[]; liveIds?: ReadonlySet<ID> } = {}
): { removed: boolean; nextActiveId: ID | undefined } {
  const index = blank.held.indexOf(id)
  if (index < 0) return { removed: false, nextActiveId: blank.activeItemId }
  const split = splitOf(blank.splits, id)
  const partner = split ? paneIds(split.root).find((paneId) => paneId !== id) : undefined
  blank.splits = split ? removeFromSplits(blank.splits, id) : blank.splits
  blank.held.splice(index, 1)
  if (split) gatherAllBlankSplits(blank)
  blank.favoriteOrigins.delete(id)
  if (blank.activeItemId !== id) return { removed: true, nextActiveId: blank.activeItemId }
  const remaining = new Set(blank.held)
  const recent = options.mru?.find((candidate) => remaining.has(candidate) && (!options.liveIds || options.liveIds.has(candidate)))
  const nextActiveId = (partner && remaining.has(partner) ? partner : undefined) ?? recent ?? blank.held[0]
  blank.activeItemId = nextActiveId
  return { removed: true, nextActiveId }
}

export function gatherBlankSplit(blank: BlankWorkspace, id: ID): void {
  const split = splitOf(blank.splits, id)
  if (!split) return
  const ids = paneIds(split.root)
  const members = blank.held.filter((heldId) => ids.includes(heldId))
  if (members.length < 2) return
  const out: ID[] = []
  for (const heldId of blank.held) {
    if (!ids.includes(heldId)) out.push(heldId)
    else if (heldId === members[0]) out.push(...members)
  }
  blank.held = out
}

export function gatherAllBlankSplits(blank: BlankWorkspace): void {
  for (const split of blank.splits) {
    const first = paneIds(split.root)[0]
    if (first) gatherBlankSplit(blank, first)
  }
}

export function reorderHeldTab(blank: BlankWorkspace, id: ID, targetIndex: number): boolean {
  if (!blank.held.includes(id)) return false
  const split = splitOf(blank.splits, id)
  const groupIds = split ? paneIds(split.root) : [id]
  const group = blank.held.filter((heldId) => groupIds.includes(heldId))
  let index = targetIndex
  index -= group.filter((member) => blank.held.indexOf(member) < index).length
  for (const member of group) {
    const pos = blank.held.indexOf(member)
    if (pos >= 0) blank.held.splice(pos, 1)
  }
  const clamped = Math.max(0, Math.min(index, blank.held.length))
  blank.held.splice(clamped, 0, ...group)
  return true
}

export function originSpaceIdForTab(state: PersistedState, blank: BlankWorkspace, id: ID): ID {
  const found = findItem(state, id)
  if (found && found.loc.kind !== 'favorite') return found.loc.spaceId
  const remembered = blank.favoriteOrigins.get(id)
  if (remembered && state.spaces.some((space) => space.id === remembered && space.profileId === blank.profileId)) return remembered
  if (state.spaces.some((space) => space.id === blank.homeSpaceId && space.profileId === blank.profileId)) return blank.homeSpaceId
  return state.spaces.find((space) => space.profileId === blank.profileId)?.id ?? state.spaces[0].id
}

export function reconcileBlank(
  state: PersistedState,
  blank: BlankWorkspace,
  options: { mru?: readonly ID[]; liveIds?: ReadonlySet<ID> } = {}
): { removedIds: ID[]; empty: boolean } {
  const profileExists = state.profiles.some((profile) => profile.id === blank.profileId)
  const matchingSpace = state.spaces.find((space) => space.id === blank.homeSpaceId && space.profileId === blank.profileId)
    ?? state.spaces.find((space) => space.profileId === blank.profileId)
  if (!profileExists || !matchingSpace) {
    const removedIds = [...blank.held]
    blank.held = []
    blank.splits = []
    blank.activeItemId = undefined
    blank.favoriteOrigins.clear()
    return { removedIds, empty: true }
  }
  blank.homeSpaceId = matchingSpace.id
  const removedIds: ID[] = []
  for (const id of [...blank.held]) {
    if (!findItem(state, id) || profileOfItem(state, id) !== blank.profileId) {
      removeHeldTab(blank, id, options)
      removedIds.push(id)
    }
  }
  const heldSet = new Set(blank.held)
  const validProfileSpaces = new Set(state.spaces.filter((space) => space.profileId === blank.profileId).map((space) => space.id))
  for (const [favId, originSpaceId] of [...blank.favoriteOrigins.entries()]) {
    if (!heldSet.has(favId) || !validProfileSpaces.has(originSpaceId)) blank.favoriteOrigins.delete(favId)
  }
  blank.splits = blank.splits.flatMap((split) => {
    let root: Split['root'] | undefined = split.root
    for (const paneId of paneIds(split.root)) if (root && !heldSet.has(paneId)) root = removePane(root, paneId)
    if (!root || paneIds(root).length < 2) return []
    return root === split.root ? [split] : [{ ...split, root }]
  })
  gatherAllBlankSplits(blank)
  if (blank.activeItemId && !heldSet.has(blank.activeItemId)) blank.activeItemId = blank.held[0]
  return { removedIds, empty: blank.held.length === 0 }
}

export function blankSpaceOf(state: PersistedState, blank: BlankWorkspace): Space {
  const home = state.spaces.find((space) => space.id === blank.homeSpaceId) ?? state.spaces[0]
  const today: TabItem[] = []
  for (const id of blank.held) {
    const item = findItem(state, id)?.item
    if (item) today.push(item)
  }
  return {
    id: blank.id,
    name: 'Blank Window',
    color: home?.color ?? '#2b2838',
    color2: home?.color2,
    appearance: home ? appearanceOf(home, seaNow(state.settings.seaFollowsSun).dark) : undefined,
    profileId: blank.profileId,
    pinned: [],
    today,
    splits: blank.splits,
    activeItemId: blank.activeItemId
  }
}

export function projectBlankState<T extends PersistedState>(
  state: T,
  blank: BlankWorkspace,
  sidebarVisible: boolean
): T & { blankWindow: NonNullable<AppState['blankWindow']> } {
  const home = state.spaces.find((space) => space.id === blank.homeSpaceId) ?? state.spaces[0]
  const activeOriginId = blank.activeItemId ? originSpaceIdForTab(state, blank, blank.activeItemId) : blank.homeSpaceId
  const activeOrigin = state.spaces.find((space) => space.id === activeOriginId) ?? home
  const space = blankSpaceOf(state, blank)
  return {
    ...state,
    activeSpaceId: space.id,
    spaces: [space],
    profiles: state.profiles.map((profile) => ({ ...profile, favorites: [] })),
    settings: { ...state.settings, sidebarVisible },
    blankWindow: {
      activeSpaceId: activeOrigin?.id ?? blank.homeSpaceId,
      activeSpaceName: activeOrigin?.name ?? home?.name ?? 'Main',
      tabCount: space.today.length,
      spaces: state.spaces.map((entry) => ({ id: entry.id, name: entry.name, color: entry.color }))
    }
  }
}

export function projectMainState<T extends PersistedState>(
  state: T,
  heldIds: ReadonlySet<ID>
): T & { detachedTabs?: ID[] } {
  if (heldIds.size === 0) return state
  const detachedTabs: ID[] = []
  for (const id of heldIds) {
    const found = findItem(state, id)
    if (found && found.loc.kind !== 'today') detachedTabs.push(id)
  }
  return {
    ...state,
    spaces: state.spaces.map((space) => {
      const hasHeldToday = space.today.some((item) => heldIds.has(item.id))
      return hasHeldToday ? { ...space, today: space.today.filter((item) => !heldIds.has(item.id)) } : space
    }),
    detachedTabs: detachedTabs.length ? detachedTabs : undefined
  }
}

export function visibleToFullIndex(list: readonly { id: ID }[], hidden: ReadonlySet<ID>, visibleIndex: number): number {
  if (visibleIndex <= 0) return 0
  let seen = 0
  for (let index = 0; index < list.length; index++) {
    if (hidden.has(list[index].id)) continue
    if (seen === visibleIndex) return index
    seen++
  }
  return list.length
}

export interface HitTestWindow {
  id: number
  bounds: Rect
  isBrowserWindow: boolean
  lastFocusedAt: number
}

export type WindowDropTarget =
  | { kind: 'origin' }
  | { kind: 'window'; id: number }
  | { kind: 'blocked' }
  | { kind: 'outside' }

function containsPoint(rect: Rect, point: ScreenPoint): boolean {
  return point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height
}

export function resolveWindowDropTarget(params: {
  dropPoint: ScreenPoint
  originWindowId: number
  visibleWindows: readonly HitTestWindow[]
  margin?: number
}): WindowDropTarget {
  const { dropPoint, originWindowId, visibleWindows, margin = DETACH_DROP_MARGIN } = params
  const origin = visibleWindows.find((candidate) => candidate.id === originWindowId)
  if (origin && containsPoint(origin.bounds, dropPoint)) return { kind: 'origin' }
  const hitOther = visibleWindows
    .filter((candidate) => candidate.id !== originWindowId && containsPoint(candidate.bounds, dropPoint))
    .sort((first, second) => second.lastFocusedAt - first.lastFocusedAt)[0]
  if (hitOther) return hitOther.isBrowserWindow ? { kind: 'window', id: hitOther.id } : { kind: 'blocked' }
  if (isPointOutsideAllWindows(dropPoint, visibleWindows.map((candidate) => candidate.bounds), margin)) return { kind: 'outside' }
  return { kind: 'origin' }
}

const ALLOWED_BLANK_COMMANDS = new Set<CommandId>([
  'newTab',
  'editUrl',
  'toggleSidebar',
  'lockTitleBar',
  'copyUrl',
  'copyUrlMarkdown',
  'littleArc',
  'newWindow',
  'openTabInNewWindow',
  'returnTabToSpace',
  'newIncognitoWindow',
  'closeTab',
  'reopenClosed',
  'nextTab',
  'prevTab',
  'switcherNext',
  'switcherPrev',
  'tab1',
  'tab2',
  'tab3',
  'tab4',
  'tab5',
  'tab6',
  'tab7',
  'tab8',
  'tab9',
  'splitAdd',
  'splitClose',
  'find',
  'findNext',
  'findPrev',
  'history',
  'downloads',
  'library',
  'devtools',
  'reload',
  'hardReload',
  'stop',
  'zoomIn',
  'zoomOut',
  'zoomReset',
  'back',
  'forward',
  'settings',
  'trafficControl',
  'historySync',
  'agentSettings',
  'duplicate',
  'openInChrome',
  'extensions',
  'focusPage',
  'checkForUpdates',
  'installUpdate',
  'bendSite',
  'zapSomething',
  'allBends',
  'reloadWithoutBends'
])

export function isAllowedBlankCommand(commandId: string): boolean {
  return ALLOWED_BLANK_COMMANDS.has(commandId as CommandId)
}

const MAIN_WINDOW_BLANK_COMMANDS = new Set<CommandId>(['settings', 'trafficControl', 'historySync', 'agentSettings'])

export function isMainWindowBlankCommand(commandId: string): boolean {
  return MAIN_WINDOW_BLANK_COMMANDS.has(commandId as CommandId)
}

const ALLOWED_BLANK_ACTION_TYPES = new Set<Action['type']>([
  'activate',
  'close',
  'open',
  'reopenClosed',
  'showLog',
  'duplicate',
  'rename',
  'move',
  'mute',
  'media',
  'back',
  'forward',
  'reload',
  'stop',
  'openDespiteCertificate',
  'copyUrl',
  'zoom',
  'devtools',
  'devtoolsPopOut',
  'splitWith',
  'unsplit',
  'resizeSplit',
  'placeInSplit',
  'splitMenu',
  'moveInSplit',
  'addSplit',
  'separateFromSplit',
  'flipSplit',
  'tabDrag',
  'tabDragOut',
  'moveToBlankWindow',
  'returnFromBlank',
  'toggleSidebar',
  'sidebarReveal',
  'showTitleBar',
  'lockTitleBar',
  'windowButton',
  'overlay',
  'endTour',
  'moveTourCard',
  'settings',
  'recordShortcut',
  'littleArc',
  'peek',
  'openInChrome',
  'find',
  'stopFind',
  'downloadOpen',
  'downloadsClear',
  'archiveRestore',
  'archiveClear',
  'command',
  'relaunchUpdate',
  'itemMenu',
  'appMenu',
  'extensionsStore',
  'loadUnpackedExtension',
  'reloadExtension',
  'removeExtension',
  'extensionOptions',
  'adblockToggleSite',
  'adblockPopover',
  'adblockOff',
  'adblockOn',
  'aiHintsPopover',
  'aiHintsExplain',
  'aiHintsSiteOff',
  'aiHintsQuietSite',
  'aiHintsOff',
  'aiHintsOn',
  'sharePick',
  'sitePermission',
  'extensionPin',
  'extensionsPopover',
  'hideWhatsNew',
  'agentCopyCommand',
  'agentCopyUrl',
  'agentNote',
  'bend'
])

export function isAllowedBlankAction(action: Action): boolean {
  return ALLOWED_BLANK_ACTION_TYPES.has(action.type)
}
