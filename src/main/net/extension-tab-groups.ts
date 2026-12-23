export const TAB_GROUP_ID_NONE = -1

export const TAB_GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'] as const
export type TabGroupColor = (typeof TAB_GROUP_COLORS)[number]

const COLOR_SET = new Set<string>(TAB_GROUP_COLORS)
const MAX_TITLE_LENGTH = 512

export interface TabGroup {
  id: number
  windowId: number
  title: string
  color: TabGroupColor
  collapsed: boolean
  shared: boolean
}

export interface TabGroupQuery {
  collapsed?: boolean
  color?: string
  shared?: boolean
  title?: string
  windowId?: number
}

export interface TabGroupUpdate {
  collapsed?: boolean
  color?: string
  title?: string
}

export interface TabGroupChange {
  created?: TabGroup
  updated?: TabGroup
  removed: TabGroup[]
}

function matchesTitlePattern(pattern: string, value: string): boolean {
  if (pattern.length > MAX_TITLE_LENGTH) return false
  let patternIndex = 0
  let valueIndex = 0
  let starIndex = -1
  let matchIndex = 0
  while (valueIndex < value.length) {
    if (patternIndex < pattern.length && (pattern[patternIndex] === '?' || pattern[patternIndex] === value[valueIndex])) {
      patternIndex++
      valueIndex++
    } else if (patternIndex < pattern.length && pattern[patternIndex] === '*') {
      starIndex = patternIndex++
      matchIndex = valueIndex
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

function cloneGroup(group: TabGroup): TabGroup {
  return { ...group }
}

export class TabGroups {
  private nextId = 1
  private groups = new Map<number, TabGroup>()
  private members = new Map<number, Set<number>>()
  private tabToGroup = new Map<number, number>()

  windowIdOf(tabId: number): number | undefined {
    return this.groups.get(this.groupIdOf(tabId))?.windowId
  }

  groupIdOf(tabId: number): number {
    return this.tabToGroup.get(tabId) ?? TAB_GROUP_ID_NONE
  }

  get(groupId: number): TabGroup {
    const group = this.groups.get(groupId)
    if (!group) throw new Error(`No group with id: ${groupId}.`)
    return cloneGroup(group)
  }

  query(filter: TabGroupQuery, currentWindowId?: number): TabGroup[] {
    if (filter.title !== undefined && typeof filter.title !== 'string') throw new Error('Tab group title must be a string.')
    const wantedWindowId = filter.windowId === -2 ? currentWindowId : filter.windowId
    const matches: TabGroup[] = []
    for (const group of this.groups.values()) {
      if (filter.collapsed !== undefined && group.collapsed !== filter.collapsed) continue
      if (filter.color !== undefined && group.color !== filter.color) continue
      if (filter.shared !== undefined && group.shared !== filter.shared) continue
      if (wantedWindowId !== undefined && group.windowId !== wantedWindowId) continue
      if (filter.title !== undefined && !matchesTitlePattern(filter.title, group.title)) continue
      matches.push(cloneGroup(group))
    }
    return matches
  }

  update(groupId: number, properties: TabGroupUpdate): { group: TabGroup; change: TabGroupChange } {
    const group = this.groups.get(groupId)
    if (!group) throw new Error(`No group with id: ${groupId}.`)
    if (properties.title !== undefined && typeof properties.title !== 'string') throw new Error('Tab group title must be a string.')
    if (properties.collapsed !== undefined && typeof properties.collapsed !== 'boolean') throw new Error('Tab group collapsed must be a boolean.')
    let changed = false
    if (properties.color !== undefined) {
      if (typeof properties.color !== 'string' || !COLOR_SET.has(properties.color)) {
        throw new Error(`Invalid tab group color: ${String(properties.color)}.`)
      }
      if (group.color !== properties.color) {
        group.color = properties.color as TabGroupColor
        changed = true
      }
    }
    if (properties.collapsed !== undefined) {
      if (group.collapsed !== properties.collapsed) {
        group.collapsed = properties.collapsed
        changed = true
      }
    }
    if (properties.title !== undefined) {
      const nextTitle = properties.title.slice(0, MAX_TITLE_LENGTH)
      if (group.title !== nextTitle) {
        group.title = nextTitle
        changed = true
      }
    }
    const snapshot = cloneGroup(group)
    return { group: snapshot, change: { updated: changed ? snapshot : undefined, removed: [] } }
  }

  group(tabIds: number[], options: { groupId?: number; windowId: number }): { groupId: number; changedTabIds: number[]; change: TabGroupChange } {
    const uniqueTabIds = [...new Set(tabIds)]
    if (uniqueTabIds.length === 0) throw new Error('Cannot group an empty list of tabs.')
    let target: TabGroup | undefined
    let created: TabGroup | undefined
    if (options.groupId !== undefined) {
      target = this.groups.get(options.groupId)
      if (!target) throw new Error(`No group with id: ${options.groupId}.`)
      if (target.windowId !== options.windowId) {
        throw new Error('Tabs can only be grouped within the same window.')
      }
    } else {
      const id = this.nextId++
      target = { id, windowId: options.windowId, title: '', color: 'grey', collapsed: false, shared: false }
      this.groups.set(id, target)
      this.members.set(id, new Set())
      created = cloneGroup(target)
    }
    const targetMembers = this.members.get(target.id)!
    const removed: TabGroup[] = []
    const changedTabIds: number[] = []
    for (const tabId of uniqueTabIds) {
      const previousId = this.tabToGroup.get(tabId)
      if (previousId === target.id) continue
      if (previousId !== undefined) this.detachFromGroup(tabId, previousId, removed)
      this.tabToGroup.set(tabId, target.id)
      targetMembers.add(tabId)
      changedTabIds.push(tabId)
    }
    const updated = !created && changedTabIds.length > 0 ? cloneGroup(target) : undefined
    return { groupId: target.id, changedTabIds, change: { created, updated, removed } }
  }

  ungroup(tabIds: number[]): { changedTabIds: number[]; change: TabGroupChange } {
    const removed: TabGroup[] = []
    const changedTabIds: number[] = []
    for (const tabId of new Set(tabIds)) {
      const previousId = this.tabToGroup.get(tabId)
      if (previousId === undefined) continue
      this.detachFromGroup(tabId, previousId, removed)
      changedTabIds.push(tabId)
    }
    return { changedTabIds, change: { removed } }
  }

  removeTab(tabId: number): TabGroupChange {
    return this.ungroup([tabId]).change
  }

  private detachFromGroup(tabId: number, groupId: number, removed: TabGroup[]): void {
    this.tabToGroup.delete(tabId)
    const groupMembers = this.members.get(groupId)
    groupMembers?.delete(tabId)
    if (groupMembers && groupMembers.size === 0) {
      const dead = this.groups.get(groupId)
      this.members.delete(groupId)
      this.groups.delete(groupId)
      if (dead) removed.push(cloneGroup(dead))
    }
  }
}
