import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import type { Extension, Session, WebContents } from 'electron'
import { ExtensionAccess, type Manifest } from '../../src/main/net/extension-access.ts'
import type { ExtensionApiHandler, ExtensionApis } from '../../src/main/net/extension-apis.ts'
import { ExtensionGrants } from '../../src/main/net/extension-grants.ts'
import {
  ExtensionTabGroups,
  GROUPING_UNSUPPORTED_ERROR,
  type ExtensionTabGroupsHost,
  type HostedTabGroup,
  type TabTargetCheck
} from '../../src/main/net/extension-tab-groups.ts'
import {
  groupIntId,
  matchesGroupTitle,
  MAX_TAB_GROUP_TITLE,
  normalizeSpaceGroups,
  normalizeStateGroups,
  resolveTodayGroupDrop,
  TAB_GROUP_COLORS,
  TAB_GROUP_ID_NONE,
  type TabGroupColor
} from '../../src/shared/tab-groups.ts'
import type { ID, PersistedState, Space, TabGroup, TabItem } from '../../src/shared/types.ts'

const EXT_WITH = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const EXT_WITHOUT = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

const tab = (id: ID, groupId?: ID): TabItem => ({
  id,
  url: `https://${id}.example`,
  title: id,
  lastActive: 0,
  ...(groupId ? { groupId } : {})
})

const makeSpace = (today: TabItem[], groups?: TabGroup[]): Space => ({
  id: 'space-1',
  name: 'Work',
  color: '#7c6cf2',
  profileId: 'profile-1',
  pinned: [],
  today,
  splits: [],
  ...(groups ? { groups } : {})
})

describe('shared tab group helpers', () => {
  test('groupIntId produces a deterministic positive 31-bit integer', () => {
    const first = groupIntId('9e3a81e0-1234-4abc-9def-000000000001')
    const again = groupIntId('9e3a81e0-1234-4abc-9def-000000000001')
    assert.equal(first, again)
    assert.ok(Number.isInteger(first) && first > 0 && first <= 0x7fffffff)
  })

  test('matchesGroupTitle supports Chrome wildcards and length cap', () => {
    assert.equal(matchesGroupTitle('Claude', 'Claude'), true)
    assert.equal(matchesGroupTitle('Clau*', 'Claude tasks'), true)
    assert.equal(matchesGroupTitle('Cl?ude', 'Claude'), true)
    assert.equal(matchesGroupTitle('Cl?ude', 'Cloude'), true)
    assert.equal(matchesGroupTitle('*', '*inbox'), true)
    assert.equal(matchesGroupTitle('*inbox', '*inbox'), true)
    assert.equal(matchesGroupTitle('Other*', 'Claude'), false)
    assert.equal(matchesGroupTitle('a'.repeat(MAX_TAB_GROUP_TITLE + 1), 'a'.repeat(MAX_TAB_GROUP_TITLE + 1)), false)
  })

  test('normalizeStateGroups clears groupIds outside Today, drops empty/dangling groups, clamps metadata, and keeps groups contiguous', () => {
    const state: PersistedState = {
      version: 1,
      profiles: [{ id: 'profile-1', name: 'Default', favorites: [tab('fav', 'g1')] }],
      spaces: [
        {
          id: 'space-1',
          name: 'Work',
          color: '#7c6cf2',
          profileId: 'profile-1',
          pinned: [{ ...tab('pin', 'g1'), kind: 'tab', savedUrl: 'https://pin.example' }],
          today: [tab('a', 'g1'), tab('u1'), tab('b', 'g1'), tab('c', 'dangling')],
          splits: [],
          groups: [
            { id: 'g1', title: 'x'.repeat(MAX_TAB_GROUP_TITLE + 20), color: 'not-a-color' as TabGroupColor, collapsed: false },
            { id: 'empty', title: 'Empty', color: 'blue', collapsed: true }
          ]
        }
      ],
      activeSpaceId: 'space-1',
      settings: {} as PersistedState['settings'],
      archive: [],
      littleArc: { profileByHost: {} },
      windows: []
    }

    normalizeStateGroups(state)

    assert.equal(state.profiles[0].favorites[0].groupId, undefined)
    assert.equal((state.spaces[0].pinned[0] as TabItem).groupId, undefined)
    assert.deepEqual(
      state.spaces[0].today.map((item) => [item.id, item.groupId]),
      [
        ['a', 'g1'],
        ['b', 'g1'],
        ['u1', undefined],
        ['c', undefined]
      ]
    )
    assert.deepEqual(state.spaces[0].groups, [
      { id: 'g1', title: 'x'.repeat(MAX_TAB_GROUP_TITLE), color: 'grey', collapsed: false }
    ])

    const emptySpace = makeSpace([tab('solo')], [{ id: 'g1', title: 'Gone', color: 'red', collapsed: false }])
    normalizeSpaceGroups(emptySpace)
    assert.equal(emptySpace.groups, undefined)

    const malformedSpace = makeSpace([tab('a', 'g1')])
    ;(malformedSpace as unknown as { groups: unknown }).groups = {}
    normalizeSpaceGroups(malformedSpace)
    assert.equal(malformedSpace.groups, undefined)
    assert.equal(malformedSpace.today[0].groupId, undefined)
  })

  test('resolveTodayGroupDrop follows all v1 drag rules', () => {
    const today = [tab('u0'), tab('g1', 'grpA'), tab('g2', 'grpA'), tab('g3', 'grpA'), tab('u4')]

    // Reordering inside own group keeps groupId.
    assert.deepEqual(resolveTodayGroupDrop(today, ['g1'], 3, 'grpA'), { index: 3, groupId: 'grpA' })
    assert.deepEqual(resolveTodayGroupDrop(today, ['g1'], 4, 'grpA'), { index: 4, groupId: 'grpA' })

    // Dropping a grouped tab outside its group leaves the group without snapping back.
    assert.deepEqual(resolveTodayGroupDrop(today, ['g2'], 0), { index: 0, groupId: undefined })
    assert.deepEqual(resolveTodayGroupDrop(today, ['g2'], 1), { index: 1, groupId: undefined })
    assert.deepEqual(resolveTodayGroupDrop(today, ['g1'], 4), { index: 4, groupId: undefined })
    assert.deepEqual(resolveTodayGroupDrop(today, ['g1'], 5), { index: 5, groupId: undefined })

    // Dropping another tab between a group's rows lands just below the group and stays ungrouped.
    assert.deepEqual(resolveTodayGroupDrop(today, ['u0'], 2, 'grpA'), { index: 4, groupId: undefined })
    assert.deepEqual(resolveTodayGroupDrop(today, ['u0'], 2), { index: 4, groupId: undefined })
    assert.deepEqual(resolveTodayGroupDrop(today, ['u4'], 1, 'grpA'), { index: 4, groupId: undefined })
    assert.deepEqual(resolveTodayGroupDrop(today, ['pinned-tab'], 2, 'grpA'), { index: 4, groupId: undefined })

    // Dropping another tab above a group header stays above the group, ungrouped.
    assert.deepEqual(resolveTodayGroupDrop(today, ['u4'], 1), { index: 1, groupId: undefined })
  })
})

function createMockWebContents(id: number): WebContents & { emittedUpdates: number } {
  const emitter = new EventEmitter() as EventEmitter & {
    id: number
    emittedUpdates: number
    isDestroyed(): boolean
  }
  emitter.id = id
  emitter.emittedUpdates = 0
  emitter.isDestroyed = () => false
  emitter.on('tab-updated', () => {
    emitter.emittedUpdates++
  })
  return emitter as unknown as WebContents & { emittedUpdates: number }
}

function createHarness(setupSpaces?: (spaces: Space[]) => void) {
  const file = join(mkdtempSync(join(tmpdir(), 'yarc-tab-groups-')), 'grants.json')
  const manifests = new Map<string, Manifest>([
    [EXT_WITH, { manifest_version: 3, permissions: ['tabGroups'] }],
    [EXT_WITHOUT, { manifest_version: 3, permissions: ['tabs'] }]
  ])
  const access = new ExtensionAccess(new ExtensionGrants(file), (extensionId) => manifests.get(extensionId))
  const handlers = new Map<string, ExtensionApiHandler>()
  const events: Array<{ extensionId: string; eventName: string; eventArgs: unknown[] }> = []
  const fakeExtensions = [
    { id: EXT_WITH, name: 'With' } as Extension,
    { id: EXT_WITHOUT, name: 'Without' } as Extension
  ]
  const apis = {
    session: { extensions: { getAllExtensions: () => fakeExtensions } } as unknown as Session,
    register: (method: string, handler: ExtensionApiHandler) => {
      handlers.set(method, handler)
    },
    requirePermission: (extension: Extension, permission: string) => {
      if (!access.has(extension.id, permission)) {
        throw new Error(`The extension needs the "${permission}" permission.`)
      }
    },
    sendEvent: (extensionId: string, eventName: string, eventArgs: unknown[]) => {
      events.push({ extensionId, eventName, eventArgs })
    }
  } as unknown as ExtensionApis

  const openWindows = new Map<number, { spaceId: ID; profileId: ID }>([
    [10, { spaceId: 'space-1', profileId: 'profile-1' }],
    [20, { spaceId: 'space-1', profileId: 'profile-1' }],
    [30, { spaceId: 'space-other-profile', profileId: 'profile-2' }]
  ])
  const littleWindows = new Set<number>([99])
  let focusedWindowId = 10
  let seq = 1

  const wc1 = createMockWebContents(101)
  const wc2 = createMockWebContents(102)
  const wcPinned = createMockWebContents(103)
  const wcLittle = createMockWebContents(104)

  const stateSpaces: Space[] = [
    makeSpace([tab('item-1'), tab('item-2')]),
    { id: 'space-2', name: 'Personal', color: '#3fa7d6', profileId: 'profile-1', pinned: [], today: [], splits: [] }
  ]
  setupSpaces?.(stateSpaces)
  const wcByItem = new Map<ID, WebContents & { emittedUpdates: number }>([
    ['item-1', wc1],
    ['item-2', wc2]
  ])

  let tabGroups!: ExtensionTabGroups

  const settle = () => {
    for (const space of stateSpaces) normalizeSpaceGroups(space)
    tabGroups.reconcile(true)
  }

  const host: ExtensionTabGroupsHost = {
    groups: (): HostedTabGroup[] => {
      const list: HostedTabGroup[] = []
      for (const space of stateSpaces) {
        for (const group of space.groups ?? []) {
          list.push({ spaceId: space.id, group })
        }
      }
      return list
    },
    groupIdForTab: (wcId: number) => {
      for (const space of stateSpaces) {
        for (const item of space.today) {
          if (wcByItem.get(item.id)?.id !== wcId) continue
          if (item.groupId && space.groups?.some((group) => group.id === item.groupId)) return groupIntId(item.groupId)
          return TAB_GROUP_ID_NONE
        }
      }
      return TAB_GROUP_ID_NONE
    },
    groupIdsByWc: () => {
      const byWc = new Map<number, number>()
      for (const space of stateSpaces) {
        if (!space.groups?.length) continue
        const validIds = new Set(space.groups.map((group) => group.id))
        for (const item of space.today) {
          if (!item.groupId || !validIds.has(item.groupId)) continue
          const wc = wcByItem.get(item.id)
          if (wc) byWc.set(wc.id, groupIntId(item.groupId))
        }
      }
      return byWc
    },
    tabTarget: (wcId: number): TabTargetCheck => {
      if (wcId === wcPinned.id || wcId === wcLittle.id) return { kind: 'unsupported' }
      for (const space of stateSpaces) {
        for (const item of space.today) {
          const wc = wcByItem.get(item.id)
          if (wc?.id === wcId) return { kind: 'today', spaceId: space.id, itemId: item.id }
        }
      }
      return { kind: 'missing' }
    },
    liveTabs: () => [...wcByItem.values()],
    windowForSpace: (spaceId: ID) => {
      for (const [windowId, info] of openWindows) {
        if (info.spaceId === spaceId) return windowId
      }
      return -1
    },
    spaceOfWindow: (windowId: number) => openWindows.get(windowId),
    isMainWindowOpen: (windowId: number) => openWindows.has(windowId),
    isLittleWindow: (windowId: number) => littleWindows.has(windowId),
    currentWindowId: () => focusedWindowId,
    groupTabs: ({ itemIds, targetSpaceId, existingGroupUuid, onCreated }) => {
      const target = stateSpaces.find((space) => space.id === targetSpaceId)!
      const groupUuid = existingGroupUuid ?? `group-uuid-${seq++}`
      if (!existingGroupUuid) {
        target.groups = [...(target.groups ?? []), { id: groupUuid, title: '', color: 'grey', collapsed: false }]
        onCreated?.(groupUuid)
      }
      for (const itemId of itemIds) {
        for (const space of stateSpaces) {
          const index = space.today.findIndex((item) => item.id === itemId)
          if (index < 0) continue
          const [item] = space.today.splice(index, 1)
          item.groupId = groupUuid
          target.today.push(item)
          break
        }
      }
      settle()
      return groupUuid
    },
    ungroupTabs: (itemIds) => {
      for (const space of stateSpaces) {
        for (const item of space.today) {
          if (itemIds.includes(item.id)) delete item.groupId
        }
      }
      settle()
    },
    updateGroup: (groupUuid, patch) => {
      for (const space of stateSpaces) {
        const group = space.groups?.find((entry) => entry.id === groupUuid)
        if (!group) continue
        Object.assign(group, patch)
        settle()
        return true
      }
      return false
    }
  }

  tabGroups = new ExtensionTabGroups('profile-1', apis, access, host)
  tabGroups.tabAdded(wc1)
  tabGroups.tabAdded(wc2)
  tabGroups.seed()

  const call = (extension: Extension, method: string, ...args: unknown[]) => handlers.get(method)!(extension, args)

  return {
    tabGroups,
    call,
    events,
    extWith: fakeExtensions[0],
    extWithout: fakeExtensions[1],
    wc1,
    wc2,
    wcPinned,
    wcLittle,
    openWindows,
    stateSpaces,
    setFocusedWindow: (windowId: number) => {
      focusedWindowId = windowId
    }
  }
}

describe('ExtensionTabGroups controller', () => {
  test('enforces tabGroups permission on tabGroups.* and tabs.group/ungroup and broadcasts only to permitted extensions', () => {
    const { call, events, extWith, extWithout, wc1 } = createHarness()

    assert.throws(() => call(extWithout, 'tabs.group', { tabIds: [wc1.id] }), /"tabGroups" permission/)
    assert.throws(() => call(extWithout, 'tabs.ungroup', [wc1.id]), /"tabGroups" permission/)
    assert.throws(() => call(extWithout, 'tabGroups.query', {}), /"tabGroups" permission/)
    assert.throws(() => call(extWith, 'tabGroups.move', 1, { index: 0 }), /not supported yet/)

    const groupId = call(extWith, 'tabs.group', { tabIds: [wc1.id] }) as number
    assert.ok(groupId > 0)
    assert.equal(wc1.emittedUpdates, 1)
    assert.deepEqual(
      events.map((event) => [event.extensionId, event.eventName]),
      [[EXT_WITH, 'tabGroups.onCreated']]
    )
  })

  test('honors createProperties.windowId in onCreated, keeps windowId stable across focus, and reassigns on window close', () => {
    const { call, events, extWith, wc1, openWindows, setFocusedWindow, tabGroups } = createHarness()

    const groupId = call(extWith, 'tabs.group', { tabIds: [wc1.id], createProperties: { windowId: 20 } }) as number
    const createdEvent = events.find((event) => event.eventName === 'tabGroups.onCreated')
    assert.equal((createdEvent?.eventArgs[0] as { windowId: number }).windowId, 20)

    // Changing focus does not flap the group's windowId.
    setFocusedWindow(10)
    assert.equal((call(extWith, 'tabGroups.get', groupId) as { windowId: number }).windowId, 20)
    assert.equal((call(extWith, 'tabGroups.query', { windowId: -2 }) as unknown[]).length, 0)
    assert.equal((call(extWith, 'tabGroups.query', { windowId: 20 }) as unknown[]).length, 1)

    // Closing window 20 reassigns to surviving open window 10 and emits onUpdated.
    openWindows.delete(20)
    tabGroups.windowClosed()
    assert.equal((call(extWith, 'tabGroups.get', groupId) as { windowId: number }).windowId, 10)
    const updatedEvent = events.find((event) => event.eventName === 'tabGroups.onUpdated')
    assert.equal((updatedEvent?.eventArgs[0] as { windowId: number }).windowId, 10)

    // Switching the last window away from the group's space returns -1; switching back restores the cached windowId.
    openWindows.set(10, { spaceId: 'space-2', profileId: 'profile-1' })
    tabGroups.reconcile(true)
    assert.equal((call(extWith, 'tabGroups.get', groupId) as { windowId: number }).windowId, -1)
    openWindows.set(10, { spaceId: 'space-1', profileId: 'profile-1' })
    tabGroups.reconcile(true)
    assert.equal((call(extWith, 'tabGroups.get', groupId) as { windowId: number }).windowId, 10)

    // Closing the last window leaves windowId at -1.
    openWindows.delete(10)
    tabGroups.windowClosed()
    assert.equal((call(extWith, 'tabGroups.get', groupId) as { windowId: number }).windowId, -1)
  })

  test('rejects pinned, Little Window, cross-profile window, and invalid options cleanly', () => {
    const { call, extWith, wc1, wcPinned, wcLittle } = createHarness()

    assert.throws(() => call(extWith, 'tabs.group', { tabIds: [wcPinned.id] }), new RegExp(GROUPING_UNSUPPORTED_ERROR.replace('.', '\\.')))
    assert.throws(() => call(extWith, 'tabs.group', { tabIds: [wcLittle.id] }), new RegExp(GROUPING_UNSUPPORTED_ERROR.replace('.', '\\.')))
    assert.throws(
      () => call(extWith, 'tabs.group', { tabIds: [wc1.id], createProperties: { windowId: 99 } }),
      new RegExp(GROUPING_UNSUPPORTED_ERROR.replace('.', '\\.'))
    )
    assert.throws(
      () => call(extWith, 'tabs.group', { tabIds: [wc1.id], createProperties: { windowId: 30 } }),
      new RegExp(GROUPING_UNSUPPORTED_ERROR.replace('.', '\\.'))
    )
    assert.throws(() => call(extWith, 'tabs.group', { tabIds: [9999] }), /No tab with id: 9999/)
    assert.throws(() => call(extWith, 'tabs.group', { tabIds: [wc1.id], groupId: 1, createProperties: {} }), /Cannot specify both/)

    const groupId = call(extWith, 'tabs.group', { tabIds: [wc1.id] }) as number
    assert.throws(() => call(extWith, 'tabGroups.update', groupId, { color: 'magenta' }), /Invalid tab group color/)
    assert.throws(() => call(extWith, 'tabGroups.update', groupId, { collapsed: 'false' }), /collapsed value must be a boolean/)
    assert.throws(() => call(extWith, 'tabGroups.query', { collapsed: 'true' }), /collapsed filter must be a boolean/)
    assert.throws(() => call(extWith, 'tabGroups.query', { shared: 'false' }), /shared filter must be a boolean/)
    assert.deepEqual(call(extWith, 'tabGroups.query', { windowId: 99 }), [])
    assert.equal(TAB_GROUP_COLORS.length, 9)
  })

  test('seed() does not emit retroactive onCreated or tab-updated for restored groups', () => {
    const restoredUuid = 'restored-group-uuid'
    const { call, events, extWith, tabGroups, wc1, wc2 } = createHarness((spaces) => {
      spaces[0].groups = [{ id: restoredUuid, title: 'Restored', color: 'cyan', collapsed: false }]
      spaces[0].today[0].groupId = restoredUuid
    })
    const restoredId = groupIntId(restoredUuid)
    assert.equal((call(extWith, 'tabGroups.get', restoredId) as { title: string }).title, 'Restored')
    assert.equal(tabGroups.groupIdForTab(wc1.id), restoredId)
    assert.deepEqual(events, [])
    assert.equal(wc1.emittedUpdates, 0)
    assert.equal(wc2.emittedUpdates, 0)
  })
})
