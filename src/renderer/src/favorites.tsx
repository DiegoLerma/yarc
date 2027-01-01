import { memo, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type RefObject } from 'react'
import type { AppState, ID, LiveInfo, Space, TabItem } from '../../shared/types'
import { cx, dispatch, motionReduced, openMenu } from './api'
import { favoritesDropIndex, favoritesSlotAt, favoritesVisualOrder, inColumn, inColumnAbove, type FavoritesGridMetrics } from './favorites-drag'
import { Favicon } from './icons'
import { RovingGroup } from './roving-group'
import { hasDragTab, readDrag, spokenTab, startDrag, StopSharing, tabTooltip } from './sidebar-tab-row'
import { easeFrom } from './space-motion'

const PENDING_DROP_MS = 150
const SHELF_CLOSE_FALLBACK_MS = 220

type PendingFav =
  | { key: string; kind: 'empty' }
  | { key: string; kind: 'filled'; slot: number; draggedId?: ID }

interface FavoritesDragState {
  shelfOpen: boolean
  shelfClosing: boolean
  shelfLatched: boolean
  slot: number | undefined
  liftedId: ID | undefined
  heldHeight: number | undefined
  pending: PendingFav | undefined
}

const INITIAL_FAV_DRAG: FavoritesDragState = {
  shelfOpen: false,
  shelfClosing: false,
  shelfLatched: false,
  slot: undefined,
  liftedId: undefined,
  heldHeight: undefined,
  pending: undefined
}

function cssLength(style: CSSStyleDeclaration, name: string, fallback: number): number {
  return parseFloat(style.getPropertyValue(name)) || fallback
}

function openShelfHeight(shelf: HTMLElement): number {
  const style = getComputedStyle(shelf)
  return cssLength(style, '--spacing-2xs', 4) + cssLength(style, '--tile-height', 48) + cssLength(style, '--spacing-sm', 8)
}

function readFavoritesMetrics(grid: HTMLElement): FavoritesGridMetrics {
  const rect = grid.getBoundingClientRect()
  const style = getComputedStyle(grid)
  const padLeft = parseFloat(style.paddingLeft) || 0
  const padRight = parseFloat(style.paddingRight) || 0
  const padTop = parseFloat(style.paddingTop) || 0
  const gap = parseFloat(style.columnGap) || 0
  const tile = grid.querySelector<HTMLElement>('.favorite')
  const tileHeight = tile?.offsetHeight || cssLength(style, '--tile-height', 48)
  const tracks = style.gridTemplateColumns.split(' ').filter((track) => parseFloat(track) > 0).length
  return {
    left: rect.left + padLeft,
    top: rect.top + padTop,
    width: Math.max(1, grid.clientWidth - padLeft - padRight),
    scrollTop: grid.scrollTop,
    padTop,
    gap,
    tileHeight,
    columns: Math.max(1, tracks)
  }
}

interface FavoritesDragOptions {
  space: Space
  favorites: TabItem[]
  tabDragActive: boolean
  dragId: ID | undefined
  listScrolled: boolean
  sidebarRef: RefObject<HTMLDivElement | null>
  tabListRef: RefObject<HTMLDivElement | null>
  stopAutoscroll: () => void
  clearRowHint: () => void
  markExternalTabDrag: () => void
  finishSidebarDrag: () => void
}

export function useFavoritesDrag(options: FavoritesDragOptions) {
  const { space, favorites, tabDragActive, dragId, listScrolled, sidebarRef, tabListRef, stopAutoscroll, clearRowHint, markExternalTabDrag, finishSidebarDrag } = options
  const [drag, setDrag] = useState<FavoritesDragState>(INITIAL_FAV_DRAG)
  const shelfRef = useRef<HTMLDivElement>(null)
  const beforeRef = useRef<{ rects: Map<ID, { left: number; top: number }>; height: number } | undefined>(undefined)
  const pendingRef = useRef<PendingFav | undefined>(undefined)
  const liftFrameRef = useRef(0)

  const emptyKey = `${space.id}:${favorites.length}:${space.pinned.length}`
  const favKey = `${space.profileId}:${favorites.map((favorite) => favorite.id).join(',')}`
  const activePending =
    drag.pending && ((drag.pending.kind === 'empty' && drag.pending.key === emptyKey) || (drag.pending.kind === 'filled' && drag.pending.key === favKey))
      ? drag.pending
      : undefined
  const holdingEmpty = activePending?.kind === 'empty'
  const showFavDrop = (tabDragActive || holdingEmpty) && favorites.length === 0
  const shelfOpen = showFavDrop && drag.shelfOpen
  const showShelf = showFavDrop || drag.shelfClosing
  const showOverlay = showFavDrop && !shelfOpen && !drag.shelfClosing
  const activeDraggedFavId =
    activePending?.kind === 'filled'
      ? activePending.draggedId
      : dragId && favorites.some((favorite) => favorite.id === dragId)
        ? dragId
        : undefined
  const draggedFavIndex = activeDraggedFavId ? favorites.findIndex((favorite) => favorite.id === activeDraggedFavId) : -1
  const effectiveSlot = activePending?.kind === 'filled' ? activePending.slot : drag.slot
  const { tileOrders, slotOrder } = favoritesVisualOrder(favorites.length, draggedFavIndex, effectiveSlot)

  const favGrid = () => sidebarRef.current?.querySelector<HTMLElement>('.favorites') ?? null

  const snapshotFavorites = () => {
    const grid = favGrid()
    if (!grid) return
    const rects = new Map<ID, { left: number; top: number }>()
    for (const tile of grid.querySelectorAll<HTMLElement>('[data-fav-id]')) {
      const rect = tile.getBoundingClientRect()
      rects.set(tile.dataset.favId!, { left: rect.left, top: rect.top })
    }
    beforeRef.current = { rects, height: grid.getBoundingClientRect().height }
  }

  const cancelLift = () => {
    cancelAnimationFrame(liftFrameRef.current)
    liftFrameRef.current = 0
  }

  const scheduleLift = (id: ID) => {
    cancelLift()
    pendingRef.current = undefined
    if (drag.shelfClosing) setDrag((current) => (current.shelfClosing ? { ...current, shelfClosing: false } : current))
    if (!favorites.some((favorite) => favorite.id === id)) return
    // Chromium takes the drag image after dragstart; styling as a slot on that frame would change the image.
    liftFrameRef.current = requestAnimationFrame(() => {
      liftFrameRef.current = 0
      setDrag((current) => (current.liftedId === id ? current : { ...current, liftedId: id }))
    })
  }

  const finishDrag = (pending?: PendingFav) => {
    if (!pending && (drag.pending || pendingRef.current)) return finishSidebarDrag()
    cancelLift()
    pendingRef.current = pending
    stopAutoscroll()
    if (!pending && favorites.length > 0 && (drag.slot !== undefined || drag.heldHeight !== undefined)) snapshotFavorites()
    setDrag((current) => {
      const closeShelf = !pending && current.shelfOpen && !motionReduced()
      return {
        shelfOpen: pending?.kind === 'empty' ? current.shelfOpen : false,
        shelfClosing: closeShelf,
        shelfLatched: false,
        slot: undefined,
        liftedId: undefined,
        heldHeight: pending?.kind === 'filled' ? current.heldHeight : undefined,
        pending
      }
    })
    finishSidebarDrag()
  }
  const finishDragRef = useRef(finishDrag)
  finishDragRef.current = finishDrag
  const endDrag = useRef((pending?: PendingFav) => finishDragRef.current(pending)).current

  const openShelf = (latched: boolean) => {
    stopAutoscroll()
    clearRowHint()
    setDrag((current) =>
      current.shelfOpen && current.shelfLatched === latched && !current.shelfClosing
        ? current
        : { ...current, shelfOpen: true, shelfClosing: false, shelfLatched: latched }
    )
  }

  const setShelfLatched = (latched: boolean) => {
    setDrag((current) => (current.shelfLatched === latched ? current : { ...current, shelfLatched: latched }))
  }

  const updateSlot = (next: number | undefined) => {
    if (drag.slot === next) return
    snapshotFavorites()
    setDrag((current) => (current.slot === next ? current : { ...current, slot: next }))
  }

  const shelfZoneBottom = (): number | undefined => {
    if (shelfOpen && shelfRef.current) {
      const rect = shelfRef.current.getBoundingClientRect()
      return Math.max(rect.bottom, rect.top + openShelfHeight(shelfRef.current))
    }
    return tabListRef.current?.getBoundingClientRect().top
  }

  const clearHover = () => {
    if (favorites.length === 0) setShelfLatched(false)
    else updateSlot(undefined)
  }

  const dropIntoEmpty = (event: DragEvent | globalThis.DragEvent) => {
    event.preventDefault()
    event.stopPropagation()
    const id = readDrag(event)
    finishDrag(id ? { key: emptyKey, kind: 'empty' } : undefined)
    if (id) dispatch({ type: 'move', id, to: { section: 'favorites', index: 0 } })
  }

  const dropIntoFilled = (event: DragEvent | globalThis.DragEvent, grid: HTMLElement) => {
    event.preventDefault()
    event.stopPropagation()
    const id = readDrag(event)
    const slot = drag.slot ?? favoritesSlotAt(readFavoritesMetrics(grid), favorites.length, { x: event.clientX, y: event.clientY }, draggedFavIndex >= 0)
    const localDraggedIndex = id && draggedFavIndex >= 0 && favorites[draggedFavIndex]?.id === id ? draggedFavIndex : -1
    if (!id || (localDraggedIndex >= 0 && slot === localDraggedIndex)) return finishDrag()
    const index = favoritesDropIndex(localDraggedIndex, slot)
    finishDrag({ key: favKey, kind: 'filled', slot, draggedId: localDraggedIndex >= 0 ? id : undefined })
    dispatch({ type: 'move', id, to: { section: 'favorites', index } })
  }

  const isInTabList = (target: EventTarget | null): boolean => target instanceof Node && Boolean(tabListRef.current?.contains(target))

  const hitZone = (
    event: globalThis.DragEvent
  ): { kind: 'empty' } | { kind: 'outside-column' } | { kind: 'below' } | { kind: 'filled'; grid: HTMLElement } | undefined => {
    if (!hasDragTab(event)) return undefined
    const sidebarRect = sidebarRef.current?.getBoundingClientRect()
    if (!sidebarRect) return undefined
    const point = { x: event.clientX, y: event.clientY }
    if (favorites.length === 0) {
      if (!shelfOpen && event.target instanceof Element && event.target.closest('.favorites-drop')) return undefined
      if (!inColumn(sidebarRect, point.x)) return { kind: 'outside-column' }
      if (isInTabList(event.target)) {
        const listTop = tabListRef.current?.getBoundingClientRect().top ?? 0
        if (!shelfOpen || point.y < listTop) return { kind: 'below' }
      }
      const bottom = shelfZoneBottom()
      return bottom !== undefined && point.y <= bottom ? { kind: 'empty' } : { kind: 'below' }
    }
    if (isInTabList(event.target)) return { kind: 'below' }
    const grid = favGrid()
    if (!grid) return undefined
    const insideGrid = event.target instanceof Node && grid.contains(event.target)
    return insideGrid || inColumnAbove(sidebarRect, grid.getBoundingClientRect().bottom, point) ? { kind: 'filled', grid } : { kind: 'below' }
  }

  const handleWindowDragOver = useEffectEvent((event: globalThis.DragEvent) => {
    const hit = hitZone(event)
    if (!hit) return
    if (hit.kind === 'outside-column') {
      stopAutoscroll()
      return setShelfLatched(false)
    }
    if (hit.kind === 'below') return clearHover()
    event.preventDefault()
    event.stopPropagation()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    markExternalTabDrag()
    if (hit.kind === 'empty') return openShelf(true)
    clearRowHint()
    updateSlot(favoritesSlotAt(readFavoritesMetrics(hit.grid), favorites.length, { x: event.clientX, y: event.clientY }, draggedFavIndex >= 0))
  })

  const handleWindowDrop = useEffectEvent((event: globalThis.DragEvent) => {
    const hit = hitZone(event)
    if (hit?.kind === 'empty') dropIntoEmpty(event)
    else if (hit?.kind === 'filled') dropIntoFilled(event, hit.grid)
  })

  const handleWindowDragLeave = useEffectEvent((event: globalThis.DragEvent) => {
    if (event.relatedTarget) return
    if (!dragId) {
      if (tabDragActive || drag.shelfOpen || drag.slot !== undefined) finishDrag()
      return
    }
    clearHover()
  })

  useEffect(() => {
    const controller = new AbortController()
    const opts = { capture: true, signal: controller.signal }
    window.addEventListener('dragenter', handleWindowDragOver, opts)
    window.addEventListener('dragover', handleWindowDragOver, opts)
    window.addEventListener('drop', handleWindowDrop, opts)
    window.addEventListener('dragleave', handleWindowDragLeave, opts)
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const pending = drag.pending
    if (!pending) return
    const clear = () => {
      if (pendingRef.current === pending) pendingRef.current = undefined
      setDrag((current) => (current.pending === pending ? { ...current, pending: undefined, heldHeight: undefined, shelfOpen: false } : current))
    }
    if (!activePending) return clear()
    const timer = setTimeout(clear, PENDING_DROP_MS)
    return () => clearTimeout(timer)
  }, [drag.pending, activePending])

  useEffect(() => {
    if (!drag.shelfClosing) return
    const timer = setTimeout(() => setDrag((current) => (current.shelfClosing ? { ...current, shelfClosing: false } : current)), SHELF_CLOSE_FALLBACK_MS)
    return () => clearTimeout(timer)
  }, [drag.shelfClosing])

  useEffect(() => {
    cancelLift()
    pendingRef.current = undefined
    setDrag(INITIAL_FAV_DRAG)
  }, [space.profileId])

  useEffect(() => () => cancelLift(), [])

  useLayoutEffect(() => {
    const before = beforeRef.current
    beforeRef.current = undefined
    const grid = favGrid()
    if (!before || !grid) return
    const reduced = motionReduced()
    if (!reduced) {
      for (const tile of grid.querySelectorAll<HTMLElement>('[data-fav-id]')) {
        const id = tile.dataset.favId!
        if (id === activeDraggedFavId && effectiveSlot !== undefined) continue
        const prev = before.rects.get(id)
        if (!prev) continue
        for (const animation of tile.getAnimations()) animation.cancel()
        const next = tile.getBoundingClientRect()
        const dx = prev.left - next.left
        const dy = prev.top - next.top
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) easeFrom(tile, { translate: `${dx}px ${dy}px` }, '--duration-slide')
      }
    }
    for (const animation of grid.getAnimations()) animation.cancel()
    const nextHeight = grid.getBoundingClientRect().height
    if (effectiveSlot !== undefined && nextHeight > before.height + 1) {
      setDrag((current) => {
        const nextHeld = Math.max(current.heldHeight ?? 0, nextHeight)
        return current.heldHeight === nextHeld ? current : { ...current, heldHeight: nextHeld }
      })
    }
    if (!reduced && Math.abs(before.height - nextHeight) > 1) {
      easeFrom(grid, { height: `${before.height}px` }, '--duration-slide', { height: `${nextHeight}px` })
    }
  }, [effectiveSlot, favKey, activeDraggedFavId, drag.heldHeight])

  const onOverlayDrag = (event: DragEvent) => {
    if (!hasDragTab(event)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    clearRowHint()
    if (!listScrolled && space.pinned.length > 0) {
      const rect = event.currentTarget.getBoundingClientRect()
      if (event.clientY <= rect.top + rect.height / 2) return openShelf(true)
    }
    setShelfLatched(true)
  }

  const onOverlayLeave = (event: DragEvent) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    if (event.clientY <= event.currentTarget.getBoundingClientRect().top) return
    setShelfLatched(false)
  }

  const onShelfTransitionEnd = (propertyName: string) => {
    if (propertyName === 'height' && drag.shelfClosing) setDrag((current) => (current.shelfClosing ? { ...current, shelfClosing: false } : current))
  }

  return {
    shelfRef, holdingEmpty, showShelf, shelfOpen, shelfLatched: drag.shelfLatched, showOverlay,
    tileOrders, slotOrder, activeDraggedFavId, liftedFavId: drag.liftedId, effectiveSlot, heldHeight: drag.heldHeight,
    scheduleLift, clearHover, finishDrag: endDrag, onOverlayDrag, onOverlayLeave, dropIntoEmpty, onShelfTransitionEnd
  }
}

interface FavoriteTileProps { item: TabItem; live: LiveInfo | undefined; active: boolean; order: number; slot: boolean; lifted: boolean }

export const FavoriteTile = memo(function FavoriteTile({ item, live, active, order, slot, lifted }: FavoriteTileProps) {
  const tile = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (active) tile.current?.scrollIntoView({ block: 'nearest', container: 'nearest' })
  }, [active])
  return (
    <div
      ref={tile}
      data-fav-id={item.id}
      className={cx('favorite', active && 'active', live && 'live', slot && 'slot', lifted && !slot && 'lifted')}
      style={{ order }}
      role="tab"
      tabIndex={-1}
      aria-selected={active}
      {...spokenTab(item, live)}
      title={tabTooltip(item, live)}
      draggable
      onDragStart={(event) => startDrag(event, item.id)}
      onClick={() => dispatch({ type: 'activate', id: item.id })}
      onAuxClick={(event) => event.button === 1 && dispatch({ type: 'close', id: item.id })}
      onContextMenu={openMenu({ type: 'itemMenu', id: item.id })}
    >
      <Favicon url={item.url} favicon={live?.favicon ?? item.favicon} />
      <StopSharing id={item.id} live={live} />
    </div>
  )
})

interface FavoritesGridProps { favorites: TabItem[]; liveById: AppState['live']; activeItemId: ID | undefined; drag: ReturnType<typeof useFavoritesDrag> }

export function FavoritesGrid({ favorites, liveById, activeItemId, drag }: FavoritesGridProps) {
  return (
    <RovingGroup
      role="tablist"
      aria-label="Favorites"
      className="favorites"
      style={drag.heldHeight && drag.effectiveSlot === undefined ? ({ '--fav-held-height': `${drag.heldHeight}px` } as CSSProperties) : undefined}
    >
      {favorites.map((favorite, index) => (
        <FavoriteTile
          key={favorite.id}
          item={favorite}
          live={liveById[favorite.id]}
          active={activeItemId === favorite.id}
          order={drag.tileOrders[index]}
          slot={favorite.id === drag.activeDraggedFavId && drag.effectiveSlot !== undefined}
          lifted={favorite.id === drag.liftedFavId}
        />
      ))}
      {drag.slotOrder !== undefined ? <div className="favorite-slot" aria-hidden="true" style={{ order: drag.slotOrder }} /> : null}
    </RovingGroup>
  )
}

export function FavoritesShelf({ drag }: { drag: ReturnType<typeof useFavoritesDrag> }) {
  return (
    <div
      ref={drag.shelfRef}
      className={cx('favorites-shelf', drag.shelfOpen && 'open', drag.shelfLatched && 'latched')}
      aria-hidden={!drag.shelfOpen}
      onTransitionEnd={(event) => event.target === event.currentTarget && drag.onShelfTransitionEnd(event.propertyName)}
    >
      <div className="favorites-shelf-slot">Drop to add to Favorites</div>
    </div>
  )
}

export function FavoritesOverlay({ compact, overList, drag }: { compact: boolean; overList: boolean; drag: ReturnType<typeof useFavoritesDrag> }) {
  return (
    <div
      className={cx('empty-drop favorites-drop', compact && 'compact', overList && 'over-list', drag.shelfLatched && 'drop-into')}
      onDragEnter={drag.onOverlayDrag}
      onDragOver={drag.onOverlayDrag}
      onDragLeave={drag.onOverlayLeave}
      onDrop={(event) => hasDragTab(event) && drag.dropIntoEmpty(event)}
    >
      Drop to add to Favorites
    </div>
  )
}
