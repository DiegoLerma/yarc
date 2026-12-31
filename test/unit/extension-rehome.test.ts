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
  type ExtensionLibraryRouter,
  type ExtensionLibraryStore,
  type ExtensionLibraryTabsApi,
  type ExtensionQueryEvent,
  type ExtensionQueryInfo,
  type ExtensionTabDetails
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
  const destroyedWin = fakeWindow(3, true)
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

  // Destroyed destination returns 'destroyed' rather than misreporting an unsupported library layout.
  assert.equal(rehomeInLibraryStore(store, tabWc, destroyedWin, () => activations++), 'destroyed')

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

  // Rehoming with activate omitted (syncActive: false) moves tabToWindow without setting windowToActiveTab prematurely.
  assert.equal(rehomeInLibraryStore(store, tabWc, secondWin), 'rehomed')
  assert.equal(store.tabToWindow?.get(tabWc), secondWin)
  assert.equal(store.windowToActiveTab?.get(secondWin), undefined)
  assert.equal(store.tabDetailsCache?.get(10)?.windowId, 2)
})

test('installed electron-chrome-extensions bundle still exposes expected internal store and tabs API fields', () => {
  const require = createRequire(import.meta.url)
  const entry = require.resolve('electron-chrome-extensions')
  const source = readFileSync(entry, 'utf8')
  for (const field of ['tabToWindow', 'windowToActiveTab', 'tabDetailsCache', 'addWindow', 'setActiveTab', 'onActivated', 'tabs.query']) {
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

test('installPerWindowActiveSync suppresses background activation broadcasts, preserves real broadcasts, and filters currentWindow queries', () => {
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
      [100, { windowId: 2, active: true, index: 0 }],
      [101, { windowId: 1, active: true, index: 1 }],
      [102, { windowId: 1, active: false, index: 2 }]
    ]),
    lastFocusedWindowId: 1
  }

  const expectedActive = new Map<BaseWindow, WebContents>([
    [blankWin, tab100],
    [mainWin, tab101]
  ])
  const managedWindows = new Set<BaseWindow>([blankWin, mainWin])
  const broadcastActivated: number[] = []
  let suppressedId: number | undefined

  const tabsApi: ExtensionLibraryTabsApi = {
    onActivated(tabId: number) {
      const target = [...store.tabs!].find((wc) => wc.id === tabId)!
      const win = store.tabToWindow!.get(target)!
      if (store.windowToActiveTab!.get(win)?.id === tabId) return
      store.windowToActiveTab!.set(win, target)
      expectedActive.set(win, target)
      store.tabDetailsCache!.forEach((info, id) => {
        info.active = id === tabId
      })
      broadcastActivated.push(tabId)
    },
    // Mirrors electron-chrome-extensions 4.10 ignoring currentWindow/lastFocusedWindow.
    query(_event, info = {}) {
      return [...store.tabDetailsCache!.entries()]
        .filter(([, details]) => (info.active === undefined || details.active === info.active) && (info.windowId === undefined || details.windowId === info.windowId))
        .map(([, details]) => details)
    }
  }

  const registeredHandlers = new Map<string, (event: ExtensionQueryEvent | undefined, info?: ExtensionQueryInfo) => ExtensionTabDetails[]>()
  const router: ExtensionLibraryRouter = {
    handle(name, callback) {
      registeredHandlers.set(name, callback)
    }
  }

  assert.equal(installPerWindowActiveSync(undefined, store, router, { reconcile: () => {} }), false)
  // Missing router fails atomically without partially wrapping onActivated.
  const originalOnActivated = tabsApi.onActivated
  assert.equal(installPerWindowActiveSync(tabsApi, store, undefined, { reconcile: () => {} }), false)
  assert.equal(tabsApi.onActivated, originalOnActivated)

  let windowsOpen = true
  let liveFocusedWindowId: number | undefined = 1
  const popupSender = fakeWc(200)
  assert.equal(
    installPerWindowActiveSync(tabsApi, store, router, {
      reconcile: () => reconcileLibraryActiveTabs(store, expectedActive, managedWindows),
      shouldSuppressActivation: (tabId) => suppressedId === tabId,
      isLiveWindowId: (id) => windowsOpen && (id === 1 || id === 2),
      focusedWindowId: () => liveFocusedWindowId,
      windowIdForSender: (sender) => (sender === popupSender ? 2 : undefined),
      fallbackFocusedWindowId: () => (windowsOpen ? 1 : undefined)
    }),
    true
  )

  // Background observeTab activation for tab102 is suppressed before broadcasting.
  suppressedId = 102
  tabsApi.onActivated!(102)
  suppressedId = undefined
  assert.deepEqual(broadcastActivated, [])
  assert.equal(store.windowToActiveTab?.get(mainWin), tab101)
  assert.equal(store.tabDetailsCache?.get(102)?.active, false)

  // Real activation A -> B -> A broadcasts every transition while keeping blankWin active.
  tabsApi.onActivated!(102)
  tabsApi.onActivated!(101)
  assert.deepEqual(broadcastActivated, [102, 101])
  assert.equal(store.tabDetailsCache?.get(100)?.active, true)
  assert.equal(store.tabDetailsCache?.get(101)?.active, true)
  assert.equal(store.tabDetailsCache?.get(102)?.active, false)

  // Router-registered tabs.query respects currentWindow (service worker uses focusedWindowId / lastFocusedWindowId, tab frame uses sender's window).
  const queryHandler = registeredHandlers.get('tabs.query')!
  assert.equal(queryHandler({ type: 'service-worker' }, { active: true }).length, 2)
  assert.deepEqual(
    queryHandler({ type: 'service-worker' }, { active: true, currentWindow: true }).map((tab) => tab.windowId),
    [1]
  )
  assert.deepEqual(
    queryHandler({ type: 'frame', sender: tab100 }, { active: true, currentWindow: true }).map((tab) => tab.windowId),
    [2]
  )
  assert.deepEqual(
    queryHandler({ type: 'frame', sender: popupSender }, { active: true, currentWindow: true }).map((tab) => tab.windowId),
    [2]
  )
  assert.deepEqual(
    queryHandler({ type: 'service-worker' }, { active: true, currentWindow: false }).map((tab) => tab.windowId),
    [2]
  )

  // Unmanaged focused windows (e.g. detached DevTools) return undefined from focusedWindowId and fall back to lastFocusedWindowId.
  liveFocusedWindowId = undefined
  assert.deepEqual(
    queryHandler({ type: 'service-worker' }, { active: true, lastFocusedWindow: true }).map((tab) => tab.windowId),
    [1]
  )

  // Focusing a brand-new empty managed window (e.g. Ctrl+N, windowId 99) before any tab registers overrides stale store.lastFocusedWindowId.
  liveFocusedWindowId = 99
  assert.deepEqual(queryHandler({ type: 'service-worker' }, { currentWindow: true }), [])
  assert.deepEqual(queryHandler({ type: 'service-worker' }, { lastFocusedWindow: true }), [])

  // With zero live windows (macOS all windows closed), currentWindow: true returns empty rather than leaking stale tabs.
  liveFocusedWindowId = undefined
  windowsOpen = false
  assert.deepEqual(queryHandler({ type: 'service-worker' }, { currentWindow: true }), [])
})

test('rehomeWindowInLibraryStore broadcasts tabs.onActivated when a survivor takes over its selected tab on window close', () => {
  const closingWin = fakeWindow(1)
  const survivorWin = fakeWindow(2)
  const blankWin = fakeWindow(3)
  const sharedWc = fakeWc(301)
  const blankWc = fakeWc(302)

  const store: ExtensionLibraryStore = {
    tabs: new Set([sharedWc, blankWc]),
    tabToWindow: new WeakMap([
      [sharedWc, closingWin],
      [blankWc, blankWin]
    ]),
    windowToActiveTab: new WeakMap([
      [closingWin, sharedWc],
      [blankWin, blankWc]
    ]),
    tabDetailsCache: new Map([
      [301, { windowId: 1, active: true }],
      [302, { windowId: 3, active: true }]
    ]),
    addWindow: () => {}
  }

  const expectedActive = new Map<BaseWindow, WebContents>([
    [survivorWin, sharedWc],
    [blankWin, blankWc]
  ])
  const managedWindows = new Set<BaseWindow>([survivorWin, blankWin])
  const events: { tabId: number; windowId: number | undefined }[] = []

  const tabsApi: ExtensionLibraryTabsApi = {
    onActivated(tabId: number) {
      const target = [...store.tabs!].find((wc) => wc.id === tabId)!
      const win = store.tabToWindow!.get(target)!
      if (store.windowToActiveTab!.get(win)?.id === tabId) return
      store.windowToActiveTab!.set(win, target)
      store.tabDetailsCache!.forEach((info, id) => {
        info.active = id === tabId
      })
      events.push({ tabId, windowId: win.id })
    },
    query: () => []
  }
  const router: ExtensionLibraryRouter = { handle: () => {} }
  assert.equal(
    installPerWindowActiveSync(tabsApi, store, router, {
      reconcile: () => reconcileLibraryActiveTabs(store, expectedActive, managedWindows)
    }),
    true
  )

  const moved = rehomeWindowInLibraryStore(store, closingWin, survivorWin, (wc) => {
    if (expectedActive.get(survivorWin) === wc) tabsApi.onActivated!(wc.id)
  })
  assert.equal(moved, 1)
  assert.deepEqual(events, [{ tabId: 301, windowId: 2 }])
  assert.equal(store.tabDetailsCache?.get(301)?.active, true)
  assert.equal(store.tabDetailsCache?.get(302)?.active, true)
})
