import { useEffect, useState } from 'react'
import { CLEAR_RANGES, counted, type Clearable, type ClearKind, type ClearRange } from '../../../shared/clear-data'
import type { AppState } from '../../../shared/types'
import { activeSpace, arc } from '../api'
import { Icon } from '../icons'
import { Choice } from './Choice'
import { Dialog } from './Dialog'
import { formatBytes } from './util'
import './panels.css'
import './clear-data.css'

const RANGES = CLEAR_RANGES.map(({ id, name }) => ({ value: id, label: name }))

export function ClearData({ state, close }: { state: AppState; close: () => void }) {
  const [range, setRange] = useState<ClearRange>('hour')
  const [chosen, setChosen] = useState<ClearKind[]>(['history'])
  const [found, setFound] = useState<Clearable>()
  const { profileId } = activeSpace(state)
  const profile = state.profiles.find((candidate) => candidate.id === profileId)
  const severalProfiles = state.profiles.length > 1

  useEffect(() => {
    let latest = true
    void arc.clearable(range).then((answer) => latest && setFound(answer))
    return () => void (latest = false)
  }, [range, profileId])

  const synced = state.historySync.state === 'on' && profile?.syncHistory !== false
  const kinds: { id: ClearKind; name: string; hint?: string; amount?: string }[] = [
    { id: 'history', name: 'History', hint: synced ? 'Also on the computers you sync with' : undefined, amount: found && counted(found.pages, 'page') },
    { id: 'archive', name: 'Archived tabs', hint: `Tabs you closed, from every space${severalProfiles ? ' of this profile' : ''}`, amount: found && counted(found.archivedTabs, 'tab') },
    { id: 'cookies', name: 'Cookies and site data', hint: 'Signs you out of most sites', amount: 'all time' },
    { id: 'cache', name: 'Cached files', hint: 'Sites load slower the first time', amount: found && formatBytes(found.cacheBytes) }
  ]
  const toggle = (kind: ClearKind) => setChosen((before) => (before.includes(kind) ? before.filter((other) => other !== kind) : [...before, kind]))
  const goesCompletely = range !== 'all' && (chosen.includes('cookies') || chosen.includes('cache'))
  const clear = () => {
    void arc.clearData(range, chosen)
    close()
  }

  return (
    <Dialog className="panel sheet clear-data" aria-label="Clear Browsing Data">
      <header>
        <span className="spacer">Clear Browsing Data</span>
        <button className="icon-btn" title="Close" onClick={close}>
          <Icon name="x" />
        </button>
      </header>
      <div className="body">
        {severalProfiles && <p className="note">From the profile “{profile?.name}”. Your other profiles keep theirs.</p>}
        <Choice className="clear-ranges" label="How far back" value={range} options={RANGES} onChange={setRange} autoFocus />
        <div className="clear-kinds">
          {kinds.map(({ id, name, hint, amount }) => (
            <label key={id}>
              <input type="checkbox" aria-label={name} checked={chosen.includes(id)} onChange={() => toggle(id)} />
              <span>
                {name}
                {hint && <small>{hint}</small>}
              </span>
              <small>{amount}</small>
            </label>
          ))}
        </div>
        <p className="note clear-note">
          Pinned tabs, favorites and your extensions’ logins stay.
          {chosen.includes('history') && ' Back and Forward start over in your tabs. Downloads leave their list (the files stay), and AI chats active in that range are removed.'}
          {goesCompletely && ' Sites don’t say when they stored something, so cookies and cached files go completely.'}
        </p>
        <div className="actions">
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn clear-now" disabled={!chosen.length} onClick={clear}>
            Clear Data
          </button>
        </div>
      </div>
    </Dialog>
  )
}
