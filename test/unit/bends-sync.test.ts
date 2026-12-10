import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeMaps, sidebarValues, stampChanges, syncedBends, type SidebarMap } from '../../src/main/sync/sidebar-map.ts'
import { newBend, validBend, type Bend } from '../../src/shared/bends.ts'
import { syncExposure } from '../../src/shared/sync.ts'
import type { PersistedState } from '../../src/shared/types.ts'

const NOTHING_ELSE = { profiles: [], spaces: [], settings: {} } as unknown as PersistedState

interface Computer {
  name: string
  bends: Bend[]
  known: SidebarMap
}

const computer = (name: string, bends: Bend[] = []): Computer => ({ name, bends, known: {} })

function sync(here: Computer, others: SidebarMap[], time: number): SidebarMap {
  const merged = mergeMaps(stampChanges(here.known, sidebarValues(NOTHING_ELSE, true, here.bends), here.name, { time }), ...others)
  const { bends, deleted } = syncedBends(merged)
  here.bends = [...here.bends.filter((bend) => !deleted.includes(bend.id) && !bends.some((synced) => synced.id === bend.id)), ...bends]
  here.known = stampChanges(merged, sidebarValues(NOTHING_ELSE, true, here.bends), here.name, { time: time + 0.5 })
  return here.known
}

const calm: Bend = validBend({ ...newBend('calm', 'trailhead.test', 1), name: 'Calm Trailhead', css: 'article { max-width: 62ch }', script: { code: 'next()', runAt: 'ready', on: true }, when: { spaces: ['personal'] } })!
const names = (owner: Computer) => owner.bends.map((bend) => bend.name)

test('a Bend made on one computer arrives whole on the other: sites, conditions, look, zaps, styles and script', () => {
  const laptop = computer('laptop', [calm])
  const desktop = computer('desktop')
  const fromLaptop = sync(laptop, [], 1)
  assert.deepEqual(fromLaptop['bend/calm'].value, calm)
  sync(desktop, [fromLaptop], 2)
  assert.deepEqual(desktop.bends, [calm])
})

test('whether a script runs on a computer is not in what syncs', () => {
  const record = JSON.stringify(sync(computer('laptop', [calm]), [], 1))
  assert.equal(record.includes('scripts'), false)
  assert.deepEqual(calm.script, { code: 'next()', runAt: 'ready', on: true }, 'only what the author meant travels')
})

test('the newest change to a Bend wins, and other Bends are left alone', () => {
  const laptop = computer('laptop', [calm, { ...newBend('wide', 'tally.test', 2), name: 'Wide tables' }])
  const desktop = computer('desktop')
  sync(desktop, [sync(laptop, [], 1)], 2)
  laptop.bends[0] = { ...calm, name: 'Calmer Trailhead' }
  const laptopSecond = sync(laptop, [], 10)
  desktop.bends = desktop.bends.map((bend) => (bend.id === 'calm' ? { ...bend, name: 'Quiet Trailhead' } : bend))
  const desktopSecond = sync(desktop, [laptopSecond], 20)
  sync(laptop, [desktopSecond], 30)
  assert.deepEqual(names(laptop).sort(), ['Quiet Trailhead', 'Wide tables'])
  assert.deepEqual(names(desktop).sort(), ['Quiet Trailhead', 'Wide tables'])
})

test('a deleted Bend goes on the other computer too, and doesn’t come back from it', () => {
  const laptop = computer('laptop', [calm])
  const desktop = computer('desktop')
  const first = sync(laptop, [], 1)
  const desktopFirst = sync(desktop, [first], 2)
  laptop.bends = []
  const afterDelete = sync(laptop, [desktopFirst], 10)
  assert.deepEqual(afterDelete['bend/calm'].value, { gone: true })
  const desktopSecond = sync(desktop, [afterDelete], 20)
  assert.deepEqual(desktop.bends, [])
  sync(laptop, [desktopSecond], 30)
  assert.deepEqual(laptop.bends, [])
})

test('a Bend edited on one computer after the other deleted it is back: the newest writer wins', () => {
  const laptop = computer('laptop', [calm])
  const desktop = computer('desktop')
  const desktopFirst = sync(desktop, [sync(laptop, [], 1)], 2)
  laptop.bends = []
  const deleted = sync(laptop, [desktopFirst], 10)
  desktop.bends = [{ ...calm, name: 'Kept after all' }]
  const edited = sync(desktop, [], 20)
  sync(laptop, [mergeMaps(deleted, edited)], 30)
  assert.deepEqual(names(laptop), ['Kept after all'])
})

test('a computer whose YARC is from before Bends can’t delete them: what it writes over a Bend is not a deletion, and the Bend stays as it was', () => {
  const laptop = computer('laptop', [calm])
  const first = sync(laptop, [], 1)
  // An older YARC finds no Bends of its own, so it takes the record for something it deleted.
  const fromOlderYarc: SidebarMap = { ...first, 'bend/calm': { time: 10, device: 'older-yarc', value: null } }
  const second = sync(laptop, [fromOlderYarc], 20)
  assert.deepEqual(names(laptop), ['Calm Trailhead'])
  assert.deepEqual(second['bend/calm'], { time: 1, device: 'laptop', value: calm })
})

test('a computer whose YARC is from before Bends can’t bring a deleted Bend back to one that missed the deletion', () => {
  const laptop = computer('laptop', [calm])
  const desktop = computer('desktop')
  const desktopFirst = sync(desktop, [sync(laptop, [], 1)], 2)
  laptop.bends = []
  const deleted = sync(laptop, [desktopFirst], 10)
  const fromOlderYarc: SidebarMap = { 'bend/calm': { time: 15, device: 'older-yarc', value: null } }
  const desktopAfter = sync(desktop, [deleted, fromOlderYarc], 20)
  assert.deepEqual(desktop.bends, [])
  assert.deepEqual(desktopAfter['bend/calm'].value, { gone: true })
})

test('a Bend record this version can’t read is another computer’s to keep: not applied, not deleted, not written over', () => {
  const fromANewerYarc = { time: 5, device: 'newer-yarc', value: { bend: 2, id: 'future', shape: 'not known yet' } }
  const laptop = computer('laptop', [calm])
  const first = sync(laptop, [{ 'bend/future': fromANewerYarc }], 10)
  const second = sync(laptop, [], 20)
  assert.deepEqual(names(laptop), ['Calm Trailhead'])
  assert.deepEqual([first['bend/future'], second['bend/future']], [fromANewerYarc, fromANewerYarc])
})

test('a record this version can’t read is not written over by this computer’s own Bend with the same id', () => {
  const calmFromANewerYarc = { time: 5, device: 'newer-yarc', value: { bend: 2, id: 'calm', shape: 'not known yet' } }
  const laptop = computer('laptop', [calm])
  sync(laptop, [], 1)
  const first = sync(laptop, [{ 'bend/calm': calmFromANewerYarc }], 10)
  const second = sync(laptop, [], 20)
  assert.deepEqual(names(laptop), ['Calm Trailhead'])
  assert.deepEqual([first['bend/calm'], second['bend/calm']], [calmFromANewerYarc, calmFromANewerYarc])
})

test('a field a newer version added to a Bend stays in its record while the Bend isn’t changed here', () => {
  const withMore = { time: 5, device: 'newer-yarc', value: { ...calm, somethingNewer: { kept: true } } }
  const laptop = computer('laptop')
  const taken = sync(laptop, [{ 'bend/calm': withMore }], 10)
  assert.deepEqual(laptop.bends, [calm])
  assert.deepEqual(taken['bend/calm'], withMore)
  laptop.bends = [{ ...calm, name: 'Renamed here' }]
  const edited = sync(laptop, [], 20)
  assert.deepEqual(edited['bend/calm'], { time: 20, device: 'laptop', value: { ...calm, name: 'Renamed here' } })
})

test('what arrives is checked like any Bend from outside: unknown keys go, and what is no Bend is left out', () => {
  const entry = (value: unknown) => ({ time: 1, device: 'elsewhere', value })
  const { bends, deleted } = syncedBends({
    'bend/calm': entry({ ...calm, id: 'another-id', runOnInstall: true }),
    'bend/broken': entry({ name: 'not a Bend' }),
    'bend/gone': entry({ gone: true }),
    'bend/overwritten-by-an-older-yarc': entry(null),
    'space/personal': entry({ name: 'Personal' })
  })
  assert.deepEqual(bends, [calm])
  assert.deepEqual(deleted, ['gone'])
})

test('the warning for an empty sync password says Bends are in what is written', () => {
  assert.ok(syncExposure().some((line) => /Bends/.test(line) && /styles and scripts/.test(line)))
})
