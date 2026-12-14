import { screen } from 'electron'
import { sameRect } from '../../shared/state-sync'
import { findItem, spaceItems } from '../../shared/tree'
import type { ID, OverlayMode } from '../../shared/types'
import type { Browser, WindowSession } from '../browser'
import { newId } from '../core/store'
import { supportsGlobalPointerBounds, visibleWindowBounds } from '../core/window'
import { detachedBounds, detachedOriginState, isPointOutsideAllWindows, newView, targetSpaceForTab, type ScreenPoint } from './window-state'

export interface DetachTabOptions {
  origin?: WindowSession
  dropPoint?: ScreenPoint
}

function isOverlayForTab(mode: OverlayMode, tabId: ID, wasActive: boolean): boolean {
  if (mode.kind === 'find' || mode.kind === 'capture' || mode.kind === 'bends') return wasActive
  if (mode.kind === 'adblock' || mode.kind === 'ai-hints' || mode.kind === 'ai-notice' || mode.kind === 'agent-note') return mode.itemId === tabId
  return false
}

export function canOpenTabInNewWindow(origin: WindowSession | undefined, tabId: ID): boolean {
  return !!origin?.open && origin.fullscreenTab?.itemId !== tabId
}

export function openTabInNewWindow(browser: Browser, tabId: ID, options: DetachTabOptions = {}): WindowSession | undefined {
  const origin = options.origin ?? browser.cur
  if (!canOpenTabInNewWindow(origin, tabId)) return undefined
  if (!findItem(browser.state, tabId)) return undefined

  let originSpaceId: ID | undefined
  let targetSpaceId: ID | undefined
  let originBounds: ReturnType<WindowSession['main']['win']['getNormalBounds']> | undefined
  let originPlan: ReturnType<typeof detachedOriginState> | undefined

  browser.inWin(origin, () => {
    const originSpace = browser.space
    originSpaceId = originSpace.id
    targetSpaceId = targetSpaceForTab(browser.state, tabId, originSpaceId)
    if (!targetSpaceId) return
    const liveIds = new Set([...browser.live.entries()].filter(([, live]) => !live.destroyed).map(([liveId]) => liveId))
    const shownElsewhere = new Set<ID>()
    for (const candidate of browser.wins) {
      if (candidate === origin || !candidate.open || candidate.replaced) continue
      for (const pane of candidate.layout.views) if (!pane.elsewhere) shownElsewhere.add(pane.id)
    }
    originPlan = detachedOriginState({
      space: originSpace,
      tabId,
      visibleItems: spaceItems(browser.state, originSpace),
      liveIds,
      shownElsewhere,
      mru: browser.tabs.mru
    })
    if (origin.tabDrag) browser.setTabDrag(undefined)
    if (isOverlayForTab(origin.main.overlayMode, tabId, originSpace.activeItemId === tabId)) browser.setOverlay({ kind: 'none' }, false)
    originBounds = origin.main.win.getNormalBounds()
    const liveTab = browser.live.get(tabId)
    if (liveTab && !liveTab.destroyed) {
      origin.main.detach(liveTab.view)
      const devtoolsView = browser.devtools.viewOf(liveTab)
      if (devtoolsView) origin.main.detach(devtoolsView)
    }
  })

  if (!originSpaceId || !targetSpaceId || !originBounds || !originPlan) return undefined

  const originDisplay = screen.getDisplayMatching(originBounds)
  const workAreas = screen.getAllDisplays().map((display) => display.workArea)
  const bounds = detachedBounds({ originBounds, originWorkArea: originDisplay.workArea, workAreas, dropPoint: options.dropPoint })
  const view = newView(newId(), targetSpaceId, bounds)
  view.selected[targetSpaceId] = tabId
  browser.state.windows.push(view)
  const created = browser.openWindow(view)
  created.main.win.once('show', () => {
    // On Windows with mixed display scaling, BrowserWindow can size itself with the source monitor's DPI before moving.
    if (process.platform === 'win32' && !created.main.win.isDestroyed() && !sameRect(created.main.win.getBounds(), bounds)) created.main.win.setBounds(bounds)
    browser.resumeIn(created, () => browser.focusWhatIsShown())
  })

  if (originPlan.changed && origin.open) {
    const nextSplits = originPlan.splits
    const nextActiveId = originPlan.activeItemId
    const spaceIdToUpdate = originSpaceId
    browser.inWin(origin, () => {
      const space = browser.store.space(spaceIdToUpdate)
      if (!space) return
      space.splits = nextSplits
      space.activeItemId = nextActiveId
      if (nextActiveId) {
        const replacement = findItem(browser.state, nextActiveId)?.item
        if (replacement) browser.liveFor(replacement).loadIfEmpty()
      }
      browser.layout()
    })
  }

  browser.store.save()
  browser.emitSoon()
  return created
}

export function detachDraggedTab(browser: Browser, tabId: ID): WindowSession | undefined {
  const origin = browser.cur
  const wasDraggingTab = origin.tabDrag === tabId
  if (origin.tabDrag) browser.setTabDrag(undefined)
  if (!wasDraggingTab || !canOpenTabInNewWindow(origin, tabId)) return undefined
  if (!supportsGlobalPointerBounds()) return undefined
  const dropPoint = screen.getCursorScreenPoint()
  if (!isPointOutsideAllWindows(dropPoint, visibleWindowBounds())) return undefined
  if (origin.sidebarReveal && origin.main.overlayMode.kind === 'sidebar') {
    origin.sidebarReveal = false
    browser.inWin(origin, () => browser.setOverlay({ kind: 'none' }, false))
  }
  return openTabInNewWindow(browser, tabId, { origin, dropPoint })
}
