import { screen } from 'electron'
import type { DropTarget } from '../../shared/actions'
import { gatherAllSplits } from '../../shared/split'
import { sameRect } from '../../shared/state-sync'
import { findItem, profileOfItem, spaceItems } from '../../shared/tree'
import type { ID, OverlayMode } from '../../shared/types'
import type { Browser, WindowSession } from '../browser'
import { newId } from '../core/store'
import { supportsGlobalPointerBounds, visibleWindows } from '../core/window'
import {
  addHeldTab,
  createBlankWorkspace,
  originSpaceIdForTab,
  removeHeldTab,
  reorderHeldTab,
  resolveWindowDropTarget,
  type HitTestWindow
} from './blank-state'
import { detachedBounds, detachedOriginState, newView, targetSpaceForTab, type ScreenPoint } from './window-state'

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

function detachTabViews(browser: Browser, tabId: ID): void {
  const liveTab = browser.live.get(tabId)
  if (!liveTab || liveTab.destroyed) return
  for (const window of browser.wins) {
    if (window.fullscreenTab === liveTab) window.fullscreenTab = undefined
  }
  browser.detachEverywhere(liveTab.view)
  const devtoolsView = browser.devtools.viewOf(liveTab)
  if (devtoolsView) browser.detachEverywhere(devtoolsView)
}

function clearTabFromAllMainWindows(browser: Browser, tabId: ID, excludedIds: ReadonlySet<ID>): void {
  const liveIds = browser.liveIds()
  for (const mainWindow of browser.mainWindows()) {
    browser.inWin(mainWindow, () => {
      const shownElsewhere = new Set<ID>(excludedIds)
      for (const candidate of browser.wins) {
        if (candidate === mainWindow || !candidate.open || candidate.replaced) continue
        for (const pane of candidate.layout.views) if (!pane.elsewhere) shownElsewhere.add(pane.id)
      }
      const hadPaneInLayout = mainWindow.layout.views.some((pane) => pane.id === tabId)
      let anyChanged = false
      for (const space of browser.state.spaces) {
        const plan = detachedOriginState({
          space,
          tabId,
          visibleItems: spaceItems(browser.state, space),
          liveIds,
          shownElsewhere,
          mru: browser.tabs.mru
        })
        if (!plan.changed) continue
        anyChanged = true
        space.splits = plan.splits
        if (space.splits.length) Object.assign(space, gatherAllSplits(space))
        space.activeItemId = plan.activeItemId
        if (space.id === browser.state.activeSpaceId && plan.activeItemId) {
          const replacement = findItem(browser.state, plan.activeItemId)?.item
          if (replacement) browser.syncReplacementTab(replacement, mainWindow)
        }
      }
      if (anyChanged || hadPaneInLayout) browser.layout()
    })
  }
}

function clearOriginDragAndOverlay(browser: Browser, origin: WindowSession, tabId: ID): void {
  browser.inWin(origin, () => {
    if (origin.tabDrag) browser.setTabDrag(undefined)
    const activeId = origin.blank ? origin.blank.activeItemId : browser.space.activeItemId
    if (isOverlayForTab(origin.main.overlayMode, tabId, activeId === tabId)) browser.setOverlay({ kind: 'none' }, false)
  })
}

function applyBoundsOnShow(browser: Browser, created: WindowSession, bounds: ReturnType<typeof detachedBounds>): void {
  created.main.win.once('show', () => {
    // On Windows with mixed display scaling, BrowserWindow can size itself with the source monitor's DPI before moving.
    if (process.platform === 'win32' && !created.main.win.isDestroyed() && !sameRect(created.main.win.getBounds(), bounds)) created.main.win.setBounds(bounds)
    browser.resumeIn(created, () => browser.focusWhatIsShown())
  })
}

function openTabInIncognitoWindow(browser: Browser, tabId: ID, options: DetachTabOptions): WindowSession | undefined {
  const origin = options.origin ?? browser.cur
  let originSpaceId: ID | undefined
  let targetSpaceId: ID | undefined
  let originBounds: ReturnType<WindowSession['main']['win']['getNormalBounds']> | undefined
  let originPlan: ReturnType<typeof detachedOriginState> | undefined
  const displaced = browser.wins.filter(
    (candidate) => candidate !== origin && candidate.open && !candidate.replaced && candidate.layout.views.some((pane) => pane.id === tabId)
  )

  browser.inWin(origin, () => {
    const originSpace = browser.space
    originSpaceId = originSpace.id
    targetSpaceId = targetSpaceForTab(browser.state, tabId, originSpaceId)
    if (!targetSpaceId) return
    const liveIds = browser.liveIds()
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
    detachTabViews(browser, tabId)
  })

  if (!originSpaceId || !targetSpaceId || !originBounds || !originPlan) return undefined

  const originDisplay = screen.getDisplayMatching(originBounds)
  const workAreas = screen.getAllDisplays().map((display) => display.workArea)
  const bounds = detachedBounds({ originBounds, originWorkArea: originDisplay.workArea, workAreas, dropPoint: options.dropPoint })
  const view = newView(newId(), targetSpaceId, bounds)
  view.selected[targetSpaceId] = tabId
  browser.state.windows.push(view)
  const created = browser.openWindow(view)
  applyBoundsOnShow(browser, created, bounds)

  if (originPlan.changed && origin.open) {
    const nextSplits = originPlan.splits
    const nextActiveId = originPlan.activeItemId
    const spaceIdToUpdate = originSpaceId
    browser.inWin(origin, () => {
      const space = browser.store.space(spaceIdToUpdate)
      if (!space) return
      space.splits = nextSplits
      if (space.splits.length) Object.assign(space, gatherAllSplits(space))
      space.activeItemId = nextActiveId
      if (nextActiveId) {
        const replacement = findItem(browser.state, nextActiveId)?.item
        if (replacement) browser.syncReplacementTab(replacement, origin)
      }
      browser.layout()
    })
  }

  for (const other of displaced) {
    if (other.open && !other.replaced) browser.inWin(other, () => browser.layout())
  }

  browser.store.save()
  browser.emitSoon()
  return created
}

export function openTabInNewWindow(browser: Browser, tabId: ID, options: DetachTabOptions = {}): WindowSession | undefined {
  const origin = options.origin ?? browser.cur
  if (!canOpenTabInNewWindow(origin, tabId)) return undefined
  if (!findItem(browser.state, tabId)) return undefined
  if (browser.incognito) return openTabInIncognitoWindow(browser, tabId, { ...options, origin })
  return openTabInBlankWindow(browser, tabId, { ...options, origin })
}

function relocateSingleTabBlankWindow(origin: WindowSession, bounds: ReturnType<typeof detachedBounds>, dropPoint?: ScreenPoint): WindowSession {
  if (dropPoint && !origin.main.win.isDestroyed()) {
    if (origin.main.win.isMaximized()) origin.main.win.unmaximize()
    origin.main.win.setBounds(bounds)
  }
  origin.main.win.focus()
  return origin
}

function refreshBlankReplacement(browser: Browser, blankWindow: WindowSession): void {
  if (!blankWindow.blank || !blankWindow.open || blankWindow.blank.held.length === 0) return
  browser.inWin(blankWindow, () => {
    const nextId = blankWindow.blank!.activeItemId
    const nextFound = nextId ? findItem(browser.state, nextId) : undefined
    if (nextFound) browser.syncReplacementTab(nextFound.item, blankWindow)
    browser.layout()
  })
}

function closeBlankIfEmpty(blankWindow: WindowSession): void {
  if (blankWindow.blank && blankWindow.open && blankWindow.blank.held.length === 0) blankWindow.main.win.close()
}

export function openTabInBlankWindow(browser: Browser, tabId: ID, options: DetachTabOptions = {}): WindowSession | undefined {
  const origin = options.origin ?? browser.cur
  if (browser.incognito || !canOpenTabInNewWindow(origin, tabId)) return undefined
  const found = findItem(browser.state, tabId)
  if (!found) return undefined

  const originBounds = origin.main.win.getNormalBounds()
  const originDisplay = screen.getDisplayMatching(originBounds)
  const workAreas = screen.getAllDisplays().map((display) => display.workArea)
  const bounds = detachedBounds({ originBounds, originWorkArea: originDisplay.workArea, workAreas, dropPoint: options.dropPoint })

  if (origin.blank && origin.blank.held.includes(tabId) && origin.blank.held.length === 1) {
    return relocateSingleTabBlankWindow(origin, bounds, options.dropPoint)
  }

  const profileId = profileOfItem(browser.state, tabId)
  if (!profileId) return undefined
  const originSpaceId = origin.blank ? origin.blank.homeSpaceId : browser.spaceIdOfWindow(origin)
  const homeSpaceId = targetSpaceForTab(browser.state, tabId, originSpaceId) ?? originSpaceId

  clearOriginDragAndOverlay(browser, origin, tabId)

  const previousHolder = browser.blankWindowHolding(tabId)
  let rememberedFavoriteSpace = found.loc.kind === 'favorite' ? homeSpaceId : undefined
  if (previousHolder?.blank) {
    rememberedFavoriteSpace = previousHolder.blank.favoriteOrigins.get(tabId) ?? rememberedFavoriteSpace
    removeHeldTab(previousHolder.blank, tabId, { mru: browser.tabs.mru, liveIds: browser.liveIds() })
  }

  detachTabViews(browser, tabId)
  if (previousHolder) refreshBlankReplacement(browser, previousHolder)

  const blank = createBlankWorkspace(newId(), profileId, homeSpaceId, tabId, rememberedFavoriteSpace)
  const view = newView(blank.id, homeSpaceId, bounds)
  const created = browser.openWindow(view, false, blank)
  applyBoundsOnShow(browser, created, bounds)

  clearTabFromAllMainWindows(browser, tabId, browser.heldTabIds())

  if (previousHolder) closeBlankIfEmpty(previousHolder)

  browser.store.save()
  browser.emitSoon()
  return created
}

export function moveTabToBlankWindow(
  browser: Browser,
  tabId: ID,
  target: WindowSession,
  options: { origin?: WindowSession; index?: number } = {}
): WindowSession | undefined {
  if (browser.incognito || !target.open || !target.blank) return undefined
  const origin = options.origin ?? browser.cur
  if (!canOpenTabInNewWindow(origin, tabId)) return undefined
  const found = findItem(browser.state, tabId)
  if (!found) return undefined

  const profileId = profileOfItem(browser.state, tabId)
  if (!profileId) return undefined
  // Each Blank Window belongs to a single profile so extensions, cookies and Ctrl+T never mix profiles.
  if (profileId !== target.blank.profileId) return openTabInBlankWindow(browser, tabId, { origin })

  clearOriginDragAndOverlay(browser, origin, tabId)

  const previousHolder = browser.blankWindowHolding(tabId)
  if (previousHolder === target) {
    if (options.index !== undefined) reorderHeldTab(target.blank, tabId, options.index)
    browser.inWin(target, () => browser.activate(tabId))
    target.main.win.focus()
    return target
  }

  let favoriteOriginSpaceId = found.loc.kind === 'favorite' ? (origin.blank ? origin.blank.homeSpaceId : browser.spaceIdOfWindow(origin)) : undefined
  if (previousHolder?.blank) {
    favoriteOriginSpaceId = previousHolder.blank.favoriteOrigins.get(tabId) ?? favoriteOriginSpaceId
    removeHeldTab(previousHolder.blank, tabId, { mru: browser.tabs.mru, liveIds: browser.liveIds() })
  }

  detachTabViews(browser, tabId)
  if (previousHolder) refreshBlankReplacement(browser, previousHolder)
  addHeldTab(target.blank, tabId, { activate: true, favoriteOriginSpaceId, index: options.index })

  const liveTab = browser.live.get(tabId)
  if (liveTab && !liveTab.destroyed) browser.extensions.rehomeTab(liveTab, target.main.win, { syncActive: false })

  browser.inWin(target, () => browser.activate(tabId))
  target.main.win.focus()

  clearTabFromAllMainWindows(browser, tabId, browser.heldTabIds())

  if (previousHolder) closeBlankIfEmpty(previousHolder)

  browser.store.save()
  browser.emitSoon()
  return target
}

export function returnTabFromBlank(
  browser: Browser,
  tabId?: ID,
  options: { target?: WindowSession; spaceId?: ID; focus?: boolean; movePinned?: boolean } = {}
): boolean {
  const holder = tabId ? browser.blankWindowHolding(tabId) : browser.cur?.blank ? browser.cur : undefined
  if (!holder?.blank) return false
  const resolvedId = tabId ?? holder.blank.activeItemId ?? holder.blank.held[0]
  if (!resolvedId || !holder.blank.held.includes(resolvedId)) return false
  if (!canOpenTabInNewWindow(holder, resolvedId)) return false

  clearOriginDragAndOverlay(browser, holder, resolvedId)
  const originSpaceId = originSpaceIdForTab(browser.state, holder.blank, resolvedId)
  removeHeldTab(holder.blank, resolvedId, { mru: browser.tabs.mru, liveIds: browser.liveIds() })
  detachTabViews(browser, resolvedId)
  refreshBlankReplacement(browser, holder)

  const found = findItem(browser.state, resolvedId)
  let targetMain = (options.target?.open && !options.target.blank ? options.target : undefined) ?? browser.preferredMainWindow()
  if (!targetMain && found) {
    browser.ensureWindow()
    targetMain = browser.preferredMainWindow()
  }

  const liveTab = browser.live.get(resolvedId)
  if (targetMain && found) {
    if (liveTab && !liveTab.destroyed) browser.extensions.rehomeTab(liveTab, targetMain.main.win, { syncActive: false })
    const shouldFocus = options.focus !== false
    browser.inWin(targetMain, () => {
      if (options.spaceId && (found.loc.kind === 'today' || (options.movePinned && found.loc.kind === 'pinned')) && found.loc.spaceId !== options.spaceId) {
        const destSpace = browser.store.space(options.spaceId)
        if (destSpace && destSpace.profileId === holder.blank!.profileId) browser.tabs.moveToSpace(resolvedId, destSpace.id)
      }
      const candidateSpace = options.spaceId ? browser.store.space(options.spaceId) : undefined
      const targetSpace = (candidateSpace && candidateSpace.profileId === holder.blank!.profileId ? candidateSpace : undefined) ?? browser.store.space(originSpaceId)
      if (targetSpace && found.loc.kind === 'favorite' && browser.state.activeSpaceId !== targetSpace.id) browser.state.activeSpaceId = targetSpace.id
      browser.activate(resolvedId, shouldFocus)
    })
    if (shouldFocus) targetMain.main.win.focus()
  }

  closeBlankIfEmpty(holder)

  browser.store.save()
  browser.emitSoon()
  return true
}

export function returnAllFromBlank(
  browser: Browser,
  blankWindow: WindowSession,
  options: { target?: WindowSession; focus?: boolean; closeWindow?: boolean; openMainIfMissing?: boolean; allowFullscreen?: boolean } = {}
): void {
  const blank = blankWindow.blank
  if (!blank) return
  if (!options.allowFullscreen && blankWindow.fullscreenTab) {
    browser.inWin(blankWindow, () => browser.toast('Exit full screen first'))
    return
  }
  if (blank.held.length === 0) {
    if (options.closeWindow && blankWindow.open) blankWindow.main.win.close()
    return
  }
  const activeId = blank.activeItemId ?? blank.held[0]
  const returnedIds = [...blank.held]
  const activeOriginSpaceId = activeId ? originSpaceIdForTab(browser.state, blank, activeId) : blank.homeSpaceId

  blank.held = []
  blank.splits = []
  blank.activeItemId = undefined
  blank.favoriteOrigins.clear()
  blankWindow.fullscreenTab = undefined

  if (blankWindow.open) {
    blankWindow.main.show([])
    blankWindow.main.setTop(undefined)
  }

  let targetMain = (options.target?.open && !options.target.blank ? options.target : undefined) ?? browser.preferredMainWindow()
  if (!targetMain && options.openMainIfMissing) {
    browser.ensureWindow()
    targetMain = browser.preferredMainWindow()
  }
  if (targetMain) {
    const syncActive = options.focus === false
    for (const id of returnedIds) {
      const liveTab = browser.live.get(id)
      if (liveTab && !liveTab.destroyed) browser.extensions.rehomeTab(liveTab, targetMain.main.win, { syncActive })
    }
    const activeFound = activeId ? findItem(browser.state, activeId) : undefined
    if (activeFound && options.focus !== false) {
      browser.inWin(targetMain, () => {
        if (activeFound.loc.kind === 'favorite' && browser.store.space(activeOriginSpaceId)) browser.state.activeSpaceId = activeOriginSpaceId
        browser.activate(activeId!, true)
      })
      targetMain.main.win.focus()
    } else {
      for (const mainWindow of browser.mainWindows()) browser.inWin(mainWindow, () => browser.layout())
    }
  }

  if (options.closeWindow && blankWindow.open) blankWindow.main.win.close()
  browser.store.save()
  browser.emitSoon()
}

export function handleCrossWindowSidebarDrop(browser: Browser, tabId: ID, target: DropTarget): boolean {
  const destination = browser.cur
  const dragOrigin = browser.wins.find((candidate) => candidate.open && candidate.tabDrag === tabId)
  if (dragOrigin) browser.inWin(dragOrigin, () => browser.setTabDrag(undefined))

  const holder = browser.blankWindowHolding(tabId)
  if (destination.blank) {
    if (holder === destination) {
      reorderHeldTab(destination.blank, tabId, target.index)
      browser.emitSoon()
      return true
    }
    moveTabToBlankWindow(browser, tabId, destination, { origin: dragOrigin ?? holder ?? destination, index: target.index })
    return true
  }

  if (holder?.blank) {
    const destSpace = browser.space
    const sameProfile = destSpace.profileId === holder.blank.profileId
    const heldBefore = browser.heldTabIds()
    const anchorId =
      sameProfile && target.section === 'today' ? destSpace.today.filter((item) => !heldBefore.has(item.id))[target.index]?.id : undefined
    returnTabFromBlank(browser, tabId, { target: destination, spaceId: sameProfile ? destSpace.id : undefined, movePinned: true })
    if (sameProfile && browser.cur === destination && browser.space.id === destSpace.id && findItem(browser.state, tabId)) {
      if (target.section === 'today') {
        const heldAfter = browser.heldTabIds()
        const visibleAfter = destSpace.today.filter((item) => !heldAfter.has(item.id))
        const anchorIndex = anchorId ? visibleAfter.findIndex((item) => item.id === anchorId) : -1
        browser.tabs.move(tabId, { section: 'today', index: anchorIndex >= 0 ? anchorIndex : visibleAfter.length })
      } else {
        browser.tabs.move(tabId, target)
      }
    }
    return true
  }

  return false
}

export function handleCrossWindowSpaceDrop(browser: Browser, tabId: ID, spaceId: ID): boolean {
  const holder = browser.blankWindowHolding(tabId)
  if (!holder?.blank) return false
  const destination = browser.cur
  const dragOrigin = browser.wins.find((candidate) => candidate.open && candidate.tabDrag === tabId)
  if (dragOrigin) browser.inWin(dragOrigin, () => browser.setTabDrag(undefined))
  const targetSpace = browser.store.space(spaceId)
  if (!targetSpace || targetSpace.profileId !== holder.blank.profileId) return true
  const targetMain = !destination.blank ? destination : browser.preferredMainWindow()
  returnTabFromBlank(browser, tabId, { target: targetMain, spaceId: targetSpace.id, movePinned: true })
  return true
}

export function detachDraggedTab(browser: Browser, tabId: ID): WindowSession | undefined {
  const origin = browser.cur
  const wasDraggingTab = origin.tabDrag === tabId
  if (origin.tabDrag) browser.setTabDrag(undefined)
  if (!wasDraggingTab || !canOpenTabInNewWindow(origin, tabId)) return undefined
  if (!supportsGlobalPointerBounds()) return undefined

  const dropPoint = screen.getCursorScreenPoint()
  const sessionById = new Map(browser.wins.filter((win) => win.open).map((win) => [win.main.win.id, win]))
  const visible: HitTestWindow[] = visibleWindows().map((entry) => {
    const session = sessionById.get(entry.id)
    return {
      id: entry.id,
      bounds: entry.bounds,
      isBrowserWindow: !!session,
      lastFocusedAt: Math.max(entry.lastFocusedAt, session?.lastFocusedAt ?? 0)
    }
  })
  const hit = resolveWindowDropTarget({ dropPoint, originWindowId: origin.main.win.id, visibleWindows: visible })
  if (hit.kind === 'origin' || hit.kind === 'blocked') return undefined

  const dismissFloatingSidebar = (): void => {
    if (origin.sidebarReveal && origin.main.overlayMode.kind === 'sidebar') {
      origin.sidebarReveal = false
      browser.inWin(origin, () => browser.setOverlay({ kind: 'none' }, false))
    }
  }

  if (hit.kind === 'window') {
    const targetWindow = sessionById.get(hit.id)
    if (!targetWindow) return undefined
    if (browser.incognito) return undefined
    dismissFloatingSidebar()
    if (origin.blank && !targetWindow.blank) {
      returnTabFromBlank(browser, tabId, { target: targetWindow, spaceId: browser.spaceIdOfWindow(targetWindow) })
      return targetWindow
    }
    if (targetWindow.blank) return moveTabToBlankWindow(browser, tabId, targetWindow, { origin })
    return undefined
  }

  dismissFloatingSidebar()
  return openTabInNewWindow(browser, tabId, { origin, dropPoint })
}
