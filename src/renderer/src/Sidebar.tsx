import { memo, useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import type { DropTarget } from '../../shared/actions'
import type { EditRequest } from '../../shared/ipc'
import { locationName, type HistorySyncStatus } from '../../shared/sync'
import { SIDEBAR_WIDTH, type AppState, type ID, type FeatureBoard, type UpdateStatus } from '../../shared/types'
import { activeSpace, arc, cx, dispatch, isMac, motionReduced, openMenu, showsToolbar, withShortcut } from './api'
import { Icon } from './icons'
import { MediaCards } from './media-cards'
import { AddressField, AiChatButton, MenuButton, NavButtons, SidebarToggle } from './toolbar'
import { FavoriteTile, findTab, hasDragItem, hasDragTab, PinnedList, readDrag, SidebarList, type Ctx, type DropHint } from './sidebar-tree'

const SWIPE_MIN_HORIZONTAL_RATIO = 1.5
const SWIPE_GESTURE_GAP_MS = 400
const SWIPE_DISTANCE = 120
const SWIPE_COOLDOWN_MS = 500

function acceptMoveDrag(event: DragEvent): void {
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
}

function leftDropSection(event: DragEvent, section: 'favorites' | 'pinned'): boolean {
  const next = event.relatedTarget
  if (next instanceof Node && event.currentTarget.contains(next)) return false
  const element = next instanceof Element ? next : next instanceof Node ? next.parentElement : null
  if (element?.closest(`[data-drop-section="${section}"]`)) return false
  return true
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
  const [dragId, setDragId] = useState<ID>()
  const swipe = useRef({ distance: 0, at: 0 })
  const newTabRow = useRef<HTMLDivElement>(null)
  const draggedTabId = useRef<ID | undefined>(undefined)
  const droppedInside = useRef(false)

  useEffect(() => arc.onEdit(setEdit), [])
  useEffect(() => {
    if (state.newTabOpen) newTabRow.current?.scrollIntoView({ block: 'nearest', behavior: motionReduced() ? 'instant' : 'smooth' })
  }, [state.newTabOpen])

  const dragTab = dragId ? findTab(state, space, dragId) : undefined
  const detachedIds = new Set(state.detachedTabs ?? [])
  const ctx: Ctx = { state, space, edit, setEdit, hint, setHint, dragging, dragTab, detachedIds }
  const blank = state.blankWindow
  const favorites = blank ? [] : (profile?.favorites ?? [])
  const right = state.settings.sidebarRight && !floating
  const canDropFavorite = favorites.length === 0 && (!dragId || !!dragTab)
  const canDropEmptyPin = space.pinned.length === 0
  const favDropActive = Boolean(canDropFavorite && hint && 'section' in hint && hint.section === 'favorites')
  const pinDropActive = Boolean(canDropEmptyPin && hint && 'section' in hint && hint.section === 'pinned')
  const upperZoneOpen = favDropActive || pinDropActive
  const favSlotOpen = canDropFavorite && upperZoneOpen
  const pinSlotOpen = canDropEmptyPin && upperZoneOpen

  const switchSpaceOnSwipe = (event: React.WheelEvent) => {
    if (Math.abs(event.deltaX) < Math.abs(event.deltaY) * SWIPE_MIN_HORIZONTAL_RATIO) return
    const now = Date.now()
    if (now - swipe.current.at > SWIPE_GESTURE_GAP_MS) swipe.current.distance = 0
    swipe.current.at = now
    swipe.current.distance += event.deltaX
    if (Math.abs(swipe.current.distance) > SWIPE_DISTANCE) {
      dispatch({ type: 'switchSpaceRelative', delta: swipe.current.distance > 0 ? 1 : -1 })
      swipe.current.distance = 0
      swipe.current.at = now + SWIPE_COOLDOWN_MS
    }
  }

  const setSectionHint = useCallback((section: 'favorites' | 'pinned') => {
    setHint((current) => (current && 'section' in current && current.section === section ? current : { section }))
  }, [])

  const clearSectionHint = useCallback((section: 'favorites' | 'pinned') => {
    setHint((current) => (current && 'section' in current && current.section === section ? undefined : current))
  }, [])

  const onDrop = useCallback((event: DragEvent, to: DropTarget) => {
    event.preventDefault()
    event.stopPropagation()
    const id = readDrag(event)
    setHint(undefined)
    setDragging(false)
    setDragId(undefined)
    if (id) dispatch({ type: 'move', id, to })
  }, [])

  const favoritesDropHandlers = (enabled: boolean) => ({
    onDragEnter: (event: DragEvent) => {
      if (!enabled || !hasDragTab(event)) return
      acceptMoveDrag(event)
      event.stopPropagation()
      setSectionHint('favorites')
    },
    onDragOver: (event: DragEvent) => {
      if (!enabled || !hasDragTab(event)) return
      acceptMoveDrag(event)
      event.stopPropagation()
      setSectionHint('favorites')
    },
    onDragLeave: (event: DragEvent) => {
      if (enabled && leftDropSection(event, 'favorites')) clearSectionHint('favorites')
    },
    onDrop: (event: DragEvent) => {
      if (enabled && hasDragTab(event)) onDrop(event, { section: 'favorites', index: 0 })
    }
  })

  return (
    <div
      className={cx('sidebar', floating && 'floating', right && 'right', !floating && state.sidebarEntrance)}
      style={{ width: state.settings.sidebarWidth, [right ? 'right' : 'left']: 0 }}
      onWheel={switchSpaceOnSwipe}
      onContextMenu={(event) => {
        if (!event.defaultPrevented && !blank) dispatch({ type: 'sidebarMenu' })
      }}
      onDropCapture={() => {
        droppedInside.current = true
      }}
      onDragStart={(event) => {
        if (!hasDragItem(event)) return
        setDragging(true)
        // The row's own handler has just set what's dragged.
        const id = readDrag(event)
        setDragId(id)
        const tab = id ? findTab(state, space, id) : undefined
        draggedTabId.current = tab?.id
        droppedInside.current = false
        if (tab) dispatch({ type: 'tabDrag', id: tab.id })
      }}
      onDragEnd={(event) => {
        // Fires however the drag ends, even with Escape or outside the window.
        // Only real pointer drags (isTrusted) correspond to the OS cursor position for drag-out.
        const id = draggedTabId.current
        const dropped = droppedInside.current
        draggedTabId.current = undefined
        droppedInside.current = false
        setDragging(false)
        setDragId(undefined)
        setHint(undefined)
        if (id && !dropped && event.isTrusted) dispatch({ type: 'tabDragOut', id })
        else dispatch({ type: 'tabDrag' })
      }}
    >
      <ResizeHandle width={state.settings.sidebarWidth} right={right} />
      {showsToolbar(state) ? null : (
        <>
          <TopBar state={state} />
          <AddressField state={state} />
        </>
      )}

      {!blank && canDropFavorite ? (
        <div className="favorites-drop-zone" data-drop-section="favorites" {...favoritesDropHandlers(true)}>
          <div className={cx('drop-slot favorites-drop-slot', favSlotOpen && 'open', favDropActive && 'active')} aria-hidden={!favSlotOpen}>
            <div className="drop-slot-inner">
              <div className="drop-slot-box">Drop to add to Favorites</div>
            </div>
          </div>
        </div>
      ) : null}

      {!blank && favorites.length > 0 ? (
        <div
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
        </div>
      ) : null}

      <div className="scroll">
        {blank ? (
          <div className="blank-return">
            <button
              className="blank-return-main"
              title={`Return active tab to ${blank.activeSpaceName} (${isMac ? '⌘O' : 'Ctrl+O'})`}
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
          <div
            className={cx('pin-band', canDropEmptyPin && 'empty-pin')}
            onDragEnter={(event) => {
              if (!canDropEmptyPin || !hasDragTab(event)) return
              acceptMoveDrag(event)
              event.stopPropagation()
              setSectionHint('pinned')
            }}
            onDragOver={(event) => {
              if (!canDropEmptyPin || !hasDragTab(event)) return
              acceptMoveDrag(event)
              event.stopPropagation()
              setSectionHint('pinned')
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) clearSectionHint('pinned')
            }}
            onDrop={(event) => {
              if (canDropEmptyPin && hasDragTab(event)) onDrop(event, { section: 'pinned', index: 0 })
            }}
          >
            <div
              className="space-name"
              data-drop-section={canDropFavorite && !canDropEmptyPin ? 'favorites' : undefined}
              onContextMenu={openMenu({ type: 'spaceMenu', id: space.id })}
              {...favoritesDropHandlers(canDropFavorite && !canDropEmptyPin)}
            >
              {space.emoji ? <span>{space.emoji}</span> : null}
              {space.name}
            </div>

            {canDropEmptyPin ? (
              <div className={cx('drop-slot pin-drop-slot', pinSlotOpen && 'open', pinDropActive && 'active')} aria-hidden={!pinSlotOpen}>
                <div className="drop-slot-inner">
                  <div className="drop-slot-box">Drop to pin</div>
                </div>
              </div>
            ) : (
              <div
                className="pinned-list"
                onDrop={(event) => onDrop(event, { section: 'pinned', index: listDropIndex(event.currentTarget, event.clientY, space.pinned.length) })}
              >
                <PinnedList nodes={space.pinned} ctx={ctx} onDrop={onDrop} />
              </div>
            )}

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
          </div>
        )}

        <div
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
        </div>

        <div
          style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minHeight: 40 }}
          onDragEnter={acceptMoveDrag}
          onDragOver={acceptMoveDrag}
          onDrop={(event) => onDrop(event, { section: 'today', index: listDropIndex(event.currentTarget, event.clientY, space.today.length) })}
        >
          <SidebarList list={space.today} ctx={ctx} section="today" onDrop={onDrop} />
        </div>
      </div>

      <MediaCards state={state} />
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
  const { state, space: currentSpace, hint, setHint, dragging } = ctx
  const downloading = state.downloads.some((download) => download.state === 'progressing')
  return (
    <div className="bottombar">
      <button className="icon-btn" title="Library" onClick={() => dispatch({ type: 'overlay', mode: { kind: 'library', tab: downloading ? 'downloads' : 'archive' } })}>
        <Icon name={downloading ? 'download' : 'archive'} />
      </button>
      <div className="spaces">
        {state.spaces.map((space) => {
          const over = dragging && hint && 'section' in hint && hint.section === `space:${space.id}`
          return (
            <button
              key={space.id}
              className={cx('space-dot', space.id === currentSpace.id && 'active', over && 'drop-into')}
              title={space.name}
              onClick={() => dispatch(space.id === currentSpace.id ? { type: 'spaceMenu', id: space.id } : { type: 'switchSpace', id: space.id })}
              onContextMenu={openMenu({ type: 'spaceMenu', id: space.id })}
              onDragEnter={(event) => {
                acceptMoveDrag(event)
                setHint({ section: `space:${space.id}` })
              }}
              onDragOver={(event) => {
                acceptMoveDrag(event)
                setHint({ section: `space:${space.id}` })
              }}
              onDrop={(event) => {
                event.preventDefault()
                const id = readDrag(event)
                setHint(undefined)
                if (id) dispatch({ type: 'moveToSpace', id, spaceId: space.id })
              }}
            >
              {space.emoji ? <span className="emoji">{space.emoji}</span> : <span className="dot" />}
              {space.agentAccess && state.settings.agentControl && (
                <span className="space-agent" title="AI apps can read this space">
                  <Icon name="sparkle" size={9} stroke={2} />
                </span>
              )}
            </button>
          )
        })}
      </div>
      {showsToolbar(state) ? null : <AiChatButton state={state} />}
      <button className="icon-btn" title="New space" onClick={() => dispatch({ type: 'overlay', mode: { kind: 'space-editor' } })}>
        <Icon name="plus" />
      </button>
    </div>
  )
}
