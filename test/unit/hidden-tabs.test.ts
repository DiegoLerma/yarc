import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { ExpiringMarks } from '../../src/main/core/expiring-marks.ts'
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

    const firstPass = hidden.dueAt(1000, loaded, { underPressure: true, maxHidden: 4 })
    assert.deepEqual(firstPass, ['today-oldest', 'today-mid'])
    const remaining = loaded.filter((tab) => !firstPass.includes(tab.id))
    assert.deepEqual(hidden.dueAt(2000, remaining, { underPressure: true, maxHidden: 2 }), ['today-newest', 'pin-old'])
  })

  test('under memory pressure, a tab left recently survives over one left earlier even if it was opened first', () => {
    const hidden = new HiddenTabs()
    assert.deepEqual(
      hidden.dueAt(5 * MINUTE, [
        { id: 'long-session', inUse: true, priority: 'today', lastUsed: 100 },
        { id: 'brief-glance', inUse: false, priority: 'today', lastUsed: 4 * MINUTE }
      ]),
      []
    )
    assert.deepEqual(
      hidden.dueAt(
        10 * MINUTE,
        [
          { id: 'long-session', inUse: false, priority: 'today', lastUsed: 100 },
          { id: 'brief-glance', inUse: false, priority: 'today', lastUsed: 4 * MINUTE },
          { id: 'local-file', inUse: false, priority: 'today', lastUsed: 50, canEvictEarly: false }
        ],
        { underPressure: true, maxHidden: 2 }
      ),
      ['brief-glance']
    )
    assert.deepEqual(
      hidden.dueAt(
        11 * MINUTE,
        [
          { id: 'long-session', inUse: false, priority: 'today', lastUsed: 100 },
          { id: 'local-file', inUse: false, priority: 'today', lastUsed: 50, canEvictEarly: false }
        ],
        { underPressure: true, maxHidden: 1 }
      ),
      ['long-session']
    )
    assert.deepEqual(
      hidden.dueAt(70 * MINUTE, [{ id: 'local-file', inUse: false, priority: 'today', lastUsed: 50, canEvictEarly: false }], { underPressure: false }),
      ['local-file']
    )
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
  test('marks character typing, Backspace/Delete, IME composition and paste as typing, while ignoring scrolling and copy shortcuts', () => {
    const key = (overrides: Partial<Parameters<typeof isTypingInput>[0]>) => ({
      type: 'keyDown',
      key: '',
      control: false,
      meta: false,
      alt: false,
      ...overrides
    })
    assert.equal(isTypingInput(key({ key: 'a' }), false), true)
    assert.equal(isTypingInput(key({ key: 'ñ' }), true), true)
    assert.equal(isTypingInput(key({ type: 'keyUp', key: 'a' }), false), false)
    assert.equal(isTypingInput(key({ key: ' ' }), false), false)
    assert.equal(isTypingInput(key({ key: '@', alt: true }), true), true)
    assert.equal(isTypingInput(key({ key: 'f', alt: true }), false), false)
    assert.equal(isTypingInput(key({ key: '@', control: true, alt: true }), false), true)
    assert.equal(isTypingInput(key({ key: 'Backspace' }), false), true)
    assert.equal(isTypingInput(key({ key: 'Backspace', control: true }), false), true)
    assert.equal(isTypingInput(key({ key: 'Backspace', alt: true }), false), false)
    assert.equal(isTypingInput(key({ key: 'Backspace', alt: true }), true), true)
    assert.equal(isTypingInput(key({ key: 'Backspace', meta: true }), true), true)
    assert.equal(isTypingInput(key({ key: 'Backspace', control: true }), true), false)
    assert.equal(isTypingInput(key({ key: 'Delete' }), true), true)
    assert.equal(isTypingInput(key({ key: 'Delete', control: true }), false), true)
    assert.equal(isTypingInput(key({ key: 'Delete', alt: true }), true), true)
    assert.equal(isTypingInput(key({ key: 'ArrowDown' }), false), false)
    assert.equal(isTypingInput(key({ key: 'v', control: true }), false), true)
    assert.equal(isTypingInput(key({ key: 'V', control: true, shift: true }), false), true)
    assert.equal(isTypingInput(key({ key: 'м', code: 'KeyV', control: true }), false), true)
    assert.equal(isTypingInput(key({ key: 'k', code: 'KeyV', control: true }), false), false)
    assert.equal(isTypingInput(key({ key: 'v', meta: true }), true), true)
    assert.equal(isTypingInput(key({ key: 'V', meta: true, shift: true }), true), true)
    assert.equal(isTypingInput(key({ key: 'v', control: true }), true), false)
    assert.equal(isTypingInput(key({ key: 'Process', isComposing: true }), false), true)
    assert.equal(isTypingInput(key({ key: 'c', control: true }), false), false)
    assert.equal(isTypingInput(key({ key: 'c', meta: true }), true), false)
  })
})

describe('expiring sleep-veto marks', () => {
  test('expire after their TTL, extend when renewed, ignore renewals for unmarked pages, and clear when forgotten', () => {
    const marks = new ExpiringMarks(60 * MINUTE)
    marks.mark(1, 1000)
    assert.equal(marks.has(1, 1000 + 59 * MINUTE), true)
    marks.renew(1, 1000 + 59 * MINUTE)
    assert.equal(marks.has(1, 1000 + 118 * MINUTE), true)
    assert.equal(marks.has(1, 1000 + 119 * MINUTE), false)

    marks.renew(2, 1000)
    assert.equal(marks.has(2, 1000), false)

    marks.mark(3, 1000)
    marks.forget(3)
    assert.equal(marks.has(3, 1000), false)
  })
})
