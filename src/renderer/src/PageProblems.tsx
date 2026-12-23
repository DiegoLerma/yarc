import { useEffect, useRef } from 'react'
import { problemText, type PageProblem, type ProblemStep } from '../../shared/page-problems'
import type { AppState, ID, Rect } from '../../shared/types'
import { cx, dispatch } from './api'
import './page-problems.css'

const TRIES_ONCE_ONLINE = 3
const TRY_AGAIN_MS = 1500

export function PageProblems({ state }: { state: AppState }) {
  return state.layout.views.map(({ id, rect, bar, elsewhere }) => {
    const live = elsewhere ? undefined : state.live[id]
    const problem = live?.problem
    if (!problem) return null
    return <ProblemCard key={`problem-${id}`} problem={problem} rect={rect} underBar={!!bar} canGoBack={live.canGoBack} loading={live.loading} onStep={takeStep(id, problem)} />
  })
}

export const takeStep = (id: ID, problem: PageProblem) => (step: ProblemStep) =>
  dispatch(step === 'openDespiteCertificate' ? { type: step, id, refusedCertificate: problem.refusedCertificate! } : { type: step, id })

export interface ProblemCardProps {
  problem: PageProblem
  /** Without it the card fills what it is in. */
  rect?: Rect
  /** Under a pane's bar, which has the round corners at the top. */
  underBar?: boolean
  canGoBack: boolean
  loading: boolean
  onStep(step: ProblemStep): void
}

export function ProblemCard({ problem, rect, underBar, canGoBack, loading, onStep }: ProblemCardProps) {
  const { title, advice, buttons } = problemText(problem, canGoBack)
  const { kind, code, connectionLostAt } = problem
  // A page can hang before it has finished loading.
  const waiting = loading && kind !== 'unresponsive'
  const tries = useRef(0)
  useEffect(() => {
    if (!connectionLostAt) return
    // Never sends a form again: Electron leaves a page that came from one as it is.
    const reload = () => onStep('reload')
    const nextTry = navigator.onLine && tries.current < TRIES_ONCE_ONLINE ? setTimeout(reload, TRY_AGAIN_MS * tries.current++) : undefined
    window.addEventListener('online', reload)
    return () => {
      clearTimeout(nextTry)
      window.removeEventListener('online', reload)
    }
  }, [connectionLostAt])
  return (
    <section className={cx('page-problem', underBar && 'under-bar')} role="alert" style={rect && { left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>
      <h1>{title}</h1>
      <p>{advice}</p>
      <div className="page-problem-buttons">
        {buttons.map(({ label, step }, index) => (
          <button key={step} type="button" className={cx('btn', index === 0 && 'primary')} disabled={waiting} onClick={() => onStep(step)}>
            {label}
          </button>
        ))}
      </div>
      {code ? <small>{code}</small> : null}
    </section>
  )
}
