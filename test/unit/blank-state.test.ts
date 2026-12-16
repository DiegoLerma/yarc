import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addHeldTab,
  allHeldIds,
  blankHolding,
  createBlankWorkspace,
  gatherAllBlankSplits,
  gatherBlankSplit,
  isAllowedBlankAction,
  isAllowedBlankCommand,
  originSpaceIdForTab,
  projectBlankState,
  projectMainState,
  reconcileBlank,
  removeHeldTab,
  reorderHeldTab,
  resolveWindowDropTarget,
  visibleToFullIndex
} from '../../src/main/features/blank-state.ts'
import { gatherAllSplits } from '../../src/shared/split.ts'
import type { PersistedState, Split, TabItem } from '../../src/shared/types.ts'

const tab = (id: string, extra: Partial<TabItem> = {}): TabItem => ({ id, url: `https://${id}.example`, title: id, lastActive: 0, ...extra })

function sampleState(): PersistedState {
  return {
    version: 1,
    profiles: [
      { id: 'prof-1', name: 'Personal', favorites: [tab('fav-1', { savedUrl: 'https://fav-1.example' })], pinnedExtensions: ['ext-1'] },
      { id: 'prof-2', name: 'Work', favorites: [] }
    ],
    spaces: [
      {
        id: 'space-home',
        name: 'Home',
        color: '#6b4fbb',
        profileId: 'prof-1',
        pinned: [{ kind: 'tab', ...tab('pin-1', { savedUrl: 'https://pin-1.example' }) }],
        today: [tab('today-1'), tab('today-2')],
        splits: [],
        activeItemId: 'today-2'
      },
      {
        id: 'space-side',
        name: 'Side',
        color: '#2e6f5e',
        profileId: 'prof-1',
        pinned: [],
        today: [tab('side-1')],
        splits: []
      },
      {
        id: 'space-work',
        name: 'Work',
        color: '#2f5e9e',
        profileId: 'prof-2',
        pinned: [],
        today: [tab('work-1')],
        splits: []
      }
    ],
    activeSpaceId: 'space-home',
    settings: { sidebarVisible: true } as PersistedState['settings'],
    archive: [],
    littleArc: { profileByHost: {} },
    windows: []
  }
}

test('blank projection shows only held tabs without spaces or favorites, while main projection hides held Today tabs and flags held Pinned/Favorites', () => {
  const state = sampleState()
  const blank = createBlankWorkspace('blank-1', 'prof-1', 'space-home', 'today-1')
  addHeldTab(blank, 'pin-1', { activate: true })
  addHeldTab(blank, 'fav-1', { activate: false, favoriteOriginSpaceId: 'space-side' })

  const blankSnap = projectBlankState(state, blank, false)
  assert.equal(blankSnap.spaces.length, 1)
  assert.equal(blankSnap.spaces[0].pinned.length, 0)
  assert.deepEqual(
    blankSnap.spaces[0].today.map((item) => item.id),
    ['fav-1', 'pin-1', 'today-1']
  )
  assert.equal(blankSnap.spaces[0].activeItemId, 'pin-1')
  assert.equal(blankSnap.profiles[0].favorites.length, 0)
  assert.deepEqual(blankSnap.profiles[0].pinnedExtensions, ['ext-1'])
  assert.equal(blankSnap.settings.sidebarVisible, false)
  assert.deepEqual(blankSnap.blankWindow, {
    activeSpaceId: 'space-home',
    activeSpaceName: 'Home',
    tabCount: 3,
    spaces: [
      { id: 'space-home', name: 'Home', color: '#6b4fbb' },
      { id: 'space-side', name: 'Side', color: '#2e6f5e' },
      { id: 'space-work', name: 'Work', color: '#2f5e9e' }
    ]
  })

  const mainSnap = projectMainState(state, allHeldIds([blank]))
  assert.deepEqual(
    mainSnap.spaces[0].today.map((item) => item.id),
    ['today-2']
  )
  assert.equal(mainSnap.spaces[0].pinned.length, 1)
  assert.equal(mainSnap.profiles[0].favorites.length, 1)
  assert.deepEqual(mainSnap.detachedTabs?.sort(), ['fav-1', 'pin-1'])
  assert.equal(blankHolding([blank], 'pin-1'), blank)
})

test('removing, reordering and reconciling held tabs keep splits, origins and profile boundaries clean', () => {
  const state = sampleState()
  const blank = createBlankWorkspace('blank-1', 'prof-1', 'space-home', 'today-1')
  addHeldTab(blank, 'side-1', { activate: true })
  addHeldTab(blank, 'fav-1', { activate: false, favoriteOriginSpaceId: 'space-side' })
  const localSplit: Split = { id: 'sp-1', root: { dir: 'row', children: [{ itemId: 'today-1' }, { itemId: 'side-1' }], sizes: [0.5, 0.5] } }
  blank.splits = [localSplit]

  assert.equal(originSpaceIdForTab(state, blank, 'side-1'), 'space-side')
  assert.equal(originSpaceIdForTab(state, blank, 'fav-1'), 'space-side')

  gatherBlankSplit(blank, 'today-1')
  assert.deepEqual(blank.held, ['fav-1', 'side-1', 'today-1'])
  assert.equal(reorderHeldTab(blank, 'today-1', 0), true)
  assert.deepEqual(blank.held, ['side-1', 'today-1', 'fav-1'])

  // Moving space-side to another profile prunes stale favoriteOrigins while keeping fav-1 in prof-1.
  state.spaces[1].profileId = 'prof-2'
  state.spaces[1].today = []
  const firstReconcile = reconcileBlank(state, blank)
  assert.deepEqual(firstReconcile.removedIds, ['side-1'])
  assert.equal(firstReconcile.empty, false)
  assert.deepEqual(blank.splits, [])
  assert.equal(blank.activeItemId, 'today-1')
  assert.equal(blank.favoriteOrigins.has('fav-1'), false)
  assert.equal(originSpaceIdForTab(state, blank, 'fav-1'), 'space-home')

  // Removing the active tab falls back to the remaining tab.
  const removed = removeHeldTab(blank, 'today-1', { mru: ['fav-1'] })
  assert.equal(removed.removed, true)
  assert.equal(removed.nextActiveId, 'fav-1')

  // Deleting the entire profile empties the Blank Window cleanly.
  state.spaces = state.spaces.filter((space) => space.profileId !== 'prof-1')
  state.profiles = state.profiles.filter((profile) => profile.id !== 'prof-1')
  const profileGone = reconcileBlank(state, blank)
  assert.equal(profileGone.empty, true)
  assert.deepEqual(blank.held, [])
})

test('window drop hit-testing respects origin priority, lastFocusedAt tie-breaking, non-browser obstacles, and 28px safety margin', () => {
  const origin = { id: 1, bounds: { x: 0, y: 0, width: 800, height: 600 }, isBrowserWindow: true, lastFocusedAt: 300 }
  const blankOlder = { id: 2, bounds: { x: 700, y: 0, width: 800, height: 600 }, isBrowserWindow: true, lastFocusedAt: 100 }
  const blankNewer = { id: 3, bounds: { x: 750, y: 0, width: 800, height: 600 }, isBrowserWindow: true, lastFocusedAt: 200 }
  const incognito = { id: 4, bounds: { x: 1600, y: 0, width: 500, height: 500 }, isBrowserWindow: false, lastFocusedAt: 250 }
  const windows = [origin, blankOlder, blankNewer, incognito]

  // Point inside origin never falls through to overlapping windows behind it.
  assert.deepEqual(resolveWindowDropTarget({ dropPoint: { x: 760, y: 200 }, originWindowId: 1, visibleWindows: windows }), { kind: 'origin' })
  // Overlapping target windows outside origin resolve to the most recently focused one.
  assert.deepEqual(resolveWindowDropTarget({ dropPoint: { x: 900, y: 200 }, originWindowId: 1, visibleWindows: windows }), { kind: 'window', id: 3 })
  // Incognito / Little Window acts as a hard obstacle, never receiving normal tabs or spawning behind it.
  assert.deepEqual(resolveWindowDropTarget({ dropPoint: { x: 1700, y: 200 }, originWindowId: 1, visibleWindows: windows }), { kind: 'blocked' })
  // Just outside a window within the 28px safety margin stays a no-op.
  assert.deepEqual(resolveWindowDropTarget({ dropPoint: { x: 1565, y: 200 }, originWindowId: 1, visibleWindows: windows }), { kind: 'origin' })
  // Far outside every window detaches.
  assert.deepEqual(resolveWindowDropTarget({ dropPoint: { x: 2300, y: 200 }, originWindowId: 1, visibleWindows: windows }), { kind: 'outside' })
})

test('blank window command and action allowlists fail closed for space/pin/clear/undo mutations', () => {
  assert.equal(isAllowedBlankCommand('newTab'), true)
  assert.equal(isAllowedBlankCommand('closeTab'), true)
  assert.equal(isAllowedBlankCommand('returnTabToSpace'), true)
  assert.equal(isAllowedBlankCommand('find'), true)
  assert.equal(isAllowedBlankCommand('clearToday'), false)
  assert.equal(isAllowedBlankCommand('togglePin'), false)
  assert.equal(isAllowedBlankCommand('space1'), false)
  assert.equal(isAllowedBlankCommand('nextSpace'), false)
  assert.equal(isAllowedBlankCommand('newSpace'), false)
  assert.equal(isAllowedBlankCommand('undoSidebar'), false)
  assert.equal(isAllowedBlankCommand('newCanvas'), false)

  assert.equal(isAllowedBlankAction({ type: 'returnFromBlank' }), true)
  assert.equal(isAllowedBlankAction({ type: 'splitWith', id: 'a' }), true)
  assert.equal(isAllowedBlankAction({ type: 'clearToday' }), false)
  assert.equal(isAllowedBlankAction({ type: 'togglePin', id: 'a' }), false)
  assert.equal(isAllowedBlankAction({ type: 'addFavorite', id: 'a' }), false)
  assert.equal(isAllowedBlankAction({ type: 'deleteSpace', id: 's' }), false)
  assert.equal(isAllowedBlankAction({ type: 'undo' }), false)
})

test('visibleToFullIndex maps filtered main Today indices across hidden Blank Window tabs', () => {
  const list = [tab('held1'), tab('visA'), tab('held2'), tab('visB'), tab('visC')]
  const hidden = new Set(['held1', 'held2'])
  assert.equal(visibleToFullIndex(list, hidden, 0), 0)
  assert.equal(visibleToFullIndex(list, hidden, 1), 3)
  assert.equal(visibleToFullIndex(list, hidden, 2), 4)
  assert.equal(visibleToFullIndex(list, hidden, 3), 5)
})

test('gatherBlankSplit and reorderHeldTab keep local splits contiguous when reordering around them', () => {
  const blank = createBlankWorkspace('blank-1', 'prof-1', 'space-home', 'd')
  addHeldTab(blank, 'c', { activate: false })
  addHeldTab(blank, 'b', { activate: false })
  addHeldTab(blank, 'a', { activate: true })
  assert.deepEqual(blank.held, ['a', 'b', 'c', 'd'])

  blank.splits = [{ id: 'sp-ac', root: { dir: 'row', children: [{ itemId: 'a' }, { itemId: 'c' }], sizes: [0.5, 0.5] } }]
  gatherBlankSplit(blank, 'c')
  assert.deepEqual(blank.held, ['a', 'c', 'b', 'd'])

  // Dragging d right below split [a, c] (index after split = 2) places d before b.
  assert.equal(reorderHeldTab(blank, 'd', 2), true)
  assert.deepEqual(blank.held, ['a', 'c', 'd', 'b'])

  // Dragging the split row below b (index = 4) moves both panes contiguously to the end.
  assert.equal(reorderHeldTab(blank, 'a', 4), true)
  assert.deepEqual(blank.held, ['d', 'b', 'a', 'c'])
})

test('separating a middle pane from a 3-pane Blank Window split keeps remaining panes contiguous for drag reordering', () => {
  const blank = createBlankWorkspace('blank-1', 'prof-1', 'space-home', 'd')
  addHeldTab(blank, 'c', { activate: false })
  addHeldTab(blank, 'b', { activate: false })
  addHeldTab(blank, 'a', { activate: true })
  blank.splits = [
    {
      id: 'sp-abc',
      root: { dir: 'row', children: [{ itemId: 'a' }, { itemId: 'b' }, { itemId: 'c' }], sizes: [1 / 3, 1 / 3, 1 / 3] }
    }
  ]
  gatherAllBlankSplits(blank)
  assert.deepEqual(blank.held, ['a', 'b', 'c', 'd'])

  // Separate middle pane `b` from the 3-pane split, leaving split [a, c].
  blank.splits = [{ id: 'sp-abc', root: { dir: 'row', children: [{ itemId: 'a' }, { itemId: 'c' }], sizes: [0.5, 0.5] } }]
  gatherAllBlankSplits(blank)
  assert.deepEqual(blank.held, ['a', 'c', 'b', 'd'])

  // Dragging `d` directly below [a+c] (index 2) now lands between [a+c] and `b`.
  assert.equal(reorderHeldTab(blank, 'd', 2), true)
  assert.deepEqual(blank.held, ['a', 'c', 'd', 'b'])
})

test('gatherAllSplits keeps every remaining split contiguous in main-window today and pinned lists', () => {
  const space = {
    today: [tab('a'), tab('b'), tab('c'), tab('d')],
    pinned: [
      { kind: 'tab' as const, ...tab('p1') },
      { kind: 'tab' as const, ...tab('p2') },
      { kind: 'tab' as const, ...tab('p3') }
    ],
    splits: [
      { id: 'sp-today', root: { dir: 'row' as const, children: [{ itemId: 'a' }, { itemId: 'c' }], sizes: [0.5, 0.5] } },
      { id: 'sp-pin', root: { dir: 'row' as const, children: [{ itemId: 'p1' }, { itemId: 'p3' }], sizes: [0.5, 0.5] } }
    ]
  }
  const gathered = gatherAllSplits(space)
  assert.deepEqual(
    gathered.today.map((item) => item.id),
    ['a', 'c', 'b', 'd']
  )
  assert.deepEqual(
    gathered.pinned.map((item) => item.id),
    ['p1', 'p3', 'p2']
  )
})
