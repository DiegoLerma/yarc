import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applySidebar, mergeMaps, settleSavedUrls, sidebarValues, stampChanges, type SidebarMap } from '../../src/main/sync/sidebar-map.ts'
import { foldLinkedSpaces, freshInstallLinks, hasOwnSidebar, linkProfiles, spaceLinking } from '../../src/main/sync/space-link.ts'
import { FIRST_SPACE } from '../../src/shared/colors.ts'
import type { PersistedState, PinnedFolder, PinnedNode, PinnedTab, Settings, Space } from '../../src/shared/types.ts'

let counter = 0
const newId = () => `id-${++counter}`

const SETTINGS = {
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
  adblock: true,
  adblockAllowlist: [],
  aiHints: true,
  aiHintsOff: [],
  aiHintsQuiet: [],
  autoUpdate: true,
  floatVideos: true,
  shortcuts: {},
  theme: 'system',
  appIcon: 'classic',
  reduceMotion: false,
  syncHistory: false,
  syncSpaces: true,
  syncReminderHidden: false,
  agentControl: false,
  agentPort: 47821,
  aiChatVisible: false,
  startSurfaceHidden: false,
  seaFollowsSun: false,
  readerTextSize: 19,
  readerSans: false
} satisfies Settings

function tab(id: string, url: string): PinnedTab {
  return { kind: 'tab', id, url, title: url, savedUrl: url, lastActive: 0 }
}

function folder(id: string, name: string, children: PinnedNode[]): PinnedFolder {
  return { kind: 'folder', id, name, open: true, children }
}

function space(id: string, name: string, pinned: PinnedNode[] = [], profileId = 'p1'): Space {
  return { id, name, color: '#123456', profileId, pinned, today: [], splits: [] }
}

function computer(spaces: Space[], profileKey = 'aaaaaaaaaaaaaaaa1111'): PersistedState {
  return {
    version: 1,
    profiles: [{ id: 'p1', name: 'Default', favorites: [], syncKey: profileKey }],
    spaces,
    activeSpaceId: spaces[0].id,
    settings: structuredClone(SETTINGS),
    archive: [],
    littleArc: { profileByHost: {} },
    windows: []
  }
}

/** One device's pass: take in what the others wrote, then add its own edits. */
function pass(state: PersistedState, base: SidebarMap, others: SidebarMap[], device: string, time: number, mac = true): SidebarMap {
  const merged = mergeMaps(stampChanges(base, sidebarValues(state, mac), device, { time }), ...others)
  applySidebar(state, merged, mac, newId)
  return stampChanges(merged, sidebarValues(state, mac), device, { time: time + 0.5 })
}

/** A computer joining: the synced sidebar and settings first, then whatever it has of its own. */
function join(state: PersistedState, synced: SidebarMap, device: string, time: number, mac = true): SidebarMap {
  applySidebar(state, synced, mac, newId)
  return stampChanges(synced, sidebarValues(state, mac), device, { time })
}

const urls = (nodes: PinnedNode[]): string[] => nodes.map((node) => (node.kind === 'tab' ? node.savedUrl! : node.kind === 'folder' ? `[${node.name}: ${urls(node.children).join(', ')}]` : node.name))

test('a computer with nothing of its own takes the synced spaces, pinned tabs and folders', () => {
  const laptop = computer([space('work', 'Work', [tab('t1', 'https://a.test/'), folder('f1', 'Docs', [tab('t2', 'https://b.test/')])])])
  const shared = pass(laptop, {}, [], 'laptop', 1)
  const desktop = computer([space('home', 'Home')])
  desktop.spaces = []
  join(desktop, shared, 'desktop', 2)
  assert.deepEqual(
    desktop.spaces.map((one) => one.name),
    ['Work']
  )
  assert.deepEqual(urls(desktop.spaces[0].pinned), ['https://a.test/', '[Docs: https://b.test/]'])
})

test('tabs pinned into the same folder on two computers at once both stay', () => {
  const start = computer([space('work', 'Work', [folder('f1', 'Docs', [tab('t1', 'https://a.test/')])])])
  const synced = pass(start, {}, [], 'one', 1)
  const one = structuredClone(start)
  const two = structuredClone(start)
  ;(one.spaces[0].pinned[0] as PinnedFolder).children.push(tab('t2', 'https://one.test/'))
  ;(two.spaces[0].pinned[0] as PinnedFolder).children.push(tab('t3', 'https://two.test/'))
  const fromOne = pass(one, synced, [], 'one', 10)
  const fromTwo = pass(two, synced, [], 'two', 11)
  pass(one, fromOne, [fromTwo], 'one', 12)
  pass(two, fromTwo, [fromOne], 'two', 13)
  assert.deepEqual(urls(one.spaces[0].pinned), urls(two.spaces[0].pinned))
  assert.deepEqual(urls(one.spaces[0].pinned), ['[Docs: https://a.test/, https://two.test/, https://one.test/]'])
})

test('an unpinned tab goes on the other computer too, and its open page there is kept as long as it stays', () => {
  const one = computer([space('work', 'Work', [tab('t1', 'https://a.test/'), tab('t2', 'https://b.test/')])])
  const synced = pass(one, {}, [], 'one', 1)
  const two = computer([space('work', 'Work')])
  two.spaces = []
  const joined = join(two, synced, 'two', 2)
  const kept = two.spaces[0].pinned[1]
  one.spaces[0].pinned.splice(0, 1)
  const edit = pass(one, synced, [], 'one', 3)
  pass(two, joined, [edit], 'two', 4)
  assert.deepEqual(urls(two.spaces[0].pinned), ['https://b.test/'])
  assert.equal(two.spaces[0].pinned[0], kept)
})

test('the newer edit wins: a rename after the other computer moved the tab keeps both', () => {
  const start = computer([space('work', 'Work', [tab('t1', 'https://a.test/'), folder('f1', 'Docs', [])])])
  const synced = pass(start, {}, [], 'one', 1)
  const one = structuredClone(start)
  const two = structuredClone(start)
  const moved = one.spaces[0].pinned.shift()!
  ;(one.spaces[0].pinned[0] as PinnedFolder).children.push(moved)
  const fromOne = pass(one, synced, [], 'one', 10)
  ;(two.spaces[0].pinned[1] as PinnedFolder).name = 'Papers'
  const fromTwo = pass(two, synced, [], 'two', 11)
  pass(two, fromTwo, [fromOne], 'two', 12)
  assert.deepEqual(urls(two.spaces[0].pinned), ['[Papers: https://a.test/]'])
})

test('canvases and Today tabs stay on their own computer and keep their place', () => {
  const one = computer([space('work', 'Work', [tab('t1', 'https://a.test/')])])
  const synced = pass(one, {}, [], 'one', 1)
  const two = structuredClone(one)
  two.spaces[0].pinned.unshift({ kind: 'canvas', id: 'c1', name: 'Board', lastActive: 0 })
  two.spaces[0].today.push({ id: 'today', url: 'https://t.test/', title: '', lastActive: 0 })
  one.spaces[0].pinned.push(tab('t2', 'https://b.test/'))
  const edit = pass(one, synced, [], 'one', 2)
  const fromTwo = pass(two, synced, [edit], 'two', 3)
  assert.deepEqual(urls(two.spaces[0].pinned), ['Board', 'https://a.test/', 'https://b.test/'])
  assert.equal(two.spaces[0].today.length, 1)
  assert.ok(!Object.keys(fromTwo).some((key) => key.includes('c1') || key.includes('today')))
})

test('a space deleted on one computer goes on the other; a new one arrives with its profile', () => {
  const one = computer([space('work', 'Work'), space('home', 'Home')])
  const synced = pass(one, {}, [], 'one', 1)
  const two = structuredClone(one)
  one.spaces = one.spaces.filter((other) => other.id !== 'home')
  one.profiles.push({ id: 'p2', name: 'School', favorites: [], syncKey: 'bbbbbbbbbbbbbbbb2222' })
  one.spaces.push(space('school', 'School', [], 'p2'))
  const edit = pass(one, synced, [], 'one', 2)
  pass(two, synced, [edit], 'two', 3)
  assert.deepEqual(
    two.spaces.map((other) => other.name),
    ['Work', 'School']
  )
  const school = two.profiles.find((profile) => profile.syncKey === 'bbbbbbbbbbbbbbbb2222')
  assert.equal(school?.name, 'School')
  assert.equal(two.spaces[1].profileId, school?.id)
})

test('spaces put in another order on one computer take that order on the other, where a new space keeps it', () => {
  const one = computer([space('work', 'Work'), space('home', 'Home'), space('travel', 'Travel')])
  const synced = pass(one, {}, [], 'one', 1)
  const two = structuredClone(one)
  const names = (state: PersistedState) => state.spaces.map(({ name }) => name)
  one.spaces.push(one.spaces.shift()!)
  const reordered = pass(one, synced, [], 'one', 2)
  const taken = pass(two, synced, [reordered], 'two', 3)
  assert.deepEqual(names(two), ['Home', 'Travel', 'Work'])
  two.spaces.push(space('hobby', 'Hobby'))
  pass(one, reordered, [pass(two, taken, [reordered], 'two', 4)], 'one', 5)
  assert.deepEqual(names(one), ['Home', 'Travel', 'Work', 'Hobby'])
})

test('the space background follows changes from Sea to Harbour and back to a colour on the other computer', () => {
  const one = computer([space('work', 'Work')])
  const synced = pass(one, {}, [], 'one', 1)
  const two = structuredClone(one)
  one.spaces[0].background = 'sea'
  const toSea = pass(one, synced, [], 'one', 2)
  const twoAfterSea = pass(two, synced, [toSea], 'two', 3)
  assert.equal(two.spaces[0].background, 'sea')
  one.spaces[0].background = 'harbour'
  const toHarbour = pass(one, toSea, [], 'one', 4)
  const twoAfterHarbour = pass(two, twoAfterSea, [toHarbour], 'two', 5)
  assert.equal(two.spaces[0].background, 'harbour')
  one.spaces[0].background = undefined
  const toColour = pass(one, toHarbour, [], 'one', 6)
  pass(two, twoAfterHarbour, [toColour], 'two', 7)
  assert.equal(two.spaces[0].background, undefined)
})

test('a space written by an older YARC, which knows no background, keeps the Sea here', () => {
  const here = computer([{ ...space('work', 'Work'), background: 'sea' }])
  const entry = (value: unknown) => ({ time: 5, device: 'older', value })
  const map: SidebarMap = {
    'profile/aaaaaaaaaaaaaaaa1111': entry({ name: 'Default' }),
    spaces: entry(['work']),
    'space/work': entry({ name: 'Renamed', emoji: null, color: '#123456', color2: null, appearance: null, profile: 'aaaaaaaaaaaaaaaa1111' })
  }
  applySidebar(here, map, true, newId)
  assert.equal(here.spaces[0].name, 'Renamed')
  assert.equal(here.spaces[0].background, 'sea')
})

test('favorites sync per profile, settings sync, and shortcuts only between the same kind of computer', () => {
  const mac = computer([space('work', 'Work')])
  mac.profiles[0].favorites.push({ id: 'fav', url: 'https://mail.test/', title: 'Mail', savedUrl: 'https://mail.test/', lastActive: 0 })
  mac.settings.searchEngine = 'kagi'
  mac.settings.shortcuts = { newTab: ['Cmd+K'] } as Settings['shortcuts']
  const synced = pass(mac, {}, [], 'mac', 1, true)
  const windows = computer([space('work', 'Work')])
  join(windows, synced, 'windows', 2, false)
  assert.equal(windows.profiles[0].favorites[0]?.savedUrl, 'https://mail.test/')
  assert.equal(windows.settings.searchEngine, 'kagi')
  assert.deepEqual(windows.settings.shortcuts, {})
})

test('a page title change is sent once, not on every navigation', () => {
  const one = computer([space('work', 'Work', [tab('t1', 'https://a.test/')])])
  const synced = pass(one, {}, [], 'one', 1)
  ;(one.spaces[0].pinned[0] as PinnedTab).title = 'Something else'
  const again = pass(one, synced, [], 'one', 2)
  assert.equal(again['look/t1'], synced['look/t1'])
})

test('linking folds a space here into the synced one without adding a pinned tab or folder twice', () => {
  const laptop = computer([space('work', 'Work', [tab('t1', 'https://a.test/'), folder('f1', 'Docs', [tab('t2', 'https://b.test/')])])])
  const synced = pass(laptop, {}, [], 'laptop', 1)
  const desktop = computer([space('mine', 'work ', [tab('x1', 'https://a.test/'), folder('x2', 'Docs', [tab('x3', 'https://c.test/')]), tab('x4', 'https://d.test/')]), space('other', 'Other')], 'cccccccccccccccc3333')
  desktop.windows.push({ id: 'w', activeSpaceId: 'mine', selected: {}, splits: {}, sidebarVisible: true })
  desktop.archive.push({ id: 'old', url: 'https://old.test/', title: '', spaceId: 'mine', archivedAt: 0 })
  assert.ok(hasOwnSidebar(desktop))
  const linking = spaceLinking(desktop, synced)
  assert.deepEqual(linking.suggested, { mine: 'work' })
  assert.equal(linking.synced[0].pinned, 2)
  linkProfiles(desktop, synced, linking.suggested)
  assert.equal(desktop.profiles[0].syncKey, 'aaaaaaaaaaaaaaaa1111')
  applySidebar(desktop, synced, true, newId)
  const dropped = foldLinkedSpaces(desktop, linking.suggested)
  assert.deepEqual(
    desktop.spaces.map((one) => one.id),
    ['work', 'other']
  )
  assert.deepEqual(urls(desktop.spaces[0].pinned), ['https://a.test/', '[Docs: https://b.test/, https://c.test/]', 'https://d.test/'])
  assert.deepEqual(dropped, ['x1'])
  assert.equal(desktop.windows[0].activeSpaceId, 'work')
  assert.equal(desktop.archive[0].spaceId, 'work')
})

test('a new install has nothing of its own to link, but a renamed or recoloured first space does', () => {
  const fresh = computer([{ ...space('home', FIRST_SPACE.name), ...FIRST_SPACE }])
  assert.equal(hasOwnSidebar(fresh), false)
  fresh.spaces[0].name = 'Mine'
  assert.equal(hasOwnSidebar(fresh), true)
})

test('two folders moved into each other on two computers at once both stay, with what is in them', () => {
  const start = computer([space('work', 'Work', [folder('f', 'F', [tab('t1', 'https://a.test/')]), folder('g', 'G', [tab('t2', 'https://b.test/')])])])
  const synced = pass(start, {}, [], 'one', 1)
  const one = structuredClone(start)
  const two = structuredClone(start)
  const [folderF, folderG] = one.spaces[0].pinned as PinnedFolder[]
  folderG.children.push(folderF)
  one.spaces[0].pinned = [folderG]
  const [otherF, otherG] = two.spaces[0].pinned as PinnedFolder[]
  otherF.children.push(otherG)
  two.spaces[0].pinned = [otherF]
  const fromOne = pass(one, synced, [], 'one', 10)
  const fromTwo = pass(two, synced, [], 'two', 11)
  pass(one, fromOne, [fromTwo], 'one', 12)
  const everything = urls(one.spaces[0].pinned).join(' ')
  for (const part of ['F:', 'G:', 'https://a.test/', 'https://b.test/']) assert.ok(everything.includes(part), `${part} in ${everything}`)
})

test('what is inside two folders moved into each other stays inside them, whatever its id', () => {
  const start = computer([space('work', 'Work', [folder('m', 'F', [tab('a', 'https://a.test/')]), folder('n', 'G', [])])])
  const synced = pass(start, {}, [], 'one', 1)
  const one = structuredClone(start)
  const two = structuredClone(start)
  const [folderF, folderG] = one.spaces[0].pinned as PinnedFolder[]
  folderG.children.push(folderF)
  one.spaces[0].pinned = [folderG]
  const [otherF, otherG] = two.spaces[0].pinned as PinnedFolder[]
  otherF.children.push(otherG)
  two.spaces[0].pinned = [otherF]
  const fromOne = pass(one, synced, [], 'one', 10)
  const fromTwo = pass(two, synced, [], 'two', 11)
  pass(one, fromOne, [fromTwo], 'one', 12)
  assert.ok(!one.spaces[0].pinned.some((node) => node.id === 'a'), urls(one.spaces[0].pinned).join(' '))
  assert.ok(urls(one.spaces[0].pinned).join(' ').includes('[F: https://a.test/'), urls(one.spaces[0].pinned).join(' '))
})

test('a tab made a favorite on one computer and unpinned into Today on the other ends up in one place', () => {
  const start = computer([space('work', 'Work', [tab('x', 'https://x.test/')])])
  const synced = pass(start, {}, [], 'one', 1)
  const one = structuredClone(start)
  const two = structuredClone(start)
  one.spaces[0].pinned = []
  one.profiles[0].favorites.push({ id: 'x', url: 'https://x.test/', title: '', savedUrl: 'https://x.test/', lastActive: 0 })
  two.spaces[0].pinned = []
  two.spaces[0].today.push({ id: 'x', url: 'https://x.test/', title: '', lastActive: 0 })
  const fromOne = pass(one, synced, [], 'one', 10)
  pass(two, synced, [fromOne], 'two', 11)
  assert.deepEqual(two.profiles[0].favorites.map((favorite) => favorite.id), ['x'])
  assert.deepEqual(two.spaces[0].today, [])
})

test('a Mac and a Windows computer leave each other’s shortcuts alone', () => {
  const mac = computer([space('work', 'Work')])
  mac.settings.shortcuts = { newTab: ['Cmd+K'] } as Settings['shortcuts']
  const fromMac = pass(mac, {}, [], 'mac', 1, true)
  const windows = computer([space('work', 'Work')])
  const fromWindows = join(windows, fromMac, 'windows', 2, false)
  const again = pass(windows, fromWindows, [], 'windows', 3, false)
  assert.equal(again['setting/shortcuts/mac'], fromMac['setting/shortcuts/mac'])
})

test('a linked space keeps the tab and split each window had selected in it', () => {
  const laptop = computer([space('work', 'Work')])
  const synced = pass(laptop, {}, [], 'laptop', 1)
  const desktop = computer([space('mine', 'Work', [tab('x1', 'https://x.test/')]), space('other', 'Other')], 'cccccccccccccccc3333')
  const split = { id: 'split', root: { dir: 'row' as const, children: [{ itemId: 'x1' }, { itemId: 'x2' }], sizes: [0.5, 0.5] } }
  desktop.windows.push({ id: 'w', activeSpaceId: 'mine', selected: { mine: 'x1' }, splits: { mine: [split] }, sidebarVisible: true })
  applySidebar(desktop, synced, true, newId)
  foldLinkedSpaces(desktop, { mine: 'work' })
  assert.deepEqual(desktop.windows[0].selected, { work: 'x1' })
  assert.deepEqual(desktop.windows[0].splits, { work: [split] })
})

test('a pinned tab without a saved address syncs the one it was pinned with, not where it was browsed to', () => {
  const one = computer([space('work', 'Work', [{ kind: 'tab', id: 't1', url: 'https://a.test/', title: '', lastActive: 0 }])])
  assert.equal(settleSavedUrls(one), true)
  const synced = pass(one, {}, [], 'one', 1)
  ;(one.spaces[0].pinned[0] as PinnedTab).url = 'https://a.test/somewhere-else'
  const again = pass(one, synced, [], 'one', 2)
  assert.equal(again['node/t1'], synced['node/t1'])
})

test('a tab moved on one computer while the other made it a favorite stays one pinned tab', () => {
  const start = computer([space('work', 'Work', [tab('x', 'https://x.test/'), tab('y', 'https://y.test/')])])
  const synced = pass(start, {}, [], 'one', 1)
  const one = structuredClone(start)
  const two = structuredClone(start)
  const [favorite] = one.spaces[0].pinned.splice(0, 1)
  one.profiles[0].favorites.push({ id: 'x', url: 'https://x.test/', title: '', savedUrl: (favorite as PinnedTab).savedUrl, lastActive: 0 })
  two.spaces[0].pinned.reverse()
  ;(two.spaces[0].pinned[1] as PinnedTab).savedTitle = 'Renamed'
  const fromOne = pass(one, synced, [], 'one', 10)
  const fromTwo = pass(two, synced, [], 'two', 11)
  pass(one, fromOne, [fromTwo], 'one', 12)
  const pinned = one.spaces[0].pinned.find((node) => node.id === 'x')
  assert.equal(pinned?.kind, 'tab')
  assert.deepEqual(one.profiles[0].favorites.map((item) => item.id), [])
})

test('a tab under a live folder whose parent was deleted elsewhere is kept, whatever its id', () => {
  const here = computer([space('work', 'Work')])
  const entry = (value: unknown) => ({ time: 5, device: 'other', value })
  const map: SidebarMap = {
    'profile/aaaaaaaaaaaaaaaa1111': entry({ name: 'Default' }),
    spaces: entry(['work']),
    'space/work': entry({ name: 'Work', emoji: null, color: '#123456', color2: null, appearance: null, profile: 'aaaaaaaaaaaaaaaa1111' }),
    'node/gone': entry(null),
    'node/live': entry({ kind: 'folder', parent: 'gone', name: 'Feed', live: { kind: 'feed', url: 'https://feed.test/' } }),
    'node/a': entry({ kind: 'tab', parent: 'live', url: 'https://a.test/', title: null })
  }
  applySidebar(here, map, true, newId)
  const placedIds = here.spaces[0].pinned.map((node) => node.id)
  assert.ok(placedIds.includes('live') && placedIds.includes('a'), placedIds.join(' '))
})

test('Reduce motion syncs from another computer and ignores non-boolean values', () => {
  const laptop = computer([space('work', 'Work')])
  laptop.settings.reduceMotion = true
  const synced = pass(laptop, {}, [], 'laptop', 1)
  const desktop = computer([space('work', 'Work')])
  applySidebar(desktop, synced, true, newId)
  assert.equal(desktop.settings.reduceMotion, true)

  const invalid: SidebarMap = { ...synced, 'setting/reduceMotion': { time: 2, device: 'other', value: 'yes' } }
  const clean = computer([space('work', 'Work')])
  applySidebar(clean, invalid, true, newId)
  assert.equal(clean.settings.reduceMotion, false)
})

test('Gallery syncs the chosen coast and daily shuffle but keeps a personal picture on its computer', () => {
  const one = computer([space('work', 'Work')])
  const two = structuredClone(one)
  const synced = pass(one, {}, [], 'one', 1)
  one.spaces[0].background = 'gallery'
  one.spaces[0].gallery = 'amalfi'
  const fixed = pass(one, synced, [], 'one', 2)
  const received = pass(two, synced, [fixed], 'two', 3)
  assert.equal(two.spaces[0].gallery, 'amalfi')
  one.spaces[0].gallery = 'daily'
  const daily = pass(one, fixed, [], 'one', 4)
  const shuffled = pass(two, received, [daily], 'two', 5)
  assert.equal(two.spaces[0].gallery, 'daily')

  const photo = { local: 'private-photo', dark: true }
  one.spaces[0].gallery = photo
  const local = pass(one, daily, [], 'one', 6)
  assert.ok(!JSON.stringify(local).includes(photo.local))
  assert.deepEqual(one.spaces[0].gallery, photo)
  const fallback = pass(two, shuffled, [local], 'two', 7)
  assert.equal(two.spaces[0].gallery, 'daily')
  assert.deepEqual(local, daily)
  two.spaces[0].name = 'Renamed'
  const renamed = pass(two, fallback, [], 'two', 8)
  pass(one, local, [renamed], 'one', 9)
  assert.equal(one.spaces[0].name, 'Renamed')
  assert.deepEqual(one.spaces[0].gallery, photo)
})

test('renaming a space on a client without Gallery keeps the chosen coast or shuffle here', () => {
  const entry = (value: unknown) => ({ time: 5, device: 'older', value })
  const map: SidebarMap = {
    'profile/aaaaaaaaaaaaaaaa1111': entry({ name: 'Default' }),
    spaces: entry(['work']),
    'space/work': entry({ name: 'Renamed', color: '#123456', background: 'gallery', profile: 'aaaaaaaaaaaaaaaa1111' })
  }
  for (const gallery of ['daily', 'vik'] as const) {
    const here = computer([{ ...space('work', 'Work'), background: 'gallery', gallery }])
    applySidebar(here, map, true, newId)
    assert.equal(here.spaces[0].name, 'Renamed')
    assert.equal(here.spaces[0].gallery, gallery)
  }
})

test('an older client rewriting space records cannot reset the coast for a third computer', () => {
  const one = computer([{ ...space('work', 'Work'), background: 'gallery', gallery: 'amalfi' }])
  const shared = pass(one, {}, [], 'one', 1)
  // Older versions only know the background. They preserve settings they do not recognise.
  const old = { ...shared, 'space/work': { time: 2, device: 'old', value: {
    name: 'Renamed', emoji: null, color: '#123456', color2: null, appearance: null,
    background: 'gallery', profile: 'aaaaaaaaaaaaaaaa1111'
  } } }
  const stable = pass(one, shared, [old], 'one', 3)
  assert.deepEqual(stable, old)
  const third = computer([space('work', 'Work')])
  assert.deepEqual(join(third, stable, 'third', 4), stable)
  assert.equal(third.spaces[0].gallery, 'amalfi')
  assert.deepEqual(pass(third, stable, [], 'third', 5), stable)
  third.spaces[0].background = 'sea'
  const changed = pass(third, stable, [], 'third', 6)
  assert.equal(changed['setting/gallery/work'].value, null)
  pass(one, stable, [changed], 'one', 7)
  assert.equal(one.spaces[0].gallery, undefined)
})

test('linking Personal spaces with different IDs keeps each computer’s own picture', () => {
  const personal = (id: string) => computer([{
    ...space(id, FIRST_SPACE.name), ...FIRST_SPACE, background: 'gallery', gallery: { local: 'photo-' + id, dark: false }
  }])
  const laptop = personal('laptop')
  const desktop = personal('desktop')
  const synced = pass(laptop, {}, [], 'laptop', 1)
  const links = freshInstallLinks(desktop, synced)
  linkProfiles(desktop, synced, links)
  applySidebar(desktop, synced, true, newId)
  foldLinkedSpaces(desktop, links)
  assert.equal(desktop.spaces.length, 1)
  assert.equal(desktop.spaces[0].id, 'laptop')
  assert.deepEqual(desktop.spaces[0].gallery, { local: 'photo-desktop', dark: false })
  const merged = pass(desktop, synced, [], 'desktop', 2)
  assert.ok(!JSON.stringify(merged).includes('photo-'))
  assert.deepEqual(merged, synced)
})

test('a local photo never replaces a synced coast, even if the other computer changes coasts', () => {
  const one = computer([{ ...space('work', 'Work'), background: 'gallery', gallery: 'nordland' }])
  const two = structuredClone(one)
  const start = pass(one, {}, [], 'one', 1)
  const photo = { local: 'private', dark: false }
  one.spaces[0].gallery = photo
  const local = pass(one, start, [], 'one', 2)
  assert.deepEqual(local, start)
  const remote = pass(two, start, [local], 'two', 3)
  assert.equal(two.spaces[0].gallery, 'nordland')
  two.spaces[0].gallery = 'vik'
  const changed = pass(two, remote, [], 'two', 4)
  const merged = pass(one, local, [changed], 'one', 5)
  assert.deepEqual(one.spaces[0].gallery, photo)
  assert.equal(merged['setting/gallery/work'].value, 'vik')
})
