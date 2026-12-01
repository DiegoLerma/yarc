import type { ReactNode } from 'react'
import type { CommandId } from '../../../shared/keymap'
import { startTour, tourComplete, TOUR_CHECKLIST, TOUR_STEPS, type TourProgress, type TourStep } from '../../../shared/tour'
import type { AppState } from '../../../shared/types'
import { cx, dispatch, isMac, shortcutLabel } from '../api'
import { Icon } from '../icons'
import './panels.css'
import './intro.css'

const key = (id: CommandId) => <kbd className="kbd">{shortcutLabel(id)}</kbd>

interface Card {
  title: string
  text: ReactNode
}

function cardFor(step: TourStep, state: AppState): Card {
  const settings = state.settings
  switch (step) {
    case 'peek':
      return {
        title: 'Hide the sidebar',
        text: (
          <>
            The page gets the whole window. Move the pointer to the {settings.sidebarRight ? 'right' : 'left'} edge to peek at the sidebar; {key('toggleSidebar')} again brings it back.
          </>
        )
      }
    case 'command':
      return { title: 'The command bar', text: 'Open a site, search, switch tabs or run any command. Every menu item is in here too.' }
    case 'pin':
      return {
        title: 'Pin what you keep',
        text:
          settings.archiveAfterHours > 0
            ? `Tabs below the line tidy themselves away after ${settings.archiveAfterHours} hours. Pinned tabs stay, and so does this one once you pin it.`
            : 'Pinned tabs stay above the tabs you open today, and so does this one once you pin it.'
      }
    case 'split':
      return { title: 'Split view', text: 'We opened a second tab for you. Drag it from the sidebar onto this page to see both at once.' }
    case 'little':
      return { title: 'Little Window', text: 'A quick look that doesn’t clutter the sidebar. Links from other apps open here; one click makes it a tab.' }
  }
}

function tryIt(step: TourStep): ReactNode {
  const doneBy = TOUR_CHECKLIST[step].doneBy
  if (doneBy === 'split') return 'Drag a tab'
  // Ctrl+Alt+N types ñ on US-International and other AltGr keyboards, so offer the command bar too.
  if (doneBy === 'littleArc' && !isMac) return <>{key(doneBy)} or New Little Window in the command bar</>
  return key(doneBy)
}

const ALL_DONE: Card = {
  title: 'That’s all five',
  text: 'Close the practice tab whenever you like. Take the YARC Tour in the command bar brings it back.'
}

/** Floats over the practice tab so the sidebar and the page stay usable. */
export function TourCard({ state, close }: { state: AppState; close: () => void }) {
  const progress: TourProgress = state.tour ?? startTour()
  const complete = tourComplete(progress)
  const card = complete ? ALL_DONE : cardFor(progress.current, state)
  return (
    <div className="panel tour-float" aria-live="polite" onKeyDown={(event) => event.key === 'Escape' && close()}>
      <div className="tour-float-head">
        <span className="tour-dots" aria-label={`${progress.done.length} of ${TOUR_STEPS.length} done`}>
          {TOUR_STEPS.map((step) => (
            <i key={step} className={cx(!complete && step === progress.current && 'on', progress.done.includes(step) && 'done')} />
          ))}
        </span>
        <button className="icon-btn" title="End the tour" onClick={close}>
          <Icon name="x" size={14} />
        </button>
      </div>
      <h2>{card.title}</h2>
      <p>{card.text}</p>
      <div className="tour-float-foot">
        {complete ? null : <span className="tour-try">Try it: {tryIt(progress.current)}</span>}
        <span className="spacer" />
        {complete ? (
          <button className="btn primary small" onClick={close}>
            Start Browsing
          </button>
        ) : (
          <>
            <button className="btn ghost small" onClick={() => dispatch({ type: 'moveTourCard', to: 'back' })}>
              Back
            </button>
            <button className="btn small" onClick={() => dispatch({ type: 'moveTourCard', to: 'next' })}>
              Skip this one
            </button>
          </>
        )}
      </div>
    </div>
  )
}
