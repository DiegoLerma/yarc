import type { BaseWindow, WebContents } from 'electron'

export interface ExtensionTabDetails {
  windowId?: number
  active?: boolean
  index?: number
}

/** Shape of `electron-chrome-extensions`'s internal `ctx.store`, used to move a tab between windows without firing `removeTab` or duplicating observers. */
export interface ExtensionLibraryStore {
  tabs?: Set<WebContents>
  tabToWindow?: WeakMap<WebContents, BaseWindow>
  windowToActiveTab?: WeakMap<BaseWindow, WebContents>
  tabDetailsCache?: Map<number, ExtensionTabDetails>
  lastFocusedWindowId?: number
  addWindow?: (win: BaseWindow) => void
  setActiveTab?: (tab: WebContents) => void
}

export interface ExtensionQueryEvent {
  type?: string
  sender?: WebContents
}

export interface ExtensionQueryInfo {
  windowId?: number
  currentWindow?: boolean
  lastFocusedWindow?: boolean
  [key: string]: unknown
}

/** Shape of `electron-chrome-extensions`'s internal `api.tabs` surface used to preserve per-window active state and normalize `currentWindow` queries. */
export interface ExtensionLibraryTabsApi {
  onActivated?: (tabId: number) => void
  query?: (event: ExtensionQueryEvent | undefined, info?: ExtensionQueryInfo) => ExtensionTabDetails[]
}

export interface ExtensionLibraryRouter {
  handle?: (name: string, callback: (event: ExtensionQueryEvent | undefined, info?: ExtensionQueryInfo) => ExtensionTabDetails[]) => void
}

export type RehomeResult = 'rehomed' | 'untracked' | 'destroyed' | 'unsupported'

function liveWindow(win: BaseWindow | undefined): BaseWindow | undefined {
  return win && !win.isDestroyed() ? win : undefined
}

/** electron-chrome-extensions clears `active` across every window on `onActivated` and can activate background tabs on `addTab`. */
export function reconcileLibraryActiveTabs(
  store: ExtensionLibraryStore | undefined,
  expectedActiveByWin?: ReadonlyMap<BaseWindow, WebContents>,
  managedWindows?: ReadonlySet<BaseWindow>
): void {
  if (!store?.tabs || !store.tabToWindow || !store.windowToActiveTab) return
  const windowsToSync = managedWindows ?? expectedActiveByWin?.keys()
  if (windowsToSync) {
    for (const candidate of windowsToSync) {
      const win = liveWindow(candidate)
      if (!win) continue
      const expected = expectedActiveByWin?.get(win)
      if (expected && !expected.isDestroyed() && store.tabs.has(expected) && store.tabToWindow.get(expected) === win) {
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
      cached.windowId = -1
      cached.active = false
      continue
    }
    cached.windowId = win.id
    cached.active = store.windowToActiveTab.get(win) === wc
  }
}

export interface PerWindowSyncHooks {
  reconcile: () => void
  shouldSuppressActivation?: (tabId: number) => boolean
  isLiveWindowId?: (windowId: number) => boolean
  focusedWindowId?: () => number | undefined
  fallbackFocusedWindowId?: () => number | undefined
  windowIdForSender?: (sender: WebContents) => number | undefined
}

/** electron-chrome-extensions 4.10 wipes `tabDetailsCache.active` globally in `onActivated`, fires `onActivated` on background `addTab`, and ignores `currentWindow`/`lastFocusedWindow` in `tabs.query`. */
export function installPerWindowActiveSync(
  tabsApi: ExtensionLibraryTabsApi | undefined,
  store: ExtensionLibraryStore | undefined,
  router: ExtensionLibraryRouter | undefined,
  hooks: PerWindowSyncHooks
): boolean {
  if (!tabsApi || typeof tabsApi.onActivated !== 'function' || typeof tabsApi.query !== 'function' || !store || !router || typeof router.handle !== 'function') {
    return false
  }
  const originalOnActivated = tabsApi.onActivated.bind(tabsApi)
  tabsApi.onActivated = (tabId: number): void => {
    try {
      if (!hooks.shouldSuppressActivation?.(tabId)) originalOnActivated(tabId)
    } finally {
      hooks.reconcile()
    }
  }
  const originalQuery = tabsApi.query.bind(tabsApi)
  const normalizedQuery = (event: ExtensionQueryEvent | undefined, info?: ExtensionQueryInfo): ExtensionTabDetails[] => {
    const query = info ?? {}
    const tabs = originalQuery(event, query) ?? []
    if (query.currentWindow === undefined && query.lastFocusedWindow === undefined) return tabs
    const liveFocused = hooks.focusedWindowId?.()
    const storedFocused = store.lastFocusedWindowId
    const lastFocusedId =
      liveFocused ??
      (typeof storedFocused === 'number' && (!hooks.isLiveWindowId || hooks.isLiveWindowId(storedFocused))
        ? storedFocused
        : hooks.fallbackFocusedWindowId?.())
    const senderWin = event?.type === 'frame' && event.sender ? liveWindow(store.tabToWindow?.get(event.sender)) : undefined
    const senderFallbackId = !senderWin && event?.type === 'frame' && event.sender ? hooks.windowIdForSender?.(event.sender) : undefined
    const currentId = senderWin ? senderWin.id : senderFallbackId ?? lastFocusedId
    const filtered = tabs.filter((tab) => {
      if (query.currentWindow !== undefined) {
        if (query.currentWindow ? currentId === undefined || tab.windowId !== currentId : currentId !== undefined && tab.windowId === currentId) return false
      }
      if (query.lastFocusedWindow !== undefined) {
        if (query.lastFocusedWindow ? lastFocusedId === undefined || tab.windowId !== lastFocusedId : lastFocusedId !== undefined && tab.windowId === lastFocusedId) return false
      }
      return true
    })
    filtered.forEach((tab, index) => {
      tab.index = index
    })
    return filtered
  }
  tabsApi.query = normalizedQuery
  router.handle('tabs.query', normalizedQuery)
  return true
}

export function rehomeInLibraryStore(store: ExtensionLibraryStore | undefined, wc: WebContents, win: BaseWindow, activate?: () => void): RehomeResult {
  if (win.isDestroyed()) return 'destroyed'
  if (!store?.tabs || !store.tabToWindow) return 'unsupported'
  if (!store.tabs.has(wc)) return 'untracked'
  const previous = store.tabToWindow.get(wc)
  if (previous === win) {
    if (activate) reconcileLibraryActiveTabs(store)
    return 'rehomed'
  }
  const livePrevious = liveWindow(previous)
  if (livePrevious && store.windowToActiveTab?.get(livePrevious) === wc) store.windowToActiveTab.delete(livePrevious)
  store.tabToWindow.set(wc, win)
  store.addWindow?.(win)
  const cached = store.tabDetailsCache?.get(wc.id)
  if (cached) cached.windowId = win.id
  if (activate) {
    if (!store.windowToActiveTab?.get(win)) activate()
    reconcileLibraryActiveTabs(store)
  }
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
