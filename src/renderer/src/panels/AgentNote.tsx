import { useEffect, useRef, useState } from 'react'
import type { AgentPick } from '../../../shared/agent'
import type { AppState, ID, Rect } from '../../../shared/types'
import { arc, dispatch } from '../api'
import { Icon } from '../icons'
import './capture.css'

const CARD_WIDTH = 320

export function AgentNote({ state, itemId, pageInOverlay, readable, close }: { state: AppState; itemId: ID; pageInOverlay: Rect; readable: boolean; close: () => void }) {
  const [hovered, setHovered] = useState<AgentPick>()
  const [chosen, setChosen] = useState<AgentPick | null | undefined>(readable ? undefined : null)
  const [text, setText] = useState('')
  const asking = useRef(false)
  const committed = useRef(false)
  const latestChoice = useRef(0)
  const app = state.agentClients[0] ?? 'the AI app'

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && close()
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [close])

  const inPage = (event: { clientX: number; clientY: number }) => ({ x: event.clientX - pageInOverlay.x, y: event.clientY - pageInOverlay.y })
  const pickAt = (point: { x: number; y: number }) => {
    if (asking.current) return
    asking.current = true
    void arc.agentPick(point.x, point.y).then((picked) => {
      asking.current = false
      if (!committed.current) setHovered(picked)
    })
  }
  const choose = (point: { x: number; y: number }) => {
    committed.current = true
    const generation = ++latestChoice.current
    void arc.agentPick(point.x, point.y).then((picked) => {
      if (generation !== latestChoice.current) return
      setChosen(picked ?? null)
    })
  }
  const send = () => {
    const pick = chosen ? { ref: chosen.ref, role: chosen.role, name: chosen.name } : undefined
    dispatch({ type: 'agentNote', itemId, text, pick })
  }
  const cardWidth = Math.min(CARD_WIDTH, pageInOverlay.width - 16)
  const shown = chosen === undefined ? hovered : chosen
  const box = shown?.box
  const cardTop = Math.max(8, box ? (box.y + box.height + 8 + 150 <= pageInOverlay.height ? box.y + box.height + 8 : box.y - 158) : pageInOverlay.height - 166)
  const cardLeft = box ? Math.min(Math.max(8, box.x), pageInOverlay.width - cardWidth - 8) : (pageInOverlay.width - cardWidth) / 2

  return (
    <div
      className="capture"
      onMouseMove={(event) => !committed.current && pickAt(inPage(event))}
      onMouseDown={(event) => {
        if (event.button !== 0 || committed.current) return
        choose(inPage(event))
      }}
    >
      <div className="capture-page" style={{ left: pageInOverlay.x, top: pageInOverlay.y, width: pageInOverlay.width, height: pageInOverlay.height }}>
        {box ? <div className={`capture-area${chosen ? ' chosen' : ''}`} style={{ left: box.x, top: box.y, width: box.width, height: box.height }} /> : <div className="capture-dim" />}
        {chosen === undefined ? (
          <div className="capture-hint">
            <Icon name="sparkle" size={14} /> Click what you want to tell {app} about · Esc to cancel
            <button
              className="capture-whole"
              autoFocus
              onMouseDown={(event) => event.stopPropagation()}
              onClick={() => {
                committed.current = true
                latestChoice.current++
                setChosen(null)
              }}
            >
              The whole page
            </button>
          </div>
        ) : (
          <div
            className="capture-target agent-note"
            role="dialog"
            aria-labelledby="agent-note-about"
            style={{ left: cardLeft, top: cardTop, width: cardWidth, maxHeight: pageInOverlay.height - 16 }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="agent-note-about" id="agent-note-about">{chosen ? `${chosen.role} “${chosen.name}”` : readable ? 'The page' : 'This space isn’t shared, so only your words are sent.'}</div>
            <textarea
              autoFocus
              rows={3}
              placeholder={`Tell ${app} what to do here`}
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && text.trim()) {
                  event.preventDefault()
                  send()
                }
              }}
            />
            <div className="agent-note-buttons">
              <button className="agent-note-cancel" onClick={close}>
                Cancel
              </button>
              <button className="agent-note-send" disabled={!text.trim()} onClick={send}>
                {state.agentPaused ? 'Send & Resume' : 'Send'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
