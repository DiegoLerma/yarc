import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { BendStore, scriptApproval } from '../../src/main/core/bend-store.ts'
import { LARGEST_CODE } from '../../src/shared/bends.ts'
import { newBend, type Bend } from '../../src/shared/bends.ts'

function storeIn(context: TestContext): { store: BendStore; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'yarc-bends-'))
  context.after(() => rmSync(dir, { recursive: true, force: true }))
  return { store: new BendStore(dir), dir }
}

const calm: Bend = { ...newBend('calm', 'trailhead.test', 1), css: 'article { max-width: 62ch }', script: { code: 'next()', runAt: 'idle', on: true } }

test('a Bend is a folder of ordinary files: its settings, its styles and its script', (context) => {
  const { store, dir } = storeIn(context)
  store.save(calm)
  assert.deepEqual(readdirSync(join(dir, 'calm')).sort(), ['bend.json', 'script.js', 'style.css'])
  assert.equal(readFileSync(join(dir, 'calm', 'style.css'), 'utf8'), 'article { max-width: 62ch }')
  assert.equal(readFileSync(join(dir, 'calm', 'script.js'), 'utf8'), 'next()')
  assert.equal(readFileSync(join(dir, 'calm', 'bend.json'), 'utf8').includes('max-width'), false)
  assert.deepEqual(store.load(), [calm])
})

test('saving leaves no half-written file behind', (context) => {
  const { store, dir } = storeIn(context)
  store.save(calm)
  store.save({ ...calm, css: 'p { margin: 0 }' })
  assert.deepEqual(readdirSync(join(dir, 'calm')).filter((name) => name.endsWith('.tmp')), [])
})

test('styles and a script saved by another editor are what the Bend holds next', (context) => {
  const { store, dir } = storeIn(context)
  store.save({ ...calm, script: undefined })
  writeFileSync(join(dir, 'calm', 'style.css'), 'h1 { color: teal }')
  writeFileSync(join(dir, 'calm', 'script.js'), 'console.log(1)')
  const read = store.read('calm')!
  assert.equal(read.css, 'h1 { color: teal }')
  assert.deepEqual(read.script, { code: 'console.log(1)', runAt: 'ready', on: true })
})

test('only the file another editor changed is taken from it, and only once', (context) => {
  const { store, dir } = storeIn(context)
  store.save(calm)
  assert.deepEqual(store.changedOutside('calm'), { css: undefined, code: undefined }, 'what YARC wrote itself')
  writeFileSync(join(dir, 'calm', 'style.css'), 'article { max-width: 70ch }')
  assert.deepEqual(store.changedOutside('calm'), { css: 'article { max-width: 70ch }', code: undefined })
  assert.deepEqual(store.changedOutside('calm'), { css: undefined, code: undefined })
  writeFileSync(join(dir, 'calm', 'script.js'), 'later()')
  assert.deepEqual(store.changedOutside('calm'), { css: undefined, code: 'later()' })
})

test('a Bend without a script has no script file, and a removed Bend no folder', (context) => {
  const { store, dir } = storeIn(context)
  store.save(calm)
  store.save({ ...calm, script: undefined })
  assert.equal(existsSync(join(dir, 'calm', 'script.js')), false)
  store.remove('calm')
  assert.equal(existsSync(join(dir, 'calm')), false)
  assert.deepEqual(store.load(), [])
})

test('a folder that holds no Bend, or a damaged one, is skipped', (context) => {
  const { store, dir } = storeIn(context)
  store.save(calm)
  writeFileSync(join(dir, 'calm', 'bend.json'), '{ not json')
  assert.deepEqual(store.load(), [])
})

test('the last twenty versions are kept, newest first, and one that changed nothing isn’t a version', (context) => {
  const { store } = storeIn(context)
  store.save(calm)
  for (let version = 1; version <= 23; version++) store.keepVersion({ ...calm, name: `Version ${version}` }, version)
  store.keepVersion({ ...calm, name: 'Version 23' }, 99)
  assert.deepEqual(store.versions('calm'), [23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4])
  assert.equal(store.version('calm', 4)?.name, 'Version 4')
  assert.equal(store.version('calm', 3), undefined)
})

test('what stays on this computer is kept beside the Bends, not in them', (context) => {
  const { store, dir } = storeIn(context)
  assert.deepEqual(store.local(), { approvals: {}, lostSince: {}, failures: {} })
  store.saveLocal({ approvals: { calm: scriptApproval(calm) }, lostSince: { calm: { '.gone': 5 } }, failures: {} })
  assert.deepEqual(new BendStore(dir).local().approvals, { calm: scriptApproval(calm) })
  assert.deepEqual(store.load(), [])
})

test('styles or a script another editor made too large are not taken, and the files are left as they are', (context) => {
  const { store, dir } = storeIn(context)
  store.save(calm)
  const tooLarge = `/* ${'x'.repeat(LARGEST_CODE)} */`
  writeFileSync(join(dir, 'calm', 'style.css'), tooLarge)
  assert.equal(store.read('calm'), undefined)
  assert.equal(readFileSync(join(dir, 'calm', 'style.css'), 'utf8'), tooLarge)
  writeFileSync(join(dir, 'calm', 'style.css'), 'p { margin: 0 }')
  writeFileSync(join(dir, 'calm', 'script.js'), `// ${'x'.repeat(LARGEST_CODE)}`)
  assert.equal(store.read('calm'), undefined)
})

test('turning a script on agrees to that script, on those sites, under those conditions: a change to any of them is another script to agree to', () => {
  const agreed = scriptApproval(calm)
  const script = calm.script!
  assert.equal(scriptApproval({ ...calm, name: 'Renamed', css: 'p {}', look: { zoom: 120 } } as Bend), agreed)
  assert.notEqual(scriptApproval({ ...calm, script: { ...script, code: 'other()' } }), agreed)
  assert.notEqual(scriptApproval({ ...calm, script: { ...script, runAt: 'start' } }), agreed)
  assert.notEqual(scriptApproval({ ...calm, sites: ['trailhead.test', 'bank.test'] }), agreed)
  assert.notEqual(scriptApproval({ ...calm, when: { ...calm.when, frames: true } }), agreed)
  assert.notEqual(scriptApproval({ ...calm, when: { ...calm.when, incognito: true } }), agreed)
  assert.notEqual(scriptApproval({ ...calm, when: { ...calm.when, spaces: ['work'] } }), agreed)
})
