import { findItem, walkPinned } from './tree.ts'
import type { ID, PersistedState, Space, TabGroup, TabItem } from './types'

export const TAB_GROUP_ID_NONE = -1

export const TAB_GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'] as const
export type TabGroupColor = (typeof TAB_GROUP_COLORS)[number]

export const MAX_TAB_GROUP_TITLE = 512

const COLOR_SET = new Set<string>(TAB_GROUP_COLORS)
const MAX_GROUP_INT = 0x7fffffff

export function isTabGroupColor(value: unknown): value is TabGroupColor {
  return typeof value === 'string' && COLOR_SET.has(value)
}

/** Deterministic positive 31-bit integer derived from YARC's stored group UUID, stable across restarts. */
export function groupIntId(groupUuid: ID): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < groupUuid.length; index++) {
    hash ^= groupUuid.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash & MAX_GROUP_INT) || 1
}

export function matchesGroupTitle(pattern: string, title: string): boolean {
  if (pattern.length > MAX_TAB_GROUP_TITLE) return false
  let patternIndex = 0
  let valueIndex = 0
  let starIndex = -1
  let matchIndex = 0
  while (valueIndex < title.length) {
    if (patternIndex < pattern.length && pattern[patternIndex] === '*') {
      starIndex = patternIndex++
      matchIndex = valueIndex
    } else if (patternIndex < pattern.length && (pattern[patternIndex] === '?' || pattern[patternIndex] === title[valueIndex])) {
      patternIndex++
      valueIndex++
    } else if (starIndex !== -1) {
      patternIndex = starIndex + 1
      valueIndex = ++matchIndex
    } else {
      return false
    }
  }
  while (patternIndex < pattern.length && pattern[patternIndex] === '*') patternIndex++
  return patternIndex === pattern.length
}

export function tabGroupRange(today: readonly TabItem[], groupId: ID): { start: number; end: number } | undefined {
  let start = -1
  let end = -1
  for (let index = 0; index < today.length; index++) {
    if (today[index].groupId !== groupId) continue
    if (start < 0) start = index
    end = index
  }
  return start >= 0 ? { start, end } : undefined
}

/**
 * Resolves dropping Today tabs into `space.today` according to the v1 group rules:
 * - Reordering inside the dragged tab's own group keeps its groupId.
 * - Dropping a grouped tab outside its group's rows leaves the group (no snap-back).
 * - Dropping another tab inside/between a group's rows lands just below that group and stays ungrouped.
 */
export function resolveTodayGroupDrop(
  today: readonly TabItem[],
  movingIds: readonly ID[],
  toIndex: number,
  targetGroupId?: ID
): { index: number; groupId: ID | undefined } {
  const movingSet = new Set(movingIds)
  const firstMoving = today.find((item) => movingSet.has(item.id))
  const ownGroupId = firstMoving?.groupId && today.filter((item) => movingSet.has(item.id)).every((item) => item.groupId === firstMoving.groupId) ? firstMoving.groupId : undefined

  if (targetGroupId !== undefined) {
    const range = tabGroupRange(today, targetGroupId)
    if (range) {
      if (ownGroupId === targetGroupId) {
        return { index: Math.max(range.start, Math.min(toIndex, range.end + 1)), groupId: targetGroupId }
      }
      return { index: range.end + 1, groupId: undefined }
    }
  }

  for (let index = 0; index < today.length; index++) {
    const candidateGroupId = today[index].groupId
    if (!candidateGroupId) continue
    const range = tabGroupRange(today, candidateGroupId)
    if (!range) continue
    if (toIndex > range.start && toIndex <= range.end) {
      if (ownGroupId === candidateGroupId) return { index: toIndex, groupId: candidateGroupId }
      return { index: range.end + 1, groupId: undefined }
    }
    index = range.end
  }

  return { index: toIndex, groupId: undefined }
}

/** Group inherited by a Today tab opened from `openerId` in the same space. */
export function inheritedTabGroupId(state: PersistedState, space: Space, openerId?: ID): ID | undefined {
  if (!openerId) return undefined
  const opener = findItem(state, openerId)
  if (!opener || opener.loc.kind !== 'today' || opener.loc.spaceId !== space.id) return undefined
  return opener.item.groupId
}

/** Copies local group metadata from `source` into `target` without overwriting existing entries. */
export function mergeSpaceGroups(target: Space, source: Space): void {
  if (!Array.isArray(source.groups) || source.groups.length === 0) return
  const existing = new Set((target.groups ?? []).map((group) => group.id))
  target.groups = [...source.groups.filter((group) => !existing.has(group.id)), ...(target.groups ?? [])]
}

/** Normalizes a space's Today groups in a single pass: clears stray groupIds outside Today, drops empty/dangling groups, and keeps each group's Today tabs contiguous. */
export function normalizeSpaceGroups(space: Space): void {
  for (const node of walkPinned(space.pinned)) {
    if (node.kind === 'tab' && node.groupId !== undefined) delete node.groupId
  }
  const rawGroups = Array.isArray(space.groups) ? space.groups : []
  const seen = new Set<ID>()
  const validGroups: TabGroup[] = []
  for (const raw of rawGroups) {
    if (!raw || typeof raw.id !== 'string' || !raw.id || seen.has(raw.id)) continue
    seen.add(raw.id)
    validGroups.push({
      id: raw.id,
      title: typeof raw.title === 'string' ? raw.title.slice(0, MAX_TAB_GROUP_TITLE) : '',
      color: isTabGroupColor(raw.color) ? raw.color : 'grey',
      collapsed: Boolean(raw.collapsed)
    })
  }
  const validIds = new Set(validGroups.map((group) => group.id))
  const buckets = new Map<ID, TabItem[]>()
  for (const item of space.today) {
    if (item.groupId === undefined) continue
    if (!validIds.has(item.groupId)) {
      delete item.groupId
      continue
    }
    const bucket = buckets.get(item.groupId)
    if (bucket) bucket.push(item)
    else buckets.set(item.groupId, [item])
  }
  const surviving = validGroups.filter((group) => buckets.has(group.id))
  if (surviving.length === 0) {
    delete space.groups
    return
  }
  space.groups = surviving
  const ordered: TabItem[] = []
  const emitted = new Set<ID>()
  for (const item of space.today) {
    const groupId = item.groupId
    if (!groupId) {
      ordered.push(item)
    } else if (!emitted.has(groupId)) {
      emitted.add(groupId)
      ordered.push(...buckets.get(groupId)!)
    }
  }
  space.today = ordered
}

export function normalizeStateGroups(state: PersistedState): void {
  for (const profile of state.profiles) {
    for (const favorite of profile.favorites) {
      if (favorite.groupId !== undefined) delete favorite.groupId
    }
  }
  for (const space of state.spaces) normalizeSpaceGroups(space)
}
