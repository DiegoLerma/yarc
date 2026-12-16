import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import type { BaseWindow, WebContents } from 'electron'
import {
  installPerWindowActiveSync,
  reconcileLibraryActiveTabs,
  rehomeInLibraryStore,
  rehomeWindowInLibraryStore,
  type ExtensionLibraryStore,
  type ExtensionLibraryTabsApi
} from '../../src/main/net/extension-rehome.ts'

function fakeWindow(id: number, destroyed = false): BaseWindow & { destroyFake: () => void } {
  let isGone = destroyed
  return {
    get id() {
      if (isGone) throw new TypeError('Object has been destroyed')
      return id
    },
    isDestroyed: () => isGone,
    destroyFake: () => {
      isGone = true
    }
  } as unknown as BaseWindow & { destroyFake: () => void }
}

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

test('installed electron-chrome-extensions bundle still exposes expected internal store and tabs API fields', () => {
  const require = createRequire(import.meta.url)
  const entry = require.resolve('electron-chrome-extensions')
  const source = readFileSync(entry, 'utf8')
  for (const field of ['tabToWindow', 'windowToActiveTab', 'tabDetailsCache', 'addWindow', 'setActiveTab', 'onActivated']) {
    assert.ok(source.includes(field), `electron-chrome-extensions no longer contains expected member: ${field}`)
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

test('reconcileLibraryActiveTabs guards destroyed windows, keeps background tabs inactive, and preserves per-window active state', () => {
  const mainWin = fakeWindow(1)
  const blankWin = fakeWindow(2)
  const startPageWin = fakeWindow(3)
  const closedLittleWin = fakeWindow(4)
  const tab100 = fakeWc(100)
  const tab101 = fakeWc(101)
  const bgTab102 = fakeWc(102)
  const startBgTab103 = fakeWc(103)
  const littleTab104 = fakeWc(104)

  const store: ExtensionLibraryStore = {
    tabs: new Set([tab100, tab101, bgTab102, startBgTab103, littleTab104]),
    tabToWindow: new WeakMap([
      [tab100, blankWin],
      [tab101, mainWin],
      [bgTab102, mainWin],
      [startBgTab103, startPageWin],
      [littleTab104, closedLittleWin]
    ]),
    // Simulate library falsely marking bgTab102 and startBgTab103 active on addTab.
    windowToActiveTab: new WeakMap([
      [blankWin, tab100],
      [mainWin, bgTab102],
      [startPageWin, startBgTab103],
      [closedLittleWin, littleTab104]
    ]),
    tabDetailsCache: new Map([
      [100, { windowId: 2, active: false }],
      [101, { windowId: 1, active: false }],
      [102, { windowId: 1, active: true }],
      [103, { windowId: 3, active: true }],
      [104, { windowId: 4, active: true }]
    ]),
    addWindow: () => {}
  }

  // Little Window destroyed asynchronously before its WebContents emits 'destroyed'.
  closedLittleWin.destroyFake()

  const expectedActive = new Map<BaseWindow, WebContents>([
    [mainWin, tab101],
    [blankWin, tab100]
  ])
  const managedWindows = new Set<BaseWindow>([mainWin, blankWin, startPageWin])

  // Must not throw on destroyed BaseWindow.id and must reconcile every window accurately.
  reconcileLibraryActiveTabs(store, expectedActive, managedWindows)

  assert.equal(store.windowToActiveTab?.get(mainWin), tab101)
  assert.equal(store.windowToActiveTab?.get(blankWin), tab100)
  assert.equal(store.windowToActiveTab?.get(startPageWin), undefined)

  assert.equal(store.tabDetailsCache?.get(100)?.active, true)
  assert.equal(store.tabDetailsCache?.get(101)?.active, true)
  assert.equal(store.tabDetailsCache?.get(102)?.active, false)
  assert.equal(store.tabDetailsCache?.get(103)?.active, false)
  assert.equal(store.tabDetailsCache?.get(104)?.active, false)
})

test('installPerWindowActiveSync reconciles synchronously after extension-driven TabsAPI.onActivated wipes active globally', () => {
  const mainWin = fakeWindow(1)
  const blankWin = fakeWindow(2)
  const tab100 = fakeWc(100)
  const tab101 = fakeWc(101)
  const tab102 = fakeWc(102)

  const store: ExtensionLibraryStore = {
    tabs: new Set([tab100, tab101, tab102]),
    tabToWindow: new WeakMap([
      [tab100, blankWin],
      [tab101, mainWin],
      [tab102, mainWin]
    ]),
    windowToActiveTab: new WeakMap([
      [blankWin, tab100],
      [mainWin, tab101]
    ]),
    tabDetailsCache: new Map([
      [100, { windowId: 2, active: true }],
      [101, { windowId: 1, active: true }],
      [102, { windowId: 1, active: false }]
    ])
  }

  const expectedActive = new Map<BaseWindow, WebContents>([
    [blankWin, tab100],
    [mainWin, tab101]
  ])
  const managedWindows = new Set<BaseWindow>([blankWin, mainWin])

  // Simulate electron-chrome-extensions TabsAPI.onActivated: updates YARC selection via setActiveTab, then wipes every other tab's active flag.
  const tabsApi: ExtensionLibraryTabsApi = {
    onActivated(tabId: number) {
      const target = [...store.tabs!].find((wc) => wc.id === tabId)!
      const win = store.tabToWindow!.get(target)!
      store.windowToActiveTab!.set(win, target)
      expectedActive.set(win, target)
      store.tabDetailsCache!.forEach((info, id) => {
        info.active = id === tabId
      })
    }
  }

  assert.equal(installPerWindowActiveSync(undefined, () => {}), false)
  assert.equal(
    installPerWindowActiveSync(tabsApi, () => reconcileLibraryActiveTabs(store, expectedActive, managedWindows)),
    true
  )

  // Extension calls chrome.tabs.update(102, { active: true }) -> invokes tabsApi.onActivated(102).
  tabsApi.onActivated!(102)

  const queryActiveIn = (winId: number) =>
    [...(store.tabDetailsCache?.entries() ?? [])].filter(([, info]) => info.windowId === winId && info.active).map(([id]) => id)

  assert.deepEqual(queryActiveIn(1), [102])
  assert.deepEqual(queryActiveIn(2), [100])
})
