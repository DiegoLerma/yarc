import type { CSSProperties, KeyboardEvent, ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { cx } from '../api'
import { indexForKey } from './choice-keys'

export interface Option<Value> {
  value: Value
  label?: ReactNode
  detail?: string
  title?: string
  className?: string
  style?: CSSProperties
  disabled?: boolean
}

interface ChoiceProps<Value> {
  className: string
  label: string
  value: Value
  options: readonly Option<Value>[]
  onChange: (value: Value) => void
  autoFocus?: boolean
  children?: ReactNode
}

export function Choice<Value>({ className, label, value, options, onChange, autoFocus, children }: ChoiceProps<Value>) {
  const chosen = options.findIndex((option) => option.value === value)
  const chooseByKey = (event: KeyboardEvent<HTMLButtonElement>, from: number) => {
    const radios = [...event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>('[role=radio]')]
    const firstRow = radios.filter((radio) => radio.offsetTop === radios[0].offsetTop)
    const to = indexForKey(event.key, from, radios.length, firstRow.length)
    if (to === undefined) return
    event.preventDefault()
    // React focuses an autoFocus field the choice brings as it mounts it, so the option takes the focus back after that.
    flushSync(() => onChange(options[to].value))
    radios[to].focus()
  }
  return (
    <div className={className} role="radiogroup" aria-label={label}>
      {options.map((option, index) => (
        <button
          key={String(option.value)}
          type="button"
          role="radio"
          aria-checked={index === chosen}
          tabIndex={index === Math.max(chosen, 0) ? 0 : -1}
          autoFocus={autoFocus && index === chosen}
          className={cx(option.className, index === chosen && 'on')}
          style={option.style}
          title={option.title}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
          onKeyDown={(event) => chooseByKey(event, index)}
        >
          {option.label}
          {option.detail && <small>{option.detail}</small>}
        </button>
      ))}
      {children}
    </div>
  )
}
