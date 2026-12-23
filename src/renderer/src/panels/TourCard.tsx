import type { ReactNode } from 'react'
import { PRACTICE_TAB_TITLE, SECOND_TAB_TITLE } from '../../../shared/practice'
import { startTour, tourComplete, TOUR_CHECKLIST, TOUR_STEPS, type TourProgress, type TourStep } from '../../../shared/tour'
import type { AppState } from '../../../shared/types'
import { cx, dispatch, isMac, shortcutLabel } from '../api'
import { Icon } from '../icons'
import './panels.css'
import './intro.css'

interface Card {
  title: string
  text: ReactNode
}

function cardFor(step: TourStep, state: AppState): Card {
  const action = TOUR_CHECKLIST[step].doneBy
  const shortcut = action !== 'split' && shortcutLabel(action)
  const press = shortcut && <>Press <kbd>{shortcut}</kbd></>
  switch (step) {
    case 'peek':
      return {
        title: 'Hide the sidebar',
        text: <>{press || 'Use the sidebar button'} to hide or show it. Move to the {state.settings.sidebarRight ? 'right' : 'left'} edge to peek.</>
      }
    case 'command':
      return { title: 'The command bar', text: <>{press || 'Click New Tab'} to search, switch tabs or run a command.</> }
    case 'pin':
      return { title: 'Pin what you keep', text: <>{press || 'Choose “Pin / Unpin Tab” in the command bar'} to keep this tab.{state.settings.archiveAfterHours > 0 && ' Inactive Today tabs archive automatically.'}</> }
    case 'split': {
      if (state.layout.splitId && state.tour?.done.includes('split')) {
        return { title: 'Split view', text: 'Drag the divider to give either tab more room.' }
      }
      const secondOpen = state.layout.views.some(({ id }) => state.live[id]?.url.endsWith('?second'))
      const title = secondOpen ? PRACTICE_TAB_TITLE : SECOND_TAB_TITLE
      return { title: 'Split view', text: <>Drag <strong>“{title}”</strong> from the sidebar to the right edge.</> }
    }
    case 'little':
      // Ctrl+Alt+N types ñ on US-International keyboards.
      return {
        title: 'Little Window',
        text: <>{isMac && press ? press : 'Choose “New Little Window” in the command bar'}.{state.settings.littleArcForExternalLinks && ' Links from other apps open here too.'}</>
      }
  }
}

const ALL_DONE: Card = {
  title: 'That’s all five',
  text: 'Take the tour again from the command bar.'
}

/** Floats over the practice tab so the sidebar and the page stay usable. */
export function TourCard({ state, close }: { state: AppState; close: () => void }) {
  const progress: TourProgress = state.tour ?? startTour()
  const complete = tourComplete(progress)
  const card = complete ? ALL_DONE : cardFor(progress.current, state)
  return (
    <div className="panel tour-float" role="dialog" aria-label={card.title} aria-live="polite" onKeyDown={(event) => event.key === 'Escape' && close()}>
      <div className="tour-float-head">
        <h2>{card.title}</h2>
        <span className="tour-dots" aria-label={`${progress.done.length} of ${TOUR_STEPS.length} done`}>
          {TOUR_STEPS.map((step) => (
            <i key={step} className={cx(!complete && step === progress.current && 'on', progress.done.includes(step) && 'done')} />
          ))}
        </span>
        <button className="icon-btn" title="End the tour" onClick={close}>
          <Icon name="x" size={14} />
        </button>
      </div>
      <p>{card.text}</p>
      <div className="tour-float-foot">
        {complete ? (
          <button className="tour-start" onClick={() => dispatch({ type: 'endTour', browse: true })}>
            Start Browsing
          </button>
        ) : (
          <>
            <button onClick={() => dispatch({ type: 'moveTourCard', to: 'back' })}>
              Back
            </button>
            <button onClick={() => dispatch({ type: 'moveTourCard', to: 'next' })}>
              Skip This One
            </button>
          </>
        )}
      </div>
    </div>
  )
}
