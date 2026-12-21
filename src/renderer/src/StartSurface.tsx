import type { Action } from '../../shared/actions'
import type { CommandId } from '../../shared/keymap'
import { commandBarPlace } from '../../shared/command-bar-place'
import { hasLandscape } from '../../shared/sea'
import type { AppState, Rect } from '../../shared/types'
import { activeSpace, cx, dispatch, shortcutLabel } from './api'
import { Icon } from './icons'
import { Sea } from './sea/Sea'
import { useSeaNow } from './sea/useSeaNow'
import './start-surface.css'

const GOOD_PARTS: { name: string; line: string; shortcut: CommandId; seeIt: Action }[] = [
  {
    name: 'Your data, your terms',
    line: 'Sync spaces, pinned tabs and history end-to-end encrypted, through a place you pick.',
    shortcut: 'settings',
    seeIt: { type: 'overlay', mode: { kind: 'settings', section: 'sync' } }
  },
  { name: 'Split view', line: 'Drag a tab onto the page. Up to four tabs, side by side or stacked.', shortcut: 'splitAdd', seeIt: { type: 'startTour', step: 'split' } },
  { name: 'Canvases', line: 'Capture part of a page onto a board, and play it live.', shortcut: 'capture', seeIt: { type: 'command', id: 'newCanvas' } }
]

export function StartSurface({ state, rect }: { state: AppState; rect: Rect }) {
  const spaceDrawsLandscape = hasLandscape(activeSpace(state).background)
  const sea = useSeaNow(state.settings.seaFollowsSun, state.seaHour)
  const bar = commandBarPlace({ size: { width: window.innerWidth, height: window.innerHeight }, content: rect })
  return (
    <div className="start-surface" data-sea-dark={sea.dark || undefined} style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>
      {spaceDrawsLandscape ? null : <Sea view={sea.view} moving={state.seaMoving} />}
      <div className="start-column" style={{ paddingTop: bar.y, paddingLeft: bar.x, paddingRight: rect.width - bar.x - bar.width }}>
        <button
          type="button"
          className={cx('start-search', state.newTabOpen && 'under-command-bar')}
          onClick={() => dispatch({ type: 'command', id: 'newTab' })}
        >
          <Icon name="search" size={20} />
          <span>Search or Enter URL…</span>
          <kbd className="kbd">{shortcutLabel('newTab')}</kbd>
        </button>
        {state.settings.startSurfaceHidden ? null : <GoodParts />}
      </div>
    </div>
  )
}

function GoodParts() {
  return (
    <>
      <section className="start-good-parts" aria-labelledby="start-good-parts">
        <h2 id="start-good-parts">The good parts</h2>
        <div className="start-cards">
          {GOOD_PARTS.map((part) => (
            <article key={part.name} className="start-card">
              <h3>{part.name}</h3>
              <p>{part.line}</p>
              <div className="start-card-end">
                <button type="button" className="start-see-it" onClick={() => dispatch(part.seeIt)}>
                  See it →
                </button>
                <kbd className="kbd">{shortcutLabel(part.shortcut)}</kbd>
              </div>
            </article>
          ))}
        </div>
      </section>
      <nav className="start-links" aria-label="More">
        <button type="button" onClick={() => dispatch({ type: 'command', id: 'whatsNew' })}>
          What's New in YARC
        </button>
        <span aria-hidden="true">·</span>
        <button type="button" onClick={() => dispatch({ type: 'command', id: 'tour' })}>
          Take the tour again
        </button>
        <span className="start-links-gap" />
        <button type="button" onClick={() => dispatch({ type: 'settings', patch: { startSurfaceHidden: true } })}>
          Hide these for good
        </button>
      </nav>
    </>
  )
}
