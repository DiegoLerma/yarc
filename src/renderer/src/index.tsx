import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties } from 'react'
import { hasLandscape, themeForSpace } from '../../shared/sea'
import { createRoot } from 'react-dom/client'
import { devtoolsHeightWithin, devtoolsWidthWithin } from '../../shared/devtools-layout'
import { sidePanelWidthWithin } from '../../shared/side-panel-layout'
import { titleBarInsets } from '../../shared/sidebar-geometry'
import { dividers, dragBorder, SPLIT_GAP, type Divider } from '../../shared/split'
import type { CommandId } from '../../shared/keymap'
import { findItem } from '../../shared/tree'
import { windowTitle } from '../../shared/window-title'
import type { SwipeHint } from '../../shared/ipc'
import type { AppState, Rect, SidePanelLayout, Space } from '../../shared/types'
import { activeSpace, arc, cx, dispatch, isMac, pressedKeys, showsLockedTitleBar, showsToolbar, useAppState, useSpaceTheme, withAnchor, withShortcut } from './api'
import { DebuggerBars, partitionOf } from './ExtensionBar'
import { useFocusAreas } from './focus-areas'
import { HostName, NotSecure } from './HostName'
import { Icon } from './icons'
import { GalleryImage, usePhotoCleanup } from './sea/Gallery'
import { SceneFade, SpaceLandscape } from './sea/Sea'
import { useSeaNow } from './sea/useSeaNow'
import { Sidebar } from './Sidebar'
import { useSpaceMotion } from './space-motion'
import { TitleBar } from './title-bar'
import { StartSurface } from './StartSurface'
import { StepButton, Toolbar } from './toolbar'
import './styles.css'

if (isMac) document.body.classList.add('vibrant')

const PageProblems = lazy(() => import('./PageProblems').then((problemsModule) => ({ default: problemsModule.PageProblems })))

/** In the sidebar, outside a text field: there the key undoes typing. */
function useUndoKey(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLElement && (event.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName))
      const undoKey = pressedKeys(event).accel === (isMac ? 'Cmd+Z' : 'Ctrl+Z')
      if (!undoKey || typing) return
      event.preventDefault()
      dispatch({ type: 'undo' })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}

/** Every space on Harbour shows the same one; a sea has its space's colours, and a gallery its picture. */
function sceneId({ id, background }: Space): string | undefined {
  return background === 'harbour' ? background : background && `${background}-${id}`
}

function App() {
  const state = useAppState()
  useUndoKey()
  useFocusAreas()
  const space = state ? activeSpace(state) : undefined
  const sea = useSeaNow(state?.settings.seaFollowsSun ?? false, state?.seaHour)
  usePhotoCleanup(state?.galleryPhotos)
  useSpaceMotion(state)
  useSpaceTheme(state && space && themeForSpace(space, state.settings.theme, sea.galleryDay), state?.settings.solidLandscapeFrame)
  const title = state && space ? windowTitle(state, space) : document.title
  useEffect(() => void (document.title = title), [title])
  if (!state || !space) return null
  const s = state.settings
  const hidden = !s.sidebarVisible && !state.pagesMoving
  const sidebarColumn = hidden || s.solidLandscapeFrame ? 0 : s.sidebarWidth
  const fullscreenPage =
    state.layout.views.length === 1 &&
    state.layout.content.x === 0 &&
    (state.layout.content.y === 0 || Boolean(state.layout.debuggers?.some((bar) => bar.fullscreen)))
  const toolbar = showsToolbar(state)

  return (
    <div className={cx(isMac ? 'mac' : 'win', toolbar && 'with-toolbar', showsLockedTitleBar(state) && 'with-title-bar', hidden && 'sidebar-hidden', state.pagesMoving, s.sidebarRight && 'sidebar-right', state.fullscreen && 'fullscreen')} style={{ height: '100%', '--sidebar-column': `${sidebarColumn}px` } as CSSProperties}>
      <SceneFade id={sceneId(space)} background={space.background} rect={s.solidLandscapeFrame ? state.layout.content : undefined}>
        {space.background === 'gallery' ? (
          <GalleryImage choice={space.gallery} day={sea.galleryDay} />
        ) : (
          <SpaceLandscape space={space} sea={sea} moving={state.seaMoving} home={state.layout.views.length === 0 ? state.layout.content : undefined} sidebar={sidebarColumn} />
        )}
      </SceneFade>
      {!s.solidLandscapeFrame && <div className={cx('page-frost', state.layout.views.length > 0 && 'on')} />}
      {!hidden && !fullscreenPage ? <Sidebar state={state} /> : null}
      {toolbar && !fullscreenPage ? <Toolbar state={state} /> : null}
      {hidden ? (
        <>
          {isMac ? <div className="drag-strip" /> : null}
          <div
            className="peek-strip"
            style={s.sidebarRight ? { right: 0 } : { left: 0 }}
            onMouseEnter={() => dispatch({ type: 'sidebarReveal', show: true })}
          />
        </>
      ) : null}
      {!isMac && !toolbar && !fullscreenPage ? (
        s.titleBarLocked ? (
          <div className="title-bar-place" style={titleBarInsets(s)}>
            <TitleBar state={state} />
          </div>
        ) : state.fullscreen ? null : (
          <div className="title-bar-edge" style={titleBarInsets(s)} onMouseEnter={() => dispatch({ type: 'showTitleBar' })} />
        )
      ) : null}
      <ContentDecor state={state} />
      <DebuggerBars state={state} />
      <DevtoolsBars state={state} />
      <SidePanelChrome state={state} />
      <AgentEdges state={state} />
      <SwipeArrow />
    </div>
  )
}

const SHIELD = 140

/** Behind the page, in the strip it uncovers as it slides: a shield coming in from the edge, like Chrome's, darker the closer letting go is to going. */
function SwipeArrow() {
  const [hint, setHint] = useState<SwipeHint | null>(null)
  useEffect(() => arc.onSwipe(setHint), [])
  if (!hint) return null
  const { rect, offset, step } = hint
  const back = step === 'back'
  const ready = hint.progress >= 1
  const height = ready ? SHIELD + 10 : SHIELD
  const inside = Math.min(offset, SHIELD / 2)
  const shade = ready ? 0.75 : Math.min(0.65, Math.max(hint.progress, 0.25))
  const edge = inside - SHIELD
  return (
    <div className="swipe-strip" style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>
      <div
        className="swipe-shield"
        style={{
          left: back ? edge : undefined,
          right: back ? undefined : edge,
          top: rect.height / 2 - height / 2,
          height,
          background: `color-mix(in srgb, var(--text) ${Math.round(shade * 100)}%, transparent)`
        }}
      />
      <div className="swipe-arrow" style={{ left: back ? 0 : undefined, right: back ? undefined : 0, width: inside, top: rect.height / 2 - 12 }}>
        <Icon name={step} size={24} stroke={2.4} />
      </div>
    </div>
  )
}

function useStills(): Record<string, string> {
  const [stills, setStills] = useState<Record<string, string>>({})
  useEffect(() => arc.onStill(({ id, image }) => setStills((s) => ({ ...s, [id]: image }))), [])
  return stills
}

function isDarkRgb(color: string | undefined): boolean {
  const m = color?.match(/(\d+),\s*(\d+),\s*(\d+)/)
  if (!m) return false
  const [r, g, b] = [m[1], m[2], m[3]].map(Number)
  return 0.299 * r + 0.587 * g + 0.114 * b < 140
}

type PaneView = AppState['layout']['views'][number] & { bar: Rect }

function PaneBar({ state, view, active }: { state: AppState; view: PaneView; active: boolean }) {
  const live = state.live[view.id]
  const item = findItem(state, view.id)?.item
  const url = live?.address ?? item?.url ?? ''
  const { bar } = view
  const color = live?.problem ? undefined : live?.barColor
  const hint = (text: string, command: CommandId) => (active ? withShortcut(text, command) : text)
  const focus = () => {
    if (!active) dispatch({ type: 'activate', id: view.id })
  }
  return (
    <>
      {/* Shows in the page's rounded corners, so bar and page read as one card. */}
      <div className="pane-card" style={{ left: bar.x, top: bar.y, width: bar.width, height: view.rect.y + view.rect.height - bar.y, background: color }} />
      <div
        className={cx('pane-bar', active && 'active', !color && 'plain', isDarkRgb(color) && 'dark')}
        style={{ left: bar.x, top: bar.y, width: bar.width, height: bar.height, background: color }}
        onMouseDown={focus}
      >
        <div className="pane-nav">
          <StepButton step="back" live={live} id={view.id} title={hint('Back', 'back')} size={15} />
          <StepButton step="forward" live={live} id={view.id} title={hint('Forward', 'forward')} size={15} />
          {active ? (
            <button
              className="icon-btn"
              title={live?.loading ? hint('Stop', 'stop') : hint('Reload', 'reload')}
              disabled={!live}
              onClick={(e) => dispatch(live?.loading ? { type: 'stop', id: view.id } : { type: 'reload', id: view.id, hard: e.shiftKey })}
            >
              <Icon name={live?.loading ? 'x' : 'reload'} size={14} />
            </button>
          ) : null}
          <button className="icon-btn link" title={hint('Copy URL', 'copyUrl')} onClick={() => dispatch({ type: 'copyUrl', id: view.id })}>
            <Icon name="link" size={13} />
          </button>
        </div>
        <div className="pane-host" title={live?.notSecure ? `Not secure: ${url}` : url}>
          {live?.notSecure && <NotSecure />}
          <span
            className="host"
            onClick={() => {
              focus()
              dispatch({ type: 'command', id: 'editUrl' })
            }}
          >
            {url ? <HostName url={url} site={live?.site} /> : item?.title}
          </span>
        </div>
        <div className="pane-end">
          <button
            className="icon-btn split-menu"
            title="Split View"
            onClick={withAnchor(({ x, y, height }) => ({ type: 'splitMenu', id: view.id, x, y: y + height + 4 }))}
          >
            <Icon name="split" size={15} />
          </button>
          <button className="icon-btn" title={hint('Close Tab', 'closeTab')} onClick={() => dispatch({ type: 'close', id: view.id })}>
            <Icon name="x" size={15} />
          </button>
        </div>
      </div>
    </>
  )
}

/** Behind the page, in the gap around it: a page an AI app is working in or a site is being shown is ringed, so it reads at a glance as not quite the user's own. */
function AgentEdges({ state }: { state: AppState }) {
  return (
    <>
      {state.layout.views
        .filter((view) => !view.elsewhere && (state.live[view.id]?.agent || state.live[view.id]?.sharedWith))
        .map((view) => (
          <div key={view.id} className="agent-edge" style={{ left: view.rect.x, top: view.rect.y, width: view.rect.width, height: view.rect.height }} />
        ))}
    </>
  )
}

function ContentDecor({ state }: { state: AppState }) {
  const { content, views, splitId } = state.layout
  const space = activeSpace(state)
  const drag = useRef<{ splitId: string; divider: Divider; start: number } | undefined>(undefined)
  const stills = useStills()

  if (views.length === 0) return <StartSurface state={state} rect={content} />
  const problems = (
    <Suspense>
      <PageProblems state={state} />
    </Suspense>
  )
  const elsewhere = views
    .filter((v) => v.elsewhere)
    .map((v) => (
      <button
        key={`still-${v.id}`}
        className="content-elsewhere"
        style={{ left: v.rect.x, top: v.rect.y, width: v.rect.width, height: v.rect.height }}
        title="Open in another window. Click to show it here."
        onClick={() => dispatch({ type: 'activate', id: v.id })}
      >
        {stills[v.id] ? <img src={stills[v.id]} alt="" /> : null}
      </button>
    ))
  const split = splitId ? space.splits.find((sp) => sp.id === splitId) : undefined
  if (!split || views.length < 2)
    return (
      <>
        <PageBlanks state={state} />
        {problems}
        {elsewhere}
      </>
    )
  const panes = views.filter((v): v is PaneView => !!v.bar)
  const active = panes.find((v) => v.id === space.activeItemId)
  const along = (d: Divider, e: { clientX: number; clientY: number }) => (d.dir === 'row' ? e.clientX : e.clientY)

  return (
    <>
      <PageBlanks state={state} />
      {panes.map((v) => (
        <PaneBar key={`bar-${v.id}`} state={state} view={v} active={v === active} />
      ))}
      {problems}
      {elsewhere}
      {active ? (
        <div
          className="focus-ring"
          style={{ left: active.bar.x - 3, top: active.bar.y - 3, width: active.bar.width + 6, height: active.rect.y + active.rect.height - active.bar.y + 6 }}
        />
      ) : null}
      {dividers(split.root, content).map((d) => {
        const grabArea = d.dir === 'row' ? { ...d.rect, x: d.rect.x - 2, width: d.rect.width + 4 } : { ...d.rect, y: d.rect.y - 2, height: d.rect.height + 4 }
        return (
          <div
            key={`${d.path.join('.')}-${d.index}`}
            className={`split-handle ${d.dir}`}
            style={{ left: grabArea.x, top: grabArea.y, width: grabArea.width, height: grabArea.height }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              drag.current = { splitId: split.id, divider: d, start: along(d, e) }
            }}
            onPointerMove={(e) => {
              const g = drag.current
              if (!g) return
              const length = g.divider.dir === 'row' ? g.divider.group.width : g.divider.group.height
              const sizes = dragBorder(g.divider.sizes, g.divider.index, along(g.divider, e) - g.start, length)
              dispatch({ type: 'resizeSplit', splitId: g.splitId, path: g.divider.path, sizes })
            }}
            onPointerUp={() => (drag.current = undefined)}
            onDoubleClick={() => dispatch({ type: 'resizeSplit', splitId: split.id, path: d.path, sizes: d.sizes.map(() => 1) })}
          />
        )
      })}
    </>
  )
}

/** A tab's view is see-through until its page first paints: on the Sea, a blank page waits there instead of the whole sea. Not under canvases, which draw on the space. */
function PageBlanks({ state }: { state: AppState }) {
  if (!hasLandscape(activeSpace(state).background)) return null
  const tabs = state.layout.views.filter((view) => !view.elsewhere && state.live[view.id])
  return tabs.map(({ id, rect }) => (
    <div key={`blank-${id}`} className={cx('page-blank', rect.x === 0 && rect.y === 0 && 'edge')} style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }} />
  ))
}

function DevtoolsBars({ state }: { state: AppState }) {
  const bottom = state.settings.devtoolsBottom
  return (state.layout.devtools ?? []).map((docked) => {
    const page = state.layout.views.find((view) => view.id === docked.id)
    const paneStart = bottom ? (page?.bar ?? page?.rect)?.y ?? state.layout.content.y : (page?.rect.x ?? state.layout.content.x)
    const paneSpan = bottom ? docked.rect.y + docked.rect.height - paneStart : docked.bar.x + docked.bar.width - paneStart
    const splitPaneBar = page?.bar?.height ?? 0
    return <DevtoolsBar key={docked.id} id={docked.id} bottom={bottom} bar={docked.bar} rect={docked.rect} paneSpan={paneSpan} splitPaneBar={splitPaneBar} />
  })
}

function DevtoolsBar({ id, bottom, bar, rect, paneSpan, splitPaneBar }: { id: string; bottom: boolean; bar: Rect; rect: Rect; paneSpan: number; splitPaneBar: number }) {
  const drag = useRef<{ start: number; size: number } | undefined>(undefined)
  const size = bottom ? bar.height + rect.height : bar.width
  const edge = bottom
    ? { left: bar.x, top: bar.y - SPLIT_GAP, width: bar.width, height: SPLIT_GAP }
    : { left: bar.x - SPLIT_GAP, top: bar.y, width: SPLIT_GAP, height: bar.height + rect.height }
  return (
    <>
      <div
        className={cx('devtools-resize', bottom && 'bottom')}
        style={edge}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { start: bottom ? event.clientY : event.clientX, size }
        }}
        onPointerMove={(event) => {
          const from = drag.current
          if (!from) return
          const wanted = from.size + from.start - (bottom ? event.clientY : event.clientX)
          const resized = bottom ? devtoolsHeightWithin(paneSpan, wanted, splitPaneBar) : devtoolsWidthWithin(paneSpan, wanted)
          if (resized !== size) dispatch({ type: 'settings', patch: bottom ? { devtoolsHeight: resized } : { devtoolsWidth: resized } })
        }}
        onPointerUp={() => (drag.current = undefined)}
        onPointerCancel={() => (drag.current = undefined)}
        onLostPointerCapture={() => (drag.current = undefined)}
      />
      <div className="pane-bar devtools-bar" style={{ left: bar.x, top: bar.y, width: bar.width, height: bar.height }}>
        <span className="devtools-title">Developer Tools</span>
        <button
          className="icon-btn devtools-side"
          title={bottom ? 'Dock to the right' : 'Dock to the bottom'}
          onClick={() => dispatch({ type: 'settings', patch: { devtoolsBottom: !bottom } })}
        >
          <Icon name={bottom ? 'dockRight' : 'dockBottom'} size={14} />
        </button>
        <button className="icon-btn" title="Open in a separate window" onClick={() => dispatch({ type: 'devtoolsPopOut', id })}>
          <Icon name="external" size={14} />
        </button>
        <button className="icon-btn" title="Close Developer Tools" onClick={() => dispatch({ type: 'devtools', id })}>
          <Icon name="x" size={14} />
        </button>
      </div>
    </>
  )
}

function SidePanelChrome({ state }: { state: AppState }) {
  const panel = state.layout.sidePanel
  if (panel) {
    const areaSpan = panel.bar.x + panel.bar.width - state.layout.content.x
    return <SidePanelBar panel={panel} areaSpan={areaSpan} />
  }
  const chat = state.layout.aiChat
  if (!chat) return null
  return <SidePanelResize x={chat.x} y={chat.y} width={chat.width} height={chat.height} areaSpan={chat.x + chat.width - state.layout.content.x} />
}

function SidePanelResize({ x, y, width, height, areaSpan }: { x: number; y: number; width: number; height: number; areaSpan: number }) {
  const drag = useRef<{ start: number; width: number } | undefined>(undefined)
  return (
    <div
      className="devtools-resize"
      style={{ left: x - SPLIT_GAP, top: y, width: SPLIT_GAP, height }}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { start: event.clientX, width }
      }}
      onPointerMove={(event) => {
        const from = drag.current
        if (!from) return
        const resized = sidePanelWidthWithin(areaSpan, from.width + from.start - event.clientX)
        if (resized && resized !== width) dispatch({ type: 'settings', patch: { sidePanelWidth: resized } })
      }}
      onPointerUp={() => (drag.current = undefined)}
      onPointerCancel={() => (drag.current = undefined)}
      onLostPointerCapture={() => (drag.current = undefined)}
    />
  )
}

function SidePanelBar({ panel, areaSpan }: { panel: SidePanelLayout; areaSpan: number }) {
  const [missingIcon, setMissingIcon] = useState(false)
  const { bar, rect, extensionId, profileId, title } = panel
  const iconSrc = `crx://extension-icon/${extensionId}/32/2?partition=${encodeURIComponent(partitionOf(profileId))}`
  useEffect(() => setMissingIcon(false), [extensionId, profileId])
  return (
    <>
      <div className="pane-card" style={{ left: bar.x, top: bar.y, width: bar.width, height: bar.height + rect.height }} />
      <SidePanelResize x={bar.x} y={bar.y} width={bar.width} height={bar.height + rect.height} areaSpan={areaSpan} />
      <div className="pane-bar side-panel-bar" style={{ left: bar.x, top: bar.y, width: bar.width, height: bar.height }}>
        <span className="side-panel-icon">
          {missingIcon ? <Icon name="puzzle" size={14} /> : <img src={iconSrc} alt="" onError={() => setMissingIcon(true)} />}
        </span>
        <span className="devtools-title">{title}</span>
        <button className="icon-btn" title="Close Side Panel" aria-label="Close Side Panel" onClick={() => dispatch({ type: 'closeSidePanel' })}>
          <Icon name="x" size={14} />
        </button>
      </div>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
