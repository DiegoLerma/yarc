import type { BaseWindow, WebContents } from 'electron'

/** Shape of `electron-chrome-extensions`'s internal `ctx.store`, used to move a tab between windows without firing `removeTab` or duplicating observers. */
export interface ExtensionLibraryStore {
  tabs?: Set<WebContents>
  tabToWindow?: WeakMap<WebContents, BaseWindow>
  windowToActiveTab?: WeakMap<BaseWindow, WebContents>
  tabDetailsCache?: Map<number, { windowId?: number; active?: boolean }>
  addWindow?: (win: BaseWindow) => void
  setActiveTab?: (tab: WebContents) => void
}

/** Shape of `electron-chrome-extensions`'s internal `api.tabs` surface used to preserve per-window active state after global `onActivated` wipes. */
export interface ExtensionLibraryTabsApi {
  onActivated?: (tabId: number) => void
}

export type RehomeResult = 'rehomed' | 'untracked' | 'unsupported'

function liveWindow(win: BaseWindow | undefined): BaseWindow | undefined {
  return win && !win.isDestroyed() ? win : undefined
}

/** Reconciles `windowToActiveTab` and `tabDetailsCache` per live window against YARC's window state, since `electron-chrome-extensions`'s `onActivated` clears `active` across all windows and `addTab` can activate background tabs. */
export function reconcileLibraryActiveTabs(
  store: ExtensionLibraryStore | undefined,
  expectedActiveByWin?: ReadonlyMap<BaseWindow, WebContents>,
  managedWindows?: ReadonlySet<BaseWindow>
): void {
  if (!store?.tabs || !store.tabToWindow || !store.windowToActiveTab) return
  if (managedWindows) {
    for (const candidate of managedWindows) {
      const win = liveWindow(candidate)
      if (!win) continue
      const expected = expectedActiveByWin?.get(win)
      if (expected && !expected.isDestroyed() && store.tabs.has(expected) && store.tabToWindow.get(expected) === win) {
        store.windowToActiveTab.set(win, expected)
      } else {
        store.windowToActiveTab.delete(win)
      }
    }
  } else if (expectedActiveByWin) {
    for (const [candidate, expected] of expectedActiveByWin) {
      const win = liveWindow(candidate)
      if (!win) continue
      if (!expected.isDestroyed() && store.tabs.has(expected) && store.tabToWindow.get(expected) === win) {
        store.windowToActiveTab.set(win, expected)
      } else {
        store.windowToActiveTab.delete(win)
      }
    }
  }
  if (!store.tabDetailsCache) return
  for (const wc of store.tabs) {
    if (wc.isDestroyed()) continue
    const cached = store.tabDetailsCache.get(wc.id)
    if (!cached) continue
    const win = liveWindow(store.tabToWindow.get(wc))
    if (!win) {
      cached.active = false
      continue
    }
    cached.windowId = win.id
    cached.active = store.windowToActiveTab.get(win) === wc
  }
}

/** Wraps `api.tabs.onActivated` once so both YARC and extension-driven activations (`chrome.tabs.update`, `chrome.tabs.create`, `observeTab`) reconcile per-window active state synchronously. */
export function installPerWindowActiveSync(tabsApi: ExtensionLibraryTabsApi | undefined, reconcile: () => void): boolean {
  if (!tabsApi || typeof tabsApi.onActivated !== 'function') return false
  const original = tabsApi.onActivated.bind(tabsApi)
  tabsApi.onActivated = (tabId: number): void => {
    try {
      original(tabId)
    } finally {
      reconcile()
    }
  }
  return true
}

export function rehomeInLibraryStore(store: ExtensionLibraryStore | undefined, wc: WebContents, win: BaseWindow, activate: () => void): RehomeResult {
  if (!store?.tabs || !store.tabToWindow || win.isDestroyed()) return 'unsupported'
  if (!store.tabs.has(wc)) return 'untracked'
  const previous = store.tabToWindow.get(wc)
  if (previous === win) {
    reconcileLibraryActiveTabs(store)
    return 'rehomed'
  }
  const livePrevious = liveWindow(previous)
  if (livePrevious && store.windowToActiveTab?.get(livePrevious) === wc) store.windowToActiveTab.delete(livePrevious)
  store.tabToWindow.set(wc, win)
  store.addWindow?.(win)
  const cached = store.tabDetailsCache?.get(wc.id)
  if (cached) cached.windowId = win.id
  if (!store.windowToActiveTab?.get(win)) activate()
  reconcileLibraryActiveTabs(store)
  return 'rehomed'
}

export function rehomeWindowInLibraryStore(
  store: ExtensionLibraryStore | undefined,
  closingWin: BaseWindow,
  fallbackWin: BaseWindow,
  activate: (wc: WebContents) => void
): number {
  if (!store?.tabs || !store.tabToWindow || closingWin === fallbackWin || fallbackWin.isDestroyed()) return 0
  let moved = 0
  for (const wc of store.tabs) {
    if (wc.isDestroyed() || store.tabToWindow.get(wc) !== closingWin) continue
    if (rehomeInLibraryStore(store, wc, fallbackWin, () => activate(wc)) === 'rehomed') moved++
  }
  reconcileLibraryActiveTabs(store)
  return moved
}
