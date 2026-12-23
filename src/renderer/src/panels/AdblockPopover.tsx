import type { AppState, ID, Rect } from '../../../shared/types'
import { dispatch, displayHost } from '../api'
import { Icon } from '../icons'
import { Popover } from './Popover'

const WIDTH = 260
const SHOWN_HOSTS = 8

export function AdblockPopover({ state, itemId, anchor, close }: { state: AppState; itemId: ID; anchor: Rect; close: () => void }) {
  const live = state.live[itemId]
  if (!live) return null
  const site = displayHost(live.url)
  const hosts = state.blockedHosts
  const hidden = hosts.slice(SHOWN_HOSTS).reduce((sum, row) => sum + row.count, 0)
  const toggleSite = () => {
    close()
    dispatch({ type: 'adblockToggleSite', id: itemId })
  }

  return (
    <Popover label={`Ad blocking on ${site}`} anchor={anchor} width={WIDTH} sidebarRight={state.settings.sidebarRight} close={close}>
      <div className="popover-title">{live.shielded ? `${live.blocked} blocked on ${site}` : `Ads allowed on ${site}`}</div>
      {live.shielded && hosts.length === 0 ? <div className="adblock-empty">Nothing blocked on this page yet.</div> : null}
      {live.shielded
        ? hosts.slice(0, SHOWN_HOSTS).map((row) => (
            <div key={row.host} className="adblock-host">
              <span className="popover-label">{row.host}</span>
              <span className="adblock-count">{row.count}</span>
            </div>
          ))
        : null}
      {live.shielded && hidden > 0 ? (
        <div className="adblock-host">
          <span className="popover-label">{hosts.length - SHOWN_HOSTS} more sites</span>
          <span className="adblock-count">{hidden}</span>
        </div>
      ) : null}
      <div className="popover-line" />
      <button className="popover-row action" onClick={toggleSite}>
        <Icon name={live.shielded ? 'unlock' : 'shield'} size={14} />
        <span className="popover-label">{live.shielded ? `Allow Ads on ${site}` : `Block Ads on ${site}`}</span>
      </button>
      <button className="popover-row action" onClick={() => dispatch({ type: 'adblockOff' })}>
        <Icon name="x" size={14} />
        <span className="popover-label">Turn Off Everywhere</span>
      </button>
    </Popover>
  )
}
