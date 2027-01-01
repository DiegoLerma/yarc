import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { arrangementOf, sameArrangement, takeBack, type SidebarStep } from '../../src/shared/sidebar-undo.ts'
import type { PersistedState, PinnedFolder, PinnedTab, TabItem } from '../../src/shared/types.ts'

const tab = (id: string): TabItem => ({ id, url: `https://${id}.example`, title: id, lastActive: 0 })
const pinned = (id: string): PinnedTab => ({ ...tab(id), kind: 'tab', savedUrl: `https://${id}.example` })
const folder = (id: string, children: PinnedTab[]): PinnedFolder => ({ kind: 'folder', id, name: id, open: true, children })

/** Home: a Reading folder (blog, paper) pinned, and news, docs and mail in Today. Work: jira in Today. One favorite, chat. */
function sidebar(): PersistedState {
  return {
    version: 1,
    profiles: [{ id: 'p', name: 'Default', favorites: [tab('chat')] }],
    spaces: [
      { id: 'home', name: 'Home', color: '#fff', profileId: 'p', pinned: [folder('reading', [pinned('blog'), pinned('paper')])], today: [tab('news'), tab('docs'), tab('mail')], splits: [] },
      { id: 'work', name: 'Work', color: '#000', profileId: 'p', pinned: [], today: [tab('jira')], splits: [] }
    ],
    activeSpaceId: 'home',
    settings: { sidebarVisible: true } as PersistedState['settings'],
    archive: [],
    littleArc: { profileByHost: {} },
    windows: []
  }
}

const home = (state: PersistedState) => state.spaces[0]
const work = (state: PersistedState) => state.spaces[1]
const ids = (items: { id: string }[]) => items.map((item) => item.id)

function changed(state: PersistedState, change: () => void): SidebarStep {
  const before = arrangementOf(state)
  change()
  return { before, after: arrangementOf(state) }
}

describe('undoing a change to the sidebar', () => {
  test('a closed tab comes back where it was', () => {
    const state = sidebar()
    const closing = changed(state, () => home(state).today.splice(1, 1))

    assert.deepEqual(takeBack(state, closing), { cameBack: ['docs'], left: [] })
    assert.deepEqual(ids(home(state).today), ['news', 'docs', 'mail'])
  })

  test('clearing Today is undone: every tab is back, in order', () => {
    const state = sidebar()
    const clearing = changed(state, () => (home(state).today = []))

    takeBack(state, clearing)
    assert.deepEqual(ids(home(state).today), ['news', 'docs', 'mail'])
  })

  test('a tab opened after the change stays, on top', () => {
    const state = sidebar()
    const closing = changed(state, () => home(state).today.splice(1, 1))
    home(state).today.unshift(tab('search'))

    takeBack(state, closing)
    assert.deepEqual(ids(home(state).today), ['search', 'news', 'docs', 'mail'])
  })

  test('a tab that was moved goes back to its place, on the page it is on now', () => {
    const state = sidebar()
    const moving = changed(state, () => home(state).today.push(home(state).today.shift()!))
    home(state).today[2].url = 'https://news.example/today'

    takeBack(state, moving)
    assert.deepEqual(ids(home(state).today), ['news', 'docs', 'mail'])
    assert.equal(home(state).today[0].url, 'https://news.example/today')
  })

  test('an unpinned tab is pinned again, in its folder, with the address it goes home to', () => {
    const state = sidebar()
    const reading = home(state).pinned[0] as PinnedFolder
    const unpinning = changed(state, () => home(state).today.unshift(tab(reading.children.shift()!.id)))

    takeBack(state, unpinning)
    assert.deepEqual((home(state).pinned[0] as PinnedFolder).children.map((node) => [node.id, 'savedUrl' in node && node.savedUrl]), [['blog', 'https://blog.example'], ['paper', 'https://paper.example']])
    assert.deepEqual(ids(home(state).today), ['news', 'docs', 'mail'])
  })

  test('a deleted folder comes back around its tabs', () => {
    const state = sidebar()
    const deleting = changed(state, () => (home(state).pinned = (home(state).pinned[0] as PinnedFolder).children))

    takeBack(state, deleting)
    assert.deepEqual(ids(home(state).pinned), ['reading'])
    assert.deepEqual(ids((home(state).pinned[0] as PinnedFolder).children), ['blog', 'paper'])
  })

  test('a folder the change made goes away again', () => {
    const state = sidebar()
    const adding = changed(state, () => home(state).pinned.unshift(folder('later', [])))

    assert.deepEqual(takeBack(state, adding), { cameBack: [], left: ['later'] })
    assert.deepEqual(ids(home(state).pinned), ['reading'])
  })

  test('a tab moved to another space goes back to the space it came from', () => {
    const state = sidebar()
    const moving = changed(state, () => work(state).today.unshift(home(state).today.shift()!))

    takeBack(state, moving)
    assert.deepEqual(ids(home(state).today), ['news', 'docs', 'mail'])
    assert.deepEqual(ids(work(state).today), ['jira'])
  })

  test('a tab made a favorite is a Today tab again', () => {
    const state = sidebar()
    const favoriting = changed(state, () => state.profiles[0].favorites.push(home(state).today.pop()!))

    takeBack(state, favoriting)
    assert.deepEqual(ids(state.profiles[0].favorites), ['chat'])
    assert.deepEqual(ids(home(state).today), ['news', 'docs', 'mail'])
  })

  test('a tab that went away since, for another reason, stays away', () => {
    const state = sidebar()
    const closing = changed(state, () => home(state).today.splice(1, 1))
    home(state).today.pop()

    assert.deepEqual(takeBack(state, closing).cameBack, ['docs'])
    assert.deepEqual(ids(home(state).today), ['news', 'docs'])
  })

  test('a space deleted since is left alone, and the rest is still put back', () => {
    const state = sidebar()
    const closing = changed(state, () => {
      home(state).today.splice(1, 1)
      work(state).today = []
    })
    state.spaces.pop()

    assert.deepEqual(takeBack(state, closing).cameBack, ['docs'])
    assert.deepEqual(ids(state.spaces), ['home'])
  })

  test('a space that was moved goes back to its place, and one made since stays where it is', () => {
    const state = sidebar()
    const moving = changed(state, () => state.spaces.reverse())
    state.spaces.push({ ...work(state), id: 'travel', name: 'Travel', today: [] })

    takeBack(state, moving)
    assert.deepEqual(ids(state.spaces), ['home', 'work', 'travel'])
  })

  test('undoing a closed tab leaves the spaces in the order they were put in since', () => {
    const state = sidebar()
    const closing = changed(state, () => home(state).today.splice(1, 1))
    state.spaces.reverse()

    takeBack(state, closing)
    assert.deepEqual(ids(state.spaces), ['work', 'home'])
  })

  test('undoing Close Group or Ungroup restores the group title, colour and member groupIds', () => {
    const state = sidebar()
    home(state).groups = [{ id: 'grp-1', title: 'Claude', color: 'orange', collapsed: false }]
    home(state).today[0].groupId = 'grp-1'
    home(state).today[1].groupId = 'grp-1'

    const closingGroup = changed(state, () => {
      home(state).today = home(state).today.filter((item) => item.groupId !== 'grp-1')
      delete home(state).groups
    })
    assert.equal(sameArrangement(closingGroup.before, closingGroup.after), false)
    assert.deepEqual(takeBack(state, closingGroup), { cameBack: ['news', 'docs'], left: [] })
    assert.deepEqual(home(state).groups, [{ id: 'grp-1', title: 'Claude', color: 'orange', collapsed: false }])
    assert.deepEqual(
      home(state).today.map((item) => [item.id, item.groupId]),
      [
        ['news', 'grp-1'],
        ['docs', 'grp-1'],
        ['mail', undefined]
      ]
    )

    const ungrouping = changed(state, () => {
      for (const item of home(state).today) delete item.groupId
      delete home(state).groups
    })
    assert.equal(sameArrangement(ungrouping.before, ungrouping.after), false)
    takeBack(state, ungrouping)
    assert.deepEqual(home(state).groups, [{ id: 'grp-1', title: 'Claude', color: 'orange', collapsed: false }])
    assert.deepEqual(
      home(state).today.map((item) => [item.id, item.groupId]),
      [
        ['news', 'grp-1'],
        ['docs', 'grp-1'],
        ['mail', undefined]
      ]
    )
  })

  test('undoing an earlier ungroup keeps same-space later groups and strips cross-space groupIds when returning a moved tab', () => {
    const state = sidebar()
    home(state).groups = [{ id: 'grp-1', title: 'Old', color: 'blue', collapsed: false }]
    home(state).today[0].groupId = 'grp-1'

    const ungrouping = changed(state, () => {
      delete home(state).today[0].groupId
      delete home(state).groups
    })

    // Afterwards, an extension groups docs and moves jira from Work into Home under grp-2.
    const moved = work(state).today.shift()!
    moved.groupId = 'grp-2'
    home(state).today[1].groupId = 'grp-2'
    home(state).today.splice(2, 0, moved)
    home(state).groups = [{ id: 'grp-2', title: 'Claude', color: 'orange', collapsed: false }]

    takeBack(state, ungrouping)

    assert.deepEqual(ids(work(state).today), ['jira'])
    assert.equal(work(state).today[0].groupId, undefined)
    assert.equal(work(state).groups, undefined)
    assert.deepEqual(ids(home(state).today), ['news', 'docs', 'mail'])
    assert.equal(home(state).today.find((item) => item.id === 'news')?.groupId, 'grp-1')
    assert.equal(home(state).today.find((item) => item.id === 'docs')?.groupId, 'grp-2')
    assert.deepEqual(
      home(state).groups?.map((group) => group.id).sort(),
      ['grp-1', 'grp-2']
    )
  })

  test('undoing after moving a tab out of a space that was later deleted does not duplicate the tab', () => {
    const state = sidebar()
    const closing = changed(state, () => home(state).today.splice(1, 1))
    const moving = changed(state, () => home(state).today.unshift(work(state).today.shift()!))
    // Deleting Work leaves jira only in Home; undoing both steps must never duplicate jira.
    state.spaces.pop()

    takeBack(state, moving)
    assert.deepEqual(ids(home(state).today), ['jira', 'news', 'mail'])

    takeBack(state, closing)
    assert.deepEqual(ids(home(state).today), ['jira', 'news', 'docs', 'mail'])
  })
})

describe('what counts as a change to the sidebar', () => {
  test('a page loading or its title changing moves nothing', () => {
    const state = sidebar()
    const loading = changed(state, () => Object.assign(home(state).today[0], { url: 'https://news.example/today', title: 'Today’s news' }))
    assert.equal(sameArrangement(loading.before, loading.after), true)
  })

  test('reordering tabs, renaming a folder and moving a space are changes', () => {
    const state = sidebar()
    const reordering = changed(state, () => home(state).today.reverse())
    const renaming = changed(state, () => ((home(state).pinned[0] as PinnedFolder).name = 'To read'))
    const movingSpace = changed(state, () => state.spaces.reverse())
    assert.equal(sameArrangement(reordering.before, reordering.after), false)
    assert.equal(sameArrangement(renaming.before, renaming.after), false)
    assert.equal(sameArrangement(movingSpace.before, movingSpace.after), false)
  })
})
