import { useLayoutEffect, useRef, type WheelEvent } from 'react'
import type { AppState, Space } from '../../shared/types'
import { activeSpace, dispatch, motionReduced } from './api'

const TRAVEL_PX = 24
const FAINTEST = 0.2
const SWIPE_MIN_HORIZONTAL_RATIO = 1.5
const SWIPE_DISTANCE = 120
const SWIPE_PAUSE_MS = 250
const MOMENTUM_GAP_MS = 100
const RESISTANCE_AT_THE_ENDS = 3
/** Their frost comes and goes with the list, so its text never waits for the scene to be readable. */
const FROSTED = '.toolbar, .page-frost, .sidebar:not(.floating)'
const FRAME_PROPERTIES = ['--frame-angle', '--glow-top', '--glow-bottom', '--tint', '--tint-middle', '--tint-2']

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name)

export function easeFrom(
  element: Element,
  from: Keyframe,
  duration: '--duration-space' | '--duration-slide' | '--duration-fade',
  to: Keyframe = {}
): void {
  element.animate([from, to], { duration: parseFloat(token(duration)) * 1000, easing: token('--ease') })
}

const placeAway = (away: number, side: number) => ({ opacity: String(1 - (1 - FAINTEST) * away), translate: `${side * TRAVEL_PX * away}px` })

const isSliding = (list: Element) => list.getAnimations().some((animation) => !(animation instanceof CSSAnimation))

function awayOnScreen(list: Element): number {
  const away = (1 - Number(getComputedStyle(list).opacity)) / (1 - FAINTEST)
  return away || isSliding(list) ? away : 1
}

const listsThatChange = (from: Space, to: Space | undefined) =>
  document.querySelectorAll<HTMLElement>(to && from.profileId !== to.profileId ? '.sidebar > :is(.favorites, .scroll)' : '.sidebar > .scroll')

function slideBack(list: HTMLElement, from: { opacity: string; translate: string }): void {
  list.style.opacity = list.style.translate = ''
  easeFrom(list, from, '--duration-slide')
}

function coloursOnScreen() {
  return Array.from(document.querySelectorAll(`.page-index, .sidebar.floating, ${FROSTED}`), (element) => {
    const style = getComputedStyle(element)
    const properties = element.matches(FROSTED) ? ['--tint'] : FRAME_PROPERTIES
    return { element, colours: Object.fromEntries(properties.map((name) => [name, style.getPropertyValue(name)])) }
  })
}

/** Reads what the last space left on screen while rendering, before React and useSpaceTheme change it, so a switch goes on from there. */
export function useSpaceMotion(state: AppState | undefined): void {
  const space = state && activeSpace(state)
  const position = space ? state.spaces.indexOf(space) : 0
  const shown = useRef<{ space: Space; position: number }>(undefined)
  const before = shown.current
  const switching = !!before && !!space && before.space.id !== space.id && !motionReduced()
  const colours = switching ? coloursOnScreen() : []
  const list = switching && document.querySelector('.sidebar > .scroll')
  const away = list ? awayOnScreen(list) : 0
  useLayoutEffect(() => {
    shown.current = space && { space, position }
    if (!switching) return
    for (const { element, colours: from } of colours) easeFrom(element, from, element.matches(FROSTED) ? '--duration-slide' : '--duration-space')
    if (list) for (const changed of listsThatChange(before.space, space)) slideBack(changed, placeAway(away, Math.sign(position - before.position)))
  })
}

/** A trackpad keeps sending wheel events after the fingers lift, so a swipe that switched is spent until they stop. */
export function useSpaceSwipe(state: AppState) {
  const swipe = useRef({ distance: 0, at: 0, spent: false, pause: 0 }).current
  return (event: WheelEvent) => {
    if (Math.abs(event.deltaX) < Math.abs(event.deltaY) * SWIPE_MIN_HORIZONTAL_RATIO) return
    if (event.timeStamp - swipe.at > MOMENTUM_GAP_MS) swipe.spent = false
    swipe.at = event.timeStamp
    if (swipe.spent) return
    swipe.distance += event.deltaX
    const direction = Math.sign(swipe.distance)
    const space = activeSpace(state)
    const next = state.spaces[state.spaces.indexOf(space) + direction]
    const lists = listsThatChange(space, next)
    const away = Math.min(1, Math.abs(swipe.distance) / SWIPE_DISTANCE)
    if (!motionReduced()) for (const list of lists) Object.assign(list.style, placeAway(next ? away : away / RESISTANCE_AT_THE_ENDS, -direction))
    clearTimeout(swipe.pause)
    swipe.pause = window.setTimeout(() => {
      swipe.distance = 0
      for (const list of lists) if (list.style.translate) slideBack(list, { opacity: list.style.opacity, translate: list.style.translate })
    }, SWIPE_PAUSE_MS)
    if (away < 1 || !next) return
    swipe.spent = true
    swipe.distance = 0
    dispatch({ type: 'switchSpaceRelative', delta: direction as 1 | -1 })
  }
}
