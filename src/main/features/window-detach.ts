import { screen } from 'electron'
import type { DropTarget } from '../../shared/actions'
import { gatherAllSplits } from '../../shared/split'
import { findItem, profileOfItem, spaceItems } from '../../shared/tree'
import type { ID, OverlayMode } from '../../shared/types'
import type { Browser, WindowSession } from '../browser'
import { newId } from '../core/store'
import { addHeldTab, createBlankWorkspace, gatherAllBlankSplits, originSpaceIdForTab, removeHeldTab, reorderHeldTab } from './blank-state'
import { cascade, detachedOriginState, newView, targetSpaceForTab } from './window-state'

export interface DetachTabOptions {
  origin?: WindowSession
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
    if (isOverlayForTab(origin.main.overlayMode, tabId, browser.space.activeItemId === tabId)) browser.setOverlay({ kind: 'none' }, false)
  })
}

function removeFromBlankSession(browser: Browser, holder: WindowSession, tabId: ID): void {
  if (!holder.blank) return
  const liveIds = browser.liveIds()
  browser.inWin(holder, () => {
    const { removed, splits, nextActiveId } = removeHeldTab(holder.blank!, browser.space.splits, browser.space.activeItemId, tabId, {
      mru: browser.tabs.mru,
      liveIds
    })
    if (!removed) return
    browser.space.splits = splits
    browser.space.activeItemId = nextActiveId
  })
}

function refreshBlankReplacement(browser: Browser, blankWindow: WindowSession): void {
  if (!blankWindow.blank || !blankWindow.open || blankWindow.blank.held.length === 0) return
  browser.inWin(blankWindow, () => {
    const nextId = browser.space.activeItemId
    const nextFound = nextId ? findItem(browser.state, nextId) : undefined
    if (nextFound) browser.syncReplacementTab(nextFound.item, blankWindow)
    browser.layout()
  })
}

function closeBlankIfEmpty(blankWindow: WindowSession): void {
  if (blankWindow.blank && blankWindow.open && blankWindow.blank.held.length === 0) blankWindow.main.win.close()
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

  const bounds = cascade(originBounds, screen.getDisplayMatching(originBounds).workArea)
  const view = newView(newId(), targetSpaceId, bounds)
  view.selected[targetSpaceId] = tabId
  browser.state.windows.push(view)
  const created = browser.openWindow(view)
  created.main.win.once('show', () => browser.resumeIn(created, () => browser.focusWhatIsShown()))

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

export function openTabInBlankWindow(browser: Browser, tabId: ID, options: DetachTabOptions = {}): WindowSession | undefined {
  const origin = options.origin ?? browser.cur
  if (browser.incognito || !canOpenTabInNewWindow(origin, tabId)) return undefined
  const found = findItem(browser.state, tabId)
  if (!found) return undefined

  if (origin.blank && origin.blank.held.includes(tabId) && origin.blank.held.length === 1) {
    origin.main.win.focus()
    return origin
  }

  const profileId = profileOfItem(browser.state, tabId)
  if (!profileId) return undefined
  const originSpaceId = browser.spaceIdOfWindow(origin)
  const homeSpaceId = targetSpaceForTab(browser.state, tabId, originSpaceId) ?? originSpaceId
  const originBounds = origin.main.win.getNormalBounds()
  const bounds = cascade(originBounds, screen.getDisplayMatching(originBounds).workArea)

  clearOriginDragAndOverlay(browser, origin, tabId)

  const previousHolder = browser.blankWindowHolding(tabId)
  let rememberedFavoriteSpace = found.loc.kind === 'favorite' ? homeSpaceId : undefined
  if (previousHolder?.blank) {
    rememberedFavoriteSpace = previousHolder.blank.favoriteOrigins.get(tabId) ?? rememberedFavoriteSpace
    removeFromBlankSession(browser, previousHolder, tabId)
  }

  detachTabViews(browser, tabId)
  if (previousHolder) refreshBlankReplacement(browser, previousHolder)

  const blank = createBlankWorkspace(newId(), profileId, homeSpaceId, tabId, rememberedFavoriteSpace)
  const view = newView(blank.id, homeSpaceId, bounds)
  view.selected[homeSpaceId] = tabId
  const created = browser.openWindow(view, false, blank)
  created.main.win.once('show', () => browser.resumeIn(created, () => browser.focusWhatIsShown()))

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
    browser.inWin(target, () => {
      if (options.index !== undefined) reorderHeldTab(target.blank!, browser.space.splits, tabId, options.index)
      browser.activate(tabId)
    })
    target.main.win.focus()
    return target
  }

  let favoriteOriginSpaceId = found.loc.kind === 'favorite' ? browser.spaceIdOfWindow(origin) : undefined
  if (previousHolder?.blank) {
    favoriteOriginSpaceId = previousHolder.blank.favoriteOrigins.get(tabId) ?? favoriteOriginSpaceId
    removeFromBlankSession(browser, previousHolder, tabId)
  }

  detachTabViews(browser, tabId)
  if (previousHolder) refreshBlankReplacement(browser, previousHolder)
  addHeldTab(target.blank, tabId, { favoriteOriginSpaceId, index: options.index })

  const liveTab = browser.live.get(tabId)
  if (liveTab && !liveTab.destroyed) browser.extensions.rehomeTab(liveTab, target.main.win, { syncActive: false })

  browser.inWin(target, () => {
    if (browser.space.splits.length) gatherAllBlankSplits(target.blank!, browser.space.splits)
    browser.activate(tabId)
  })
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
  const activeInHolder = holder === browser.cur ? browser.space.activeItemId : holder.view.selected[holder.blank.homeSpaceId]
  const resolvedId = tabId ?? activeInHolder ?? holder.blank.held[0]
  if (!resolvedId || !holder.blank.held.includes(resolvedId)) return false
  if (!canOpenTabInNewWindow(holder, resolvedId)) return false

  clearOriginDragAndOverlay(browser, holder, resolvedId)
  const originSpaceId = originSpaceIdForTab(browser.state, holder.blank, resolvedId)
  removeFromBlankSession(browser, holder, resolvedId)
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
  const activeId = (blankWindow === browser.cur ? browser.space.activeItemId : blankWindow.view.selected[blank.homeSpaceId]) ?? blank.held[0]
  const returnedIds = [...blank.held]
  const activeOriginSpaceId = activeId ? originSpaceIdForTab(browser.state, blank, activeId) : blank.homeSpaceId

  blank.held = []
  blank.favoriteOrigins.clear()
  blankWindow.view.selected = {}
  blankWindow.view.splits = {}
  if (blankWindow === browser.cur) {
    browser.space.activeItemId = undefined
    browser.space.splits = []
  }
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
    for (const id of returnedIds) {
      const liveTab = browser.live.get(id)
      if (liveTab && !liveTab.destroyed) browser.extensions.rehomeTab(liveTab, targetMain.main.win, { syncActive: false })
    }
    const activeFound = activeId ? findItem(browser.state, activeId) : undefined
    if (activeFound && options.focus !== false) {
      browser.inWin(targetMain, () => {
        if (activeFound.loc.kind === 'favorite' && browser.store.space(activeOriginSpaceId)) browser.state.activeSpaceId = activeOriginSpaceId
        browser.activate(activeId!, true)
      })
      targetMain.main.win.focus()
    } else {
      browser.extensions.reconcile(blank.profileId)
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
      reorderHeldTab(destination.blank, browser.space.splits, tabId, target.index)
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
