import type { Action } from '../../shared/actions'
import { dispatch } from './api'
import { Icon, type IconName } from './icons'

const GUIDE: { name: string; hint: string; icon: IconName; action: Action }[] = [
  {
    name: 'Set Up Sync',
    hint: 'Choose where to sync your tabs.',
    icon: 'lock',
    action: { type: 'overlay', mode: { kind: 'settings', section: 'sync' } }
  },
  {
    name: 'Try Split View',
    hint: 'Practice placing tabs side by side.',
    icon: 'split',
    action: { type: 'startTour', step: 'split' }
  },
  {
    name: 'Create a Canvas',
    hint: 'Clip parts of a page to a board.',
    icon: 'canvas',
    action: { type: 'command', id: 'newCanvas' }
  }
]

export function StartGuide() {
  return (
    <div className="start-guide">
      <button type="button" className="start-explore" aria-label="Explore YARC" title="Explore YARC" popoverTarget="start-tips">
        <Icon name="compass" />
        <span>
          Explore<span> YARC</span>
        </span>
      </button>
      <button
        type="button"
        className="start-dismiss"
        aria-label="Hide Explore YARC for good"
        title="Hide Explore YARC for good"
        onClick={() => dispatch({ type: 'settings', patch: { startSurfaceHidden: true } })}
      >
        <Icon name="x" />
      </button>
      <nav id="start-tips" className="start-tips" popover="auto" aria-label="Explore YARC">
        {GUIDE.map(({ name, hint, icon, action }) => (
          <button key={name} type="button" popoverTarget="start-tips" popoverTargetAction="hide" onClick={() => dispatch(action)}>
            <Icon name={icon} />
            <span>
              {name}
              <small>{hint}</small>
            </span>
          </button>
        ))}
        <div className="start-links">
          <button type="button" popoverTarget="start-tips" popoverTargetAction="hide" onClick={() => dispatch({ type: 'command', id: 'tour' })}>
            Take the Tour
          </button>
          <button type="button" popoverTarget="start-tips" popoverTargetAction="hide" onClick={() => dispatch({ type: 'command', id: 'whatsNew' })}>
            What's New
          </button>
        </div>
      </nav>
    </div>
  )
}
