import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { AgentAnswer, AgentBarState } from '../../shared/agent'
import { arc } from './api'
import { Icon } from './icons'
import './styles.css'
import './agent-bar.css'

const SHADOW_ROOM = 12

function who(clients: string[]): { name: string; verb: string } {
  return { name: clients.join(', ') || 'AI apps', verb: clients.length === 1 ? 'is' : 'are' }
}

function App() {
  const [state, setState] = useState<AgentBarState | null>(null)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const off = arc.onAgentBar(setState)
    void arc.agentBar({ kind: 'sync' })
    return off
  }, [])

  useLayoutEffect(() => {
    if (state && !state.approval && box.current) void arc.agentBar({ kind: 'size', width: box.current.offsetWidth + 2 * SHADOW_ROOM, height: box.current.offsetHeight + 2 * SHADOW_ROOM })
  })

  useEffect(() => {
    if (!state?.approval) return
    const id = state.approval.id
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && void arc.agentBar({ kind: 'answer', id, answer: 'deny' })
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [state?.approval?.id])

  if (!state) return null
  const { name, verb } = who(state.clients)
  const label = state.paused ? `${name} ${verb} paused` : state.notes ? `Your note waits for ${name}` : `${name} ${verb} using YARC`
  const approval = state.approval
  const answer = (value: AgentAnswer) => approval && void arc.agentBar({ kind: 'answer', id: approval.id, answer: value })

  return (
    <div className={approval ? 'agent-bar asking' : 'agent-bar'} ref={box}>
      <div className="agent-bar-pill" role="status" inert={!!approval}>
        <Icon name="sparkle" size={14} stroke={2} />
        <span className="agent-bar-label" title={label}>
          {label}
        </span>
        <button title={state.paused ? 'Resume' : 'Pause: its next step waits until you resume'} onClick={() => void arc.agentBar({ kind: 'pause', paused: !state.paused })}>
          <Icon name={state.paused ? 'play' : 'pause'} size={12} />
        </button>
        <button title="Tell it something about this page" onClick={() => void arc.agentBar({ kind: 'tell' })}>
          Tell
        </button>
        <button className="agent-bar-stop" title="Disconnect every AI app and turn AI apps off" onClick={() => void arc.agentBar({ kind: 'stop' })}>
          Stop
        </button>
      </div>
      {approval && (
        <div className="agent-bar-ask" role="alertdialog" aria-modal="true" aria-label={`Let ${approval.client} ${approval.action}?`}>
          <span className="agent-bar-ask-icon">
            <Icon name="shield" size={22} stroke={2} />
          </span>
          <p>
            <strong>{approval.client}</strong> wants to {approval.action}.
          </p>
          <small>It waits until you answer. Escape denies.</small>
          <div className="agent-bar-answers">
            <button autoFocus onClick={() => answer('deny')}>
              Deny
            </button>
            <button onClick={() => answer('once')}>Allow Once</button>
            {approval.site && <button onClick={() => answer('site')}>Allow on {approval.site}</button>}
            <button onClick={() => answer('everything')}>Allow All for 30 min</button>
            <button className="agent-bar-stop" title="Disconnect every AI app and turn AI apps off" onClick={() => void arc.agentBar({ kind: 'stop' })}>
              Stop
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
