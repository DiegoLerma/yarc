import { useState } from 'react'
import type { LinkableSpace, SpaceLinking } from '../../../shared/sync'
import { dispatch } from '../api'
import { Icon } from '../icons'
import { patch, Select } from './settings-controls'
import { Card } from './sync-controls'

/** The first time spaces sync and both sides have spaces: the user says which ones are the same. */
export function SpaceLinkingScreen({ linking, error }: { linking: SpaceLinking; error?: string }) {
  const [chosen, setLinks] = useState<Record<string, string>>(linking.suggested)
  const hereIds = new Set(linking.here.map((space) => space.id))
  const syncedIds = new Set(linking.synced.map((space) => space.id))
  const links = Object.fromEntries(Object.entries(chosen).filter(([hereId, syncedId]) => hereIds.has(hereId) && syncedIds.has(syncedId)))
  const linkedIds = new Set(Object.values(links))
  const sharedNames = new Set(linking.synced.map((space) => space.name).filter((name, index, names) => names.indexOf(name) !== index))
  const arriving = linking.synced.filter((space) => !linkedIds.has(space.id))
  return (
    <>
      <Card kind="set-status linking">
        <div className="set-row">
          <span className="set-status-icon">
            <Icon name="link" size={19} stroke={2.1} />
          </span>
          <div className="set-row-text">
            <span className="set-status-title">Link your spaces</span>
            <small>
              This computer and your other computers both have spaces. Link the ones that are the same: they become one space with the pinned tabs of
              both. Spaces you don’t link are kept as they are.
            </small>
          </div>
        </div>
      </Card>
      {error && <p className="set-note warn">{error}</p>}
      <div className="set-group">
        <div className="set-link-head">
          <span>On this computer</span>
          <span>Synced space</span>
        </div>
        <div className="set-card">
          {linking.here.map((space) => {
            const linked = links[space.id] ?? ''
            return (
              <div key={space.id} className={`set-row set-link-row${linked ? ' linked' : ''}`}>
                <SpaceChip space={space} />
                <Icon name={linked ? 'link' : 'forward'} size={15} stroke={2.2} />
                <Select
                  label={`Synced space for ${space.name}`}
                  value={linked}
                  onChange={(id) => setLinks(({ [space.id]: _old, ...rest }) => (id ? { ...rest, [space.id]: id } : rest))}
                >
                  <option value="">Keep separate</option>
                  {linking.synced.map((synced) => (
                    <option key={synced.id} value={synced.id} disabled={linkedIds.has(synced.id) && linked !== synced.id}>
                      {[synced.emoji, synced.name, sharedNames.has(synced.name) && synced.profile && `(${synced.profile})`].filter(Boolean).join(' ')}
                    </option>
                  ))}
                </Select>
              </div>
            )
          })}
        </div>
      </div>
      {arriving.length > 0 && (
        <div className="set-group">
          <h3>Added from your other computers</h3>
          <div className="set-link-chips">
            {arriving.map((space) => (
              <SpaceChip key={space.id} space={space} />
            ))}
          </div>
        </div>
      )}
      <p className="set-note">Settings like the search engine and Traffic Control come from your other computers. Today tabs stay on each computer.</p>
      <div className="set-buttons">
        <button className="btn" onClick={() => patch({ syncSpaces: false })}>
          Don’t Sync Spaces
        </button>
        <button className="btn primary" onClick={() => dispatch({ type: 'syncLinkSpaces', links })}>
          Sync Spaces
        </button>
      </div>
    </>
  )
}

function SpaceChip({ space }: { space: LinkableSpace }) {
  const gradient = space.color2 ? `linear-gradient(135deg, ${space.color}, ${space.color2})` : space.color
  return (
    <span className="set-link-space">
      <span className="set-space-badge" style={{ background: gradient }}>
        {space.emoji}
      </span>
      <span className="set-row-text">
        <span className="set-row-title">{space.name}</span>
        <small>
          {space.pinned === 1 ? '1 pinned tab' : `${space.pinned} pinned tabs`}
          {space.profile && ` · ${space.profile}`}
        </small>
      </span>
    </span>
  )
}
