import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { AskedQuestion } from '../../shared/ipc'
import { arc, useSpaceTheme } from './api'
import './base.css'
import './question.css'

function App() {
  const [asked, setAsked] = useState<AskedQuestion | null>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useSpaceTheme(asked ? { ...asked.theme, background: undefined } : undefined, asked?.theme.appearance)
  useEffect(() => {
    const off = arc.onQuestion(setAsked)
    void arc.question({ kind: 'ready' })
    return off
  }, [])
  useEffect(() => cancel.current?.focus(), [asked?.id])
  if (!asked) return null
  const answer = (yes: boolean) => void arc.question({ kind: 'answer', id: asked.id, yes })
  return (
    <div className="question-scrim" onMouseDown={(event) => event.target === event.currentTarget && answer(false)} onKeyDown={(event) => event.key === 'Escape' && answer(false)}>
      <section className="question" role="alertdialog" aria-modal="true" aria-labelledby="question-asked" aria-describedby="question-detail">
        <h1 id="question-asked">{asked.message}</h1>
        <p id="question-detail">{asked.detail}</p>
        <div className="question-buttons">
          <button ref={cancel} type="button" className="question-cancel" onClick={() => answer(false)}>
            Cancel <kbd>esc</kbd>
          </button>
          <button type="button" className="question-yes" onClick={() => answer(true)}>
            {asked.button}
          </button>
        </div>
      </section>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
