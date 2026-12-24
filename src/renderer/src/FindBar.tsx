import { useEffect, useRef, useState } from 'react'
import type { OverlayMode } from '../../shared/types'
import { arc, dispatch } from './api'
import { Icon } from './icons'

let lastQuery = ''

arc.onFind(({ step }) => {
  if (step && lastQuery) dispatch({ type: 'find', query: lastQuery, step })
})

export function FindBar({ request }: { request?: OverlayMode }) {
  const [query, setQuery] = useState(lastQuery)
  const [count, setCount] = useState<{ active: number; matches: number }>()
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [request])

  useEffect(() => {
    return arc.onFind((found) => {
      if (found.step) input.current?.focus()
      else setCount(found.matches === undefined ? undefined : { active: found.active ?? 0, matches: found.matches })
    })
  }, [])

  return (
    <div className="findbar">
      <Icon name="search" size={15} />
      <input
        ref={input}
        value={query}
        placeholder="Find in page"
        spellCheck={false}
        onChange={(event) => {
          lastQuery = event.target.value
          setQuery(lastQuery)
          if (!lastQuery) setCount(undefined)
          dispatch({ type: 'find', query: lastQuery })
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && query) dispatch({ type: 'find', query, step: event.shiftKey ? -1 : 1 })
        }}
      />
      {count && query ? (
        <span className="count" aria-hidden="true">
          {count.matches ? count.active : 0}/{count.matches}
        </span>
      ) : null}
      <span className="only-spoken" role="status">
        {count && query ? (count.matches ? `${count.active} of ${count.matches}` : 'No matches') : ''}
      </span>
      <button className="icon-btn" title="Previous" onClick={() => query && dispatch({ type: 'find', query, step: -1 })}>
        <Icon name="up" />
      </button>
      <button className="icon-btn" title="Next" onClick={() => query && dispatch({ type: 'find', query, step: 1 })}>
        <Icon name="down" />
      </button>
      <button className="icon-btn" title="Close" onClick={() => dispatch({ type: 'stopFind' })}>
        <Icon name="x" />
      </button>
    </div>
  )
}
