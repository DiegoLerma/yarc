import { commandBarPlace } from '../../shared/command-bar-place'
import { hasLandscape } from '../../shared/sea'
import type { AppState, Rect } from '../../shared/types'
import { activeSpace, cx, dispatch, shortcutLabel } from './api'
import { Icon } from './icons'
import { lazyPanel } from './lazy-panel'
import { SceneFade, Sea, SpaceLandscape } from './sea/Sea'
import { useSeaNow } from './sea/useSeaNow'
import { useWindowSize } from './window-size'
import './start-surface.css'

const IncognitoNote = lazyPanel(() => import('./IncognitoNote'), (note) => note.IncognitoNote)
const StartGuide = lazyPanel(() => import('./StartGuide'), (guide) => guide.StartGuide)

export function StartSurface({ state, rect }: { state: AppState; rect: Rect }) {
  const space = activeSpace(state)
  const sea = useSeaNow(state.settings.seaFollowsSun, state.seaHour)
  const bar = commandBarPlace({ size: useWindowSize(), content: rect })
  const place = { top: bar.y, left: bar.x, width: bar.width }
  return (
    <div className="start-surface" style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>
      <SceneFade id={hasLandscape(space.background) ? undefined : 'sea'}>
        {state.incognito ? (
          <SpaceLandscape space={{ ...space, background: 'harbour' }} sea={sea} moving={false} home={rect} sidebar={0} />
        ) : (
          <Sea view={sea.view} fireworks={sea.fireworks} moving={state.seaMoving} />
        )}
      </SceneFade>
      <button
        type="button"
        aria-label="Search or Enter URL…"
        className={cx('start-search', state.newTabOpen && 'under-command-bar')}
        style={place}
        onClick={() => dispatch({ type: 'command', id: 'newTab' })}
      >
        <Icon name="search" size={20} />
        <span>Search or Enter URL…</span>
        <kbd className="kbd">{shortcutLabel('newTab')}</kbd>
      </button>
      {state.incognito && <IncognitoNote place={place} />}
      {state.incognito || state.settings.startSurfaceHidden || state.newTabOpen ? null : <StartGuide />}
    </div>
  )
}
