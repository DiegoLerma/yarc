import { useEffect, type KeyboardEvent } from 'react'
import { arc, dispatch } from './api'

const AREAS_IN_F6_ORDER = [
  { inside: '.start-surface, .page-problem', landsOnFirstOf: ['.start-search', '.page-problem button:enabled'] },
  { inside: '.sidebar', landsOnFirstOf: [':is(.favorites, [role=tree]) [aria-selected=true]', '.newtab'] },
  { inside: '.toolbar, .topbar, .urlbar', landsOnFirstOf: ['.urlbar .host'] }
]

const areaWithKeyboard = () => AREAS_IN_F6_ORDER.findLastIndex(({ inside }) => document.activeElement?.closest(inside))

export function moveToArea(step: 1 | -1, entering: boolean): void {
  const beforeFirst = step > 0 ? -1 : AREAS_IN_F6_ORDER.length
  for (let at = (entering ? beforeFirst : areaWithKeyboard()) + step; AREAS_IN_F6_ORDER[at]; at += step) {
    const stop = AREAS_IN_F6_ORDER[at].landsOnFirstOf.map((selector) => document.querySelector<HTMLElement>(selector)).find(Boolean)
    if (stop) return stop.focus({ focusVisible: true })
  }
  dispatch({ type: 'focusPastUi', step })
}

export function useFocusAreas(): void {
  useEffect(() => arc.onFocusArea(({ step, entering }) => moveToArea(step, entering)), [])
}

export function escapeToPage(event: KeyboardEvent): void {
  const renaming = event.target instanceof HTMLInputElement
  if (event.key === 'Escape' && !renaming) dispatch({ type: 'command', id: 'focusPage' })
}
