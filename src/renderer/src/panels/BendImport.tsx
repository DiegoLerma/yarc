import { useState, type ReactNode } from 'react'
import type { SpaceChoice } from '../../../shared/bend-views'
import type { AppState } from '../../../shared/types'
import { activeSpace, cx, dispatch } from '../api'
import { Icon } from '../icons'
import { SpaceChoiceRow } from './bend-controls'
import { Dialog } from './Dialog'
import './panels.css'
import './bends.css'

function Note({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="bend-note">
      <Icon name="info" />
      <span>
        <b>{title}</b> {children}
      </span>
    </div>
  )
}

export function BendImport({ state, close }: { state: AppState; close: () => void }) {
  const boosts = state.bends?.boosts
  const found = boosts?.found ?? []
  const bringable = found.filter((boost) => !boost.empty)
  const [skipped, setSkipped] = useState<Set<string>>(new Set())
  const [spaces, setSpaces] = useState<SpaceChoice>('all')
  const [keepOnOff, setKeepOnOff] = useState(true)
  const chosen = bringable.filter((boost) => !skipped.has(boost.id))
  const toggle = (id: string) => setSkipped((before) => new Set(before.has(id) ? [...before].filter((other) => other !== id) : [...before, id]))
  const scan = () => dispatch({ type: 'bend', op: 'scanBoosts' })
  return (
    <Dialog className="panel sheet bend-sheet" aria-label="Bring Boosts from Arc">
      <header>
        <span className="bend-mark">
          <Icon name="bend" />
        </span>
        <span className="spacer">Bring Boosts from Arc</span>
        <button className="icon-btn" title="Cancel" onClick={close}>
          <Icon name="x" />
        </button>
      </header>
      <div className="body bend-sheet-body">
        {boosts?.scanning && !found.length ? (
          <p className="note">Looking through the copy Arc keeps on this Mac…</p>
        ) : found.length ? (
          <p className="note">
            YARC found <b>{found.length === 1 ? '1 Boost' : `${found.length} Boosts`}</b> in the copy Arc keeps on this Mac. Each becomes a Bend. Nothing is sent anywhere, and Arc’s own data
            isn’t changed.
          </p>
        ) : (
          <p className="note">
            YARC found <b>no Boosts</b> in the copy Arc keeps on this computer. Arc only keeps that copy on a Mac it was signed in on.
          </p>
        )}
        {found.length > 0 && (
          <div className="bend-list">
            {found.map((boost) => (
              <label key={boost.id} className={cx('bend-pick', boost.empty && 'empty')}>
                <input type="checkbox" disabled={boost.empty} checked={!boost.empty && !skipped.has(boost.id)} onChange={() => toggle(boost.id)} />
                <span className="bend-letter">{(boost.site.replace(/^[^a-z0-9]+/i, '')[0] ?? '•').toUpperCase()}</span>
                <span className="bend-pick-text">
                  <span>
                    {boost.name}
                    {boost.name !== boost.site && <small> · {boost.site}</small>}
                    {boost.by && <small> · by {boost.by}</small>}
                  </span>
                  <small>{boost.empty ? 'Empty: nothing to bring' : boost.parts}</small>
                </span>
                {boost.hasScript && <span className="bend-chip">Script arrives off</span>}
                {!boost.empty && <span className="bend-chip">{boost.onInArc ? 'On in Arc' : 'Off in Arc'}</span>}
              </label>
            ))}
          </div>
        )}
        <div className="bend-notes">
          <Note title="Colors come close, not identical.">Arc recolored pages inside its own engine. Open a Bend afterwards to compare and adjust.</Note>
          <Note title="Fonts are your Mac’s.">On Windows and Linux each one falls back to the nearest font there.</Note>
          <Note title="Missing a Boost?">Arc keeps only a copy on this Mac. Open Arc, visit that site once, then scan again.</Note>
        </div>
        {bringable.length > 0 && <SpaceChoiceRow label="Use them in" spaceName={state.blankWindow?.activeSpaceName ?? activeSpace(state).name} first="all" choice={spaces} onChange={setSpaces} />}
        <div className="actions bend-actions">
          {bringable.length > 0 && (
            <label className="spacer bend-keep">
              <input type="checkbox" checked={keepOnOff} onChange={(event) => setKeepOnOff(event.target.checked)} />
              Keep each one on or off as it was in Arc
            </label>
          )}
          {bringable.length === 0 && <span className="spacer" />}
          <button className="btn" onClick={scan} disabled={boosts?.scanning}>
            Scan Again
          </button>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={!chosen.length}
            onClick={() => dispatch({ type: 'bend', op: 'importBoosts', ids: chosen.map((boost) => boost.id), spaces, keepOnOff })}
          >
            {chosen.length ? `Bring ${chosen.length} Over` : 'Bring Over'}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
