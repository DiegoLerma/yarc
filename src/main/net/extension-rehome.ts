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

export type RehomeResult = 'rehomed' | 'untracked' | 'unsupported'

/** Reconciles `tabDetailsCache.active` per window against `windowToActiveTab`, since `electron-chrome-extensions`'s `onActivated` clears `active` across all windows. */
export function syncActiveCachePerWindow(store: ExtensionLibraryStore | undefined): void {
  if (!store?.tabs || !store.tabToWindow || !store.windowToActiveTab || !store.tabDetailsCache) return
  for (const wc of store.tabs) {
    if (wc.isDestroyed()) continue
    const cached = store.tabDetailsCache.get(wc.id)
    if (!cached) continue
    const win = store.tabToWindow.get(wc)
    if (win) cached.windowId = win.id
    cached.active = !!win && store.windowToActiveTab.get(win) === wc
  }
}

export function rehomeInLibraryStore(store: ExtensionLibraryStore | undefined, wc: WebContents, win: BaseWindow, activate: () => void): RehomeResult {
  if (!store?.tabs || !store.tabToWindow) return 'unsupported'
  if (!store.tabs.has(wc)) return 'untracked'
  const previous = store.tabToWindow.get(wc)
  if (previous === win) {
    syncActiveCachePerWindow(store)
    return 'rehomed'
  }
  if (previous && store.windowToActiveTab?.get(previous) === wc) store.windowToActiveTab.delete(previous)
  store.tabToWindow.set(wc, win)
  store.addWindow?.(win)
  const cached = store.tabDetailsCache?.get(wc.id)
  if (cached) cached.windowId = win.id
  if (!store.windowToActiveTab?.get(win)) activate()
  syncActiveCachePerWindow(store)
  return 'rehomed'
}

export function rehomeWindowInLibraryStore(
  store: ExtensionLibraryStore | undefined,
  closingWin: BaseWindow,
  fallbackWin: BaseWindow,
  activate: (wc: WebContents) => void
): number {
  if (!store?.tabs || !store.tabToWindow || closingWin === fallbackWin) return 0
  let moved = 0
  for (const wc of store.tabs) {
    if (wc.isDestroyed() || store.tabToWindow.get(wc) !== closingWin) continue
    if (rehomeInLibraryStore(store, wc, fallbackWin, () => activate(wc)) === 'rehomed') moved++
  }
  syncActiveCachePerWindow(store)
  return moved
}
