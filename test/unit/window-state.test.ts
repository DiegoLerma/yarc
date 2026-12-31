// Several main windows share one sidebar; each shows its own space, tab, splits and sidebar.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyView,
  captureView,
  cascade,
  detachedOriginState,
  inAnyView,
  newView,
  shownInSpace,
  stateForView,
  targetSpaceForTab,
  viewFromState
} from '../../src/main/features/window-state.ts'
import { spaceItems } from '../../src/shared/tree.ts'
import type { PersistedState, Split, TabItem, WindowView } from '../../src/shared/types.ts'

const tab = (id: string): TabItem => ({ id, url: `https://${id}.example`, title: id, lastActive: 0 })
const split = (id: string, a: string, b: string): Split => ({ id, root: { dir: 'row', children: [{ itemId: a }, { itemId: b }], sizes: [0.5, 0.5] } })

/** Two spaces: Home (mail, news, docs) and Work (jira), sharing one profile. */
function sidebar(): PersistedState {
  return {
    version: 1,
    profiles: [{ id: 'p', name: 'Default', favorites: [] }],
    spaces: [
      { id: 'home', name: 'Home', color: '#fff', profileId: 'p', pinned: [{ ...tab('mail'), kind: 'tab' }], today: [tab('news'), tab('docs')], splits: [] },
      { id: 'work', name: 'Work', color: '#000', profileId: 'p', pinned: [], today: [tab('jira')], splits: [] }
    ],
    activeSpaceId: 'home',
    settings: { sidebarVisible: true } as PersistedState['settings'],
    archive: [],
    littleArc: { profileByHost: {} },
    windows: []
  }
}

const home = (s: PersistedState) => s.spaces[0]
const work = (s: PersistedState) => s.spaces[1]

// ---------------------------------------------------------------- switching windows

test('each window keeps its own space, tab, splits and sidebar when you switch between them', () => {
  const state = sidebar()
  home(state).activeItemId = 'news'
  const first = viewFromState(state, 'first')
  const second = newView('second', 'work')

  applyView(state, second) // the second window comes to the front
  work(state).activeItemId = 'jira'
  state.settings.sidebarVisible = false
  captureView(state, second)

  applyView(state, first) // and back to the first
  assert.equal(state.activeSpaceId, 'home')
  assert.equal(home(state).activeItemId, 'news')
  assert.equal(work(state).activeItemId, undefined, 'the first window never opened a tab in Work')
  assert.equal(state.settings.sidebarVisible, true)

  applyView(state, second)
  assert.equal(state.activeSpaceId, 'work')
  assert.equal(work(state).activeItemId, 'jira')
  assert.equal(home(state).activeItemId, undefined)
  assert.equal(state.settings.sidebarVisible, false)
})

test('a Blank Window view preserves cross-space held selection and splits while restoring the main window view on switch back', () => {
  const state = sidebar()
  home(state).activeItemId = 'news'
  const mainView = viewFromState(state, 'main')
  const blankView: WindowView = {
    ...newView('blank', 'home'),
    selected: { home: 'jira' },
    splits: { home: [split('sp-cross', 'news', 'jira')] },
    sidebarVisible: false
  }
  const held = new Set(['news', 'jira'])

  applyView(state, blankView, held)
  assert.equal(state.activeSpaceId, 'home')
  assert.equal(home(state).activeItemId, 'jira')
  assert.deepEqual(home(state).splits, [split('sp-cross', 'news', 'jira')])
  assert.equal(state.settings.sidebarVisible, false)

  // Serializing the main view while the Blank Window is active keeps Blank Window fields out of saved state.
  const persisted = stateForView(state, mainView)
  assert.equal(home(persisted).activeItemId, 'news')
  assert.deepEqual(home(persisted).splits, [])
  assert.equal(persisted.settings.sidebarVisible, true)

  captureView(state, blankView)
  applyView(state, mainView)
  assert.equal(home(state).activeItemId, 'news')
  assert.deepEqual(home(state).splits, [])
  assert.equal(state.settings.sidebarVisible, true)
})

test('a split made in one window is not split in the other', () => {
  const state = sidebar()
  const first = viewFromState(state, 'first')
  home(state).splits = [split('s1', 'news', 'docs')]
  captureView(state, first)

  applyView(state, newView('second', 'home'))
  assert.deepEqual(home(state).splits, [])

  applyView(state, first)
  assert.deepEqual(home(state).splits, [split('s1', 'news', 'docs')])
})

test('a pin made in one window shows in the other: the sidebar itself is shared', () => {
  const state = sidebar()
  const first = viewFromState(state, 'first')
  const second = newView('second', 'home')
  applyView(state, second)
  home(state).pinned.push({ ...tab('docs'), kind: 'tab' })
  home(state).today = home(state).today.filter((t) => t.id !== 'docs')
  captureView(state, second)

  applyView(state, first)
  assert.deepEqual(
    home(state).pinned.map((n) => n.id),
    ['mail', 'docs']
  )
})

// ---------------------------------------------------------------- tabs changed by another window

test('a tab closed in another window is no longer selected when this window comes back', () => {
  const state = sidebar()
  home(state).activeItemId = 'news'
  const first = viewFromState(state, 'first')
  home(state).today = home(state).today.filter((t) => t.id !== 'news') // closed in the other window
  applyView(state, first)
  assert.equal(home(state).activeItemId, undefined)
})

test('an open canvas is still selected when its window comes back, until it is deleted', () => {
  const state = sidebar()
  home(state).pinned.push({ kind: 'folder', id: 'trips', name: 'Trips', open: false, children: [{ kind: 'canvas', id: 'holiday', name: 'Holiday', lastActive: 0 }] })
  home(state).activeItemId = 'holiday'
  const first = viewFromState(state, 'first')

  applyView(state, newView('second', 'work'))
  applyView(state, first)
  assert.equal(home(state).activeItemId, 'holiday')

  home(state).pinned = []
  applyView(state, first)
  assert.equal(home(state).activeItemId, undefined)
})

test('a split loses a tab that moved to another space, and ends when one tab is left', () => {
  const state = sidebar()
  home(state).splits = [split('s1', 'news', 'docs')]
  const first = viewFromState(state, 'first')
  home(state).today = [tab('news')]
  work(state).today.push(tab('docs')) // moved to Work from the other window
  applyView(state, first)
  assert.deepEqual(home(state).splits, [])
})

test('a window on a deleted space shows the first space', () => {
  const state = sidebar()
  const onWork = newView('w', 'work')
  state.spaces = [home(state)]
  applyView(state, onWork)
  assert.equal(state.activeSpaceId, 'home')
})

// ---------------------------------------------------------------- what other windows' UIs get

test("another window's UI sees its own view without changing the state", () => {
  const state = sidebar()
  home(state).activeItemId = 'news'
  const other = { ...newView('other', 'work'), selected: { work: 'jira' }, sidebarVisible: false }

  const seen = stateForView(state, other)
  assert.equal(seen.activeSpaceId, 'work')
  assert.equal(work(seen).activeItemId, 'jira')
  assert.equal(home(seen).activeItemId, undefined)
  assert.equal(seen.settings.sidebarVisible, false)

  assert.equal(state.activeSpaceId, 'home', 'the current window is untouched')
  assert.equal(home(state).activeItemId, 'news')
  assert.equal(state.settings.sidebarVisible, true)
})

// ---------------------------------------------------------------- new windows

test('a new window shows the given space with nothing selected and the sidebar out, like Arc', () => {
  const view = newView('new', 'work', { x: 10, y: 10, width: 800, height: 600 })
  assert.equal(view.activeSpaceId, 'work')
  assert.deepEqual(view.selected, {})
  assert.deepEqual(view.splits, {})
  assert.equal(view.sidebarVisible, true)
})

test('a new window cascades down and right from the current one', () => {
  const screen = { x: 0, y: 25, width: 1728, height: 1092 }
  assert.deepEqual(cascade({ x: 100, y: 80, width: 1200, height: 800 }, screen), { x: 122, y: 102, width: 1200, height: 800 })
})

test('a new window that would leave the screen starts at its top-left corner', () => {
  const screen = { x: 0, y: 25, width: 1728, height: 1092 }
  assert.deepEqual(cascade({ x: 0, y: 25, width: 1728, height: 1092 }, screen), { x: 0, y: 25, width: 1728, height: 1092 })
})

// ---------------------------------------------------------------- auto-archive & clear

test('a Today tab counts as shown when any window selects it or has it in a split', () => {
  const views = [
    { ...newView('a', 'home'), selected: { home: 'news' } },
    { ...newView('b', 'home'), splits: { home: [split('s1', 'docs', 'mail')] } }
  ]
  assert.equal(inAnyView(views, 'news'), true)
  assert.equal(inAnyView(views, 'docs'), true)
  assert.equal(inAnyView(views, 'jira'), false)
})

test('only tabs visible on screen in open windows currently on a space count as shown there', () => {
  const state = sidebar()
  home(state).today.push(tab('extra'), tab('other'))
  const views: WindowView[] = [
    { ...newView('first', 'home'), selected: { home: 'mail' }, splits: { home: [split('active-split', 'mail', 'docs'), split('bg-split', 'news', 'extra')] } },
    { ...newView('second', 'home'), selected: { home: 'other' } },
    { ...newView('third', 'work'), selected: { home: 'news', work: 'jira' }, splits: { home: [split('other-space-split', 'news', 'extra')] } }
  ]
  const shown = shownInSpace(state, views, 'home')
  assert.deepEqual([...shown].sort(), ['docs', 'mail', 'other'])
})

test('a stale split or deleted space in another window does not falsely protect or miss tabs in this space', () => {
  const state = sidebar()
  const views: WindowView[] = [
    { ...newView('stale-split', 'home'), selected: { home: 'closed-tab' }, splits: { home: [split('dead', 'closed-tab', 'news')] } },
    { ...newView('deleted-space', 'gone'), selected: { home: 'docs' } }
  ]
  const shown = shownInSpace(state, views, 'home')
  assert.deepEqual([...shown], ['docs'])
})

// ---------------------------------------------------------------- canvases and detaching tabs

test('a selected canvas stays selected when switching windows or building another window snapshot', () => {
  const state = sidebar()
  home(state).pinned.push({ kind: 'canvas', id: 'board-1', name: 'Board', lastActive: 0 })
  home(state).activeItemId = 'board-1'
  const first = viewFromState(state, 'first')
  const second = newView('second', 'work')

  applyView(state, second)
  const snapshotForFirst = stateForView(state, first)
  assert.equal(home(snapshotForFirst).activeItemId, 'board-1')

  applyView(state, first)
  assert.equal(home(state).activeItemId, 'board-1')
})

test('cascade clamps to the target display left and top edges too', () => {
  const rightDisplay = { x: 1920, y: 40, width: 1920, height: 1040 }
  assert.deepEqual(cascade({ x: 0, y: 0, width: 1200, height: 800 }, rightDisplay), { x: 1920, y: 40, width: 1200, height: 800 })
})

test('a detached tab opens in its own space, and a favorite stays in the origin space when profiles match', () => {
  const state = sidebar()
  state.profiles.push({ id: 'p2', name: 'Second', favorites: [tab('fav-second')] })
  state.profiles[0].favorites.push(tab('fav-first'))
  state.spaces.push({ id: 'personal', name: 'Personal', color: '#333', profileId: 'p2', pinned: [], today: [], splits: [] })
  home(state).pinned.push({ kind: 'canvas', id: 'board-1', name: 'Board', lastActive: 0 })

  assert.equal(targetSpaceForTab(state, 'jira', 'home'), 'work')
  assert.equal(targetSpaceForTab(state, 'mail', 'work'), 'home')
  assert.equal(targetSpaceForTab(state, 'fav-first', 'work'), 'work')
  assert.equal(targetSpaceForTab(state, 'fav-second', 'home'), 'personal')
  assert.equal(targetSpaceForTab(state, 'board-1', 'home'), undefined)
  assert.equal(targetSpaceForTab(state, 'missing', 'home'), undefined)
})

test('detaching a plain background tab leaves the origin window alone, while a tab in a hidden split is removed from that split', () => {
  const state = sidebar()
  home(state).activeItemId = 'mail'

  const plainBackground = detachedOriginState({
    space: home(state),
    tabId: 'news',
    visibleItems: spaceItems(state, home(state)),
    liveIds: new Set(['mail', 'news', 'docs']),
    shownElsewhere: new Set(),
    mru: ['mail', 'news', 'docs']
  })
  assert.equal(plainBackground.changed, false)
  assert.equal(plainBackground.activeItemId, 'mail')
  assert.deepEqual(plainBackground.splits, [])

  home(state).splits = [split('s1', 'news', 'docs')]
  const fromHiddenSplit = detachedOriginState({
    space: home(state),
    tabId: 'news',
    visibleItems: spaceItems(state, home(state)),
    liveIds: new Set(['mail', 'news', 'docs']),
    shownElsewhere: new Set(),
    mru: ['mail', 'news', 'docs']
  })
  assert.equal(fromHiddenSplit.changed, true)
  assert.equal(fromHiddenSplit.activeItemId, 'mail')
  assert.deepEqual(fromHiddenSplit.splits, [])
})

test('detaching the active tab picks a recent live tab that is not live in another window, or falls back cleanly', () => {
  const state = sidebar()
  home(state).activeItemId = 'news'

  const skipThirdWindow = detachedOriginState({
    space: home(state),
    tabId: 'news',
    visibleItems: spaceItems(state, home(state)),
    liveIds: new Set(['news', 'docs', 'mail']),
    shownElsewhere: new Set(['docs']),
    mru: ['news', 'docs', 'mail']
  })
  assert.equal(skipThirdWindow.changed, true)
  assert.equal(skipThirdWindow.activeItemId, 'mail')

  const noneAvailable = detachedOriginState({
    space: home(state),
    tabId: 'news',
    visibleItems: spaceItems(state, home(state)),
    liveIds: new Set(['news', 'docs']),
    shownElsewhere: new Set(['docs']),
    mru: ['news', 'docs']
  })
  assert.equal(noneAvailable.changed, true)
  assert.equal(noneAvailable.activeItemId, undefined)
})

test('detaching a tab from an active split dissolves a two-pane split to its partner and shrinks a three-pane split', () => {
  const state = sidebar()
  home(state).activeItemId = 'news'
  home(state).splits = [split('s1', 'news', 'docs')]

  const fromTwo = detachedOriginState({
    space: home(state),
    tabId: 'news',
    visibleItems: spaceItems(state, home(state)),
    liveIds: new Set(['news', 'docs']),
    shownElsewhere: new Set(),
    mru: ['news', 'docs']
  })
  assert.equal(fromTwo.changed, true)
  assert.equal(fromTwo.activeItemId, 'docs')
  assert.deepEqual(fromTwo.splits, [])

  const threePane: Split = { id: 's3', root: { dir: 'row', children: [{ itemId: 'mail' }, { itemId: 'news' }, { itemId: 'docs' }], sizes: [1 / 3, 1 / 3, 1 / 3] } }
  home(state).activeItemId = 'mail'
  home(state).splits = [threePane]

  const fromThreeInactivePane = detachedOriginState({
    space: home(state),
    tabId: 'news',
    visibleItems: spaceItems(state, home(state)),
    liveIds: new Set(['mail', 'news', 'docs']),
    shownElsewhere: new Set(),
    mru: ['mail', 'news', 'docs']
  })
  assert.equal(fromThreeInactivePane.changed, true)
  assert.equal(fromThreeInactivePane.activeItemId, 'mail')
  assert.equal(fromThreeInactivePane.splits.length, 1)
  assert.deepEqual(
    fromThreeInactivePane.splits[0].root.children.map((child) => ('itemId' in child ? child.itemId : '')),
    ['mail', 'docs']
  )
})
