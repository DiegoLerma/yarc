import { useState, type ReactNode } from 'react'
import type { AppState, ExtensionInfo, ID } from '../../../shared/types'
import { activeSpace, dispatch } from '../api'
import { partitionOf } from '../ExtensionBar'
import { Icon } from '../icons'
import { useUpdateReview } from './extension-update'
import { Group, Row, rowText } from './settings-controls'

export function ExtensionSettings({ state }: { state: AppState }) {
  const space = activeSpace(state)
  const profile = state.profiles.find((profile) => profile.id === space.profileId)
  const list = state.extensions[space.profileId] ?? []
  return (
    <>
      <Group title="Add extensions">
        <Row {...rowText('webStore')}>
          <button className="btn primary" onClick={() => dispatch({ type: 'extensionsStore' })}>
            Get Extensions
          </button>
        </Row>
        <Row {...rowText('unpackedExtension')}>
          <button className="btn" onClick={() => dispatch({ type: 'loadUnpackedExtension', profileId: space.profileId })}>
            Load Unpacked…
          </button>
        </Row>
      </Group>
      <p className="set-note">
        Extensions are installed per profile, so they only show up in spaces that use the same profile. Showing{' '}
        <strong>{profile?.name ?? 'this profile'}</strong> (used by {space.emoji ? `${space.emoji} ` : ''}
        {space.name}).
      </p>
      <Group title="Installed">
        {list.length === 0 && <div className="set-empty">No extensions installed in this profile yet.</div>}
        {list.map((extension) => (
          <InstalledExtension key={extension.id} profileId={space.profileId} extension={extension} />
        ))}
      </Group>
    </>
  )
}

function InstalledExtension({ profileId, extension }: { profileId: ID; extension: ExtensionInfo }) {
  const { row, note, review, wishes } = useUpdateReview(profileId, extension)
  const nameAndId = `${extension.name}\n${extension.id}`
  return (
    <div ref={row} className="set-row set-ext" tabIndex={-1}>
      <ExtensionIcon profileId={profileId} extensionId={extension.id}>
        {extension.unpacked && (
          <button className="set-ext-reload" aria-label="Reload" title="Reload" onClick={() => dispatch({ type: 'reloadExtension', profileId, id: extension.id })}>
            <Icon name="reload" size={12} stroke={2.2} />
          </button>
        )}
      </ExtensionIcon>
      <div className="set-row-text">
        <span className="set-ext-name">
          <span className="set-row-title" title={nameAndId}>
            <bdi>{extension.name}</bdi>
          </span>
          {extension.unpacked && <span className="set-tag">Unpacked</span>}
        </span>
        {note}
        <span className="set-ext-id" title={nameAndId}>
          {extension.id}
        </span>
      </div>
      {review}
      {extension.optionsUrl && (
        <button className="btn" onClick={() => dispatch({ type: 'extensionOptions', profileId, id: extension.id })}>
          Options
        </button>
      )}
      <button className="btn" onClick={() => dispatch({ type: 'removeExtension', profileId, id: extension.id, ask: true })}>
        Remove
      </button>
      {wishes}
    </div>
  )
}

/** electron-chrome-extensions serves only the icon of an extension with a toolbar button; the others keep the puzzle. */
function ExtensionIcon({ profileId, extensionId, children }: { profileId: ID; extensionId: string; children: ReactNode }) {
  const [missing, setMissing] = useState(false)
  const src = `crx://extension-icon/${extensionId}/32/2?partition=${encodeURIComponent(partitionOf(profileId))}`
  return (
    <span className="set-ext-icon">
      {missing ? <Icon name="puzzle" /> : <img src={src} alt="" onError={() => setMissing(true)} />}
      {children}
    </span>
  )
}
