import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import { toastMs, type ToastMessage, type ToastPress } from '../../shared/ipc'
import { arc, useSpaceTheme } from './api'
import './base.css'
import './toast.css'

const MAX_SHOWN = 3

const ACTION_LABELS: Partial<Record<ToastPress['kind'], string>> = {
  openPopup: 'Open',
  undo: 'Undo',
  activate: 'Undo',
  downloadAgain: 'Try Again',
  adblockOn: 'Undo',
  aiHintsOn: 'Undo'
}

interface Toast extends ToastMessage {
  id: number
  revision: number
}

let nextId = 1

function Card({ toast, paused, onDone }: { toast: Toast; paused: boolean; onDone: () => void }) {
  const press = toast.press
  const actionLabel = press && ACTION_LABELS[press.kind]
  const duration = toast.ms ?? toastMs(toast.text, !!actionLabel)
  const left = useRef(duration)
  useEffect(() => {
    left.current = duration
  }, [toast.revision, duration])
  useEffect(() => {
    if (paused) return
    const started = Date.now()
    const timer = setTimeout(onDone, Math.max(0, left.current))
    return () => {
      clearTimeout(timer)
      left.current -= Date.now() - started
    }
  }, [paused, toast.revision, duration])
  const pressed = () => {
    if (press) void arc.toast({ kind: 'press', press })
    onDone()
  }
  if (press?.kind === 'download')
    return (
      <div className="toast" role="status">
        <button type="button" className="toast-press" onClick={pressed}>
          {toast.text}
        </button>
      </div>
    )
  return (
    <div className="toast" role="status" onMouseDown={onDone}>
      {toast.text}
      {/* Its mouse-down stays with it: the card closes on one, and would be gone before the click. */}
      {actionLabel ? (
        <button
          key={press?.kind === 'openPopup' ? press.id : undefined}
          type="button"
          className="toast-action"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={pressed}
        >
          {actionLabel}
        </button>
      ) : null}
    </div>
  )
}

function App() {
  const [toasts, setToasts] = useState<Toast[]>([])
  const [paused, setPaused] = useState(false)
  const [pageWidth, setPageWidth] = useState<number>()
  const stack = useRef<HTMLDivElement>(null)
  const reported = useRef({ width: 0, height: 0 })
  const shown = toasts.slice(0, MAX_SHOWN)
  useSpaceTheme(toasts.at(-1)?.theme)

  useEffect(() => {
    const off = arc.onToast((message) =>
      setToasts((current) => {
        if (!('text' in message)) return current.map((toast) => ({ ...toast, theme: message.theme }))
        const showing = current.findIndex((toast) => (message.key ? toast.key === message.key : toast.text === message.text))
        if (showing < 0) return [...current, { ...message, id: nextId++, revision: 1 }]
        // The same key or the same words again tell of something newer: its text and what pressing it does are the ones that count.
        return current.map((toast, index) => (index === showing ? { ...message, id: toast.id, revision: showing < MAX_SHOWN ? toast.revision + 1 : toast.revision } : toast))
      })
    )
    const offWidth = arc.onToastRoom(setPageWidth)
    void arc.toast({ kind: 'sync' })
    return () => {
      off()
      offWidth()
    }
  }, [])

  // A ResizeObserver waits for a frame, and a view with no size gets none: the first size goes at once.
  useLayoutEffect(() => {
    const element = stack.current!
    const report = () => {
      const empty = !element.childElementCount
      const measured = { width: empty ? 0 : element.offsetWidth, height: empty ? 0 : element.offsetHeight }
      // Shrinking moves the view under a still pointer, and Chromium, keeping the pointer's old place in the view, would see it leave.
      const keptUnderPointer = paused && !empty
      const size = keptUnderPointer
        ? { width: Math.max(measured.width, reported.current.width), height: Math.max(measured.height, reported.current.height) }
        : measured
      reported.current = size
      void arc.toast({ kind: 'size', ...size })
    }
    report()
    const observer = new ResizeObserver(report)
    observer.observe(element)
    return () => observer.disconnect()
  }, [shown.map((toast) => toast.id).join(), paused, pageWidth])

  useEffect(() => {
    if (!toasts.length) setPaused(false)
  }, [toasts.length])

  const close = (id: number) => setToasts((current) => current.filter((toast) => toast.id !== id))

  return (
    <div
      ref={stack}
      className="toasts"
      style={pageWidth ? ({ '--page-width': `${pageWidth}px` } as CSSProperties) : undefined}
      onMouseMove={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      {shown.map((toast) => (
        <Card key={toast.id} toast={toast} paused={paused} onDone={() => close(toast.id)} />
      ))}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
