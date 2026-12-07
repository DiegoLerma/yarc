import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { applyLivePatch, captureStructure, diffLive, reconcileState, sameLayout, sameLiveInfo, sameStructure, type IncomingAppState } from '../../src/shared/state-sync.ts'
import type { AppState, LiveInfo, Space, TabItem } from '../../src/shared/types.ts'

function tab(id: string, overrides: Partial<TabItem> = {}): TabItem {
  return { id, url: `https://${id}.test/`, title: `Tab ${id}`, lastActive: 100, ...overrides }
}

function live(wcId: number, overrides: Partial<LiveInfo> = {}): LiveInfo {
  return {
    wcId,
    url: `https://tab-${wcId}.test/`,
    title: `Page ${wcId}`,
    loading: false,
    audible: false,
    muted: false,
    playing: false,
    canGoBack: false,
    canGoForward: false,
    zoom: 0,
    blocked: 0,
    shielded: true,
    bends: 0,
    bendsAttention: false,
    ...overrides
  }
}

function baseState(): AppState {
  const spaceOne: Space = {
    id: 'space-1',
    name: 'Work',
    color: '#334455',
    profileId: 'prof-1',
    pinned: [
      { kind: 'tab', ...tab('pin-1', { savedUrl: 'https://pin-1.test/' }) },
      { kind: 'folder', id: 'folder-1', name: 'Docs', open: true, children: [{ kind: 'tab', ...tab('pin-2') }] },
      { kind: 'canvas', id: 'canvas-1', name: 'Board', lastActive: 50 }
    ],
    today: [tab('tab-1'), tab('tab-2'), tab('tab-3')],
    splits: [],
    activeItemId: 'tab-1'
  }
  const spaceTwo: Space = {
    id: 'space-2',
    name: 'Personal',
    color: '#554433',
    profileId: 'prof-1',
    pinned: [],
    today: [tab('tab-4')],
    splits: [],
    activeItemId: 'tab-4'
  }
  return {
    version: 1,
    profiles: [{ id: 'prof-1', name: 'Default', favorites: [tab('fav-1')], pinnedExtensions: ['ext-a'] }],
    spaces: [spaceOne, spaceTwo],
    activeSpaceId: 'space-1',
    settings: {
      sidebarVisible: true,
      sidebarWidth: 260,
      devtoolsWidth: 480,
      devtoolsHeight: 320,
      devtoolsBottom: false,
      sidebarRight: false,
      archiveAfterHours: 12,
      searchEngine: 'google',
      littleArcForExternalLinks: true,
      linkRoutes: [],
      littleCloseAfterHours: 1,
      littleArcProfileId: '',
      peekPinnedLinks: true,
      theme: 'system',
      adblock: true,
      adblockAllowlist: [],
      autoUpdate: true,
      floatVideos: true,
      shortcuts: {},
      syncHistory: false,
      syncSpaces: true,
      syncReminderHidden: false,
      agentControl: false,
      agentPort: 0,
      startSurfaceHidden: false
    },
    archive: [{ id: 'arch-1', url: 'https://old.test/', title: 'Old', spaceId: 'space-1', archivedAt: 10 }],
    littleArc: { profileByHost: {} },
    windows: [],
    live: { 'tab-1': live(1), 'tab-2': live(2) },
    downloads: [],
    extensions: {},
    incognito: false,
    platform: 'linux',
    maximized: false,
    fullscreen: false,
    sidebarReveal: false,
    newTabOpen: false,
    seaMoving: false,
    appVersion: '1.0.0',
    layout: { content: { x: 260, y: 8, width: 900, height: 700 }, views: [{ id: 'tab-1', rect: { x: 260, y: 8, width: 900, height: 700 } }] },
    update: { state: 'none' },
    sitePermissions: {},
    blockedHosts: [],
    adblockOn: true,
    media: { cards: [], videos: [] },
    historySync: { state: 'off', drives: [], icloud: false },
    agentClients: [],
    agentPaused: false
  }
}

describe('reconcileState', () => {
  test('preserves object identity for unchanged tabs, folders, spaces, profiles and live entries', () => {
    const prev = baseState()
    const incoming: IncomingAppState = structuredClone(prev)
    incoming.spaces[0].today[1].title = 'Renamed Tab 2'
    incoming.live['tab-2'].loading = true

    const next = reconcileState(prev, incoming)

    assert.equal(next.spaces[0].today[0], prev.spaces[0].today[0])
    assert.notEqual(next.spaces[0].today[1], prev.spaces[0].today[1])
    assert.equal(next.spaces[0].today[1].title, 'Renamed Tab 2')
    assert.equal(next.spaces[0].today[2], prev.spaces[0].today[2])
    assert.equal(next.spaces[0].pinned, prev.spaces[0].pinned)
    assert.equal(next.spaces[1], prev.spaces[1])
    assert.equal(next.profiles, prev.profiles)
    assert.equal(next.live['tab-1'], prev.live['tab-1'])
    assert.notEqual(next.live['tab-2'], prev.live['tab-2'])
    assert.equal(next.live['tab-2'].loading, true)
    assert.equal(next.layout, prev.layout)
    assert.equal(next.media, prev.media)
  })

  test('keeps the previous archive when omitted and replaces it when provided', () => {
    const prev = baseState()
    const omitted: IncomingAppState = { ...structuredClone(prev), archive: undefined }
    const kept = reconcileState(prev, omitted)
    assert.equal(kept.archive, prev.archive)

    const cleared: IncomingAppState = { ...structuredClone(prev), archive: [] }
    const replaced = reconcileState(kept, cleared)
    assert.deepEqual(replaced.archive, [])
  })
})

describe('applyLivePatch and diffLive', () => {
  test('returns undefined before full state exists and preserves identity on no-op patches', () => {
    assert.equal(applyLivePatch(undefined, { seaMoving: true }), undefined)
    const prev = baseState()
    assert.equal(applyLivePatch(prev, { seaMoving: false, layout: structuredClone(prev.layout) }), prev)
  })

  test('applies active tab switch, layout resize and live diffs without replacing untouched objects', () => {
    const prev = baseState()
    const nextLive = { 'tab-1': live(1), 'tab-2': live(2, { loading: true }), 'tab-3': live(3) }
    const diff = diffLive(prev.live, nextLive)
    assert.deepEqual(Object.keys(diff.liveSet ?? {}).sort(), ['tab-2', 'tab-3'])
    assert.equal(diff.liveDeleted, undefined)

    const resizedLayout = { content: { x: 260, y: 8, width: 1100, height: 700 }, views: [{ id: 'tab-2', rect: { x: 260, y: 8, width: 1100, height: 700 } }] }
    const next = applyLivePatch(prev, { ...diff, activeSpaceId: 'space-1', activeItemId: 'tab-2', layout: resizedLayout })!

    assert.equal(next.spaces[0].activeItemId, 'tab-2')
    assert.equal(next.spaces[0].today, prev.spaces[0].today)
    assert.equal(next.spaces[0].pinned, prev.spaces[0].pinned)
    assert.equal(next.spaces[1], prev.spaces[1])
    assert.equal(next.profiles, prev.profiles)
    assert.equal(next.live['tab-1'], prev.live['tab-1'])
    assert.equal(next.live['tab-2'].loading, true)
    assert.equal(next.live['tab-3'].wcId, 3)
    assert.equal(sameLayout(next.layout, resizedLayout), true)
  })

  test('removes deleted live tabs and detects problem changes in live info', () => {
    const prev = baseState()
    const withProblem = live(1, { problem: { kind: 'offline', host: 'tab-1.test' } })
    assert.equal(sameLiveInfo(prev.live['tab-1'], withProblem), false)

    const diff = diffLive(prev.live, { 'tab-1': withProblem })
    assert.deepEqual(diff.liveDeleted, ['tab-2'])

    const next = applyLivePatch(prev, diff)!
    assert.equal(next.live['tab-2'], undefined)
    assert.deepEqual(next.live['tab-1'].problem, { kind: 'offline', host: 'tab-1.test' })
  })
})

describe('captureStructure and sameStructure', () => {
  test('ignores live-only fields and tab lastActive, while catching in-place structural mutations', () => {
    const state = baseState()
    const before = captureStructure(state)

    state.activeSpaceId = 'space-2'
    state.spaces[0].activeItemId = 'tab-2'
    state.spaces[0].today[0].lastActive = 99999
    state.layout.content.width = 1234
    state.seaMoving = true
    assert.equal(sameStructure(before, captureStructure(state)), true)

    state.spaces[0].splits.push({ id: 'split-1', root: { dir: 'row', sizes: [0.5, 0.5], children: [{ itemId: 'tab-1' }, { itemId: 'tab-2' }] } })
    assert.equal(sameStructure(before, captureStructure(state)), false)
  })

  test('detects canvas lastActive and nested folder mutations', () => {
    const state = baseState()
    const before = captureStructure(state)

    const folder = state.spaces[0].pinned[1]
    if (folder.kind === 'folder') folder.open = false
    assert.equal(sameStructure(before, captureStructure(state)), false)

    const afterFolder = captureStructure(state)
    const canvas = state.spaces[0].pinned[2]
    if (canvas.kind === 'canvas') canvas.lastActive = 200
    assert.equal(sameStructure(afterFolder, captureStructure(state)), false)
  })
})
