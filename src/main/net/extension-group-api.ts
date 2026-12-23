import type { WebContents } from 'electron'
import type { ExtensionApis } from './extension-apis'
import type { ExtensionLibraryStore } from './extension-rehome'
import { TabGroups, type TabGroupChange, type TabGroupQuery, type TabGroupUpdate } from './extension-tab-groups'

const WINDOW_ID_CURRENT = -2

function checkedId(raw: unknown, kind: 'tab' | 'group'): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) throw new Error(`Invalid ${kind} id.`)
  return raw
}

interface GroupOptions {
  tabIds?: unknown
  groupId?: unknown
  createProperties?: { windowId?: unknown }
}

/** Groups belong to one profile's live tabs. A window transfer or a destroyed WebContents ends membership. */
export class ExtensionTabGroups {
  private readonly groups = new TabGroups()

  constructor(private readonly apis: ExtensionApis) {}

  register(store: ExtensionLibraryStore | undefined, currentWindowId: () => number): void {
    const register = (method: string, handler: (args: unknown[]) => unknown) => {
      this.apis.register(method, (extension, args) => {
        this.apis.requirePermission(extension, 'tabGroups')
        return handler(args)
      })
    }

    const targets = (raw: unknown) => {
      const ids = new Set((Array.isArray(raw) ? raw : [raw]).map((item) => checkedId(item, 'tab')))
      if (!ids.size) throw new Error('At least one tab id is required.')
      const tabs = new Map<number, WebContents>()
      for (const tab of store?.tabs ?? []) {
        if (!tab.isDestroyed() && ids.has(tab.id)) tabs.set(tab.id, tab)
      }
      for (const id of ids) {
        if (!tabs.has(id)) throw new Error(`No tab with id: ${id}.`)
      }
      return tabs
    }

    register('tabGroups.get', ([id]) => this.groups.get(checkedId(id, 'group')))
    register('tabGroups.query', ([raw]) => {
      const filter = (raw ?? {}) as TabGroupQuery
      return this.groups.query(filter, filter.windowId === WINDOW_ID_CURRENT ? currentWindowId() : undefined)
    })
    register('tabGroups.update', ([id, raw]) => {
      const { group, change } = this.groups.update(checkedId(id, 'group'), (raw ?? {}) as TabGroupUpdate)
      this.broadcast(change)
      return group
    })
    register('tabs.group', ([raw]) => {
      const { tabIds, groupId, createProperties } = (raw ?? {}) as GroupOptions
      if (groupId !== undefined && createProperties !== undefined) throw new Error('Cannot specify both groupId and createProperties.')
      const tabs = targets(tabIds)
      const requested = createProperties?.windowId
      let windowId = requested === WINDOW_ID_CURRENT ? currentWindowId() : requested
      for (const tab of tabs.values()) {
        const owner = store?.tabToWindow?.get(tab)
        if (!owner || owner.isDestroyed()) throw new Error('Tab has no live window.')
        if (windowId === undefined) windowId = owner.id
        if (owner.id !== windowId) throw new Error('Tabs can only be grouped within the same window.')
      }
      if (typeof windowId !== 'number') throw new Error('Invalid window id.')
      const result = this.groups.group([...tabs.keys()], { groupId: groupId === undefined ? undefined : checkedId(groupId, 'group'), windowId })
      this.notify(tabs, result)
      return result.groupId
    })
    register('tabs.ungroup', ([raw]) => {
      const tabs = targets(raw)
      this.notify(tabs, this.groups.ungroup([...tabs.keys()]))
    })
  }

  groupIdOf(tabId: number): number {
    return this.groups.groupIdOf(tabId)
  }

  tabRemoved(tabId: number): void {
    this.broadcast(this.groups.removeTab(tabId))
  }

  tabRehomed(tab: WebContents, windowId: number): void {
    const previous = this.groups.windowIdOf(tab.id)
    if (previous === undefined || previous === windowId) return
    this.tabRemoved(tab.id)
    this.refresh(tab)
  }

  private notify(tabs: Map<number, WebContents>, result: { changedTabIds: number[]; change: TabGroupChange }): void {
    for (const tabId of result.changedTabIds) this.refresh(tabs.get(tabId)!)
    this.broadcast(result.change)
  }

  private refresh(tab: WebContents): void {
    // electron-chrome-extensions refreshes its cached groupId and emits tabs.onUpdated on this event.
    const events: NodeJS.EventEmitter = tab
    events.emit('tab-updated')
  }

  private broadcast(change: TabGroupChange): void {
    if (!change.created && !change.updated && !change.removed.length) return
    for (const extension of this.apis.session.extensions.getAllExtensions()) {
      if (!this.apis.hasPermission(extension, 'tabGroups')) continue
      if (change.created) this.apis.sendEvent(extension.id, 'tabGroups.onCreated', [change.created])
      if (change.updated) this.apis.sendEvent(extension.id, 'tabGroups.onUpdated', [change.updated])
      for (const removed of change.removed) this.apis.sendEvent(extension.id, 'tabGroups.onRemoved', [removed])
    }
  }
}
