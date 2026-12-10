import { useState, type ReactNode } from 'react'
import type { AppState, ExtensionInfo, ID } from '../../../shared/types'
import { activeSpace, dispatch } from '../api'
import { partitionOf } from '../ExtensionBar'
import { Icon } from '../icons'
import { Group, Row } from './settings-controls'

export function ExtensionSettings({ state }: { state: AppState }) {
  const space = activeSpace(state)
  const profile = state.profiles.find((profile) => profile.id === space.profileId)
  const list = state.extensions[space.profileId] ?? []
  return (
    <>
      <Group title="Add extensions">
        <Row title="Chrome Web Store" hint="Install Chrome extensions into this profile.">
          <button className="btn primary" onClick={() => dispatch({ type: 'extensionsStore' })}>
            Get extensions
          </button>
        </Row>
        <Row title="From a folder" hint="An unpacked extension, such as one you’re making. YARC loads it from that folder.">
          <button className="btn" onClick={() => dispatch({ type: 'loadUnpackedExtension', profileId: space.profileId })}>
            Load unpacked…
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
  const nameAndId = `${extension.name}\n${extension.id}`
  return (
    <div className="set-row set-ext">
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
            {extension.name}
          </span>
          {extension.unpacked && <span className="set-tag">Unpacked</span>}
        </span>
        <span className="set-ext-id" title={nameAndId}>
          {extension.id}
        </span>
      </div>
      {extension.optionsUrl && (
        <button className="btn" onClick={() => dispatch({ type: 'extensionOptions', profileId, id: extension.id })}>
          Options
        </button>
      )}
      <button className="btn" onClick={() => dispatch({ type: 'removeExtension', profileId, id: extension.id, ask: true })}>
        Remove
      </button>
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
