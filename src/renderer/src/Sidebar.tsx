import { memo, useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import type { DropTarget } from '../../shared/actions'
import type { EditRequest } from '../../shared/ipc'
import { locationName, type HistorySyncStatus } from '../../shared/sync'
import { SIDEBAR_WIDTH, type AppState, type ID, type FeatureBoard, type UpdateStatus } from '../../shared/types'
import { activeSpace, arc, cx, dispatch, isMac, motionReduced, openMenu, showsToolbar, withShortcut } from './api'
import { Icon } from './icons'
import { MediaCards } from './media-cards'
import { AddressField, MenuButton, NavButtons, SidebarToggle } from './toolbar'
import { FavoriteTile, findTab, hasDragItem, PinnedList, readDrag, SidebarList, type Ctx, type DropHint } from './sidebar-tree'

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
  if (next instanceof Element && next.closest(`[data-drop-section="${section}"]`)) return false
  return true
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

  useEffect(() => arc.onEdit(setEdit), [])
  useEffect(() => {
    if (state.newTabOpen) newTabRow.current?.scrollIntoView({ block: 'nearest', behavior: motionReduced() ? 'instant' : 'smooth' })
  }, [state.newTabOpen])

  const dragTab = dragId ? findTab(state, space, dragId) : undefined
  const ctx: Ctx = { state, space, edit, setEdit, hint, setHint, dragging, dragTab }
  const favorites = profile?.favorites ?? []
  const right = state.settings.sidebarRight && !floating
  const toolbar = showsToolbar(state)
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

  return (
    <div
      className={cx('sidebar', floating && 'floating', right && 'right', !floating && state.sidebarEntrance)}
      style={{ width: state.settings.sidebarWidth, [right ? 'right' : 'left']: 0 }}
      onWheel={switchSpaceOnSwipe}
      onContextMenu={(event) => {
        if (!event.defaultPrevented) dispatch({ type: 'sidebarMenu' })
      }}
      onDragStart={(event) => {
        if (!hasDragItem(event)) return
        setDragging(true)
        // The row's own handler has just set what's dragged.
        const id = readDrag(event)
        setDragId(id)
        if (id && findTab(state, space, id)) dispatch({ type: 'tabDrag', id })
      }}
      onDragEnd={() => {
        // Fires however the drag ends, even with Escape or outside the window.
        setDragging(false)
        setDragId(undefined)
        setHint(undefined)
        dispatch({ type: 'tabDrag' })
      }}
    >
      <ResizeHandle width={state.settings.sidebarWidth} right={right} />
      {toolbar ? (
        canDropFavorite ? (
          <div
            className={cx('favorites-toolbar-drop', dragging && 'armed')}
            data-drop-section="favorites"
            onDragEnter={(event) => {
              if (!hasDragItem(event)) return
              acceptMoveDrag(event)
              event.stopPropagation()
              setSectionHint('favorites')
            }}
            onDragOver={(event) => {
              if (!hasDragItem(event)) return
              acceptMoveDrag(event)
              event.stopPropagation()
              setSectionHint('favorites')
            }}
            onDragLeave={(event) => {
              if (leftDropSection(event, 'favorites')) clearSectionHint('favorites')
            }}
            onDrop={(event) => {
              if (hasDragItem(event)) onDrop(event, { section: 'favorites', index: 0 })
            }}
          >
            <div className="favorites-edge-hit" />
            <div className={cx('drop-slot favorites-drop-slot', favSlotOpen && 'open', favDropActive && 'active')} aria-hidden={!favSlotOpen}>
              <div className="drop-slot-inner">
                <div className="drop-slot-box">Drop to add to Favorites</div>
              </div>
            </div>
          </div>
        ) : null
      ) : (
        <div
          className={cx('sidebar-chrome', dragging && canDropFavorite && 'can-drop-favorite')}
          data-drop-section={canDropFavorite ? 'favorites' : undefined}
          onDragEnter={(event) => {
            if (!canDropFavorite || !hasDragItem(event)) return
            acceptMoveDrag(event)
            event.stopPropagation()
            setSectionHint('favorites')
          }}
          onDragOver={(event) => {
            if (!canDropFavorite || !hasDragItem(event)) return
            acceptMoveDrag(event)
            event.stopPropagation()
            setSectionHint('favorites')
          }}
          onDragLeave={(event) => {
            if (leftDropSection(event, 'favorites')) clearSectionHint('favorites')
          }}
          onDrop={(event) => {
            if (canDropFavorite && hasDragItem(event)) onDrop(event, { section: 'favorites', index: 0 })
          }}
        >
          <div className="sidebar-chrome-bars">
            <TopBar state={state} />
            <AddressField state={state} />
          </div>
          {canDropFavorite ? (
            <div className={cx('drop-slot favorites-drop-slot', favSlotOpen && 'open', favDropActive && 'active')} aria-hidden={!favSlotOpen}>
              <div className="drop-slot-inner">
                <div className="drop-slot-box">Drop to add to Favorites</div>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {favorites.length > 0 ? (
        <div
          className="favorites"
          onDragEnter={(event) => {
            if (hasDragItem(event)) acceptMoveDrag(event)
          }}
          onDragOver={(event) => {
            if (hasDragItem(event)) acceptMoveDrag(event)
          }}
          onDrop={(event) => {
            if (hasDragItem(event)) onDrop(event, { section: 'favorites', index: favorites.length })
          }}
        >
          {favorites.map((favorite, index) => (
            <FavoriteTile
              key={favorite.id}
              item={favorite}
              live={state.live[favorite.id]}
              active={space.activeItemId === favorite.id}
              dropPos={hint && 'id' in hint && hint.id === favorite.id ? hint.pos : undefined}
              index={index}
              setHint={setHint}
              onDrop={onDrop}
            />
          ))}
        </div>
      ) : null}

      <div className="scroll">
        <div
          className={cx('pin-band', canDropEmptyPin && 'empty-pin')}
          onDragEnter={(event) => {
            if (!canDropEmptyPin || !hasDragItem(event)) return
            acceptMoveDrag(event)
            event.stopPropagation()
            setSectionHint('pinned')
          }}
          onDragOver={(event) => {
            if (!canDropEmptyPin || !hasDragItem(event)) return
            acceptMoveDrag(event)
            event.stopPropagation()
            setSectionHint('pinned')
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) clearSectionHint('pinned')
          }}
          onDrop={(event) => {
            if (canDropEmptyPin && hasDragItem(event)) onDrop(event, { section: 'pinned', index: 0 })
          }}
        >
          <div
            className="space-name"
            data-drop-section={canDropFavorite && !canDropEmptyPin ? 'favorites' : undefined}
            onContextMenu={openMenu({ type: 'spaceMenu', id: space.id })}
            onDragEnter={(event) => {
              if (!canDropFavorite || canDropEmptyPin || !hasDragItem(event)) return
              acceptMoveDrag(event)
              event.stopPropagation()
              setSectionHint('favorites')
            }}
            onDragOver={(event) => {
              if (!canDropFavorite || canDropEmptyPin || !hasDragItem(event)) return
              acceptMoveDrag(event)
              event.stopPropagation()
              setSectionHint('favorites')
            }}
            onDragLeave={(event) => {
              if (canDropFavorite && !canDropEmptyPin && leftDropSection(event, 'favorites')) clearSectionHint('favorites')
            }}
            onDrop={(event) => {
              if (canDropFavorite && !canDropEmptyPin && hasDragItem(event)) onDrop(event, { section: 'favorites', index: 0 })
            }}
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
            <div className="pinned-list">
              <PinnedList nodes={space.pinned} ctx={ctx} onDrop={onDrop} />
            </div>
          )}

          <div className="divider">
            <hr />
            {space.today.length > 0 ? (
              <button onClick={() => dispatch({ type: 'clearToday' })} title={withShortcut('Clear unpinned tabs', 'clearToday')}>
                ↓ Clear
              </button>
            ) : null}
          </div>
        </div>

        <div ref={newTabRow} className={cx('row newtab', state.newTabOpen && 'active')} onClick={() => dispatch({ type: 'overlay', mode: { kind: 'command', target: 'tab' } })}>
          <Icon name="plus" size={15} />
          <span className="title">New Tab</span>
        </div>

        <div
          style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minHeight: 40 }}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => onDrop(event, { section: 'today', index: space.today.length })}
        >
          <SidebarList list={space.today} ctx={ctx} section="today" onDrop={onDrop} />
        </div>
      </div>

      <MediaCards state={state} />
      <SignInPill sync={state.historySync} />
      <UpdatePill update={state.update} />
      {state.whatsNew && (state.update.state === 'none' || state.update.state === 'downloading') ? <WhatsNewPill boards={state.whatsNew.boards} /> : null}
      <BottomBar ctx={ctx} />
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
              onDragOver={(event) => {
                event.preventDefault()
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
      <button className="icon-btn" title="New space" onClick={() => dispatch({ type: 'overlay', mode: { kind: 'space-editor' } })}>
        <Icon name="plus" />
      </button>
    </div>
  )
}
