import type { MouseEvent, ReactNode } from 'react'
import { hiddenPinsFirst } from '../../../shared/extension-pins'
import type { AppState, ExtensionInfo, ID, Rect } from '../../../shared/types'
import { activeSpace, cx, dispatch } from '../api'
import { actionAlignment, browserAction, ExtensionButton, partitionOf, useBrowserActions } from '../ExtensionBar'
import { Icon } from '../icons'
import { useUpdateReview } from './extension-update'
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
        installed.map((extension) => (
          <ExtensionRow key={extension.id} profileId={profileId} extension={extension} pinned={pins.includes(extension.id)} open={open}>
            {ready.has(extension.id) ? <ExtensionButton id={extension.id} profileId={profileId} tab={tab} alignment={alignment} /> : <span className="extension-action" />}
          </ExtensionRow>
        ))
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

interface ExtensionRowProps {
  profileId: ID
  extension: ExtensionInfo
  pinned: boolean
  open: (event: MouseEvent, extensionId: string) => void
  children: ReactNode
}

function ExtensionRow({ profileId, extension, pinned, open, children }: ExtensionRowProps) {
  const { row, note, review, wishes } = useUpdateReview(profileId, extension)
  return (
    <>
      <div ref={row} className="popover-row" data-id={extension.id} tabIndex={-1} onClickCapture={(event) => !(event.target as Element).closest('.pin, .btn') && open(event, extension.id)}>
        {children}
        <span className="popover-label" title={extension.name}>
          <bdi>{extension.name}</bdi>
          {note}
        </span>
        {review}
        <button
          className={cx('icon-btn pin', pinned && 'on')}
          title={pinned ? 'Unpin' : 'Pin'}
          onClick={() => dispatch({ type: 'extensionPin', profileId, extensionId: extension.id, pinned: !pinned })}
        >
          <Icon name="pin" size={14} />
        </button>
      </div>
      {wishes}
    </>
  )
}
