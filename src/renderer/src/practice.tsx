// The tour's practice tab: a web page in a tab, with no preload and no window.arc. YARC tells it how far the tour got through one event (core/page-scripts.ts).
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PRACTICE_EVENT, PRACTICE_TAB_TITLE, PRACTICE_VIEW, SECOND_TAB_TITLE, type PracticeView } from '../../shared/practice'
import { TOUR_CHECKLIST, TOUR_STEPS } from '../../shared/tour'
import Harbour from './sea/Harbour'
import { useSeaNow } from './sea/useSeaNow'
import './base.css'
import './practice.css'

const second = new URLSearchParams(location.search).has('second')
if (second) document.title = SECOND_TAB_TITLE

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
  const scene = view?.harbour
  return (
    <>
      {scene && (
        <div className="practice-harbour" style={{ left: scene.x, top: scene.y, width: scene.width, height: scene.height }}>
          <Harbour clock={sea.clock} localDay={sea.localDay} moving={false} sidebar={0} home={{ ...scene, x: 0, y: 0 }} />
        </div>
      )}
      <main className="practice" style={{ bottom: view?.guideInset }}>
        {view && (second ? <SecondTab inSplit={view.inSplit} /> : <Checklist view={view} />)}
      </main>
    </>
  )
}

function SecondTab({ inSplit }: { inSplit: boolean }) {
  return (
    <section className="practice-result" aria-live="polite">
      <svg aria-hidden="true" width="32" height="26" viewBox="0 0 32 26" fill="none" stroke="currentColor" strokeWidth="2">
        <rect x="1" y="1" width="30" height="24" rx="5" />
        <path d="M16 1v24" />
        {inSplit && <path d="M19 13l3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />}
      </svg>
      <h1>{inSplit ? 'Two tabs, one view.' : 'The second tab.'}</h1>
      <p>{inSplit ? 'Drag the divider to give either tab more room.' : `Drag “${PRACTICE_TAB_TITLE}” from the sidebar to the right edge.`}</p>
    </section>
  )
}

function Checklist({ view }: { view: PracticeView }) {
  const { current, done, keys } = view
  useEffect(() => {
    document.querySelector('[aria-current="step"]')?.scrollIntoView({ block: 'nearest' })
  }, [current, view.guideInset])
  return (
    <section className="practice-card" aria-label="Tour checklist">
      <h1>{current ? 'Five things, one minute.' : 'YARC shortcuts'}</h1>
      {current && (
        <div className="practice-progress">
          <div role="progressbar" aria-label="Tour progress" aria-valuemin={0} aria-valuemax={TOUR_STEPS.length} aria-valuenow={done.length}>
            <span style={{ width: `${(done.length / TOUR_STEPS.length) * 100}%` }} />
          </div>
          <span>
            {done.length} of {TOUR_STEPS.length}
          </span>
        </div>
      )}
      <ol>
        {TOUR_STEPS.map((step) => {
          const ticked = done.includes(step)
          return (
            <li key={step} className={ticked ? 'done' : undefined} aria-current={done.length < TOUR_STEPS.length && step === current ? 'step' : undefined}>
              {current && (
                <span className="practice-tick">
                  {ticked ? (
                    <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M5 12.5l4.5 4.5L19 7.5" />
                    </svg>
                  ) : null}
                </span>
              )}
              <span className="practice-label">{TOUR_CHECKLIST[step].label}</span>
              {ticked && <span className="practice-done">Done</span>}
              {!ticked && step === 'split' && <span className="practice-drag">{keys.split}</span>}
              {!ticked && step !== 'split' && keys[step] && <kbd>{keys[step]}</kbd>}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

createRoot(document.getElementById('root')!).render(<Practice />)
