import type { BendRow } from '../../../shared/bend-views'
import type { AppState, Rect } from '../../../shared/types'
import { dispatch } from '../api'
import { Icon, type IconName } from '../icons'
import { holdToSeeOriginal } from './bend-controls'
import { Dialog } from './Dialog'
import { needsAttention } from './LibraryBends'
import './bends.css'

const WIDTH = 340
const GAP = 6
const EDGE = 8

const rowIcon = (row: BendRow): IconName => (row.script !== 'none' ? 'code' : row.everySite ? 'text' : 'bend')

function rowNote(row: BendRow): string {
  if (row.script === 'off') return 'Its script is off on this computer'
  if (row.script === 'paused') return 'Its script paused itself'
  return row.everySite ? `Every site · ${row.parts}` : row.parts.charAt(0).toUpperCase() + row.parts.slice(1)
}

export function BendsPopover({ state, anchor, close }: { state: AppState; anchor: Rect; close: () => void }) {
  const page = state.bends?.page
  const rows = page?.rows ?? []
  const wanted = state.settings.sidebarRight ? anchor.x + anchor.width - WIDTH : anchor.x - WIDTH + anchor.width
  const left = Math.max(EDGE, Math.min(Math.max(wanted, anchor.x - 200), window.innerWidth - WIDTH - EDGE))
  const top = anchor.y + anchor.height + GAP
  return (
    <>
      <div className="scrim clear" onMouseDown={close} />
      <Dialog className="bends-popover" aria-label="Bends on this site" style={{ left, top, width: WIDTH, maxHeight: window.innerHeight - top - EDGE }}>
        <div className="bends-title">{rows.length ? `Bends on ${page?.site}` : `No Bends on ${page?.site || 'this page'} yet`}</div>
        {rows.map((row) => (
          <div key={row.id} className="bends-item" data-bend={row.id}>
            <div className="bends-row">
              <span className="bend-mark">
                <Icon name={rowIcon(row)} />
              </span>
              <button className="bends-name" disabled={state.incognito} onClick={() => dispatch({ type: 'bend', op: 'edit', id: row.id })}>
                <span>{row.name}</span>
                <span className="bend-sub">{rowNote(row)}</span>
              </button>
              <input type="checkbox" role="switch" className="bend-switch" aria-label={row.name} checked={row.on} disabled={state.incognito} onChange={(event) => dispatch({ type: 'bend', op: 'toggle', id: row.id, on: event.target.checked })} />
            </div>
            {row.on && needsAttention(row) && !state.incognito && (
              <div className="bends-attention">
                <span className="bend-warning" role="img" aria-label="Needs attention">
                  <Icon name="warning" size={14} />
                </span>
                <span>{row.lostZaps ? `${row.lostZaps === 1 ? '1 zap' : `${row.lostZaps} zaps`} didn’t find ${row.lostZaps === 1 ? 'its' : 'their'} target` : 'Its script failed three loads in a row'}</span>
                <button onClick={() => dispatch({ type: 'bend', op: 'edit', id: row.id, tab: row.lostZaps ? 'zap' : 'code' })}>Fix</button>
              </div>
            )}
          </div>
        ))}
        <div className="bends-line" />
        <button className="bends-action" disabled={!rows.some((row) => row.on)} {...holdToSeeOriginal()}>
          <Icon name="eye" />
          <span>Hold to See the Original</span>
        </button>
        <button className="bends-action" disabled={!rows.some((row) => row.on)} onClick={() => dispatch({ type: 'bend', op: 'reloadWithout' })}>
          <Icon name="reload" />
          <span>Reload Without Bends</span>
        </button>
        <div className="bends-line" />
        <button className="bends-action" disabled={state.incognito} onClick={() => dispatch({ type: 'bend', op: 'new' })}>
          <Icon name="plus" />
          <span>New Bend for This Site</span>
        </button>
        <button className="bends-action" onClick={() => dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'bends' } })}>
          <Icon name="archive" />
          <span>All Bends…</span>
        </button>
      </Dialog>
    </>
  )
}
