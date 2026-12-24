import type { Action } from '../../shared/actions'
import { commandBarPlace } from '../../shared/command-bar-place'
import { hasLandscape } from '../../shared/sea'
import type { AppState, Rect } from '../../shared/types'
import { activeSpace, cx, dispatch, shortcutLabel } from './api'
import { Icon, type IconName } from './icons'
import { SceneFade, Sea } from './sea/Sea'
import { useSeaNow } from './sea/useSeaNow'
import { useWindowSize } from './window-size'
import './start-surface.css'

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

export function StartSurface({ state, rect }: { state: AppState; rect: Rect }) {
  const spaceDrawsLandscape = hasLandscape(activeSpace(state).background)
  const sea = useSeaNow(state.settings.seaFollowsSun, state.seaHour)
  const bar = commandBarPlace({ size: useWindowSize(), content: rect })
  return (
    <div className="start-surface" style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>
      <SceneFade id={spaceDrawsLandscape ? undefined : 'sea'}>
        <Sea view={sea.view} moving={state.seaMoving} />
      </SceneFade>
      <button
        type="button"
        aria-label="Search or Enter URL…"
        className={cx('start-search', state.newTabOpen && 'under-command-bar')}
        style={{ top: bar.y, left: bar.x, width: bar.width }}
        onClick={() => dispatch({ type: 'command', id: 'newTab' })}
      >
        <Icon name="search" size={20} />
        <span>Search or Enter URL…</span>
        <kbd className="kbd">{shortcutLabel('newTab')}</kbd>
      </button>
      {state.settings.startSurfaceHidden || state.newTabOpen ? null : <StartGuide />}
    </div>
  )
}

function StartGuide() {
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
