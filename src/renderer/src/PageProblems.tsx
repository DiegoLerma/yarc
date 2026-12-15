import { problemText, type PageProblem } from '../../shared/page-problems'
import type { AppState, Rect } from '../../shared/types'
import { dispatch } from './api'
import './page-problems.css'

export function PageProblems({ state }: { state: AppState }) {
  return state.layout.views.map((view) => {
    const live = view.elsewhere ? undefined : state.live[view.id]
    return live?.problem ? <ProblemCard key={`problem-${view.id}`} id={view.id} rect={view.rect} problem={live.problem} retrying={live.loading} /> : null
  })
}

function ProblemCard({ id, rect, problem, retrying }: { id: string; rect: Rect; problem: PageProblem; retrying: boolean }) {
  const { title, advice, action, openAnyway } = problemText(problem)
  const { refusedCertificate } = problem
  return (
    <section className="page-problem" role="alert" style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>
      <h1>{title}</h1>
      <p>{advice}</p>
      <button type="button" className="btn primary" disabled={retrying} onClick={() => dispatch({ type: 'reload', id })}>
        {action}
      </button>
      {openAnyway && refusedCertificate ? (
        <button type="button" className="btn" disabled={retrying} onClick={() => dispatch({ type: 'openDespiteCertificate', id, refusedCertificate })}>
          {openAnyway}
        </button>
      ) : null}
      {problem.code ? <small>{problem.code}</small> : null}
    </section>
  )
}
