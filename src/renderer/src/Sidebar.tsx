import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react'
import type { DropTarget } from '../../shared/actions'
import type { EditRequest } from '../../shared/ipc'
import { locationName, type HistorySyncStatus } from '../../shared/sync'
import { findCanvas } from '../../shared/tree'
import { SIDEBAR_WIDTH, type AppState, type ID, type FeatureBoard, type UpdateStatus } from '../../shared/types'
import { activeSpace, arc, cx, dispatch, isMac, motionReduced, openMenu, showsToolbar, withShortcut } from './api'
import { escapeToPage } from './focus-areas'
import { Icon } from './icons'
import { lazyPanel } from './lazy-panel'
import { RovingGroup } from './roving-group'
import { useSpaceSwipe } from './space-motion'
import { AddressField, AiChatButton, MenuButton, NavButtons, SidebarToggle } from './toolbar'
import { FavoriteTile, findTab, hasDragItem, hasDragTab, PinnedList, readDrag, SidebarList, type Ctx, type DropHint } from './sidebar-tree'
import { hasDragSpace, SpaceIcons } from './space-icons'

const MediaCards = lazyPanel(() => import('./media-cards'), (cardsModule) => cardsModule.MediaCards)
const PutAwayLine = lazyPanel(() => import('./PutAwayLine'), (line) => line.PutAwayLine)

function acceptMoveDrag(event: DragEvent): void {
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
}

function listDropIndex(container: HTMLElement, clientY: number, fallback: number): number {
  for (const child of container.children) {
    const rawIndex = child.getAttribute('data-drop-index')
    if (rawIndex === null) continue
    const rect = child.getBoundingClientRect()
    if (clientY < rect.top + rect.height / 2) return Number(rawIndex)
  }
  return fallback
}

export const Sidebar = memo(function Sidebar({ state, floating }: { state: AppState; floating?: boolean }) {
  const space = activeSpace(state)
  const profile = state.profiles.find((owner) => owner.id === space.profileId)
  const [edit, setEdit] = useState<EditRequest>()
  const [hint, setHint] = useState<DropHint>()
  const [dragging, setDragging] = useState(false)
  const [crossTabDrag, setCrossTabDrag] = useState(false)
  const [dropPending, setDropPending] = useState<string>()
  const [listScrolled, setListScrolled] = useState(false)
  const [dragId, setDragId] = useState<ID>()
  const switchSpaceOnSwipe = useSpaceSwipe(state)
  const sidebarRef = useRef<HTMLDivElement>(null)
  const newTabRow = useRef<HTMLButtonElement>(null)
  const tabList = useRef<HTMLDivElement>(null)
  const listedSpace = useRef<ID>(undefined)
  const autoScroll = useRef({ frame: 0, rate: 0, at: 0 })

  const clearSectionHint = (section?: 'favorites' | 'pinned') =>
    setHint((current) => (current && 'section' in current && (!section || current.section === section) ? undefined : current))
  const setSectionHint = (section: 'favorites' | 'pinned') =>
    setHint((current) => (current && 'section' in current && current.section === section ? current : { section }))
  const stopAutoscroll = () => {
    autoScroll.current.rate = 0
    cancelAnimationFrame(autoScroll.current.frame)
    autoScroll.current.frame = 0
  }

  useEffect(() => arc.onEdit(setEdit), [])
  useEffect(() => {
    if (!crossTabDrag) return
    const controller = new AbortController()
    const clear = (event: Event) => {
      if (event.type !== 'mousemove' || (event as MouseEvent).buttons === 0) {
        setCrossTabDrag(false)
        clearSectionHint()
      }
    }
    for (const type of ['mousemove', 'mousedown', 'blur']) window.addEventListener(type, clear, { signal: controller.signal })
    return () => controller.abort()
  }, [crossTabDrag])
  useEffect(() => {
    if (!dropPending) return
    const timer = setTimeout(() => setDropPending(undefined), 150)
    return () => clearTimeout(timer)
  }, [dropPending])
  useLayoutEffect(() => {
    if (state.pagesMoving && !floating) requestAnimationFrame(() => dispatch({ type: 'sidebarDrawn' }))
  }, [state.pagesMoving, state.settings.sidebarVisible])
  useEffect(() => {
    if (state.newTabOpen) newTabRow.current?.scrollIntoView({ block: 'nearest', behavior: motionReduced() ? 'instant' : 'smooth' })
  }, [state.newTabOpen])
  useLayoutEffect(() => {
    const list = tabList.current!
    const row = list.querySelector<HTMLElement>('.row.active:not(.newtab)')
    const sameList = listedSpace.current === space.id
    listedSpace.current = space.id
    if (!row || dragging || row.matches(':hover')) return
    // scrollIntoView would measure a row that is still sliding where it is drawn.
    const top = row.offsetTop
    const fade = parseFloat(getComputedStyle(list).scrollPaddingTop)
    const lowest = top + row.offsetHeight + fade - list.clientHeight
    list.scrollTo({ top: Math.min(top - fade, Math.max(lowest, list.scrollTop)), behavior: sameList && !motionReduced() ? 'smooth' : 'instant' })
  }, [space.id, space.activeItemId])
  useEffect(() => {
    const list = tabList.current!
    void import('./row-motion').then((rowMotion) => rowMotion.easeRows(list))
  }, [])
  useEffect(() => {
    const newCanvasOnItsWay = edit?.kind === 'renameCanvas' && !findCanvas(state, edit.id)
    if (edit && !newCanvasOnItsWay && !tabList.current?.querySelector('.rename')) setEdit(undefined)
  })

  const dragTab = dragId ? findTab(state, space, dragId) : undefined
  const heardOrSeen = Object.keys(state.live).filter((id) => state.live[id]?.audible || state.live[id]?.sharedWith)
  const shownInClosedFolders = new Set([space.activeItemId, edit?.id, ...heardOrSeen])
  const detachedIds = new Set(state.detachedTabs ?? [])
  const ctx: Ctx = { state, space, edit, setEdit, hint, setHint, dragging, dragTab, shownInClosedFolders, detachedIds }
  const blank = state.blankWindow
  const favorites = blank ? [] : (profile?.favorites ?? [])
  const right = state.settings.sidebarRight && !floating
  const emptyKey = `${space.id}:${favorites.length}:${space.pinned.length}`
  const tabDragActive = Boolean((dragging && dragTab) || crossTabDrag || dropPending === emptyKey)
  const showFavDrop = !blank && tabDragActive && favorites.length === 0
  const showPinDrop = !blank && tabDragActive && space.pinned.length === 0
  const emptyDropMode = showFavDrop && showPinDrop ? 'both' : showFavDrop ? 'favorites' : showPinDrop ? 'pinned' : undefined

  useLayoutEffect(() => {
    if (tabDragActive) setListScrolled((tabList.current?.scrollTop ?? 0) > 0)
  }, [tabDragActive, space.id])
  useEffect(() => stopAutoscroll, [showFavDrop])

  const listTop = () => tabList.current?.getBoundingClientRect().top

  const trackAutoscroll = (event: DragEvent) => {
    const list = tabList.current
    const top = listTop()
    const offset = top === undefined ? -1 : event.clientY - top
    if (!showFavDrop || !hasDragTab(event) || !list || list.scrollTop <= 0 || offset < 0 || offset >= 66) return stopAutoscroll()
    const scroll = autoScroll.current
    scroll.rate = 240 + 560 * (1 - offset / 66)
    if (scroll.frame) return
    scroll.at = performance.now()
    const tick = (now: number) => {
      const target = tabList.current
      if (!target || !scroll.rate || target.scrollTop <= 0) {
        scroll.frame = 0
        return
      }
      target.scrollTop -= (scroll.rate * Math.min(50, now - scroll.at)) / 1000
      scroll.at = now
      scroll.frame = requestAnimationFrame(tick)
    }
    scroll.frame = requestAnimationFrame(tick)
  }

  const onDrop = useCallback((event: DragEvent, to: DropTarget) => {
    event.preventDefault()
    event.stopPropagation()
    const id = readDrag(event)
    stopAutoscroll()
    setHint(undefined)
    setDragging(false)
    setCrossTabDrag(false)
    setDragId(undefined)
    if (id) dispatch({ type: 'move', id, to })
  }, [])

  const inUpperFavoritesZone = (event: DragEvent): boolean => {
    const sidebarEl = sidebarRef.current
    const top = listTop()
    if (!showFavDrop || !hasDragTab(event) || !sidebarEl || top === undefined) return false
    const upperBound = sidebarEl.querySelector<HTMLElement>('.urlbar')?.getBoundingClientRect().bottom ?? sidebarEl.getBoundingClientRect().top
    return event.clientY >= upperBound && event.clientY <= top
  }

  const acceptEmptyDrop = (event: DragEvent, section: 'favorites' | 'pinned') => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setSectionHint(section)
  }

  const acceptUpperFavorites = (event: DragEvent) => {
    if (inUpperFavoritesZone(event)) acceptEmptyDrop(event, 'favorites')
    else if (event.clientY < (listTop() ?? 0)) clearSectionHint('favorites')
  }

  const dropEmpty = (event: DragEvent, section: 'favorites' | 'pinned') => {
    setDropPending(emptyKey)
    onDrop(event, { section, index: 0 })
  }

  const emptyDropHandlers = (section: 'favorites' | 'pinned') => {
    const accept = (event: DragEvent) => {
      if (!hasDragTab(event)) return
      event.stopPropagation()
      acceptEmptyDrop(event, section)
    }
    return {
      onDragEnter: accept,
      onDragOver: accept,
      onDragLeave: (event: DragEvent) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        if (section === 'favorites' && event.clientY <= event.currentTarget.getBoundingClientRect().top) return
        clearSectionHint(section)
      },
      onDrop: (event: DragEvent) => hasDragTab(event) && dropEmpty(event, section)
    }
  }

  const onDragCapture = (event: DragEvent) => {
    if (!dragging && !crossTabDrag && hasDragTab(event)) setCrossTabDrag(true)
    trackAutoscroll(event)
  }

  return (
    <div
      ref={sidebarRef}
      className={cx('sidebar', floating && 'floating', right && 'right', !floating && state.sidebarEntrance)}
      role="navigation"
      aria-label="Sidebar"
      onKeyDown={escapeToPage}
      style={{ width: state.settings.sidebarWidth, [right ? 'right' : 'left']: 0 }}
      onWheel={switchSpaceOnSwipe}
      onContextMenu={(event) => {
        if (!event.defaultPrevented && !blank) openMenu({ type: 'sidebarMenu' })(event)
      }}
      onDragStart={(event) => {
        if (!hasDragItem(event)) return
        setDragging(true)
        setCrossTabDrag(false)
        // The row's own handler has just set what's dragged.
        const id = readDrag(event)
        setDragId(id)
        if (id && findTab(state, space, id)) dispatch({ type: 'tabDrag', id })
      }}
      onDragEnterCapture={onDragCapture}
      onDragOverCapture={onDragCapture}
      onDragEnter={acceptUpperFavorites}
      onDragOver={acceptUpperFavorites}
      onDrop={(event) => inUpperFavoritesZone(event) && dropEmpty(event, 'favorites')}
      onDragLeave={(event) => {
        const next = event.relatedTarget as Node | null
        if (next && event.currentTarget.contains(next)) return
        stopAutoscroll()
        clearSectionHint()
        if (crossTabDrag) setCrossTabDrag(false)
      }}
      onDragEnd={() => {
        // Fires however the drag ends, even with Escape or outside the window.
        stopAutoscroll()
        setDragging(false)
        setCrossTabDrag(false)
        setDragId(undefined)
        setHint(undefined)
        dispatch({ type: 'tabDrag' })
      }}
    >
      <ResizeHandle width={state.settings.sidebarWidth} right={right} />
      {showsToolbar(state) ? null : (
        <>
          <TopBar state={state} />
          <AddressField state={state} />
        </>
      )}

      {!blank && favorites.length > 0 ? (
        <RovingGroup
          role="tablist"
          aria-label="Favorites"
          className="favorites"
          onDragEnter={(event) => {
            if (hasDragTab(event)) acceptMoveDrag(event)
          }}
          onDragOver={(event) => {
            if (hasDragTab(event)) acceptMoveDrag(event)
          }}
          onDrop={(event) => {
            if (hasDragTab(event)) onDrop(event, { section: 'favorites', index: favorites.length })
          }}
        >
          {favorites.map((favorite, index) => (
            <FavoriteTile
              key={favorite.id}
              item={favorite}
              live={state.live[favorite.id]}
              active={space.activeItemId === favorite.id}
              detached={detachedIds.has(favorite.id)}
              dropPos={hint && 'id' in hint && hint.id === favorite.id ? hint.pos : undefined}
              index={index}
              setHint={setHint}
              onDrop={onDrop}
            />
          ))}
        </RovingGroup>
      ) : null}

      <div
        ref={tabList}
        className="scroll"
        data-drops={emptyDropMode}
        onScroll={tabDragActive ? (event) => setListScrolled(event.currentTarget.scrollTop > 0) : undefined}
        onDragOverCapture={(event) => hasDragSpace(event) && event.stopPropagation()}
      >
        {blank ? (
          <div className="blank-return">
            <button
              className="blank-return-main"
              title={withShortcut(`Return active tab to ${blank.activeSpaceName}`, 'returnTabToSpace')}
              onClick={() => dispatch({ type: 'returnFromBlank' })}
            >
              <Icon name="back" size={14} />
              <span>Return to {blank.activeSpaceName}</span>
            </button>
            {blank.tabCount > 1 ? (
              <button
                className="blank-return-all"
                title={`Return all ${blank.tabCount} tabs to the main window`}
                onClick={() => dispatch({ type: 'returnFromBlank', all: true })}
              >
                All
              </button>
            ) : null}
          </div>
        ) : (
          <>
            <div className="space-name" onContextMenu={openMenu({ type: 'spaceMenu', id: space.id })}>
              {space.emoji ? <span>{space.emoji}</span> : null}
              {space.name}
            </div>

            <RovingGroup
              role="tree"
              aria-label="Pinned Tabs"
              onDrop={(event) => space.pinned.length > 0 && onDrop(event, { section: 'pinned', index: space.pinned.length })}
            >
              <PinnedList nodes={space.pinned} ctx={ctx} onDrop={onDrop} />
            </RovingGroup>

            <div className="divider">
              <hr />
              {space.today.length > 0 ? (
                <button
                  className={cx(state.clearTodayArmed && 'armed')}
                  onKeyDown={(event) => {
                    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
                  }}
                  onClick={(event) => {
                    if (event.detail > 1) return
                    dispatch({ type: 'clearToday' })
                  }}
                  title={withShortcut(state.clearTodayArmed ? 'Clear remaining unpinned tabs' : 'Clear unpinned tabs not in use', 'clearToday')}
                >
                  {state.clearTodayArmed ? '↓ Clear all' : '↓ Clear'}
                </button>
              ) : null}
            </div>
          </>
        )}

        <button
          ref={newTabRow}
          className={cx('row newtab', state.newTabOpen && 'active', hint && 'section' in hint && hint.section === 'today-top' && 'drop-after')}
          onClick={() => dispatch({ type: 'overlay', mode: { kind: 'command', target: 'tab' } })}
          onDragEnter={(event) => {
            acceptMoveDrag(event)
            event.stopPropagation()
            setHint({ section: 'today-top' })
          }}
          onDragOver={(event) => {
            acceptMoveDrag(event)
            event.stopPropagation()
            setHint({ section: 'today-top' })
          }}
          onDrop={(event) => onDrop(event, { section: 'today', index: 0 })}
        >
          <Icon name="plus" size={15} />
          <span className="title">New Tab</span>
        </button>

        <RovingGroup
          role="tree"
          aria-label="Today"
          style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: '1 0 auto', minHeight: 40 }}
          onDragEnter={acceptMoveDrag}
          onDragOver={acceptMoveDrag}
          onDrop={(event) => onDrop(event, { section: 'today', index: listDropIndex(event.currentTarget, event.clientY, space.today.length) })}
        >
          <SidebarList list={space.today} ctx={ctx} section="today" onDrop={onDrop} />
          {!blank && state.putAway.length > 0 && <PutAwayLine key={space.id} tabs={state.putAway} />}
        </RovingGroup>

        {showPinDrop ? (
          <div className={cx('empty-drop pin-drop', hint && 'section' in hint && hint.section === 'pinned' && 'drop-into')} {...emptyDropHandlers('pinned')}>
            Drop here to pin
          </div>
        ) : null}
      </div>

      {showFavDrop ? (
        <div
          className={cx(
            'empty-drop favorites-drop',
            space.pinned.length > 0 && !listScrolled && 'compact',
            listScrolled && 'over-list',
            hint && 'section' in hint && hint.section === 'favorites' && 'drop-into'
          )}
          {...emptyDropHandlers('favorites')}
        >
          Drop to add to Favorites
        </div>
      ) : null}

      {state.media.cards.length > 0 && <MediaCards state={state} />}
      {blank ? null : <SignInPill sync={state.historySync} />}
      {blank ? null : <UpdatePill update={state.update} />}
      {!blank && state.whatsNew && (state.update.state === 'none' || state.update.state === 'downloading') ? <WhatsNewPill boards={state.whatsNew.boards} /> : null}
      {blank ? null : <BottomBar ctx={ctx} />}
    </div>
  )
})

/** Settings closes while a drive's sign-in tab is open; this keeps it one click away. */
function SignInPill({ sync }: { sync: HistorySyncStatus }) {
  if (sync.state !== 'working' || !sync.cancellable) return null
  return (
    <div className="update-pill">
      <button className="update-pill-main" title="Show Sync settings" onClick={() => dispatch({ type: 'command', id: 'historySync' })}>
        <Icon name="cloud" size={13} />
        <span>Signing in to {locationName(sync.location)}…</span>
      </button>
      <button className="icon-btn update-pill-close sign-in-pill-cancel" title="Cancel signing in" onClick={() => dispatch({ type: 'syncCancel' })}>
        <Icon name="x" size={12} />
      </button>
    </div>
  )
}

function UpdatePill({ update }: { update: UpdateStatus }) {
  const [dismissed, setDismissed] = useState(false)
  if ((update.state !== 'ready' && update.state !== 'available') || dismissed) return null
  const ready = update.state === 'ready'
  const count = ready ? Math.max(1, update.notes?.length ?? 1) : 1
  const what = count > 1 ? `${count} updates are ready (YARC ${update.version})` : `YARC ${update.version} is ready`
  return (
    <div className="update-pill">
      <button
        className="update-pill-main"
        title={ready ? `${what}. It also installs the next time you quit.` : `Download YARC ${update.version}`}
        onClick={() => dispatch({ type: 'command', id: 'installUpdate' })}
      >
        <Icon name={ready ? 'reload' : 'download'} size={13} />
        <span>{ready ? 'Restart to Update' : 'Update Available'}</span>
      </button>
      <button className="icon-btn update-pill-close" title="Hide until YARC restarts" onClick={() => setDismissed(true)}>
        <Icon name="x" size={12} />
      </button>
    </div>
  )
}

function WhatsNewPill({ boards }: { boards: FeatureBoard[] }) {
  return (
    <div className="whats-new-hint">
      {boards.length ? (
        <div className="whats-new-boards">
          <span className="whats-new-boards-title">Try it on a canvas</span>
          {boards.map((board) => (
            <button key={board.spotlight} className="whats-new-board" onClick={() => dispatch({ type: 'openBoard', spotlight: board.spotlight })}>
              <Icon name="canvas" size={14} />
              <span>{board.title}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="update-pill">
        <button className="update-pill-main" title={boards.length ? undefined : 'See what changed in YARC'} onClick={() => dispatch({ type: 'command', id: 'whatsNew' })}>
          <Icon name="bell" size={13} />
          <span>What’s New</span>
        </button>
        <button className="icon-btn update-pill-close" title="Hide until the next update" onClick={() => dispatch({ type: 'hideWhatsNew' })}>
          <Icon name="x" size={12} />
        </button>
      </div>
    </div>
  )
}

function ResizeHandle({ width, right }: { width: number; right: boolean }) {
  const drag = useRef<{ startX: number; width: number } | undefined>(undefined)
  return (
    <div
      className="sidebar-resize"
      style={right ? { left: 0 } : { right: 0 }}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { startX: event.clientX, width }
      }}
      onPointerMove={(event) => {
        const start = drag.current
        if (!start) return
        const delta = right ? start.startX - event.clientX : event.clientX - start.startX
        const next = Math.round(Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, start.width + delta)))
        if (next !== width) dispatch({ type: 'settings', patch: { sidebarWidth: next } })
      }}
      onPointerUp={() => (drag.current = undefined)}
    />
  )
}

function TopBar({ state }: { state: AppState }) {
  const lead = (
    <span className="topbar-lead">
      {isMac ? null : <MenuButton />}
      <SidebarToggle />
    </span>
  )
  return (
    <div className="topbar">
      {state.settings.sidebarRight ? (
        <>
          <NavButtons state={state} />
          <div className="spacer" />
          {lead}
        </>
      ) : (
        <>
          {lead}
          <div className="spacer" />
          <NavButtons state={state} />
        </>
      )}
    </div>
  )
}

function BottomBar({ ctx }: { ctx: Ctx }) {
  const downloading = ctx.state.downloads.some((download) => download.state === 'progressing')
  return (
    <div className="bottombar">
      <button className="icon-btn" title={withShortcut('Library', 'library')} onClick={() => dispatch({ type: 'overlay', mode: { kind: 'library', tab: downloading ? 'downloads' : 'archive' } })}>
        <Icon name={downloading ? 'download' : 'archive'} />
      </button>
      <SpaceIcons ctx={ctx} />
      {showsToolbar(ctx.state) ? null : <AiChatButton state={ctx.state} />}
      <button className="icon-btn" title="New Space" onClick={() => dispatch({ type: 'overlay', mode: { kind: 'space-editor' } })}>
        <Icon name="plus" />
      </button>
    </div>
  )
}
