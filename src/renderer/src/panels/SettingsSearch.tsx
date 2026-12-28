import { useEffect, type KeyboardEvent, type RefObject } from 'react'
import { commandTitle } from '../../../shared/keymap'
import { cutAtMatches, SETTINGS_SECTIONS, type FoundSetting } from '../../../shared/settings-list'
import { shortcutLabel } from '../api'
import { Icon } from '../icons'
import './panels.css'
import './settings.css'
import './settings-search.css'

const FOUND_ID = 'set-found'

export function SettingsSearchField(props: {
  field: RefObject<HTMLInputElement | null>
  query: string
  onChange: (query: string) => void
  found: FoundSetting[]
  selected: number
  select: (position: number) => void
  open: (found: FoundSetting) => void
}) {
  const { found, selected } = props
  const onKeyDown = (event: KeyboardEvent) => {
    if (!found.length) return
    if (event.key === 'Enter') props.open(found[selected])
    else if (event.key === 'ArrowDown') props.select(Math.min(found.length - 1, selected + 1))
    else if (event.key === 'ArrowUp') props.select(Math.max(0, selected - 1))
    else return
    event.preventDefault()
  }
  return (
    <label className="set-search">
      <Icon name="search" size={14} stroke={2} />
      <input
        ref={props.field}
        className="set-input"
        role="combobox"
        aria-label="Search settings"
        aria-expanded={found.length > 0}
        aria-controls={FOUND_ID}
        aria-activedescendant={found.length ? `${FOUND_ID}-${selected}` : undefined}
        placeholder="Search settings"
        spellCheck={false}
        value={props.query}
        onChange={(event) => props.onChange(event.target.value)}
        onKeyDown={onKeyDown}
        autoFocus
      />
    </label>
  )
}

export function SettingsFound({ query, found, selected, open }: { query: string; found: FoundSetting[]; selected: number; open: (found: FoundSetting) => void }) {
  useEffect(() => {
    document.getElementById(`${FOUND_ID}-${selected}`)?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  if (!found.length) return <NothingFound query={query} />
  return (
    <div className="set-card" id={FOUND_ID} role="listbox" aria-label="Settings found">
      {found.map((entry, position) => (
        <button
          key={entry.setting ?? entry.section}
          id={`${FOUND_ID}-${position}`}
          role="option"
          aria-selected={position === selected}
          tabIndex={-1}
          className="set-row set-place"
          onClick={() => open(entry)}
        >
          <span className="set-row-text">
            <span className="set-row-title">{cutAtMatches(entry.title, query).map(({ text, matched }, index) => (matched ? <mark key={index}>{text}</mark> : text))}</span>
            {entry.hint && <small>{entry.hint}</small>}
          </span>
          {entry.setting && <span className="set-found-in">{SETTINGS_SECTIONS.find((section) => section.id === entry.section)!.label}</span>}
          <span className="set-place-go">
            <Icon name="chevron" size={13} stroke={2.2} />
          </span>
        </button>
      ))}
    </div>
  )
}

function NothingFound({ query }: { query: string }) {
  const keys = shortcutLabel('newTab')
  return (
    <div className="set-nothing-found">
      <strong>No setting matches “{query.trim()}”</strong>
      <span>
        Commands like {commandTitle('clearToday')} are in the command bar. {keys && `Press ${keys} and type there.`}
      </span>
    </div>
  )
}
