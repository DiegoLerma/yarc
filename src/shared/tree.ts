import type { ID, PersistedState, PinnedCanvas, PinnedFolder, PinnedNode, Space, TabItem } from './types'
import { withoutSignIn } from './url.ts'

export type ItemLocation =
  | { kind: 'favorite'; profileId: ID; list: TabItem[]; index: number }
  | { kind: 'pinned'; spaceId: ID; list: PinnedNode[]; index: number; folder?: PinnedFolder }
  | { kind: 'today'; spaceId: ID; list: TabItem[]; index: number }

export interface FoundItem {
  item: TabItem
  loc: ItemLocation
}

export function findInPinned(
  nodes: PinnedNode[],
  id: ID,
  folder?: PinnedFolder
): { list: PinnedNode[]; index: number; folder?: PinnedFolder } | undefined {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]
    if (n.id === id) return { list: nodes, index: i, folder }
    if (n.kind === 'folder') {
      const hit = findInPinned(n.children, id, n)
      if (hit) return hit
    }
  }
  return undefined
}

export function findItem(state: PersistedState, id: ID): FoundItem | undefined {
  for (const p of state.profiles) {
    const index = p.favorites.findIndex((f) => f.id === id)
    if (index >= 0) return { item: p.favorites[index], loc: { kind: 'favorite', profileId: p.id, list: p.favorites, index } }
  }
  for (const s of state.spaces) {
    const today = s.today.findIndex((t) => t.id === id)
    if (today >= 0) return { item: s.today[today], loc: { kind: 'today', spaceId: s.id, list: s.today, index: today } }
    const hit = findInPinned(s.pinned, id)
    if (hit && hit.list[hit.index].kind === 'tab') {
      return { item: hit.list[hit.index] as TabItem, loc: { kind: 'pinned', spaceId: s.id, ...hit } }
    }
  }
  return undefined
}

export function findCanvas(state: PersistedState, id: ID): { canvas: PinnedCanvas; space: Space; list: PinnedNode[]; index: number } | undefined {
  for (const space of state.spaces) {
    const hit = findInPinned(space.pinned, id)
    const node = hit?.list[hit.index]
    if (hit && node?.kind === 'canvas') return { canvas: node, space, list: hit.list, index: hit.index }
  }
  return undefined
}

export function spaceCanvases(space: Space): PinnedCanvas[] {
  const out: PinnedCanvas[] = []
  for (const n of walkPinned(space.pinned)) if (n.kind === 'canvas') out.push(n)
  return out
}

export function findFolder(space: Space, id: ID): PinnedFolder | undefined {
  const hit = findInPinned(space.pinned, id)
  const node = hit?.list[hit.index]
  return node?.kind === 'folder' ? node : undefined
}

export const foldersTakingTabs = (space: Space, except?: PinnedFolder): PinnedFolder[] =>
  [...walkPinned(space.pinned)].filter((node): node is PinnedFolder => node.kind === 'folder' && !node.live && node !== except)

export function* walkPinned(nodes: PinnedNode[]): Generator<PinnedNode> {
  for (const n of nodes) {
    yield n
    if (n.kind === 'folder') yield* walkPinned(n.children)
  }
}

export function* itemsWithFavicon(state: PersistedState): Generator<{ favicon?: string }> {
  for (const profile of state.profiles) yield* profile.favorites
  for (const space of state.spaces) {
    for (const node of walkPinned(space.pinned)) if (node.kind === 'tab') yield node
    yield* space.today
  }
  yield* state.archive
}

/** In sidebar order: favorites, pinned (depth-first), today. */
export function spaceItems(state: PersistedState, space: Space): TabItem[] {
  const profile = state.profiles.find((p) => p.id === space.profileId)
  const out: TabItem[] = [...(profile?.favorites ?? [])]
  for (const n of walkPinned(space.pinned)) if (n.kind === 'tab') out.push(n)
  out.push(...space.today)
  return out
}

export function profileOfItem(state: PersistedState, id: ID): ID | undefined {
  const found = findItem(state, id)
  if (!found) return undefined
  if (found.loc.kind === 'favorite') return found.loc.profileId
  const spaceId = found.loc.spaceId
  return state.spaces.find((s) => s.id === spaceId)?.profileId
}

export function containsNode(node: PinnedNode, id: ID): boolean {
  if (node.id === id) return true
  return node.kind === 'folder' && node.children.some((c) => containsNode(c, id))
}

export function isAwayFromSaved(item: TabItem, currentUrl?: string): boolean {
  if (!item.savedUrl) return false
  const url = currentUrl ?? item.url
  return stripHash(withoutSignIn(url)) !== stripHash(withoutSignIn(item.savedUrl))
}

function stripHash(url: string): string {
  const i = url.indexOf('#')
  return (i >= 0 ? url.slice(0, i) : url).replace(/\/$/, '')
}

export function stripKind(item: TabItem): TabItem {
  const { kind: _kind, ...rest } = item as TabItem & { kind?: string }
  return rest
}

export function tabTitle(item: TabItem, pageTitle?: string): string {
  return item.savedTitle || pageTitle || item.title
}

export const savedUrl = (item: TabItem | PinnedNode): string => ('savedUrl' in item && item.savedUrl) || ('url' in item ? item.url : '')

export function sameName(name: string, other: string): boolean {
  return name.trim().localeCompare(other.trim(), undefined, { sensitivity: 'accent' }) === 0
}

/** Adds `from` to `into`, leaving out the tabs it already has (same address) and merging folders of the same name. Returns the ids left out. */
export function mergePinned(into: PinnedNode[], from: PinnedNode[]): ID[] {
  const urls = new Set(into.flatMap((node) => (node.kind === 'tab' ? [savedUrl(node)] : [])))
  const dropped: ID[] = []
  for (const node of from) {
    if (node.kind === 'tab') {
      if (urls.has(savedUrl(node))) dropped.push(node.id)
      else {
        urls.add(savedUrl(node))
        into.push(node)
      }
      continue
    }
    const twin = node.kind === 'folder' && !node.live ? into.find((other) => other.kind === 'folder' && !other.live && sameName(other.name, node.name)) : undefined
    if (twin?.kind === 'folder' && node.kind === 'folder') dropped.push(...mergePinned(twin.children, node.children))
    else into.push(node)
  }
  return dropped
}
