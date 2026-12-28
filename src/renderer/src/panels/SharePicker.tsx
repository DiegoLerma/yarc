// Picking is the consent: nothing is shared until Share, and closing the panel any way is Cancel.
import { useEffect, useState, type KeyboardEvent, type MouseEvent } from 'react'
import type { OverlayMode, ShareSource, SystemSources } from '../../../shared/types'
import { arc, dispatch, displayHost, isMac } from '../api'
import { Favicon } from '../icons'
import { Choice } from './Choice'
import { Dialog } from './Dialog'
import './share.css'

type Mode = Extract<OverlayMode, { kind: 'share-picker' }>
type Kind = ShareSource['kind']

const KINDS: Kind[] = ['tab', 'window', 'screen']
const KIND_NAMES: Record<Kind, string> = { tab: 'Tab', window: 'Window', screen: 'Entire Screen' }
const NOTHING_TO_SHARE: Record<Kind, string> = { tab: 'No other tabs to share.', window: 'No windows to share.', screen: 'No screens to share.' }

function sourceLabel(source: ShareSource, isOnlyScreen: boolean) {
  if (source.kind === 'tab')
    return (
      <>
        <Favicon url={source.url} favicon={source.favicon} />
        <span className="share-name">{source.name}</span>
        <span className="share-site">{displayHost(source.url)}</span>
      </>
    )
  return (
    <>
      {source.thumbnail ? <img src={source.thumbnail} alt="" /> : <span className="share-blank" />}
      <span className="share-name">{isOnlyScreen ? 'Entire screen' : source.name}</span>
    </>
  )
}

export function SharePicker({ mode }: { mode: Mode }) {
  const [kind, setKind] = useState<Kind>(isMac || mode.tabs.length ? 'tab' : 'screen')
  const [found, setFound] = useState<Partial<Record<Kind, SystemSources>>>({ tab: mode.tabs })
  const [picked, setPicked] = useState<string>()
  const [withSound, setWithSound] = useState(true)
  const isAllowed = found[kind] !== 'not-allowed'
  const shown = Array.isArray(found[kind]) ? found[kind] : []
  const onlyScreen = kind === 'screen' && shown.length === 1 ? shown[0].id : undefined
  const selected = picked ?? onlyScreen
  const canHaveSound = mode.withSound.includes(kind)

  useEffect(() => {
    if (kind !== 'tab' && !Array.isArray(found[kind])) void arc.shareSources(kind).then((sources) => setFound((before) => ({ ...before, [kind]: sources })))
  }, [kind])

  const answer = (sourceId?: string) => dispatch({ type: 'sharePick', id: mode.id, sourceId, withSound: canHaveSound && withSound })
  const showKind = (next: Kind) => {
    setKind(next)
    setPicked(undefined)
  }
  const shareIfSelected = (event: KeyboardEvent | MouseEvent) => {
    if ((event.target as Element).closest('.share-source')?.ariaChecked !== 'true') return
    event.preventDefault()
    answer(selected)
  }

  return (
    <Dialog className="panel share-picker" aria-label={`Choose what to share with ${mode.site}`} onMouseDown={(event) => event.stopPropagation()}>
      <header>
        <h2>Choose what to share with {mode.site}</h2>
        <Choice className="share-kinds" label="What to share" value={kind} options={KINDS.map((value) => ({ value, label: KIND_NAMES[value] }))} onChange={showKind} />
      </header>
      <div className="share-sources" onDoubleClick={shareIfSelected} onKeyDown={(event) => event.key === 'Enter' && shareIfSelected(event)}>
        {shown.length ? (
          <Choice
            key={kind}
            className={kind === 'tab' ? 'share-list' : 'share-grid'}
            label={KIND_NAMES[kind]}
            value={selected}
            options={shown.map((source) => ({ value: source.id, className: 'share-source', title: source.name, label: sourceLabel(source, source.id === onlyScreen) }))}
            onChange={setPicked}
          />
        ) : !found[kind] ? (
          <span className="spinner" role="progressbar" aria-label="Loading" />
        ) : isAllowed ? (
          <p className="muted">{NOTHING_TO_SHARE[kind]}</p>
        ) : (
          <>
            <p>macOS doesn’t let YARC show your windows and screens yet. Turn YARC on in System Settings, then open it again.</p>
            <button className="btn" onClick={() => dispatch({ type: 'openScreenRecordingSettings' })}>
              Open System Settings
            </button>
          </>
        )}
      </div>
      <footer className="share-footer">
        {canHaveSound ? (
          <label className="share-audio">
            <input type="checkbox" checked={withSound} onChange={(event) => setWithSound(event.target.checked)} /> {kind === 'tab' ? 'Also share the tab’s sound' : 'Also share system audio'}
          </label>
        ) : null}
        <span className="spacer" />
        <button className="btn" onClick={() => answer()}>
          Cancel
        </button>
        <button className="btn primary" disabled={!selected} onClick={() => answer(selected)}>
          Share
        </button>
      </footer>
    </Dialog>
  )
}
