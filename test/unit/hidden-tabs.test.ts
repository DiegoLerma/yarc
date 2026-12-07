import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { isTypingInput } from '../../src/main/core/tab-input.ts'
import { availableMemoryKb, HiddenTabs, isUnderMemoryPressure, MAX_HIDDEN_UNDER_PRESSURE } from '../../src/main/features/hidden-tabs.ts'

const MINUTE = 60_000
const GB_KB = 1024 * 1024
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

  test('without memory pressure, more than the pressure cap of hidden tabs stay loaded until their hour is up', () => {
    const hidden = new HiddenTabs()
    const loaded = Array.from({ length: MAX_HIDDEN_UNDER_PRESSURE + 6 }, (_unused, index) => ({
      id: `tab-${index}`,
      inUse: false,
      priority: 'today' as const,
      lastUsed: index * 1000
    }))
    assert.deepEqual(hidden.dueAt(0, loaded, { underPressure: false }), [])
    assert.deepEqual(hidden.dueAt(30 * MINUTE, loaded, { underPressure: false }), [])
  })

  test('under memory pressure, Today tabs sleep least-recently-used before Pinned and Favorite tabs, and in-use tabs never sleep', () => {
    const hidden = new HiddenTabs()
    const loaded = [
      { id: 'fav-old', inUse: false, priority: 'favorite' as const, lastUsed: 100 },
      { id: 'pin-old', inUse: false, priority: 'pinned' as const, lastUsed: 200 },
      { id: 'pin-new', inUse: false, priority: 'pinned' as const, lastUsed: 900 },
      { id: 'today-oldest', inUse: false, priority: 'today' as const, lastUsed: 300 },
      { id: 'today-mid', inUse: false, priority: 'today' as const, lastUsed: 400 },
      { id: 'today-newest', inUse: false, priority: 'today' as const, lastUsed: 800 },
      { id: 'today-typing', inUse: true, priority: 'today' as const, lastUsed: 50 }
    ]

    assert.deepEqual(hidden.dueAt(1000, loaded, { underPressure: true, maxHidden: 4 }), ['today-oldest', 'today-mid'])
    assert.deepEqual(hidden.dueAt(2000, loaded, { underPressure: true, maxHidden: 2 }), ['today-oldest', 'today-mid', 'today-newest', 'pin-old'])
  })

  test('memory pressure accounts for Linux available, macOS fileBacked+purgeable, and Windows free memory', () => {
    assert.equal(availableMemoryKb({ total: 16 * GB_KB, free: 0.4 * GB_KB, available: 6 * GB_KB }, 'linux'), 6 * GB_KB)
    assert.equal(isUnderMemoryPressure({ total: 16 * GB_KB, free: 0.4 * GB_KB, available: 6 * GB_KB }, 'linux'), false)
    assert.equal(isUnderMemoryPressure({ total: 16 * GB_KB, free: 0.4 * GB_KB, available: 1.5 * GB_KB }, 'linux'), true)

    assert.equal(isUnderMemoryPressure({ total: 16 * GB_KB, free: 0.3 * GB_KB, fileBacked: 3 * GB_KB, purgeable: 0.5 * GB_KB }, 'darwin'), false)
    assert.equal(isUnderMemoryPressure({ total: 16 * GB_KB, free: 0.3 * GB_KB, fileBacked: 1 * GB_KB, purgeable: 0.2 * GB_KB }, 'darwin'), true)
    assert.equal(isUnderMemoryPressure({ total: 8 * GB_KB, free: 1.3 * GB_KB, fileBacked: 0, purgeable: 0 }, 'darwin'), false)
    assert.equal(isUnderMemoryPressure({ total: 8 * GB_KB, free: 1.1 * GB_KB, fileBacked: 0, purgeable: 0 }, 'darwin'), true)

    assert.equal(isUnderMemoryPressure({ total: 32 * GB_KB, free: 2.5 * GB_KB }, 'win32'), false)
    assert.equal(isUnderMemoryPressure({ total: 32 * GB_KB, free: 1.8 * GB_KB }, 'win32'), true)
    assert.equal(isUnderMemoryPressure({ total: 0, free: 0 }, 'linux'), false)
  })
})

describe('detecting typing input for the form sleep veto', () => {
  test('marks character typing, Backspace/Delete and paste as typing, while ignoring scrolling and copy shortcuts', () => {
    assert.equal(isTypingInput({ type: 'char', key: 'a' }, false), true)
    assert.equal(isTypingInput({ type: 'char', key: 'ñ' }, true), true)
    assert.equal(isTypingInput({ type: 'char', key: ' ' }, false), false)
    assert.equal(isTypingInput({ type: 'keyDown', key: 'a', control: false, meta: false, alt: false }, false), true)
    assert.equal(isTypingInput({ type: 'keyDown', key: ' ', control: false, meta: false, alt: false }, false), false)
    assert.equal(isTypingInput({ type: 'keyDown', key: '@', control: false, meta: false, alt: true }, true), true)
    assert.equal(isTypingInput({ type: 'keyDown', key: 'f', control: false, meta: false, alt: true }, false), false)
    assert.equal(isTypingInput({ type: 'rawKeyDown', key: 'Backspace' }, false), true)
    assert.equal(isTypingInput({ type: 'keyDown', key: 'Delete' }, true), true)
    assert.equal(isTypingInput({ type: 'rawKeyDown', key: 'ArrowDown' }, false), false)
    assert.equal(isTypingInput({ type: 'rawKeyDown', key: 'v', control: true }, false), true)
    assert.equal(isTypingInput({ type: 'rawKeyDown', key: 'V', control: true, shift: true }, false), true)
    assert.equal(isTypingInput({ type: 'rawKeyDown', key: 'м', code: 'KeyV', control: true }, false), true)
    assert.equal(isTypingInput({ type: 'rawKeyDown', key: 'k', code: 'KeyV', control: true }, false), false)
    assert.equal(isTypingInput({ type: 'rawKeyDown', key: 'v', meta: true }, true), true)
    assert.equal(isTypingInput({ type: 'rawKeyDown', key: 'V', meta: true, shift: true }, true), true)
    assert.equal(isTypingInput({ type: 'rawKeyDown', key: 'v', modifiers: ['meta'] }, true), true)
    assert.equal(isTypingInput({ type: 'rawKeyDown', key: 'v', control: true }, true), false)
    assert.equal(isTypingInput({ type: 'keyDown', key: 'Process', isComposing: true }, false), true)
    assert.equal(isTypingInput({ type: 'rawKeyDown', key: 'c', control: true }, false), false)
    assert.equal(isTypingInput({ type: 'rawKeyDown', key: 'c', meta: true }, true), false)
  })
})
