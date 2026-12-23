import { Component, lazy, Suspense, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { themeForSpace } from '../../shared/sea'
import { useSeaNow } from './sea/useSeaNow'
import { createRoot } from 'react-dom/client'
import { MAX_PANES, paneIds, placePane, previewRect, sideAt, type Side } from '../../shared/split'
import { showsPeekingSidebar, TOP_BAR_HEIGHT } from '../../shared/sidebar-geometry'
import { findItem, tabTitle } from '../../shared/tree'
import type { AppState, ID, OverlayMode, Rect } from '../../shared/types'
import { activeSpace, arc, cx, dispatch, displayHost, isMac, showsLockedTitleBar, showsToolbar, useAppState, useOverlayMode, useSpaceTheme } from './api'
import { Favicon, Icon } from './icons'
import { CommandBar } from './panels/CommandBar'
import { Sidebar } from './Sidebar'
import { useSpaceMotion } from './space-motion'
import { TitleBar } from './title-bar'
import './styles.css'

function lazyPanel<M, P>(load: () => Promise<M>, pick: (panelModule: M) => ComponentType<P>) {
  return lazy(() => load().then((panelModule) => ({ default: pick(panelModule) })))
}

const AdblockPopover = lazyPanel(() => import('./panels/AdblockPopover'), (panelModule) => panelModule.AdblockPopover)
const AiNotice = lazyPanel(() => import('./panels/AiNotice'), (panelModule) => panelModule.AiNotice)
const AiHintsPopover = lazyPanel(() => import('./panels/AiHintsPopover'), (panelModule) => panelModule.AiHintsPopover)
const ExtensionsPopover = lazyPanel(() => import('./panels/ExtensionsPopover'), (panelModule) => panelModule.ExtensionsPopover)
const UpdateReady = lazyPanel(() => import('./panels/Intro'), (panelModule) => panelModule.UpdateReady)
const WhatsNew = lazyPanel(() => import('./panels/Intro'), (panelModule) => panelModule.WhatsNew)
const TourCard = lazyPanel(() => import('./panels/TourCard'), (panelModule) => panelModule.TourCard)
const ClearData = lazyPanel(() => import('./panels/ClearData'), (panelModule) => panelModule.ClearData)
const Library = lazyPanel(() => import('./panels/Library'), (panelModule) => panelModule.Library)
const LiveFolderEditor = lazyPanel(() => import('./panels/LiveFolderEditor'), (panelModule) => panelModule.LiveFolderEditor)
const Settings = lazyPanel(() => import('./panels/Settings'), (panelModule) => panelModule.Settings)
const SharePicker = lazyPanel(() => import('./panels/SharePicker'), (panelModule) => panelModule.SharePicker)
const SpaceEditor = lazyPanel(() => import('./panels/SpaceEditor'), (panelModule) => panelModule.SpaceEditor)
const BendEditor = lazyPanel(() => import('./panels/BendEditor'), (panelModule) => panelModule.BendEditor)
const BendImport = lazyPanel(() => import('./panels/BendImport'), (panelModule) => panelModule.BendImport)
const BendReview = lazyPanel(() => import('./panels/BendReview'), (panelModule) => panelModule.BendReview)
const BendsPopover = lazyPanel(() => import('./panels/BendsPopover'), (panelModule) => panelModule.BendsPopover)
const AgentNote = lazyPanel(() => import('./panels/AgentNote'), (panelModule) => panelModule.AgentNote)
const Capture = lazyPanel(() => import('./panels/Capture'), (panelModule) => panelModule.Capture)
const Onboarding = lazyPanel(() => import('./panels/Onboarding'), (panelModule) => panelModule.Onboarding)

const close = () => dispatch({ type: 'overlay', mode: { kind: 'none' } })
const endTour = () => dispatch({ type: 'endTour' })

class PanelBoundary extends Component<{ panel: OverlayMode['kind']; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError = () => ({ failed: true })
  componentDidCatch(error: unknown) {
    dispatch({ type: 'panelFailed', panel: this.props.panel, error: (error instanceof Error && error.stack) || String(error) })
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}

function useEscapeDismissesPanel() {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || document.querySelector(':popover-open, select:open')) return
      event.preventDefault()
      dispatch({ type: 'dismissPanel' })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}

function App() {
  useEscapeDismissesPanel()
  const state = useAppState()
  const { mode, opened } = useOverlayMode()
  const space = state ? activeSpace(state) : undefined
  const sea = useSeaNow(state?.settings.seaFollowsSun ?? false, state?.seaHour)
  useSpaceMotion(state)
  useSpaceTheme(space && themeForSpace(space, sea.dark, sea.galleryDay))

  if (!state || mode.kind === 'none') return null
  const freshOnEachOpen = `${mode.kind}-${opened}`
  return (
    <PanelBoundary key={showsPeekingSidebar(mode) ? 'sidebar' : freshOnEachOpen} panel={mode.kind}>
      <Suspense fallback={null}>{renderOverlay(state, mode, freshOnEachOpen, sea.galleryDay)}</Suspense>
    </PanelBoundary>
  )
}

function renderOverlay(state: AppState, mode: Exclude<OverlayMode, { kind: 'none' }>, freshOnEachOpen: string, galleryDay: number) {
  switch (mode.kind) {
    case 'sidebar':
      return (
        <PeekingSidebar state={state}>
          {/* Zones first so the sidebar stays on top: only over the page does a drag make a split. */}
          {state.tabDrag ? <SplitDropZones state={state} overlayInWindow={{ x: 0, y: showsToolbar(state) || showsLockedTitleBar(state) ? TOP_BAR_HEIGHT : 0 }} /> : null}
        </PeekingSidebar>
      )
    case 'title-bar':
      return <TitleBar state={state} />
    case 'find':
      return <FindBar key={freshOnEachOpen} request={mode} />
    case 'notice':
      return (
        <div className="notice" role="status" onMouseDown={close}>
          {mode.text}
        </div>
      )
    case 'ai-notice':
      return <AiNotice key={freshOnEachOpen} itemId={mode.itemId} site={mode.site} close={close} />
    case 'switcher':
      return <Switcher state={state} order={mode.order} index={mode.index} />
    case 'command':
      return (
        <>
          <div className="scrim clear" onMouseDown={close} />
          <CommandBar key={freshOnEachOpen} state={state} mode={mode} close={close} />
        </>
      )
    case 'extensions': {
      const list = <ExtensionsPopover key={freshOnEachOpen} state={state} profileId={mode.profileId} hiddenPins={mode.hiddenPins} anchor={mode.anchor} close={close} />
      return mode.overSidebar ? <PeekingSidebar state={state} above={<Suspense fallback={null}>{list}</Suspense>} /> : list
    }
    case 'adblock':
      return <AdblockPopover key={freshOnEachOpen} state={state} itemId={mode.itemId} anchor={mode.anchor} close={close} />
    case 'ai-hints':
      return <AiHintsPopover key={freshOnEachOpen} state={state} itemId={mode.itemId} anchor={mode.anchor} close={close} />
    case 'settings':
      return (
        <>
          <div className="scrim" onMouseDown={close} />
          <Settings key={freshOnEachOpen} state={state} mode={mode} close={close} />
        </>
      )
    case 'library':
      return (
        <>
          <div className="scrim" onMouseDown={close} />
          <Library key={`${freshOnEachOpen}-${mode.tab}`} state={state} close={close} initialTab={mode.tab} />
        </>
      )
    case 'space-editor':
      return (
        <>
          <div className="scrim" onMouseDown={close} />
          <SpaceEditor day={galleryDay} key={`${freshOnEachOpen}-${mode.spaceId}`} state={state} close={close} spaceId={mode.spaceId} />
        </>
      )
    case 'live-folder':
      return (
        <>
          <div className="scrim" onMouseDown={close} />
          <LiveFolderEditor key={`${freshOnEachOpen}-${mode.folderId}`} state={state} close={close} folderId={mode.folderId} />
        </>
      )
    case 'clear-data':
      return (
        <>
          <div className="scrim" onMouseDown={close} />
          <ClearData key={freshOnEachOpen} state={state} close={close} />
        </>
      )
    case 'share-picker':
      return (
        <>
          <div className="scrim" onMouseDown={close} />
          <SharePicker key={mode.id} mode={mode} />
        </>
      )
    case 'bends':
      return <BendsPopover key={freshOnEachOpen} state={state} anchor={mode.anchor} close={close} />
    case 'bend-editor':
      return <BendEditor state={state} mode={mode} close={close} />
    case 'bend-review':
      return (
        <>
          <div className="scrim" onMouseDown={() => dispatch({ type: 'bend', op: 'answerReview', id: state.bends?.review?.id ?? '', add: false, spaces: 'this' })} />
          <BendReview key={freshOnEachOpen} state={state} />
        </>
      )
    case 'bend-import':
      return (
        <>
          <div className="scrim" onMouseDown={close} />
          <BendImport key={freshOnEachOpen} state={state} close={close} />
        </>
      )
    case 'peek':
      return <PeekFrame card={mode.card} />
    case 'split-drop':
      return <SplitDropZones state={state} overlayInWindow={state.layout.content} />
    case 'agent-note':
      return <AgentNote key={freshOnEachOpen} state={state} itemId={mode.itemId} pageInOverlay={mode.page} readable={mode.readable} close={close} />
    case 'capture':
      return <Capture key={freshOnEachOpen} state={state} pageInOverlay={mode.page} close={close} />
    case 'tour':
      return <TourCard state={state} close={endTour} />
    case 'onboarding':
      return <Onboarding state={state} screen={mode.screen} />
    case 'update':
      return (
        <>
          <div className="scrim intro-scrim" onMouseDown={close} />
          <UpdateReady key={freshOnEachOpen} update={state.update} close={close} />
        </>
      )
    case 'whats-new':
      return (
        <>
          <div className="scrim intro-scrim" onMouseDown={close} />
          <WhatsNew key={freshOnEachOpen} releases={mode.releases} spotlights={mode.spotlights} boards={mode.boards} close={close} />
        </>
      )
  }
}

type Point = { x: number; y: number }
type PaneView = AppState['layout']['views'][number]

const distance = (rect: Rect, point: Point) =>
  Math.hypot(Math.max(rect.x - point.x, 0, point.x - rect.x - rect.width), Math.max(rect.y - point.y, 0, point.y - rect.y - rect.height))

function nearestPaneWithBar(views: PaneView[], point: Point) {
  const panes = views.map((view) => ({ id: view.id, rect: view.bar ? { ...view.bar, height: view.bar.height + view.rect.height } : view.rect }))
  return panes.reduce((nearest, pane) => (distance(pane.rect, point) < distance(nearest.rect, point) ? pane : nearest))
}

function useEndMissedTabDrag() {
  useEffect(() => {
    const shown = Date.now()
    const endTabDrag = (event: MouseEvent) => {
      if (event.type === 'mousedown' || (event.buttons === 0 && Date.now() - shown > 300)) dispatch({ type: 'tabDrag' })
    }
    window.addEventListener('mousemove', endTabDrag)
    window.addEventListener('mousedown', endTabDrag)
    return () => {
      window.removeEventListener('mousemove', endTabDrag)
      window.removeEventListener('mousedown', endTabDrag)
    }
  }, [])
}

function SplitDropZones({ state, overlayInWindow }: { state: AppState; overlayInWindow: Point }) {
  const [zone, setZone] = useState<{ target: ID; side: Side; rect: Rect }>()
  const dragged = state.tabDrag ? findItem(state, state.tabDrag)?.item : undefined
  const { content, views, splitId } = state.layout
  const split = splitId ? activeSpace(state).splits.find((candidate) => candidate.id === splitId) : undefined
  useEndMissedTabDrag()

  const zoneAt = (clientX: number, clientY: number) => {
    if (!dragged || views.length === 0) return undefined
    const pointInWindow = { x: clientX + overlayInWindow.x, y: clientY + overlayInWindow.y }
    const pane = nearestPaneWithBar(views, pointInWindow)
    const side = sideAt(pane.rect, pointInWindow.x, pointInWindow.y)
    const root = split && paneIds(split.root).includes(pane.id) ? split.root : undefined
    if (!placePane(root, pane.id, dragged.id, side)) return undefined
    return { target: pane.id, side, rect: previewRect(pane.rect, side) }
  }

  const full = !!split && paneIds(split.root).length >= MAX_PANES && !paneIds(split.root).includes(dragged?.id ?? '')
  return (
    <div
      className="split-drop"
      style={{ left: content.x - overlayInWindow.x, top: content.y - overlayInWindow.y, width: content.width, height: content.height }}
      onDragOver={(event) => {
        const next = zoneAt(event.clientX, event.clientY)
        if (next) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
        }
        if (next?.target !== zone?.target || next?.side !== zone?.side) setZone(next)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setZone(undefined)
      }}
      onDrop={(event) => {
        event.preventDefault()
        const dropZone = zoneAt(event.clientX, event.clientY)
        setZone(undefined)
        if (dropZone && dragged) dispatch({ type: 'placeInSplit', id: dragged.id, target: dropZone.target, side: dropZone.side })
        else dispatch({ type: 'tabDrag' })
      }}
    >
      {zone && dragged ? (
        <div
          className={`split-drop-zone ${zone.side}`}
          style={{ left: zone.rect.x - content.x, top: zone.rect.y - content.y, width: zone.rect.width, height: zone.rect.height }}
        >
          <span className="split-drop-tab">
            <Favicon url={dragged.url} favicon={state.live[dragged.id]?.favicon ?? dragged.favicon} />
            <span>{state.live[dragged.id]?.title || dragged.title || displayHost(dragged.url)}</span>
          </span>
        </div>
      ) : full ? (
        <div className="split-drop-full">Split View holds up to 4 tabs</div>
      ) : null}
    </div>
  )
}

function PeekFrame({ card }: { card: Rect }) {
  const peek = (op: 'close' | 'expand' | 'split') => () => dispatch({ type: 'peek', op })
  return (
    <>
      <div className="scrim" onMouseDown={peek('close')} />
      <div className="peek-buttons" style={{ left: card.x + card.width, top: card.y, width: card.x }}>
        <button title="Close (Esc)" onClick={peek('close')}>
          <Icon name="x" />
        </button>
        <button title={`Open as a Tab (${isMac ? '⌘O' : 'Ctrl+O'})`} onClick={peek('expand')}>
          <Icon name="expand" />
        </button>
        <button title="Open in Split View" onClick={peek('split')}>
          <Icon name="split" />
        </button>
      </div>
    </>
  )
}

function FindBar({ request }: { request: OverlayMode }) {
  const [query, setQuery] = useState('')
  const [count, setCount] = useState<{ active: number; matches: number }>()
  const input = useRef<HTMLInputElement>(null)
  const queryRef = useRef('')
  queryRef.current = query

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [request])

  useEffect(() => {
    return arc.onFind((found) => {
      if (found.step) {
        if (queryRef.current) dispatch({ type: 'find', query: queryRef.current, step: found.step })
        input.current?.focus()
      } else setCount(found.matches === undefined ? undefined : { active: found.active ?? 0, matches: found.matches })
    })
  }, [])

  return (
    <div className="findbar">
      <Icon name="search" size={15} />
      <input
        ref={input}
        value={query}
        placeholder="Find in page"
        spellCheck={false}
        onChange={(event) => {
          setQuery(event.target.value)
          if (!event.target.value) setCount(undefined)
          dispatch({ type: 'find', query: event.target.value })
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && query) dispatch({ type: 'find', query, step: event.shiftKey ? -1 : 1 })
        }}
      />
      {count && query ? (
        <span className="count">
          {count.matches ? count.active : 0}/{count.matches}
        </span>
      ) : null}
      <button className="icon-btn" title="Previous" onClick={() => query && dispatch({ type: 'find', query, step: -1 })}>
        <Icon name="up" />
      </button>
      <button className="icon-btn" title="Next" onClick={() => query && dispatch({ type: 'find', query, step: 1 })}>
        <Icon name="down" />
      </button>
      <button className="icon-btn" title="Close" onClick={() => dispatch({ type: 'stopFind' })}>
        <Icon name="x" />
      </button>
    </div>
  )
}

function Switcher({ state, order, index }: { state: AppState; order: string[]; index: number }) {
  const pointerAt = useRef('')
  // Chromium also sends a move for a pointer that lies still where the switcher opens.
  const pointerMoved = (x: number, y: number) => {
    const before = pointerAt.current
    pointerAt.current = `${x},${y}`
    return before !== '' && before !== pointerAt.current
  }
  const openTab = (id: string) => {
    close()
    dispatch({ type: 'activate', id })
  }
  return (
    <>
      <div className="scrim" style={{ background: 'transparent' }} />
      <div className="panel switcher">
        {order.map((id, position) => {
          const item = findItem(state, id)?.item
          if (!item) return null
          const live = state.live[id]
          return (
            // macOS makes a click with Ctrl held a right click, which never sends onClick.
            <div
              key={id}
              className={cx('switch-card', position === index && 'sel')}
              onMouseMove={(event) => pointerMoved(event.clientX, event.clientY) && position !== index && dispatch({ type: 'highlightInSwitcher', index: position })}
              onMouseDown={() => openTab(id)}
            >
              <Favicon url={item.url} favicon={live?.favicon ?? item.favicon} />
              <span className="t">{tabTitle(item, live?.title)}</span>
            </div>
          )
        })}
      </div>
    </>
  )
}

// The same element with or without the list over it: React rebuilds what's under a changed one, replaying the slide-in and losing the tab list's scroll.
function PeekingSidebar({ state, children, above }: { state: AppState; children?: ReactNode; above?: ReactNode }) {
  return (
    <div className={cx(isMac ? 'mac' : 'win', state.fullscreen && 'fullscreen', state.settings.sidebarRight && 'sidebar-right')} style={{ height: '100%' }}>
      {children}
      <Sidebar state={state} floating />
      {above}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
