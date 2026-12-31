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

describe('StateTarget', () => {
  test('sends once, skips unchanged state, and resends when any field changes', () => {
    const target = new StateTarget()
    const snap = sampleState()

    assert.ok(target.payloadIfChanged(snap))
    assert.equal(target.payloadIfChanged(snap), undefined)

    snap.spaces[0].activeItemId = 'tab-2'
    const afterSelect = target.payloadIfChanged(snap)
    assert.equal(afterSelect?.spaces[0].activeItemId, 'tab-2')
    assert.equal(target.payloadIfChanged(snap), undefined)

    const folder = snap.spaces[0].pinned[1]
    if (folder.kind === 'folder') folder.open = false
    assert.ok(target.payloadIfChanged(snap))

    const canvas = snap.spaces[0].pinned[2]
    if (canvas.kind === 'canvas') canvas.lastActive = 500
    assert.ok(target.payloadIfChanged(snap))

    snap.layout.views[0].elsewhere = true
    assert.ok(target.payloadIfChanged(snap))
  })

  test('omits unchanged archive while Library is open, resends when archive changes, and resets on panel switch or close', () => {
    const target = new StateTarget()
    const snap = sampleState()

    const opened = target.payloadFor(snap, snap.archive)
    assert.equal(opened.archive?.length, 1)
    assert.equal(target.payloadIfChanged(snap, snap.archive), undefined)

    snap.spaces[0].activeItemId = 'tab-2'
    const whileOpen = target.payloadIfChanged(snap, snap.archive)
    assert.ok(whileOpen)
    assert.equal(whileOpen.archive, undefined)

    snap.blockedHosts = [{ host: 'tracker.test', count: 3 }]
    const panelChanged = target.payloadIfChanged(snap, snap.archive)
    assert.ok(panelChanged)
    assert.equal(panelChanged.archive, undefined)

    snap.archive[0].spaceId = 'space-2'
    const spaceRelinked = target.payloadIfChanged(snap, snap.archive)
    assert.equal(spaceRelinked?.archive?.[0].spaceId, 'space-2')

    snap.archive.unshift({ id: 'arch-2', url: 'https://newer.test/', title: 'Newer', spaceId: 'space-1', archivedAt: 20 })
    const archiveChanged = target.payloadIfChanged(snap, snap.archive)
    assert.equal(archiveChanged?.archive?.length, 2)

    const switchedToOtherPanel = target.payloadFor({ ...snap, archive: [] }, undefined)
    assert.deepEqual(switchedToOtherPanel.archive, [])
    const backToLibrary = target.payloadIfChanged(snap, snap.archive)
    assert.equal(backToLibrary?.archive?.length, 2)

    target.reset()
    const reopened = target.payloadFor(snap, snap.archive)
    assert.equal(reopened.archive?.length, 2)
  })

  test('treats non-plain objects as changed instead of silently skipping updates', () => {
    const target = new StateTarget()
    const snap = sampleState()
    const withDate = Object.assign(snap, { extra: new Date(1000) })
    assert.ok(target.payloadIfChanged(withDate))
    const nextWithDate = Object.assign(sampleState(), { extra: new Date(2000) })
    assert.ok(target.payloadIfChanged(nextWithDate))
  })
})
