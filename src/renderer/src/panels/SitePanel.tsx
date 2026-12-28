import { useEffect, useState, type ReactNode } from 'react'
import { permissionLabel, permissionOrigin, promptText, type SitePermissionRow } from '../../../shared/permissions'
import type { AppState, LiveInfo, OverlayMode } from '../../../shared/types'
import { activeSpace, dispatch, withShortcut } from '../api'
import { HostName } from '../HostName'
import { Icon, type IconName } from '../icons'
import { BlockedHosts } from './BlockedHosts'
import { Popover } from './Popover'
import { Select } from './settings-controls'
import './bends.css'
import './site-panel.css'

const WIDTH = 330

type SiteMode = Extract<OverlayMode, { kind: 'site' }>

function connection({ url, notSecure, problem }: LiveInfo): string {
  if (notSecure && url.startsWith('https:')) return 'Not secure: this site’s certificate isn’t right'
  if (notSecure) return 'Not secure: others on the network can read and change what you see and type'
  if (problem) return 'This page didn’t open'
  if (!url) return 'This page isn’t here yet'
  return url.startsWith('https:') ? 'The connection is private' : 'On this computer or your own network'
}

const names = ([first, ...others]: string[]) => (others.length ? `${first}, ${others.length} more` : (first ?? 'None on this site'))

/** Hung from the lock, or without one (its keys, the command bar) at the top of the page. */
function place(state: AppState, { anchor, itemId }: SiteMode) {
  if (anchor) return anchor
  const page = state.layout.views.find((view) => view.id === itemId)?.rect ?? state.layout.content
  return { x: page.x + (page.width - WIDTH) / 2, y: page.y, width: WIDTH, height: 0 }
}

function SiteRow({ icon, title, note, children }: { icon?: IconName; title: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="site-row">
      {icon && <Icon name={icon} />}
      <div className="site-row-text">
        {title}
        {note && <div className="site-note">{note}</div>}
      </div>
      {children}
    </div>
  )
}

function PermissionRow({ mode, permission, row }: { mode: SiteMode; permission: string; row?: SitePermissionRow }) {
  const label = permissionLabel(permission)
  const quiet = row?.setting === 'quiet' && row.until ? `Not asking until ${new Date(row.until).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : undefined
  const setting = row?.setting === 'allow' || row?.setting === 'block' ? row.setting : 'reset'
  return (
    <SiteRow icon={promptText(permission).icon} title={label} note={quiet}>
      <Select label={`${label} on this site`} value={setting} onChange={(chosen) => dispatch({ type: 'sitePermission', profileId: mode.profileId, origin: mode.origin, key: permission, setting: chosen as 'allow' | 'block' | 'reset' })}>
        <option value="reset">Ask</option>
        <option value="allow">Allow</option>
        <option value="block">Block</option>
      </Select>
    </SiteRow>
  )
}

export function SitePanel({ state, mode, close }: { state: AppState; mode: SiteMode; close: () => void }) {
  const live = state.live[mode.itemId]
  const stillThere = !!live && activeSpace(state).activeItemId === mode.itemId && permissionOrigin(live.address) === mode.origin
  useEffect(() => {
    if (!stillThere) close()
  }, [stillThere])
  const answers = state.sitePermissions[mode.profileId] ?? []
  const [permissions] = useState(() => answers.map((row) => row.key))
  const [showsHosts, setShowsHosts] = useState(false)
  if (!stillThere) return null
  const { site } = live
  const bends = (state.bends?.page?.rows ?? []).filter((row) => row.on).map((row) => row.name)
  const anchor = place(state, mode)
  const blocked = state.blockedHosts.length ? (
    <button className="site-blocked" aria-expanded={showsHosts} onClick={() => setShowsHosts(!showsHosts)}>
      {live.blocked} blocked on this page
      <Icon name="chevron" size={11} stroke={2.2} />
    </button>
  ) : (
    'Nothing blocked on this page yet'
  )

  return (
    <Popover label={site ? `About ${site.before}${site.owner}` : 'About this site'} anchor={anchor} width={WIDTH} sidebarRight={false} close={close}>
      <div className="site-who">
        <HostName url={live.address} site={site} />
        <div className="site-note">{connection(live)}</div>
      </div>
      <div className="popover-line" />
      {state.adblockOn && (
        <SiteRow icon="shield" title="Ads and trackers" note={live.shielded ? blocked : 'Allowed on this site'}>
          <input type="checkbox" role="switch" className="bend-switch" aria-label="Block ads and trackers on this site" checked={live.shielded} onChange={() => dispatch({ type: 'adblockToggleSite', id: mode.itemId })} />
        </SiteRow>
      )}
      {showsHosts && live.shielded && (
        <div className="site-hosts">
          <BlockedHosts hosts={state.blockedHosts} />
        </div>
      )}
      <button className="site-open" onClick={() => dispatch({ type: 'overlay', mode: { kind: 'bends', anchor } })}>
        <SiteRow icon="bend" title="Bends" note={names(bends)}>
          <Icon name="chevron" />
        </SiteRow>
      </button>
      {permissions.map((permission) => (
        <PermissionRow key={permission} mode={mode} permission={permission} row={answers.find((row) => row.key === permission)} />
      ))}
      <SiteRow icon="archive" title="Cookies and sign-in" note={state.incognito ? 'Forgotten when you close the window' : mode.cookies ? `${mode.cookies} ${mode.cookies === 1 ? 'cookie' : 'cookies'}` : 'No cookies'}>
        <button className="btn" onClick={() => dispatch({ type: 'forgetSite', profileId: mode.profileId, origin: mode.origin })}>
          Forget…
        </button>
      </SiteRow>
      <div className="popover-line" />
      <SiteRow title="Zoom">
        <button className="icon-btn" title={withShortcut('Zoom Out', 'zoomOut')} onClick={() => dispatch({ type: 'zoom', delta: -1 })}>
          <Icon name="minus" />
        </button>
        <button className="site-zoom" title={withShortcut('Actual Size', 'zoomReset')} onClick={() => dispatch({ type: 'zoom', delta: 0 })}>
          {mode.pdf ? 'Reset' : `${Math.round(1.2 ** live.zoom * 100)}%`}
        </button>
        <button className="icon-btn" title={withShortcut('Zoom In', 'zoomIn')} onClick={() => dispatch({ type: 'zoom', delta: 1 })}>
          <Icon name="plus" />
        </button>
      </SiteRow>
      <div className="popover-line" />
      <button className="site-open" onClick={() => dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'sites' } })}>
        <SiteRow title="All Site Permissions">
          <Icon name="chevron" />
        </SiteRow>
      </button>
    </Popover>
  )
}
