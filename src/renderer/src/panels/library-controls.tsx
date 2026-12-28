import { useEffect, useRef, type ReactNode } from 'react'
import { isShortcut } from '../api'
import { Icon, type IconName } from '../icons'

/** One of the Library's lists: its title and actions, what stays above the rows (`head`), and the rows, which scroll. */
export function Pane(props: { title: string; summary?: string; actions?: ReactNode; head?: ReactNode; close: () => void; children: ReactNode }) {
  return (
    <>
      <header className="set-head">
        <h2>
          {props.title}
          {props.summary && <small>{props.summary}</small>}
        </h2>
        {props.actions}
        <button className="icon-btn" title="Close" onClick={props.close}>
          <Icon name="x" />
        </button>
      </header>
      {props.head}
      <div className="set-body">{props.children}</div>
    </>
  )
}

export function ListHead({ children }: { children: ReactNode }) {
  return <div className="lib-head">{children}</div>
}

export function SearchField({ placeholder, value, onChange }: { placeholder: string; value: string; onChange: (value: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isShortcut(event, 'find')) return
      event.preventDefault()
      input.current?.focus()
      input.current?.select()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
  return (
    <label className="lib-search">
      <Icon name="search" />
      <input ref={input} placeholder={placeholder} value={value} onChange={(event) => onChange(event.target.value)} autoFocus />
    </label>
  )
}

export function Rows({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="set-group">
      {title && <h3>{title}</h3>}
      <div className="set-card">{children}</div>
    </section>
  )
}

export function Empty({ icon, title, children }: { icon: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="lib-empty">
      <span className="lib-empty-icon">
        <Icon name={icon} size={22} stroke={1.6} />
      </span>
      <strong>{title}</strong>
      {children && <span>{children}</span>}
    </div>
  )
}
