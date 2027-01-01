import { walkPinned } from './tree.ts'
import type { ID, PersistedState, PinnedNode, TabGroup, TabItem } from './types'

/** Where every tab, folder and canvas sat at one moment, with a copy of each in case it is gone when this is put back. */
export interface SidebarArrangement {
  spaces: { id: ID; pinned: PinnedNode[]; today: TabItem[]; groups?: TabGroup[] }[]
  favorites: { profileId: ID; items: TabItem[] }[]
}

/** One change to the sidebar that can be taken back. */
export interface SidebarStep {
  before: SidebarArrangement
  after: SidebarArrangement
}

export function arrangementOf(state: PersistedState): SidebarArrangement {
  return structuredClone({
    spaces: state.spaces.map(({ id, pinned, today, groups }) => ({ id, pinned, today, ...(groups?.length ? { groups } : {}) })),
    favorites: state.profiles.map((profile) => ({ profileId: profile.id, items: profile.favorites }))
  })
}

const outline = (nodes: (PinnedNode | TabItem)[]): string =>
  nodes
    .map((node) => ('kind' in node && node.kind === 'folder' ? `${node.id}=${node.name}[${outline(node.children)}]` : 'groupId' in node && node.groupId ? `${node.id}@${node.groupId}` : node.id))
    .join(',')
const groupOutline = (groups?: TabGroup[]): string => (groups ?? []).map((group) => `${group.id}:${group.title}:${group.color}`).join(',')
const outlineOf = (arrangement: SidebarArrangement): string =>
  [
    ...arrangement.spaces.map((space) => `${space.id}:${outline(space.pinned)}|${outline(space.today)}|${groupOutline(space.groups)}`),
    ...arrangement.favorites.map((favorites) => `${favorites.profileId}:${outline(favorites.items)}`)
  ].join(';')

/** A page that loaded or a title that changed moved nothing. */
export const sameArrangement = (one: SidebarArrangement, other: SidebarArrangement): boolean => outlineOf(one) === outlineOf(other)

const spaceOrder = (arrangement: SidebarArrangement): ID[] => arrangement.spaces.map((space) => space.id)

function* nodesIn(arrangement: SidebarArrangement): Generator<PinnedNode | TabItem> {
  for (const space of arrangement.spaces) {
    yield* walkPinned(space.pinned)
    yield* space.today
  }
  for (const favorites of arrangement.favorites) yield* favorites.items
}

const idsIn = (arrangement: SidebarArrangement): Set<ID> => new Set([...nodesIn(arrangement)].map((node) => node.id))

export function faviconsIn(arrangement: SidebarArrangement): string[] {
  const urls: string[] = []
  for (const node of nodesIn(arrangement)) if ('favicon' in node && node.favicon) urls.push(node.favicon)
  return urls
}

function arrangementNow(state: PersistedState): SidebarArrangement {
  return { spaces: state.spaces, favorites: state.profiles.map((profile) => ({ profileId: profile.id, items: profile.favorites })) }
}

/** In the sidebar as it is now: what the step removed returns, what it made goes, the rest sits where it sat before. Tabs keep the page they are on now; what came or went since, for another reason, stays that way. */
export function takeBack(state: PersistedState, step: SidebarStep): { cameBack: ID[]; left: ID[] } {
  const earlier: SidebarArrangement = {
    spaces: step.before.spaces.filter((space) => state.spaces.some((now) => now.id === space.id)),
    favorites: step.before.favorites.filter((favorites) => state.profiles.some((now) => now.id === favorites.profileId))
  }
  const placed = idsIn(earlier)
  const before = idsIn(step.before)
  const madeByStep = new Set([...idsIn(step.after)].filter((id) => !before.has(id)))
  const now = new Map([...nodesIn(arrangementNow(state))].map((node) => [node.id, node]))
  const after = idsIn(step.after)
  const stays = (node: PinnedNode | TabItem) => !placed.has(node.id) && !madeByStep.has(node.id)
  const wentAwaySince = (node: PinnedNode | TabItem) => !now.has(node.id) && after.has(node.id)

  const spaceNow = new Map<ID, ID>()
  for (const space of state.spaces) {
    for (const tab of space.today) spaceNow.set(tab.id, space.id)
  }
  const groupByTab = (arrangement: SidebarArrangement): Map<ID, ID | undefined> => {
    const groups = new Map<ID, ID | undefined>()
    for (const space of arrangement.spaces) {
      for (const tab of space.today) groups.set(tab.id, tab.groupId)
    }
    return groups
  }
  const groupBefore = groupByTab(step.before)
  const groupAfter = groupByTab(step.after)

  const tabAsNow = <Tab extends TabItem>(tab: Tab, todaySpaceId?: ID): Tab => {
    const current = now.get(tab.id)
    const merged: Tab = current && 'url' in current ? { ...tab, url: current.url, title: current.title, favicon: current.favicon, lastActive: current.lastActive } : { ...tab }
    if (!todaySpaceId) {
      delete merged.groupId
      return merged
    }
    if (
      current &&
      'url' in current &&
      spaceNow.get(tab.id) === todaySpaceId &&
      before.has(tab.id) &&
      after.has(tab.id) &&
      groupBefore.get(tab.id) === groupAfter.get(tab.id)
    ) {
      if (current.groupId !== undefined) merged.groupId = current.groupId
      else delete merged.groupId
    }
    return merged
  }
  const pinnedAsNow = (nodes: PinnedNode[]): PinnedNode[] =>
    nodes.flatMap((node): PinnedNode[] => {
      if (node.kind === 'folder') {
        const children = pinnedAsNow(node.children)
        const current = now.get(node.id)
        const open = current && 'kind' in current && current.kind === 'folder' ? current.open : node.open
        return wentAwaySince(node) ? children : [{ ...node, open, children }]
      }
      if (wentAwaySince(node)) return []
      if (node.kind === 'tab') return [tabAsNow(node)]
      // A canvas's contents are files, deleted with it: only one that still exists can sit in its old place.
      const current = now.get(node.id)
      return current && 'kind' in current && current.kind === 'canvas' ? [current] : []
    })
  const staying = (nodes: PinnedNode[]): PinnedNode[] =>
    nodes.flatMap((node) => {
      if (node.kind !== 'folder') return stays(node) ? [node] : []
      const children = staying(node.children)
      return stays(node) ? [{ ...node, children }] : children
    })

  for (const space of state.spaces) {
    const was = earlier.spaces.find((candidate) => candidate.id === space.id)
    space.pinned = [...staying(space.pinned), ...pinnedAsNow(was?.pinned ?? [])]
    space.today = [...space.today.filter(stays), ...(was?.today ?? []).filter((tab) => !wentAwaySince(tab)).map((tab) => tabAsNow(tab, space.id))]
    const neededGroups = new Set(space.today.flatMap((tab) => (tab.groupId ? [tab.groupId] : [])))
    if (neededGroups.size) {
      const mergedGroups = new Map((space.groups ?? []).map((group) => [group.id, group]))
      for (const group of was?.groups ?? []) {
        if (neededGroups.has(group.id) && !mergedGroups.has(group.id)) mergedGroups.set(group.id, structuredClone(group))
      }
      space.groups = [...mergedGroups.values()].filter((group) => neededGroups.has(group.id))
    } else {
      delete space.groups
    }
  }
  for (const profile of state.profiles) {
    const was = earlier.favorites.find((candidate) => candidate.profileId === profile.id)
    profile.favorites = [...(was?.items ?? []).filter((tab) => !wentAwaySince(tab)).map((tab) => tabAsNow(tab)), ...profile.favorites.filter(stays)]
  }

  const orderBefore = spaceOrder(step.before)
  if (orderBefore.join() !== spaceOrder(step.after).join()) {
    const inOrderBefore = orderBefore.flatMap((id) => state.spaces.find((space) => space.id === id) ?? [])
    state.spaces = state.spaces.map((space) => (orderBefore.includes(space.id) ? inOrderBefore.shift()! : space))
  }

  const restored = idsIn(arrangementNow(state))
  return { cameBack: [...restored].filter((id) => !now.has(id)), left: [...now.keys()].filter((id) => !restored.has(id)) }
}
