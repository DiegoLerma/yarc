import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { defaultState, Store, UnreadableStateError } from '../../src/main/core/store.ts'
import { holdFile } from './held-file-fixture.ts'

function savedSpaces(contents?: string) {
  const folder = mkdtempSync(join(tmpdir(), 'yarc-store-'))
  const file = join(folder, 'state.json')
  const state = defaultState()
  state.spaces[0].name = 'Reading'
  const saved = contents ?? JSON.stringify(state)
  writeFileSync(file, saved)
  return { folder, file, saved }
}

describe('opening the saved spaces and tabs', () => {
  test('a file another program holds for a moment is read again, and nothing is lost', (context) => {
    const { folder, file } = savedSpaces()
    holdFile(context, file, 3)
    assert.equal(new Store(file).state.spaces[0].name, 'Reading')
    assert.deepEqual(readdirSync(folder), ['state.json'])
  })

  test('a file that stays held stops YARC after about a second, and is left as it was', (context) => {
    const { folder, file, saved } = savedSpaces()
    const { letGo, waited } = holdFile(context, file)
    assert.throws(() => new Store(file), UnreadableStateError)
    assert.ok(waited() >= 800 && waited() <= 1200, `waited ${waited()} ms`)
    letGo()
    assert.deepEqual(readdirSync(folder), ['state.json'])
    assert.equal(readFileSync(file, 'utf8'), saved)
  })

  test('a file that is no longer JSON is kept as a backup, and YARC starts fresh', () => {
    const { folder, file, saved } = savedSpaces('{"version":1,"spaces":[{"na')
    assert.equal(new Store(file).state.spaces.length, 1)
    const [backup, ...others] = readdirSync(folder)
    assert.deepEqual(others, [])
    assert.match(backup, /^state\.json\.corrupt-\d+$/)
    assert.equal(readFileSync(join(folder, backup), 'utf8'), saved)
  })

  test('a first launch starts with one space, without waiting for a file that was never there', (context) => {
    const file = join(mkdtempSync(join(tmpdir(), 'yarc-store-')), 'state.json')
    const { waited } = holdFile(context, file, 0)
    const store = new Store(file)
    assert.equal(store.firstRun, true)
    assert.equal(store.state.spaces.length, 1)
    assert.equal(waited(), 0)
  })
})
