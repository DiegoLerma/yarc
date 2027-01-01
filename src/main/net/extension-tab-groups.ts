import type { Extension, WebContents } from 'electron'
import { groupIntId, isTabGroupColor, matchesGroupTitle, MAX_TAB_GROUP_TITLE, TAB_GROUP_ID_NONE, type TabGroupColor } from '../../shared/tab-groups.ts'
import type { ID, TabGroup } from '../../shared/types'
import type { ExtensionAccess } from './extension-access'
import type { ExtensionApis } from './extension-apis'

const WINDOW_ID_NONE = -1
const WINDOW_ID_CURRENT = -2

export const GROUPING_UNSUPPORTED_ERROR = 'Grouping is not supported by tabs in this window.'

export interface ChromeTabGroup {
  id: number
  windowId: number
  title: string
  color: TabGroupColor
  collapsed: boolean
  shared: boolean
}

export interface HostedTabGroup {
  spaceId: ID
  group: TabGroup
  liveTabWindowIds: number[]
}

export type TabTargetCheck =
  | { kind: 'today'; spaceId: ID; itemId: ID }
  | { kind: 'unsupported' }
  | { kind: 'missing' }

export interface ExtensionTabGroupsHost {
  groups(): HostedTabGroup[]
  groupIdForTab(wcId: number): number
  groupIdsByWc(): Map<number, number>
  tabTarget(wcId: number): TabTargetCheck
  liveTabs(): WebContents[]
  windowForSpace(spaceId: ID): number
  spaceOfWindow(windowId: number): { spaceId: ID; profileId: ID } | undefined
  isMainWindowOpen(windowId: number): boolean
  isLittleWindow(windowId: number): boolean
  currentWindowId(): number
  groupTabs(options: { itemIds: ID[]; targetSpaceId: ID; existingGroupUuid?: ID; onCreated?: (groupUuid: ID) => void }): ID
  ungroupTabs(itemIds: ID[]): void
  updateGroup(groupUuid: ID, patch: { title?: string; color?: TabGroupColor; collapsed?: boolean }): boolean
}

function parseTabIds(raw: unknown): number[] {
  const list = Array.isArray(raw) ? raw : [raw]
  if (list.length === 0) throw new Error('tabIds must contain at least one tab id.')
  const unique: number[] = []
  const seen = new Set<number>()
  for (const entry of list) {
    if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < 0) {
      throw new Error(`Invalid tab id: ${String(entry)}.`)
    }
    if (!seen.has(entry)) {
      seen.add(entry)
      unique.push(entry)
    }
  }
  return unique
}

export class ExtensionTabGroups {
  private readonly profileId: ID
  private readonly apis: ExtensionApis
  private readonly access: ExtensionAccess
  private readonly host: ExtensionTabGroupsHost
  private readonly groupWindows = new Map<ID, number>()
  private readonly published = new Map<ID, ChromeTabGroup>()
  private readonly trackedWcs = new Map<number, WebContents>()
  private readonly lastTabGroupIds = new Map<number, number>()
  private hadGroups = false
  private seeded = false

  constructor(profileId: ID, apis: ExtensionApis, access: ExtensionAccess, host: ExtensionTabGroupsHost) {
    this.profileId = profileId
    this.apis = apis
    this.access = access
    this.host = host
    apis.register('tabGroups.get', (extension, args) => this.get(extension, args[0]))
    apis.register('tabGroups.query', (extension, args) => this.query(extension, args[0]))
    apis.register('tabGroups.update', (extension, args) => this.update(extension, args[0], args[1]))
    apis.register('tabGroups.move', (extension) => this.move(extension))
    apis.register('tabs.group', (extension, args) => this.group(extension, args[0]))
    apis.register('tabs.ungroup', (extension, args) => this.ungroup(extension, args[0]))
  }

  seed(): void {
    this.seeded = true
    this.reconcile(false)
  }

  groupIdForTab(wcId: number): number {
    return this.host.groupIdForTab(wcId)
  }

  tabAdded(wc: WebContents): void {
    if (wc.isDestroyed()) return
    this.trackedWcs.set(wc.id, wc)
    this.lastTabGroupIds.set(wc.id, this.host.groupIdForTab(wc.id))
  }

  tabRemoved(wcId: number): void {
    this.trackedWcs.delete(wcId)
    this.lastTabGroupIds.delete(wcId)
  }

  windowClosed(): void {
    this.reconcile(true)
  }

  reconcile(emitEvents = true): void {
    if (!this.seeded) return
    const entries = this.host.groups()
    const current = new Map<ID, ChromeTabGroup>()
    for (const entry of entries) {
      current.set(entry.group.id, this.toChromeGroup(entry))
    }

    if (emitEvents) {
      for (const [uuid, previous] of this.published) {
        if (!current.has(uuid)) {
          this.groupWindows.delete(uuid)
          this.broadcast('tabGroups.onRemoved', [previous])
        }
      }
      for (const [uuid, next] of current) {
        const previous = this.published.get(uuid)
        if (!previous) {
          this.broadcast('tabGroups.onCreated', [next])
        } else if (
          previous.title !== next.title ||
          previous.color !== next.color ||
          previous.collapsed !== next.collapsed ||
          previous.windowId !== next.windowId
        ) {
          this.broadcast('tabGroups.onUpdated', [next])
        }
      }
    }

    this.published.clear()
    for (const [uuid, group] of current) this.published.set(uuid, group)
    this.refreshTabCaches(emitEvents, current.size > 0)
  }

  private refreshTabCaches(emitEvents: boolean, hasGroups: boolean): void {
    if (!hasGroups && !this.hadGroups) return
    this.hadGroups = hasGroups
    const liveGroupIds = hasGroups ? this.host.groupIdsByWc() : undefined
    for (const wc of this.host.liveTabs()) {
      if (!wc.isDestroyed()) this.trackedWcs.set(wc.id, wc)
    }
    for (const [wcId, wc] of [...this.trackedWcs]) {
      if (wc.isDestroyed()) {
        this.trackedWcs.delete(wcId)
        this.lastTabGroupIds.delete(wcId)
        continue
      }
      const nextGroupId = liveGroupIds?.get(wcId) ?? TAB_GROUP_ID_NONE
      const previousGroupId = this.lastTabGroupIds.get(wcId)
      if (previousGroupId !== nextGroupId) {
        this.lastTabGroupIds.set(wcId, nextGroupId)
        if (emitEvents && previousGroupId !== undefined) {
          // electron-chrome-extensions rebuilds tabDetailsCache and diffs tabs.onUpdated on this event.
          ;(wc as unknown as NodeJS.EventEmitter).emit('tab-updated')
        }
      }
    }
  }

  private resolveWindowId(entry: HostedTabGroup): number {
    const existing = this.groupWindows.get(entry.group.id)
    if (existing !== undefined && this.host.isMainWindowOpen(existing)) return existing
    const spaceWindow = this.host.windowForSpace(entry.spaceId)
    const liveWindow = entry.liveTabWindowIds.find((windowId) => this.host.isMainWindowOpen(windowId))
    const resolved = spaceWindow !== WINDOW_ID_NONE ? spaceWindow : (liveWindow ?? WINDOW_ID_NONE)
    if (resolved !== WINDOW_ID_NONE) this.groupWindows.set(entry.group.id, resolved)
    else this.groupWindows.delete(entry.group.id)
    return resolved
  }

  private toChromeGroup(entry: HostedTabGroup): ChromeTabGroup {
    return {
      id: groupIntId(entry.group.id),
      windowId: this.resolveWindowId(entry),
      title: entry.group.title,
      color: entry.group.color,
      collapsed: entry.group.collapsed,
      shared: false
    }
  }

  private findByIntId(groupId: number): HostedTabGroup | undefined {
    return this.host.groups().find((entry) => groupIntId(entry.group.id) === groupId)
  }

  private get(extension: Extension, rawGroupId: unknown): ChromeTabGroup {
    this.apis.requirePermission(extension, 'tabGroups')
    if (typeof rawGroupId !== 'number' || !Number.isInteger(rawGroupId)) {
      throw new Error(`Invalid group id: ${String(rawGroupId)}.`)
    }
    const found = this.findByIntId(rawGroupId)
    if (!found) throw new Error(`No group with id: ${rawGroupId}.`)
    return this.toChromeGroup(found)
  }

  private query(extension: Extension, rawQuery: unknown): ChromeTabGroup[] {
    this.apis.requirePermission(extension, 'tabGroups')
    if (rawQuery !== undefined && (typeof rawQuery !== 'object' || rawQuery === null || Array.isArray(rawQuery))) {
      throw new Error('queryInfo must be an object.')
    }
    const filter = (rawQuery ?? {}) as { collapsed?: unknown; color?: unknown; shared?: unknown; title?: unknown; windowId?: unknown }
    if (filter.collapsed !== undefined && typeof filter.collapsed !== 'boolean') {
      throw new Error('Tab group collapsed filter must be a boolean.')
    }
    if (filter.shared !== undefined && typeof filter.shared !== 'boolean') {
      throw new Error('Tab group shared filter must be a boolean.')
    }
    if (filter.color !== undefined && !isTabGroupColor(filter.color)) return []
    if (filter.title !== undefined && typeof filter.title !== 'string') throw new Error('Tab group title filter must be a string.')
    let wantedWindowId: number | undefined
    if (filter.windowId !== undefined) {
      if (typeof filter.windowId !== 'number' || !Number.isInteger(filter.windowId)) {
        throw new Error(`Invalid window id: ${String(filter.windowId)}.`)
      }
      if (filter.windowId === WINDOW_ID_CURRENT) wantedWindowId = this.host.currentWindowId()
      else if (this.host.isLittleWindow(filter.windowId)) return []
      else wantedWindowId = filter.windowId
    }
    const matches: ChromeTabGroup[] = []
    for (const entry of this.host.groups()) {
      const group = this.toChromeGroup(entry)
      if (filter.collapsed !== undefined && group.collapsed !== filter.collapsed) continue
      if (filter.color !== undefined && group.color !== filter.color) continue
      if (filter.shared !== undefined && group.shared !== filter.shared) continue
      if (wantedWindowId !== undefined && group.windowId !== wantedWindowId) continue
      if (filter.title !== undefined && !matchesGroupTitle(filter.title, group.title)) continue
      matches.push(group)
    }
    return matches
  }

  private update(extension: Extension, rawGroupId: unknown, rawProperties: unknown): ChromeTabGroup {
    this.apis.requirePermission(extension, 'tabGroups')
    if (typeof rawGroupId !== 'number' || !Number.isInteger(rawGroupId)) {
      throw new Error(`Invalid group id: ${String(rawGroupId)}.`)
    }
    if (!rawProperties || typeof rawProperties !== 'object' || Array.isArray(rawProperties)) {
      throw new Error('updateProperties must be an object.')
    }
    const found = this.findByIntId(rawGroupId)
    if (!found) throw new Error(`No group with id: ${rawGroupId}.`)
    const properties = rawProperties as { collapsed?: unknown; color?: unknown; title?: unknown }
    const patch: { title?: string; color?: TabGroupColor; collapsed?: boolean } = {}
    if (properties.color !== undefined) {
      if (!isTabGroupColor(properties.color)) throw new Error(`Invalid tab group color: ${String(properties.color)}.`)
      patch.color = properties.color
    }
    if (properties.collapsed !== undefined) {
      if (typeof properties.collapsed !== 'boolean') throw new Error('Tab group collapsed value must be a boolean.')
      patch.collapsed = properties.collapsed
    }
    if (properties.title !== undefined) {
      if (typeof properties.title !== 'string') throw new Error('Tab group title must be a string.')
      patch.title = properties.title.slice(0, MAX_TAB_GROUP_TITLE)
    }
    this.host.updateGroup(found.group.id, patch)
    const updated = this.findByIntId(rawGroupId)
    if (!updated) throw new Error(`No group with id: ${rawGroupId}.`)
    return this.toChromeGroup(updated)
  }

  private move(extension: Extension): never {
    this.apis.requirePermission(extension, 'tabGroups')
    throw new Error('Moving tab groups is not supported yet.')
  }

  private group(extension: Extension, rawOptions: unknown): number {
    this.apis.requirePermission(extension, 'tabGroups')
    if (!rawOptions || typeof rawOptions !== 'object' || Array.isArray(rawOptions)) {
      throw new Error('options must be an object.')
    }
    const options = rawOptions as { tabIds?: unknown; groupId?: unknown; createProperties?: unknown }
    if (options.groupId !== undefined && options.createProperties !== undefined) {
      throw new Error('Cannot specify both groupId and createProperties.')
    }
    const tabIds = parseTabIds(options.tabIds)

    let existingGroup: HostedTabGroup | undefined
    if (options.groupId !== undefined) {
      if (typeof options.groupId !== 'number' || !Number.isInteger(options.groupId)) {
        throw new Error(`Invalid group id: ${String(options.groupId)}.`)
      }
      existingGroup = this.findByIntId(options.groupId)
      if (!existingGroup) throw new Error(`No group with id: ${options.groupId}.`)
    }

    let preferredWindowId: number | undefined
    let createWindowSpaceId: ID | undefined
    if (options.createProperties !== undefined) {
      if (!options.createProperties || typeof options.createProperties !== 'object' || Array.isArray(options.createProperties)) {
        throw new Error('createProperties must be an object.')
      }
      const rawWindowId = (options.createProperties as { windowId?: unknown }).windowId
      if (rawWindowId !== undefined) {
        if (typeof rawWindowId !== 'number' || !Number.isInteger(rawWindowId)) {
          throw new Error(`Invalid window id: ${String(rawWindowId)}.`)
        }
        const resolved = rawWindowId === WINDOW_ID_CURRENT ? this.host.currentWindowId() : rawWindowId
        if (this.host.isLittleWindow(resolved)) throw new Error(GROUPING_UNSUPPORTED_ERROR)
        if (!this.host.isMainWindowOpen(resolved)) throw new Error(`No window with id: ${rawWindowId}.`)
        const windowSpace = this.host.spaceOfWindow(resolved)
        if (!windowSpace || windowSpace.profileId !== this.profileId) throw new Error(GROUPING_UNSUPPORTED_ERROR)
        preferredWindowId = resolved
        createWindowSpaceId = windowSpace.spaceId
      }
    }

    const targets: Array<{ spaceId: ID; itemId: ID }> = []
    for (const tabId of tabIds) {
      const target = this.host.tabTarget(tabId)
      if (target.kind === 'unsupported') throw new Error(GROUPING_UNSUPPORTED_ERROR)
      if (target.kind === 'missing') throw new Error(`No tab with id: ${tabId}.`)
      targets.push({ spaceId: target.spaceId, itemId: target.itemId })
    }

    const targetSpaceId = existingGroup?.spaceId ?? createWindowSpaceId ?? targets[0].spaceId
    const groupUuid = this.host.groupTabs({
      itemIds: targets.map((target) => target.itemId),
      targetSpaceId,
      existingGroupUuid: existingGroup?.group.id,
      onCreated:
        preferredWindowId !== undefined && !existingGroup
          ? (createdUuid) => {
              this.groupWindows.set(createdUuid, preferredWindowId)
            }
          : undefined
    })
    return groupIntId(groupUuid)
  }

  private ungroup(extension: Extension, rawTabIds: unknown): void {
    this.apis.requirePermission(extension, 'tabGroups')
    const tabIds = parseTabIds(rawTabIds)
    const itemIds: ID[] = []
    for (const tabId of tabIds) {
      const target = this.host.tabTarget(tabId)
      if (target.kind === 'missing') throw new Error(`No tab with id: ${tabId}.`)
      if (target.kind === 'today') itemIds.push(target.itemId)
    }
    if (itemIds.length > 0) this.host.ungroupTabs(itemIds)
  }

  private broadcast(eventName: string, eventArgs: unknown[]): void {
    for (const extension of this.apis.session.extensions.getAllExtensions()) {
      if (this.access.has(extension.id, 'tabGroups')) {
        this.apis.sendEvent(extension.id, eventName, eventArgs)
      }
    }
  }
}
