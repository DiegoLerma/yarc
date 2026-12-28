import { useEffect, useRef, useState, type CSSProperties, type FocusEvent, type MouseEvent, type PointerEvent } from 'react'
import { createRoot } from 'react-dom/client'
import type { FloatOp, FloatState } from '../../shared/ipc'
import { arc, cx } from './api'
import { Icon } from './icons'
import { timeText } from './time-text'
import './float.css'

/** So a double-click's presses don't move the player. */
const DRAG_SLOP = 3
const ASK_PROGRESS_EVERY_MS = 500
const SKIP_SECONDS = 15
/** Some sites give a live stream an end decades away. */
const LONGEST_VIDEO_SECONDS = 7 * 24 * 3600

const send = (op: FloatOp) => void arc.float(op)

const onControl = ({ target }: { target: EventTarget }) => target instanceof Element && !!target.closest('button, input')

const KEYS: Record<string, FloatOp> = {
  ' ': { kind: 'toggle' },
  k: { kind: 'toggle' },
  m: { kind: 'mute' },
  ArrowLeft: { kind: 'skip', seconds: -SKIP_SECONDS },
  ArrowRight: { kind: 'skip', seconds: SKIP_SECONDS },
  Escape: { kind: 'close' }
}

function onKeyDown(event: KeyboardEvent): void {
  const pressesButton = event.key === ' ' && event.target instanceof HTMLButtonElement
  const op: FloatOp | undefined = event.key === 'F6' ? { kind: 'leave', step: event.shiftKey ? -1 : 1 } : KEYS[event.key]
  if (!op || pressesButton || event.ctrlKey || event.metaKey || event.altKey) return
  send(op)
  event.preventDefault()
}

function App() {
  const [float, setFloat] = useState<FloatState>()
  const [pointed, setPointed] = useState(false)
  const [keyboardHere, setKeyboardHere] = useState(false)
  const [scrubbing, setScrubbing] = useState(false)
  const drag = useRef<{ x: number; y: number; moving: boolean }>(undefined)
  const playButton = useRef<HTMLButtonElement>(null)
  const awake = pointed || keyboardHere || scrubbing

  useEffect(() => {
    const offs = [arc.onFloat(setFloat), arc.onFocusArea(() => playButton.current?.focus({ focusVisible: true }))]
    send({ kind: 'sync' })
    window.addEventListener('keydown', onKeyDown)
    return () => {
      for (const off of offs) off()
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])
  useEffect(() => {
    if (float?.title) document.title = float.title
  }, [float?.title])
  useEffect(() => {
    if (!awake || scrubbing) return
    const ask = () => send({ kind: 'progress' })
    ask()
    const timer = setInterval(ask, ASK_PROGRESS_EVERY_MS)
    return () => clearInterval(timer)
  }, [awake, scrubbing])

  // A window that is hidden under the pointer doesn't hear it leave.
  useEffect(() => {
    if (float) return
    setPointed(false)
    setScrubbing(false)
  }, [float])

  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || onControl(event)) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { x: event.screenX, y: event.screenY, moving: false }
  }
  const move = (event: PointerEvent<HTMLDivElement>) => {
    setPointed(true)
    const from = drag.current
    if (!from) return
    if (!from.moving) {
      if (Math.hypot(event.screenX - from.x, event.screenY - from.y) < DRAG_SLOP) return
      from.moving = true
      send({ kind: 'drag', phase: 'start', x: from.x, y: from.y })
    }
    send({ kind: 'drag', phase: 'move', x: event.screenX, y: event.screenY })
  }
  // A finger leaves as soon as it lifts.
  const leave = (event: PointerEvent) => setPointed(event.pointerType === 'touch')
  const up = (event: PointerEvent<HTMLDivElement>) => {
    const wasMoving = drag.current?.moving
    drag.current = undefined
    if (wasMoving) send({ kind: 'drag', phase: 'end', x: event.screenX, y: event.screenY })
  }

  const playing = float?.playing ?? true
  const { time = 0, end = NaN } = float?.progress ?? {}
  const live = end > LONGEST_VIDEO_SECONDS
  const ends = end <= LONGEST_VIDEO_SECONDS
  const seek = (to: number) => {
    setFloat((shown) => shown?.progress && { ...shown, progress: { ...shown.progress, time: to } })
    send({ kind: 'seek', time: to })
  }
  return (
    <div
      className={cx('float', awake && 'awake', !playing && 'paused')}
      onPointerLeave={leave}
      onFocus={(event: FocusEvent) => setKeyboardHere(event.target.matches(':focus-visible'))}
      onBlur={() => setKeyboardHere(false)}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDoubleClick={(event: MouseEvent) => !onControl(event) && send({ kind: 'back' })}
      title={float?.title}
    >
      <div className="float-scrim" />
      <div className="float-top">
        <button onClick={() => send({ kind: 'close' })} title="Close (pauses the video)" aria-label="Close">
          <Icon name="x" size={18} />
        </button>
        <button onClick={() => send({ kind: 'minimize' })} title="Keep Playing in the Sidebar">
          <Icon name="minus" size={18} />
        </button>
        <button className="float-back" onClick={() => send({ kind: 'back' })} title="Back to Tab">
          <Icon name="toTab" size={18} />
        </button>
      </div>
      <div className="float-middle">
        {!live && (
          <button onClick={() => send({ kind: 'skip', seconds: -SKIP_SECONDS })} title="Back 15 Seconds">
            <Icon name="skipBack" size={21} />
          </button>
        )}
        <button ref={playButton} className="float-play" onClick={() => send({ kind: 'toggle' })} title={playing ? 'Pause' : 'Play'}>
          <Icon name={playing ? 'pause' : 'play'} size={20} />
        </button>
        {!live && (
          <button onClick={() => send({ kind: 'skip', seconds: SKIP_SECONDS })} title="Ahead 15 Seconds">
            <Icon name="skipAhead" size={21} />
          </button>
        )}
      </div>
      <div className="float-bottom">
        {live && <span>Live</span>}
        {ends && (
          <span className="float-time">
            {timeText(time)} / {timeText(end)}
          </span>
        )}
        <button className="float-mute" onClick={() => send({ kind: 'mute' })} title={float?.muted ? 'Unmute' : 'Mute'}>
          <Icon name={float?.muted ? 'muted' : 'speaker'} size={18} />
        </button>
      </div>
      {ends && (
        <input
          className="float-bar"
          type="range"
          min={0}
          max={end}
          step="any"
          value={time}
          style={{ '--played': end && time / end } as CSSProperties}
          aria-label="Position in the video"
          aria-valuetext={`${timeText(time)} of ${timeText(end)}`}
          onChange={(event) => seek(Number(event.target.value))}
          onPointerDown={() => setScrubbing(true)}
          onPointerUp={() => setScrubbing(false)}
          onPointerCancel={() => setScrubbing(false)}
        />
      )}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
