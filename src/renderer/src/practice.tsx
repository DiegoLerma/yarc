// The tour's practice tab: a web page in a tab, with no preload and no window.arc. YARC tells it how far the tour got through one event (core/page-scripts.ts).
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PRACTICE_EVENT, PRACTICE_VIEW, type PracticeView } from '../../shared/practice'
import { TOUR_CHECKLIST, TOUR_STEPS } from '../../shared/tour'
import { Sea } from './sea/Sea'
import { useSeaNow } from './sea/useSeaNow'
import './base.css'
import './practice.css'

const second = new URLSearchParams(location.search).has('second')
if (second) document.title = 'Second tab'

function usePracticeView(): PracticeView | undefined {
  const [view, setView] = useState<PracticeView>()
  useEffect(() => {
    const hear = (event: Event) => event instanceof CustomEvent && setView(event.detail)
    window.addEventListener(PRACTICE_EVENT, hear)
    setView((window as unknown as Record<string, PracticeView | undefined>)[PRACTICE_VIEW])
    return () => window.removeEventListener(PRACTICE_EVENT, hear)
  }, [])
  return view
}

function Practice() {
  const view = usePracticeView()
  const sea = useSeaNow(view?.seaFollowsSun ?? false, view?.seaHour)
  const lineUp = view?.window.width ? { left: -view.offset.x, top: -view.offset.y, width: view.window.width, height: view.window.height } : undefined
  return (
    <>
      <div className="practice-sea" style={lineUp}>
        <Sea view={sea.view} moving={view?.moving ?? false} />
      </div>
      <main className="practice" data-sea-dark={sea.dark || undefined}>
        <span className="practice-eyebrow">Practice tab</span>
        {second ? <SecondTab /> : <Checklist view={view} />}
      </main>
    </>
  )
}

function SecondTab() {
  return (
    <>
      <h1>The second tab.</h1>
      <p className="practice-lead">Drag this tab from the sidebar onto the practice tab to see both side by side.</p>
    </>
  )
}

function Checklist({ view }: { view: PracticeView | undefined }) {
  const done = view?.done ?? []
  return (
    <>
      <h1>Five things, one minute.</h1>
      <p className="practice-lead">Each line ticks itself when you do it. Close this tab when you're done.</p>
      <section className="practice-card" aria-label="Tour checklist">
        <div className="practice-progress">
          <div role="progressbar" aria-label="Tour progress" aria-valuemin={0} aria-valuemax={TOUR_STEPS.length} aria-valuenow={done.length}>
            <span style={{ width: `${(done.length / TOUR_STEPS.length) * 100}%` }} />
          </div>
          <span>
            {done.length} of {TOUR_STEPS.length}
          </span>
        </div>
        <ol>
          {TOUR_STEPS.map((step) => {
            const ticked = done.includes(step)
            return (
              <li key={step} className={ticked ? 'done' : undefined}>
                <span className="practice-tick">
                  {ticked ? (
                    <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M5 12.5l4.5 4.5L19 7.5" />
                    </svg>
                  ) : null}
                </span>
                <span className="practice-label">{TOUR_CHECKLIST[step].label}</span>
                {ticked ? <span className="practice-done">Done</span> : <kbd className="kbd">{view?.keys[step]}</kbd>}
              </li>
            )
          })}
        </ol>
      </section>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<Practice />)
