import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  availableMemoryKb,
  HiddenTabs,
  isUnderMemoryPressure,
  MIN_HIDDEN_BEFORE_PRESSURE_MS,
  UNLOAD_NEEDED_AFTER
} from '../../src/main/features/hidden-tabs.ts'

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

  test('a tab hidden a minute ago is not slept under memory pressure', () => {
    const hidden = new HiddenTabs()
    const tabs = [{ id: 'recent', inUse: false, priority: 'today' as const, lastUsed: 0 }]
    assert.deepEqual(hidden.dueAt(0, tabs, { underPressure: true, maxHidden: 0 }), [])
    assert.deepEqual(hidden.dueAt(MINUTE, tabs, { underPressure: true, maxHidden: 0 }), [])
    assert.deepEqual(hidden.dueAt(MIN_HIDDEN_BEFORE_PRESSURE_MS - 1, tabs, { underPressure: true, maxHidden: 0 }), [])
    assert.deepEqual(hidden.dueAt(MIN_HIDDEN_BEFORE_PRESSURE_MS, tabs, { underPressure: true, maxHidden: 0 }), ['recent'])
  })

  test('under memory pressure the tab used longest ago sleeps first, with Today, Pinned and Favorite breaking ties', () => {
    const hidden = new HiddenTabs()
    const tabs = [
      { id: 'favorite-old', inUse: false, priority: 'favorite' as const, lastUsed: 10 },
      { id: 'pinned-tied', inUse: false, priority: 'pinned' as const, lastUsed: 20 },
      { id: 'today-tied', inUse: false, priority: 'today' as const, lastUsed: 20 },
      { id: 'favorite-tied', inUse: false, priority: 'favorite' as const, lastUsed: 20 },
      { id: 'today-recent', inUse: false, priority: 'today' as const, lastUsed: 50 }
    ]
    assert.deepEqual(hidden.dueAt(0, tabs, { underPressure: true, maxHidden: 0 }), [])
    assert.deepEqual(hidden.dueAt(MIN_HIDDEN_BEFORE_PRESSURE_MS, tabs, { underPressure: true, maxHidden: 4 }), ['favorite-old'])

    const remaining = tabs.filter((tab) => tab.id !== 'favorite-old')
    assert.deepEqual(hidden.dueAt(MIN_HIDDEN_BEFORE_PRESSURE_MS + MINUTE, remaining, { underPressure: true, maxHidden: 1 }), [
      'today-tied',
      'pinned-tied',
      'favorite-tied'
    ])
  })

  test('a busy tab stays awake under memory pressure without restarting its hour in the background', () => {
    const hidden = new HiddenTabs()
    const busy = [{ id: 'call', inUse: false, protected: true, lastUsed: 0 }]
    const idle = [{ id: 'call', inUse: false, protected: false, lastUsed: 0 }]

    assert.deepEqual(hidden.dueAt(0, busy, { underPressure: true, maxHidden: 0 }), [])
    assert.deepEqual(hidden.dueAt(30 * MINUTE, busy, { underPressure: true, maxHidden: 0 }), [])
    assert.deepEqual(hidden.dueAt(45 * MINUTE, idle, { underPressure: false }), [])
    assert.deepEqual(hidden.dueAt(60 * MINUTE, idle, { underPressure: false }), ['call'])
  })

  test('a busy tab still sleeps after an hour in the background', () => {
    const hidden = new HiddenTabs()
    assert.deepEqual(hidden.dueAt(0, [{ id: 'hung-load', inUse: false, protected: true }]), [])
    assert.deepEqual(hidden.dueAt(55 * MINUTE, [{ id: 'hung-load', inUse: false, protected: true }], { underPressure: true, maxHidden: 0 }), [])
    assert.deepEqual(hidden.dueAt(60 * MINUTE, [{ id: 'hung-load', inUse: false, protected: true }]), ['hung-load'])
  })

  test('non-web pages stay loaded under memory pressure until their normal 60-minute timer expires', () => {
    const hidden = new HiddenTabs()
    const tabs = [
      { id: 'local-file', inUse: false, priority: 'today' as const, lastUsed: 10, canEvictEarly: false },
      { id: 'web-tab', inUse: false, priority: 'today' as const, lastUsed: 20, canEvictEarly: true }
    ]
    assert.deepEqual(hidden.dueAt(0, tabs, { underPressure: true, maxHidden: 1 }), [])
    assert.deepEqual(hidden.dueAt(MIN_HIDDEN_BEFORE_PRESSURE_MS, tabs, { underPressure: true, maxHidden: 1 }), ['web-tab'])
    assert.deepEqual(hidden.dueAt(55 * MINUTE, [tabs[0]], { underPressure: true, maxHidden: 0 }), [])
    assert.deepEqual(hidden.dueAt(60 * MINUTE, [tabs[0]], { underPressure: false }), ['local-file'])
  })

  test('a tab you wrote in, or that may notify you, stays loaded for as long as there is memory', () => {
    const hidden = new HiddenTabs()
    const tabs = [
      { id: 'draft', inUse: false, mayHoldText: true },
      { id: 'mail', inUse: false, mayNotify: true }
    ]
    hidden.dueAt(0, tabs)
    assert.deepEqual(hidden.dueAt(7 * 24 * 60 * MINUTE, tabs), [])
  })

  test('when memory is short a tab that may notify you sleeps after all others, and one you wrote in last of all', () => {
    const hidden = new HiddenTabs()
    const tabs = [
      { id: 'draft', inUse: false, mayHoldText: true, mayNotify: true, lastUsed: 10 },
      { id: 'mail', inUse: false, mayNotify: true, lastUsed: 20 },
      { id: 'read', inUse: false, lastUsed: 30 }
    ]
    hidden.dueAt(0, tabs)
    assert.deepEqual(hidden.dueAt(MIN_HIDDEN_BEFORE_PRESSURE_MS, tabs, { underPressure: true, maxHidden: 0 }), ['read', 'mail', 'draft'])
  })

  test('after half a day in the background they sleep too when memory is short', () => {
    const hidden = new HiddenTabs()
    const tabs = [
      { id: 'draft', inUse: false, mayHoldText: true },
      { id: 'mail', inUse: false, mayNotify: true }
    ]
    hidden.dueAt(0, tabs)
    assert.deepEqual(hidden.dueAt(UNLOAD_NEEDED_AFTER - 1, tabs, { underPressure: true }), [])
    assert.deepEqual(hidden.dueAt(UNLOAD_NEEDED_AFTER, tabs, { underPressure: true }), ['draft', 'mail'])
  })

  test('memory pressure counts the memory each system can free up: available on Linux, cached and purgeable on macOS, free on Windows', () => {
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
