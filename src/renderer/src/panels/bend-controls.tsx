import type { KeyboardEvent } from 'react'
import type { SpaceChoice } from '../../../shared/bend-views'
import { dispatch } from '../api'

export function SpaceChoiceRow({ label, spaceName, first, choice, onChange }: { label: string; spaceName: string; first: SpaceChoice; choice: SpaceChoice; onChange: (choice: SpaceChoice) => void }) {
  const names: Record<SpaceChoice, string> = { all: 'All Spaces', this: `This Space (${spaceName})` }
  const order: SpaceChoice[] = first === 'all' ? ['all', 'this'] : ['this', 'all']
  return (
    <div className="bend-choice" role="radiogroup" aria-label={label}>
      <strong>{label}</strong>
      {order.map((option) => (
        <label key={option}>
          <input type="radio" name="bend-spaces" checked={choice === option} onChange={() => onChange(option)} />
          {names[option]}
        </label>
      ))}
    </div>
  )
}

export function Switch({ label, on, disabled, onChange }: { label: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="bend-line">
      <span>{label}</span>
      <input type="checkbox" role="switch" className="bend-switch" aria-label={label} checked={on} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
    </label>
  )
}

export function holdToSeeOriginal() {
  const show = (shown: boolean) => () => dispatch({ type: 'bend', op: 'original', show: shown })
  const held = (event: KeyboardEvent<HTMLButtonElement>) => event.key === ' ' || event.key === 'Enter'
  return {
    onMouseDown: show(true),
    onMouseUp: show(false),
    onMouseLeave: show(false),
    onBlur: show(false),
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => held(event) && !event.repeat && show(true)(),
    onKeyUp: (event: KeyboardEvent<HTMLButtonElement>) => held(event) && show(false)()
  }
}
