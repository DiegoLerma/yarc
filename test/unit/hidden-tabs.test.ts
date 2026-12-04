import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { HiddenTabs } from '../../src/main/features/hidden-tabs.ts'

const MINUTE = 60_000
const inBackground = [{ id: 'form', inUse: false }]
const onScreen = [{ id: 'form', inUse: true }]

describe('unloading tabs left in the background', () => {
  test('a tab is unloaded once it has been in the background for an hour', () => {
    const hidden = new HiddenTabs()
    assert.deepEqual(hidden.dueAt(0, inBackground), [])
    assert.deepEqual(hidden.dueAt(55 * MINUTE, inBackground), [])
    assert.deepEqual(hidden.dueAt(60 * MINUTE, inBackground), ['form'])
  })

  test('a tab on screen during a check gets a full hour again', () => {
    const hidden = new HiddenTabs()
    hidden.dueAt(0, inBackground)
    hidden.dueAt(55 * MINUTE, onScreen)
    assert.deepEqual(hidden.dueAt(60 * MINUTE, inBackground), [])
    assert.deepEqual(hidden.dueAt(115 * MINUTE, inBackground), [])
    assert.deepEqual(hidden.dueAt(120 * MINUTE, inBackground), ['form'])
  })

  test('a tab looked at and left again between two checks gets a full hour again', () => {
    const hidden = new HiddenTabs()
    hidden.dueAt(0, inBackground)
    hidden.dueAt(55 * MINUTE, inBackground)
    hidden.shown(['form'])
    assert.deepEqual(hidden.dueAt(60 * MINUTE, inBackground), [])
    assert.deepEqual(hidden.dueAt(120 * MINUTE, inBackground), ['form'])
  })

  test('a tab loaded again after it was unloaded starts a new hour', () => {
    const hidden = new HiddenTabs()
    hidden.dueAt(0, inBackground)
    assert.deepEqual(hidden.dueAt(60 * MINUTE, inBackground), ['form'])
    assert.deepEqual(hidden.dueAt(65 * MINUTE, inBackground), [])
  })
})
