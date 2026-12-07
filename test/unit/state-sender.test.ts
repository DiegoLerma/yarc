import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { StateTarget } from '../../src/main/features/state-sender.ts'
import type { AppState, LiveInfo, Space, TabItem } from '../../src/shared/types.ts'

function tab(id: string, overrides: Partial<TabItem> = {}): TabItem {
  return { id, url: `https://${id}.test/`, title: `Tab ${id}`, lastActive: 100, ...overrides }
}

function live(wcId: number): LiveInfo {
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
    bendsAttention: false
  }
}

function sampleState(): AppState {
  const space: Space = {
    id: 'space-1',
    name: 'Work',
    color: '#334455',
    profileId: 'prof-1',
    pinned: [
      { kind: 'tab', ...tab('pin-1', { savedUrl: 'https://pin-1.test/' }) },
      { kind: 'folder', id: 'folder-1', name: 'Docs', open: true, children: [{ kind: 'tab', ...tab('pin-2') }] },
      { kind: 'canvas', id: 'canvas-1', name: 'Board', lastActive: 50 }
    ],
    today: [tab('tab-1'), tab('tab-2')],
    splits: [],
    activeItemId: 'tab-1'
  }
  return {
    version: 1,
    profiles: [{ id: 'prof-1', name: 'Default', favorites: [tab('fav-1')], pinnedExtensions: ['ext-a'] }],
    spaces: [space],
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

describe('StateTarget', () => {
  test('sends full state once, nothing on identical state, and a live patch when only live, selection or layout changed', () => {
    const target = new StateTarget()
    const snap = sampleState()

    assert.equal(target.plan(snap).kind, 'full')
    assert.equal(target.plan(snap).kind, 'none')

    snap.spaces[0].activeItemId = 'tab-2'
    snap.spaces[0].today[0].lastActive = 99999
    snap.layout.views[0].elsewhere = true
    snap.layout.devtools = [{ id: 'tab-1', bar: { x: 0, y: 0, width: 10, height: 10 }, rect: { x: 10, y: 0, width: 200, height: 700 } }]
    const patched = target.plan(snap)
    assert.equal(patched.kind, 'live')
    if (patched.kind === 'live') {
      assert.equal(patched.patch.activeItemId, 'tab-2')
      assert.equal(patched.patch.layout?.views[0].elsewhere, true)
      assert.equal(patched.patch.layout?.devtools?.length, 1)
    }

    snap.layout.devtools.pop()
    const afterDevtoolsPop = target.plan(snap)
    assert.equal(afterDevtoolsPop.kind, 'live')
    if (afterDevtoolsPop.kind === 'live') assert.equal(afterDevtoolsPop.patch.layout?.devtools?.length, 0)

    snap.spaces[0].splits.push({ id: 'split-1', root: { dir: 'row', sizes: [0.5, 0.5], children: [{ itemId: 'tab-1' }, { itemId: 'tab-2' }] } })
    assert.equal(target.plan(snap).kind, 'full')
  })

  test('detects nested folder and canvas lastActive mutations as structural changes', () => {
    const target = new StateTarget()
    const snap = sampleState()
    target.recordFull(snap)

    const folder = snap.spaces[0].pinned[1]
    if (folder.kind === 'folder') folder.open = false
    assert.equal(target.plan(snap).kind, 'full')

    const canvas = snap.spaces[0].pinned[2]
    if (canvas.kind === 'canvas') canvas.lastActive = 500
    assert.equal(target.plan(snap).kind, 'full')
  })

  test('omits unchanged archive while Library is open, resends on archive or panelKey change, and resets on close', () => {
    const target = new StateTarget()
    const snap = sampleState()
    const panel = { archive: snap.archive, panelKey: 'bends-v1' }

    const opened = target.prepareFull(snap, panel)
    assert.equal(opened.archive?.length, 1)
    assert.equal(target.plan(snap, panel).kind, 'none')

    snap.newTabOpen = true
    const structural = target.plan(snap, panel)
    assert.equal(structural.kind, 'full')
    if (structural.kind === 'full') assert.equal(structural.payload.archive, undefined)

    const bendsChanged = target.plan(snap, { archive: snap.archive, panelKey: 'bends-v2' })
    assert.equal(bendsChanged.kind, 'full')
    if (bendsChanged.kind === 'full') assert.equal(bendsChanged.payload.archive, undefined)

    snap.archive.unshift({ id: 'arch-2', url: 'https://newer.test/', title: 'Newer', spaceId: 'space-1', archivedAt: 20 })
    const archiveChanged = target.plan(snap, { archive: snap.archive, panelKey: 'bends-v2' })
    assert.equal(archiveChanged.kind, 'full')
    if (archiveChanged.kind === 'full') assert.equal(archiveChanged.payload.archive?.length, 2)

    target.resetPanel()
    const reopened = target.prepareFull(snap, { archive: snap.archive, panelKey: 'bends-v2' })
    assert.equal(reopened.archive?.length, 2)
  })
})
