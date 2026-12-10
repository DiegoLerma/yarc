import type { AppState } from '../../shared/types'
import { activeSpace, cx, dispatch, withShortcut } from './api'
import { Icon } from './icons'

/** Windows, Linux with the address in the sidebar: drags the window and holds its buttons. Locked, it sits in the window above the page; unlocked, the overlay drops it down from the top edge. */
export function TitleBar({ state }: { state: AppState }) {
  const { maximized } = state
  const locked = state.settings.titleBarLocked
  const space = activeSpace(state)
  const page = state.peek ?? (space.activeItemId ? state.live[space.activeItemId] : undefined)
  return (
    <div className={cx('title-bar', locked && 'locked')}>
      <span className="title-bar-title">{page?.title || 'YARC'}</span>
      <button
        className={cx('lock', locked && 'on')}
        aria-pressed={locked}
        title={withShortcut(locked ? 'Hide the title bar until the pointer reaches the top' : 'Keep the title bar shown', 'lockTitleBar')}
        onClick={() => dispatch({ type: 'lockTitleBar' })}
      >
        <Icon name="pin" size={14} stroke={1.4} />
      </button>
      <button title="Minimize" onClick={() => dispatch({ type: 'windowButton', button: 'minimize' })}>
        <Icon name="minimize" size={14} stroke={1.4} />
      </button>
      <button title={maximized ? 'Restore' : 'Maximize'} onClick={() => dispatch({ type: 'windowButton', button: 'maximize' })}>
        <Icon name={maximized ? 'restore' : 'maximize'} size={14} stroke={1.4} />
      </button>
      <button className="close" title="Close" onClick={() => dispatch({ type: 'windowButton', button: 'close' })}>
        <Icon name="x" size={14} stroke={1.4} />
      </button>
    </div>
  )
}
