import type { Action } from '../../shared/actions.ts'
import type { CommandId } from '../../shared/keymap.ts'
import { paneIds, removeFromSplits, removePane, splitOf } from '../../shared/split.ts'
import { findItem, profileOfItem } from '../../shared/tree.ts'
import type { AppState, ID, PersistedState, Space, Split, TabItem, WindowView } from '../../shared/types.ts'

export interface BlankWorkspace {
  readonly id: ID
  readonly profileId: ID
  homeSpaceId: ID
  held: ID[]
  favoriteOrigins: Map<ID, ID>
}

export function createBlankWorkspace(id: ID, profileId: ID, homeSpaceId: ID, initialTabId: ID, favoriteOriginSpaceId?: ID): BlankWorkspace {
  const favoriteOrigins = new Map<ID, ID>()
  if (favoriteOriginSpaceId) favoriteOrigins.set(initialTabId, favoriteOriginSpaceId)
  return { id, profileId, homeSpaceId, held: [initialTabId], favoriteOrigins }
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
  options: { favoriteOriginSpaceId?: ID; index?: number; splits?: Split[] } = {}
): void {
  if (options.favoriteOriginSpaceId) blank.favoriteOrigins.set(id, options.favoriteOriginSpaceId)
  const existing = blank.held.indexOf(id)
  if (existing >= 0) {
    if (options.index !== undefined) reorderHeldTab(blank, options.splits ?? [], id, options.index)
  } else if (options.index !== undefined) {
    const clamped = Math.max(0, Math.min(options.index, blank.held.length))
    blank.held.splice(clamped, 0, id)
  } else {
    blank.held.unshift(id)
  }
}

export function removeHeldTab(
  blank: BlankWorkspace,
  splits: Split[],
  activeItemId: ID | undefined,
  id: ID,
  options: { mru?: readonly ID[]; liveIds?: ReadonlySet<ID> } = {}
): { removed: boolean; splits: Split[]; nextActiveId: ID | undefined } {
  const index = blank.held.indexOf(id)
  if (index < 0) return { removed: false, splits, nextActiveId: activeItemId }
  const split = splitOf(splits, id)
  const partner = split ? paneIds(split.root).find((paneId) => paneId !== id) : undefined
  const nextSplits = split ? removeFromSplits(splits, id) : splits
  blank.held.splice(index, 1)
  if (split) gatherAllBlankSplits(blank, nextSplits)
  blank.favoriteOrigins.delete(id)
  if (activeItemId !== id) return { removed: true, splits: nextSplits, nextActiveId: activeItemId }
  const remaining = new Set(blank.held)
  const recent = options.mru?.find((candidate) => remaining.has(candidate) && (!options.liveIds || options.liveIds.has(candidate)))
  const nextActiveId = (partner && remaining.has(partner) ? partner : undefined) ?? recent ?? blank.held[0]
  return { removed: true, splits: nextSplits, nextActiveId }
}

export function gatherBlankSplit(blank: BlankWorkspace, splits: Split[], id: ID): void {
  const split = splitOf(splits, id)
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

export function gatherAllBlankSplits(blank: BlankWorkspace, splits: Split[]): void {
  for (const split of splits) {
    const first = paneIds(split.root)[0]
    if (first) gatherBlankSplit(blank, splits, first)
  }
}

export function reorderHeldTab(blank: BlankWorkspace, splits: Split[], id: ID, targetIndex: number): boolean {
  if (!blank.held.includes(id)) return false
  const split = splitOf(splits, id)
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
  view: WindowView,
  options: { mru?: readonly ID[]; liveIds?: ReadonlySet<ID> } = {}
): { removedIds: ID[]; empty: boolean; spaceChanged: boolean } {
  const previousSpaceId = blank.homeSpaceId
  const profileExists = state.profiles.some((profile) => profile.id === blank.profileId)
  const matchingSpace =
    state.spaces.find((space) => space.id === blank.homeSpaceId && space.profileId === blank.profileId) ??
    state.spaces.find((space) => space.profileId === blank.profileId)
  if (!profileExists || !matchingSpace) {
    const removedIds = [...blank.held]
    blank.held = []
    blank.favoriteOrigins.clear()
    view.selected = {}
    view.splits = {}
    return { removedIds, empty: true, spaceChanged: false }
  }
  const spaceChanged = matchingSpace.id !== previousSpaceId
  let splits = view.splits[previousSpaceId] ?? view.splits[matchingSpace.id] ?? []
  let activeItemId: ID | undefined = view.selected[previousSpaceId] ?? view.selected[matchingSpace.id]
  blank.homeSpaceId = matchingSpace.id
  view.activeSpaceId = matchingSpace.id

  const removedIds: ID[] = []
  for (const id of [...blank.held]) {
    if (!findItem(state, id) || profileOfItem(state, id) !== blank.profileId) {
      const result = removeHeldTab(blank, splits, activeItemId, id, options)
      splits = result.splits
      activeItemId = result.nextActiveId
      removedIds.push(id)
    }
  }
  const heldSet = new Set(blank.held)
  const validProfileSpaces = new Set(state.spaces.filter((space) => space.profileId === blank.profileId).map((space) => space.id))
  for (const [favId, originSpaceId] of [...blank.favoriteOrigins.entries()]) {
    if (!heldSet.has(favId) || !validProfileSpaces.has(originSpaceId)) blank.favoriteOrigins.delete(favId)
  }
  splits = splits.flatMap((split) => {
    let root: Split['root'] | undefined = split.root
    for (const paneId of paneIds(split.root)) if (root && !heldSet.has(paneId)) root = removePane(root, paneId)
    if (!root || paneIds(root).length < 2) return []
    return root === split.root ? [split] : [{ ...split, root }]
  })
  gatherAllBlankSplits(blank, splits)
  if (activeItemId && !heldSet.has(activeItemId)) activeItemId = blank.held[0]
  view.selected = activeItemId ? { [matchingSpace.id]: activeItemId } : {}
  view.splits = splits.length ? { [matchingSpace.id]: splits } : {}
  return { removedIds, empty: blank.held.length === 0, spaceChanged }
}

export function projectBlankState<T extends PersistedState>(
  windowState: T,
  blank: BlankWorkspace
): T & { blankWindow: NonNullable<AppState['blankWindow']> } {
  const home = windowState.spaces.find((space) => space.id === blank.homeSpaceId) ?? windowState.spaces[0]
  const activeItemId = home.activeItemId
  const activeOriginId = activeItemId ? originSpaceIdForTab(windowState, blank, activeItemId) : blank.homeSpaceId
  const activeOrigin = windowState.spaces.find((space) => space.id === activeOriginId) ?? home
  const today: TabItem[] = []
  for (const id of blank.held) {
    const item = findItem(windowState, id)?.item
    if (item) today.push(item)
  }
  const space: Space = {
    id: blank.id,
    name: 'Blank Window',
    color: home.color,
    color2: home.color2,
    appearance: home.appearance,
    profileId: blank.profileId,
    pinned: [],
    today,
    splits: home.splits,
    activeItemId
  }
  return {
    ...windowState,
    activeSpaceId: space.id,
    spaces: [space],
    profiles: windowState.profiles.map((profile) => ({ ...profile, favorites: [] })),
    blankWindow: {
      activeSpaceId: activeOrigin.id,
      activeSpaceName: activeOrigin.name,
      tabCount: space.today.length,
      spaces: windowState.spaces.map((entry) => ({ id: entry.id, name: entry.name, color: entry.color }))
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
  'capture',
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
  'closeSidePanel',
  'detachDebugger',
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
  'capture',
  'bend'
])

export function isAllowedBlankAction(action: Action): boolean {
  return ALLOWED_BLANK_ACTION_TYPES.has(action.type)
}
