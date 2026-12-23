import type { MouseEvent } from 'react'
import { hiddenPinsFirst } from '../../../shared/extension-pins'
import type { AppState, ID, Rect } from '../../../shared/types'
import { activeSpace, cx, dispatch } from '../api'
import { actionAlignment, browserAction, ExtensionButton, partitionOf, useBrowserActions } from '../ExtensionBar'
import { Icon } from '../icons'
import { Popover } from './Popover'

const WIDTH = 260

export function ExtensionsPopover({ state, profileId, hiddenPins, anchor, close }: { state: AppState; profileId: ID; hiddenPins: string[]; anchor: Rect; close: () => void }) {
  const installed = hiddenPinsFirst(state.extensions[profileId] ?? [], hiddenPins)
  const ready = useBrowserActions(partitionOf(profileId), installed.length > 0)
  const pins = state.profiles.find((profile) => profile.id === profileId)?.pinnedExtensions ?? []
  const space = activeSpace(state)
  const tab = space?.activeItemId ? state.live[space.activeItemId]?.wcId : undefined
  const alignment = actionAlignment(state)

  const open = (event: MouseEvent, extensionId: string) => {
    event.stopPropagation()
    event.preventDefault()
    close()
    void browserAction().activate(partitionOf(profileId), { eventType: 'click', extensionId, tabId: tab ?? -1, alignment, anchorRect: anchor })
  }

  return (
    <Popover label="Extensions" anchor={anchor} width={WIDTH} sidebarRight={state.settings.sidebarRight} close={close}>
      <div className="popover-title">Extensions</div>
      {installed.length ? (
        installed.map((extension) => {
          const pinned = pins.includes(extension.id)
          return (
            <div key={extension.id} className="popover-row" data-id={extension.id} onClickCapture={(event) => !(event.target as Element).closest('.pin') && open(event, extension.id)}>
              {ready.has(extension.id) ? <ExtensionButton id={extension.id} profileId={profileId} tab={tab} alignment={alignment} /> : <span className="extension-action" />}
              <span className="popover-label">{extension.name}</span>
              <button
                className={cx('icon-btn pin', pinned && 'on')}
                title={pinned ? 'Unpin' : 'Pin'}
                onClick={() => dispatch({ type: 'extensionPin', profileId, extensionId: extension.id, pinned: !pinned })}
              >
                <Icon name="pin" size={14} />
              </button>
            </div>
          )
        })
      ) : (
        <button className="popover-row action" onClick={() => dispatch({ type: 'extensionsStore' })}>
          <Icon name="plus" size={14} />
          <span className="popover-label">Get Extensions</span>
        </button>
      )}
      <div className="popover-line" />
      <button className="popover-row action" onClick={() => dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'extensions' } })}>
        <Icon name="settings" size={14} />
        <span className="popover-label">Manage Extensions</span>
      </button>
    </Popover>
  )
}
