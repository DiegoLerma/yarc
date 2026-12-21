import { findItem, spaceItems, walkPinned } from './tree.ts'
import type { ArchivedTab, ID, PersistedState, Space, TabItem } from './types.ts'

export const agentSpaces = (state: PersistedState, spaceId?: ID): Space[] =>
  state.spaces.filter((space) => !!space.agentAccess && (!spaceId || space.id === spaceId))

/** Favorites are never reachable: they show in every space of a profile, so no one space's level speaks for them. */
export function readableItem(state: PersistedState, id: ID, spaceId?: ID): { item: TabItem; space: Space } | undefined {
  const found = findItem(state, id)
  if (!found || found.loc.kind === 'favorite') return undefined
  const ownerSpaceId = found.loc.spaceId
  const space = agentSpaces(state, spaceId).find((candidate) => candidate.id === ownerSpaceId)
  return space && { item: found.item, space }
}

export const actableItem = (state: PersistedState, id: ID, spaceId?: ID): { item: TabItem; space: Space } | undefined => {
  const readable = readableItem(state, id, spaceId)
  return readable?.space.agentAccess === 'act' ? readable : undefined
}

/** Unlike history, the archive knows each tab's space. */
export const readableArchive = (state: PersistedState, spaceId?: ID): ArchivedTab[] => {
  const readable = new Set(agentSpaces(state, spaceId).map((space) => space.id))
  return state.archive.filter((entry) => readable.has(entry.spaceId))
}

/** History doesn't record which space a visit came from, so every space of the profile must be reachable by this session. */
export const historyReadable = (state: PersistedState, profileId: ID, spaceId?: ID): boolean => {
  const spaces = state.spaces.filter((space) => space.profileId === profileId)
  return spaces.length > 0 && spaces.every((space) => !!space.agentAccess && (!spaceId || space.id === spaceId))
}

export interface AgentTabRow {
  id: ID
  url: string
  title: string
  section: 'pinned' | 'today'
  folder?: string
}

export function agentTabs(state: PersistedState, space: Space): AgentTabRow[] {
  const favorites = new Set(state.profiles.find((profile) => profile.id === space.profileId)?.favorites.map((favorite) => favorite.id))
  const folders = new Map<ID, string>()
  for (const node of walkPinned(space.pinned)) if (node.kind === 'folder') for (const child of node.children) folders.set(child.id, node.name)
  const today = new Set(space.today.map((tab) => tab.id))
  return spaceItems(state, space)
    .filter((item) => !favorites.has(item.id))
    .map((item) => ({ id: item.id, url: item.url, title: item.title, section: today.has(item.id) ? 'today' : 'pinned', folder: folders.get(item.id) }))
}
