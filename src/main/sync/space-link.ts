import type { LinkableSpace, SpaceLinking } from '../../shared/sync'
import { FIRST_SPACE } from '../../shared/colors.ts'
import { mergeSpaceGroups } from '../../shared/tab-groups.ts'
import { mergePinned, sameName, savedUrl, walkPinned } from '../../shared/tree.ts'
import type { ID, PersistedState, TabItem } from '../../shared/types'
import { alive, type SidebarMap } from './sidebar-map.ts'

interface SpaceValue {
  name: string
  emoji: string | null
  color: string
  color2: string | null
  profile: string
}

/** A computer that has only the space a new install starts with brings nothing to link. */
export function hasOwnSidebar(state: PersistedState): boolean {
  const [space, ...more] = state.spaces
  const untouched = space && space.name === FIRST_SPACE.name && space.emoji === FIRST_SPACE.emoji && space.color === FIRST_SPACE.color && !space.color2
  return more.length > 0 || !untouched || space.pinned.length > 0 || state.profiles.some((profile) => profile.favorites.length > 0)
}

export function syncedSpaceIds(map: SidebarMap): ID[] {
  const order = alive(map, 'spaces') ? (map.spaces.value as ID[]) : []
  return order.filter((id) => alive(map, `space/${id}`))
}

/** Synced spaces this computer doesn't have yet: after sync was off and on, its own spaces are already the same. */
export function newSyncedSpaceIds(state: PersistedState, map: SidebarMap): ID[] {
  return syncedSpaceIds(map).filter((id) => !state.spaces.some((space) => space.id === id))
}

/** What the first-sync screen shows: the spaces on each side, and the ones with the same name linked. */
export function spaceLinking(state: PersistedState, map: SidebarMap): SpaceLinking {
  const profileName = (key: string) => (alive(map, `profile/${key}`) ? (map[`profile/${key}`].value as { name: string }).name : '')
  const synced = newSyncedSpaceIds(state, map).map((id): LinkableSpace => {
    const space = map[`space/${id}`].value as SpaceValue
    return { id, name: space.name, emoji: space.emoji ?? undefined, color: space.color, color2: space.color2 ?? undefined, pinned: syncedTabCount(map, id), profile: profileName(space.profile) }
  })
  const here = state.spaces.filter((space) => !syncedSpaceIds(map).includes(space.id)).map(
    (space): LinkableSpace => ({
      id: space.id,
      name: space.name,
      emoji: space.emoji,
      color: space.color,
      color2: space.color2,
      pinned: [...walkPinned(space.pinned)].filter((node) => node.kind === 'tab').length,
      profile: state.profiles.find((profile) => profile.id === space.profileId)?.name ?? ''
    })
  )
  const suggested: Record<ID, ID> = {}
  for (const space of here) {
    const match = synced.find((other) => sameName(other.name, space.name) && !Object.values(suggested).includes(other.id))
    if (match) suggested[space.id] = match.id
  }
  return { here, synced, suggested }
}

/** With nothing of its own here, the new install's space becomes the first synced one. */
export function freshInstallLinks(state: PersistedState, map: SidebarMap): Record<ID, ID> {
  const first = newSyncedSpaceIds(state, map)[0]
  return first && state.spaces[0] ? { [state.spaces[0].id]: first } : {}
}

/** Linking a space here to a synced one starts with their profiles: logins stay in the profile this computer has. */
export function linkProfiles(state: PersistedState, map: SidebarMap, links: Record<ID, ID>): void {
  for (const [hereId, syncedId] of Object.entries(links)) {
    const key = alive(map, `space/${syncedId}`) ? (map[`space/${syncedId}`].value as SpaceValue).profile : undefined
    const profile = state.profiles.find((candidate) => candidate.id === state.spaces.find((space) => space.id === hereId)?.profileId)
    if (!key || !profile || state.profiles.some((other) => other.syncKey === key)) continue
    profile.syncKey = key
  }
}

/**
 * Folds each linked space here into its synced space, after the synced ones were added: pinned tabs and folders
 * the synced space already has (same address, same folder name) aren't added twice. Returns the tabs left out.
 */
export function foldLinkedSpaces(state: PersistedState, links: Record<ID, ID>): ID[] {
  const dropped: ID[] = []
  const linkedProfiles = new Set<ID>()
  for (const [hereId, syncedId] of Object.entries(links)) {
    const here = state.spaces.find((space) => space.id === hereId)
    const target = state.spaces.find((space) => space.id === syncedId)
    if (!here || !target || here === target) continue
    // A synced personal picture has no file on this computer yet. Keep this space's local copy.
    if (target.background === 'gallery' && !target.gallery && typeof here.gallery === 'object') target.gallery = here.gallery
    dropped.push(...mergePinned(target.pinned, here.pinned))
    target.today = [...here.today, ...target.today]
    mergeSpaceGroups(target, here)
    linkedProfiles.add(target.profileId)
    const from = state.profiles.find((profile) => profile.id === here.profileId)
    const into = state.profiles.find((profile) => profile.id === target.profileId)
    if (from && into && from !== into && !state.spaces.some((space) => space !== here && space.profileId === from.id)) {
      into.favorites.push(...from.favorites)
      from.favorites = []
    }
    state.spaces = state.spaces.filter((space) => space !== target).map((space) => (space === here ? target : space))
    moveSpaceReferences(state, hereId, syncedId)
  }
  for (const profile of state.profiles.filter((candidate) => linkedProfiles.has(candidate.id))) dropped.push(...dropRepeats(profile.favorites, (kept) => (profile.favorites = kept)))
  return dropped
}

function dropRepeats(list: TabItem[], keep: (kept: TabItem[]) => void): ID[] {
  const seen = new Set<string>()
  const dropped: ID[] = []
  keep(
    list.filter((item) => {
      const url = savedUrl(item)
      if (!seen.has(url)) return seen.add(url)
      dropped.push(item.id)
      return false
    })
  )
  return dropped
}

function moveSpaceReferences(state: PersistedState, from: ID, to: ID): void {
  for (const tab of state.archive) if (tab.spaceId === from) tab.spaceId = to
  for (const route of state.settings.linkRoutes) if (route.spaceId === from) route.spaceId = to
  if (state.activeSpaceId === from) state.activeSpaceId = to
  for (const view of state.windows) {
    if (view.activeSpaceId === from) view.activeSpaceId = to
    view.selected[to] ??= view.selected[from]
    view.splits[to] = [...(view.splits[to] ?? []), ...(view.splits[from] ?? [])]
    delete view.selected[from]
    delete view.splits[from]
  }
}

/** The tabs a synced space holds, folders included. */
function syncedTabCount(map: SidebarMap, parent: ID): number {
  const children = alive(map, `children/${parent}`) ? (map[`children/${parent}`].value as ID[]) : []
  return children.reduce((count, id) => {
    const node = alive(map, `node/${id}`) ? (map[`node/${id}`].value as { kind: string; parent: ID }) : undefined
    if (!node || node.parent !== parent) return count
    return count + (node.kind === 'tab' ? 1 : syncedTabCount(map, id))
  }, 0)
}

