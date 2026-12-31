import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { reconcileState, type IncomingAppState } from '../../src/shared/state-sync.ts'
import type { AppState, LiveInfo, Space, TabItem } from '../../src/shared/types.ts'

function tab(id: string, overrides: Partial<TabItem> = {}): TabItem {
  return { id, url: `https://${id}.test/`, title: `Tab ${id}`, lastActive: 100, ...overrides }
}

function live(wcId: number, overrides: Partial<LiveInfo> = {}): LiveInfo {
  return {
    wcId,
    url: `https://tab-${wcId}.test/`,
    address: `https://tab-${wcId}.test/`,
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

function sampleAppState(): AppState {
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
      sidePanelWidth: 380,
      sidebarRight: false,
      solidLandscapeFrame: false,
      addressInSidebar: false,
      titleBarLocked: false,
      archiveAfterHours: 12,
      searchEngine: 'google',
      littleArcForExternalLinks: true,
      linkRoutes: [],
      littleCloseAfterHours: 1,
      littleArcProfileId: '',
      peekPinnedLinks: true,
      theme: 'system',
      appIcon: 'classic',
      reduceMotion: false,
      adblock: true,
      adblockAllowlist: [],
      aiHints: true,
      aiHintsOff: [],
      aiHintsQuiet: [],
      autoUpdate: true,
      floatVideos: true,
      shortcuts: {},
      syncHistory: false,
      syncSpaces: true,
      syncReminderHidden: false,
      agentControl: false,
      agentPort: 0,
      aiChatVisible: false,
      startSurfaceHidden: false,
      seaFollowsSun: false,
      readerTextSize: 19,
      readerSans: false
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
    putAway: [],
    seaMoving: false,
    appVersion: '1.0.0',
    layout: { windowWidth: 1168, content: { x: 260, y: 8, width: 900, height: 700 }, views: [{ id: 'tab-1', rect: { x: 260, y: 8, width: 900, height: 700 } }] },
    update: { state: 'none' },
    sitePermissions: {},
    blockedHosts: [],
    adblockOn: true,
    media: { cards: [], videos: [], songs: {} },
    historySync: { state: 'off', drives: [], icloud: false },
    agentClients: [],
    agentPaused: false
  }
}

describe('reconcileState', () => {
  test('returns the previous state object unchanged when nothing differs', () => {
    const prev = sampleAppState()
    const identical: IncomingAppState = structuredClone(prev)
    assert.equal(reconcileState(prev, identical), prev)
  })

  test('preserves object identity for unchanged tabs, folders, spaces, profiles, settings and live entries', () => {
    const prev = sampleAppState()
    const incoming: IncomingAppState = structuredClone(prev)
    incoming.spaces[0].today.unshift(tab('tab-0'))
    incoming.spaces[0].today[2].title = 'Renamed Tab 2'
    incoming.live['tab-2'].loading = true

    const next = reconcileState(prev, incoming)

    assert.equal(next.spaces[0].today[1], prev.spaces[0].today[0])
    assert.notEqual(next.spaces[0].today[2], prev.spaces[0].today[1])
    assert.equal(next.spaces[0].today[2].title, 'Renamed Tab 2')
    assert.equal(next.spaces[0].today[3], prev.spaces[0].today[2])
    assert.equal(next.spaces[0].pinned, prev.spaces[0].pinned)
    assert.equal(next.spaces[1], prev.spaces[1])
    assert.equal(next.profiles, prev.profiles)
    assert.equal(next.settings, prev.settings)
    assert.equal(next.live['tab-1'], prev.live['tab-1'])
    assert.notEqual(next.live['tab-2'], prev.live['tab-2'])
    assert.equal(next.live['tab-2'].loading, true)
    assert.equal(next.layout, prev.layout)
    assert.equal(next.media, prev.media)
  })

  test('keeps the previous archive when omitted and replaces it when provided', () => {
    const prev = sampleAppState()
    const omitted: IncomingAppState = { ...structuredClone(prev), archive: undefined }
    const kept = reconcileState(prev, omitted)
    assert.equal(kept.archive, prev.archive)

    const cleared: IncomingAppState = { ...structuredClone(prev), archive: [] }
    const replaced = reconcileState(kept, cleared)
    assert.deepEqual(replaced.archive, [])
  })

  test('preserves object identity for unchanged tabs when rows are reordered or removed', () => {
    const prev = sampleAppState()
    const incoming: IncomingAppState = structuredClone(prev)
    incoming.spaces[0].today = [incoming.spaces[0].today[2], incoming.spaces[0].today[0]]

    const next = reconcileState(prev, incoming)
    assert.equal(next.spaces[0].today[0], prev.spaces[0].today[2])
    assert.equal(next.spaces[0].today[1], prev.spaces[0].today[0])
  })
})
