import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import type { BaseWindow, WebContents } from 'electron'
import { rehomeInLibraryStore, rehomeWindowInLibraryStore, syncActiveCachePerWindow, type ExtensionLibraryStore } from '../../src/main/net/extension-rehome.ts'

const fakeWindow = (id: number): BaseWindow => ({ id } as unknown as BaseWindow)
const fakeWc = (id: number, destroyed = false): WebContents => ({ id, isDestroyed: () => destroyed } as unknown as WebContents)

test('rehomeInLibraryStore updates window ownership and cache in place without removing or re-adding the tab', () => {
  const firstWin = fakeWindow(1)
  const secondWin = fakeWindow(2)
  const tabWc = fakeWc(10)
  const addedWindows: BaseWindow[] = []
  let activations = 0

  const store: ExtensionLibraryStore = {
    tabs: new Set([tabWc]),
    tabToWindow: new WeakMap([[tabWc, firstWin]]),
    windowToActiveTab: new WeakMap([[firstWin, tabWc]]),
    tabDetailsCache: new Map([[10, { windowId: 1 }]]),
    addWindow: (win) => addedWindows.push(win)
  }

  // Missing internal store reports unsupported so caller will not duplicate addTab observers.
  assert.equal(rehomeInLibraryStore(undefined, tabWc, secondWin, () => activations++), 'unsupported')
  assert.equal(rehomeInLibraryStore({}, tabWc, secondWin, () => activations++), 'unsupported')

  // Unregistered tab reports untracked so the caller registers it with addTab.
  assert.equal(rehomeInLibraryStore(store, fakeWc(99), secondWin, () => activations++), 'untracked')

  // Move tab from window 1 to window 2: clears old active map, sets new window, updates cache, activates once.
  assert.equal(rehomeInLibraryStore(store, tabWc, secondWin, () => activations++), 'rehomed')
  assert.equal(store.tabs?.size, 1)
  assert.equal(store.tabToWindow?.get(tabWc), secondWin)
  assert.equal(store.windowToActiveTab?.get(firstWin), undefined)
  assert.equal(store.tabDetailsCache?.get(10)?.windowId, 2)
  assert.deepEqual(addedWindows, [secondWin])
  assert.equal(activations, 1)

  // Moving to the same window is a clean no-op.
  assert.equal(rehomeInLibraryStore(store, tabWc, secondWin, () => activations++), 'rehomed')
  assert.equal(activations, 1)

  // Moving back when window 1 already has another active tab updates ownership without overriding active tab.
  const otherWc = fakeWc(20)
  store.windowToActiveTab?.set(firstWin, otherWc)
  assert.equal(rehomeInLibraryStore(store, tabWc, firstWin, () => activations++), 'rehomed')
  assert.equal(store.tabToWindow?.get(tabWc), firstWin)
  assert.equal(store.windowToActiveTab?.get(firstWin), otherWc)
  assert.equal(store.tabDetailsCache?.get(10)?.windowId, 1)
  assert.equal(activations, 1)
})

test('installed electron-chrome-extensions bundle still exposes expected internal store fields', () => {
  const require = createRequire(import.meta.url)
  const entry = require.resolve('electron-chrome-extensions')
  const source = readFileSync(entry, 'utf8')
  for (const field of ['tabToWindow', 'windowToActiveTab', 'tabDetailsCache', 'addWindow', 'setActiveTab']) {
    assert.ok(source.includes(field), `electron-chrome-extensions no longer contains expected store member: ${field}`)
  }
})

test('rehomeWindowInLibraryStore moves only live tabs owned by the closing window', () => {
  const closing = fakeWindow(1)
  const survivor = fakeWindow(2)
  const other = fakeWindow(3)
  const liveInClosing = fakeWc(11)
  const destroyedInClosing = fakeWc(12, true)
  const liveInOther = fakeWc(13)

  const store: ExtensionLibraryStore = {
    tabs: new Set([liveInClosing, destroyedInClosing, liveInOther]),
    tabToWindow: new WeakMap([
      [liveInClosing, closing],
      [destroyedInClosing, closing],
      [liveInOther, other]
    ]),
    windowToActiveTab: new WeakMap([[closing, liveInClosing]]),
    tabDetailsCache: new Map([
      [11, { windowId: 1 }],
      [13, { windowId: 3 }]
    ]),
    addWindow: () => {}
  }

  const activated: WebContents[] = []
  const moved = rehomeWindowInLibraryStore(store, closing, survivor, (wc) => activated.push(wc))
  assert.equal(moved, 1)
  assert.equal(store.tabToWindow?.get(liveInClosing), survivor)
  assert.equal(store.tabToWindow?.get(destroyedInClosing), closing)
  assert.equal(store.tabToWindow?.get(liveInOther), other)
  assert.equal(store.tabDetailsCache?.get(11)?.windowId, 2)
  assert.equal(store.tabDetailsCache?.get(13)?.windowId, 3)
  assert.deepEqual(activated, [liveInClosing])
})

test('syncActiveCachePerWindow keeps both windows active in tabDetailsCache after onActivated wipes cache globally', () => {
  const mainWin = fakeWindow(1)
  const blankWin = fakeWindow(2)
  const tab100 = fakeWc(100)
  const tab101 = fakeWc(101)

  const store: ExtensionLibraryStore = {
    tabs: new Set([tab100, tab101]),
    tabToWindow: new WeakMap([
      [tab100, mainWin],
      [tab101, mainWin]
    ]),
    windowToActiveTab: new WeakMap([[mainWin, tab100]]),
    tabDetailsCache: new Map([
      [100, { windowId: 1, active: true }],
      [101, { windowId: 1, active: false }]
    ]),
    addWindow: () => {}
  }

  // 1. Detach active tab 100 into blankWin.
  rehomeInLibraryStore(store, tab100, blankWin, () => {
    store.windowToActiveTab?.set(blankWin, tab100)
  })
  // 2. Simulate electron-chrome-extensions TabsAPI.onActivated(101) when mainWin promotes replacement tab 101:
  //    the library sets windowToActiveTab(mainWin) = 101, then globally wipes active on every other cached tab.
  store.windowToActiveTab?.set(mainWin, tab101)
  store.tabDetailsCache?.forEach((info, id) => {
    info.active = id === 101
  })
  assert.equal(store.tabDetailsCache?.get(100)?.active, false)

  // 3. Reconcile per window: both windows report their own active tab simultaneously.
  syncActiveCachePerWindow(store)
  const queryActiveIn = (winId: number) =>
    [...(store.tabDetailsCache?.entries() ?? [])].filter(([, info]) => info.windowId === winId && info.active).map(([id]) => id)

  assert.deepEqual(queryActiveIn(1), [101])
  assert.deepEqual(queryActiveIn(2), [100])
})
