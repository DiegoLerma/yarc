import { motionReduced } from './api'
import { rowMoves, type RowPlaces } from './row-moves'
import { easeFrom } from './space-motion'

const MOVED_BY_HAND = ['wheel', 'dragstart', 'drag', 'drop', 'dragend'] as const
const HAND_PAUSE_MS = 250
let lastMovedByHand = -Infinity
for (const type of MOVED_BY_HAND) document.addEventListener(type, () => (lastMovedByHand = performance.now()), { passive: true, capture: true })
const isMovedByHand = (): boolean => performance.now() - lastMovedByHand < HAND_PAUSE_MS

const isRow = (node: Node): boolean => node instanceof Element && node.matches('.row, .children, .folder-note')

function placesIn(list: HTMLElement): RowPlaces<HTMLElement> {
  const { scrollTop, clientHeight, offsetTop } = list
  const rows = list.querySelectorAll<HTMLElement>('.row, .divider, .folder-note')
  return { scrolled: scrollTop, height: clientHeight, topsInList: new Map(Array.from(rows, (row) => [row, row.offsetTop - offsetTop])) }
}

const isSameSpace = (before: RowPlaces<HTMLElement>, after: RowPlaces<HTMLElement>): boolean =>
  [...before.topsInList.keys()].some((row) => after.topsInList.has(row) && row.matches('.row:not(.newtab)'))

export function easeRows(list: HTMLElement): void {
  let places = placesIn(list)
  let pointerY = NaN
  list.addEventListener('scroll', () => (places.scrolled = list.scrollTop), { passive: true })
  list.addEventListener('pointermove', (event) => (pointerY = event.clientY), { passive: true })
  list.addEventListener('pointerleave', () => (pointerY = NaN))

  const changes = new MutationObserver((mutations) => {
    if (!mutations.some(({ addedNodes, removedNodes }) => [...addedNodes, ...removedNodes].some(isRow))) return
    const before = places
    places = placesIn(list)
    if (motionReduced() || isMovedByHand() || !isSameSpace(before, places)) return
    const { slides, added } = rowMoves(before, places)
    const pointedAt = pointerY - list.getBoundingClientRect().top + places.scrolled
    for (const [row, distance] of slides) {
      const top = places.topsInList.get(row)!
      const underPointer = pointedAt >= top && pointedAt < top + row.offsetHeight
      if (underPointer) for (const animation of row.getAnimations()) animation.finish()
      const moving = underPointer ? row.querySelectorAll(':scope > :not(.close)') : [row]
      for (const element of moving) easeFrom(element, { translate: `0 ${distance}px`, composite: 'add' }, '--duration-slide')
    }
    for (const row of added) easeFrom(row, { opacity: 0 }, '--duration-fade')
  })
  changes.observe(list, { childList: true, subtree: true })
}
