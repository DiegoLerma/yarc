import { useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from 'react'
import type { AppState, LiveInfo, Rect } from '../../shared/types'
import { activeSpace, arc, cx, dispatch, displayHost, isMac, withShortcut } from './api'
import { ExtensionBar } from './ExtensionBar'
import { escapeToPage } from './focus-areas'
import { HostName, NotSecure } from './HostName'
import { Icon } from './icons'
import { findTab } from './sidebar-tree'
import { useWindowSize } from './window-size'

const ADDRESS_MAX_WIDTH = 520
const ADDRESS_MIN_WIDTH = 160
const ADDRESS_GAP = 12
/** Windows' three 46px buttons. */
const CAPTION_BUTTONS_WIDTH = 140
/** Back, forward, reload and Start Page: four 28px buttons 2px apart, after the toolbar's 2px gap. */
const NAV_WIDTH = 120

function currentPage(state: AppState) {
  const space = activeSpace(state)
  const activeId = space.activeItemId
  return { space, live: state.peek ?? (activeId ? state.live[activeId] : undefined) }
}

/** Windows, Linux: the strip Windows' buttons sit in, holding what the Mac's sidebar has at its top. */
export function Toolbar({ state }: { state: AppState }) {
  const nav = useRef<HTMLSpanElement>(null)
  const [navEnd, setNavEnd] = useState(0)
  useLayoutEffect(() => setNavEnd(nav.current?.getBoundingClientRect().right ?? 0))
  const { content } = state.layout
  const end = useWindowSize().width - CAPTION_BUTTONS_WIDTH - ADDRESS_GAP
  const pinnedLeft = state.settings.sidebarVisible && !state.settings.sidebarRight
  const navOverPage = pinnedLeft && end - content.x >= NAV_WIDTH + ADDRESS_GAP + ADDRESS_MIN_WIDTH
  const start = navEnd + ADDRESS_GAP
  return (
    <div className="toolbar" role="region" aria-label="Toolbar" style={sidebarColumn(state)} onKeyDown={escapeToPage}>
      <div className="toolbar-lead" style={pinnedLeft ? { width: content.x } : undefined}>
        <MenuButton />
        <SidebarToggle />
        {navOverPage ? null : <NavButtons state={state} ref={nav} />}
      </div>
      {navOverPage ? <NavButtons state={state} ref={nav} /> : null}
      <AddressField state={state} style={addressPlace(content, start, end)} />
    </div>
  )
}

/** Centred over the page, narrower where the nav buttons or Windows' buttons come close, slid between them once centred would be too narrow. The window's minimum width leaves room for the whole field. */
function addressPlace(content: Rect, start: number, end: number): CSSProperties {
  const pageCentre = content.x + content.width / 2
  const centredWidth = Math.min(ADDRESS_MAX_WIDTH, 2 * Math.min(pageCentre - start, end - pageCentre))
  if (centredWidth >= ADDRESS_MIN_WIDTH) return { left: pageCentre, width: centredWidth }
  const width = Math.min(ADDRESS_MAX_WIDTH, end - start)
  return { left: start + width / 2, width }
}

/** Where the pinned sidebar is, so a sea space's frost covers its column from the top of the window (styles.css). */
function sidebarColumn(state: AppState): CSSProperties | undefined {
  const { sidebarVisible, sidebarRight } = state.settings
  const { content } = state.layout
  if (!sidebarVisible) return undefined
  const [start, end] = sidebarRight ? [`${content.x + content.width}px`, '100%'] : ['0px', `${content.x}px`]
  return { '--sidebar-column-start': start, '--sidebar-column-end': end } as CSSProperties
}

export function SidebarToggle() {
  return (
    <button className="icon-btn sidebar-toggle" title={withShortcut('Toggle Sidebar', 'toggleSidebar')} onClick={() => dispatch({ type: 'toggleSidebar' })}>
      <Icon name="sidebar" />
    </button>
  )
}

export function MenuButton() {
  return (
    <button
      className="icon-btn"
      title="Menu"
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        dispatch({ type: 'appMenu', x: rect.left, y: rect.bottom + 4 })
      }}
    >
      <Icon name="menu" />
    </button>
  )
}

const HOLD_MS = 500

/** Back or Forward: held or right-clicked it lists the pages that way, and with the middle button or Ctrl/Cmd it opens the next one behind this tab. */
export function StepButton({ step, live, id, title, size }: { step: 'back' | 'forward'; live: LiveInfo | undefined; id?: string; title: string; size?: number }) {
  const holding = useRef<ReturnType<typeof setTimeout>>(undefined)
  const held = useRef(false)
  const stopHolding = () => clearTimeout(holding.current)
  const listPages = (button: HTMLElement) => {
    stopHolding()
    const { left, bottom } = button.getBoundingClientRect()
    dispatch({ type: 'pagesMenu', step, id, x: left, y: bottom + 4 })
  }
  return (
    <button
      className="icon-btn"
      title={title}
      disabled={!(step === 'back' ? live?.canGoBack : live?.canGoForward)}
      onPointerDown={({ button, currentTarget }) => {
        held.current = false
        if (button !== 0) return
        holding.current = setTimeout(() => {
          held.current = true
          listPages(currentTarget)
        }, HOLD_MS)
      }}
      onPointerUp={stopHolding}
      onPointerLeave={stopHolding}
      onClick={(event) => {
        const endsHold = held.current && event.detail > 0
        if (!endsHold) dispatch({ type: step, id, behind: isMac ? event.metaKey : event.ctrlKey })
      }}
      onAuxClick={(event) => event.button === 1 && dispatch({ type: step, id, behind: true })}
      onContextMenu={(event) => {
        event.preventDefault()
        listPages(event.currentTarget)
      }}
    >
      <Icon name={step} size={size} />
    </button>
  )
}

export function NavButtons({ state, ref }: { state: AppState; ref?: Ref<HTMLSpanElement> }) {
  const { space, live } = currentPage(state)
  return (
    <span className="nav-buttons" ref={ref}>
      <StepButton step="back" live={live} title={withShortcut('Back', 'back')} />
      <StepButton step="forward" live={live} title={withShortcut('Forward', 'forward')} />
      <button
        className="icon-btn"
        disabled={!live}
        onClick={(event) => dispatch(live?.loading ? { type: 'stop' } : { type: 'reload', hard: event.shiftKey })}
        title={live?.loading ? withShortcut('Stop', 'stop') : withShortcut('Reload', 'reload')}
      >
        <Icon name={live?.loading ? 'x' : 'reload'} />
      </button>
      <button className="icon-btn" disabled={!space.activeItemId} onClick={() => dispatch({ type: 'showStart' })} title={withShortcut('Start Page', 'showStart')}>
        <Icon name="home" />
      </button>
    </span>
  )
}

export function AddressField({ state, style }: { state: AppState; style?: React.CSSProperties }) {
  const { space, live } = currentPage(state)
  const activeItem = space.activeItemId ? findTab(state, space, space.activeItemId) : undefined
  const url = live?.address ?? activeItem?.url ?? ''
  const host = live?.site ? live.site.before + live.site.owner : displayHost(url)
  return (
    <div className="urlbar" style={style} onClick={() => void arc.dispatch(state.peek ? { type: 'overlay', mode: { kind: 'command', target: 'tab', initial: url, editCurrent: true } } : { type: 'command', id: 'editUrl' })} title={live?.notSecure ? `Not secure: ${url}` : url}>
      {live?.notSecure ? <NotSecure /> : <Icon name={!url ? 'search' : live?.url.startsWith('https:') && !live.problem ? 'lock' : 'globe'} size={13} />}
      <button className="host" aria-label={url ? `Address: ${host}${live?.notSecure ? ', not secure' : ''}` : undefined}>
        {url ? <HostName url={url} site={live?.site} /> : 'Search or Enter URL…'}
      </button>
      {live && state.adblockOn && /^https?:/.test(live.url) ? (
        <button
          className={cx('icon-btn shield', !live.shielded && 'off')}
          title={live.shielded ? `${live.blocked} ads & trackers blocked` : 'Ads allowed on this site'}
          onClick={(event) => {
            event.stopPropagation()
            dispatch({ type: 'adblockPopover', anchor: event.currentTarget.getBoundingClientRect().toJSON() })
          }}
        >
          <Icon name="shield" size={14} />
          {live.shielded && live.blocked > 0 ? <span className="count">{live.blocked > 99 ? '99+' : live.blocked}</span> : null}
        </button>
      ) : null}
      {live && /^https?:/.test(live.url) ? (
        <button
          className={cx('icon-btn bend-button', live.bends > 0 && 'on')}
          title={live.bends ? `Bends on this site: ${live.bends} on${live.bendsAttention ? ', and one needs a look' : ''}` : 'Bend this site'}
          onClick={(event) => {
            event.stopPropagation()
            dispatch({ type: 'bend', op: 'popover', anchor: event.currentTarget.getBoundingClientRect().toJSON() })
          }}
        >
          <Icon name="bend" size={14} />
          {live.bendsAttention ? <span className="bend-dot" /> : null}
        </button>
      ) : null}
      <span className="extension-bar" onClick={(event) => event.stopPropagation()}>
        <ExtensionBar state={state} profileId={space.profileId} tab={live?.wcId} />
      </span>
    </div>
  )
}
