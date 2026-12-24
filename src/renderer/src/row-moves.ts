export interface RowPlaces<Row> {
  scrolled: number
  height: number
  topsInList: Map<Row, number>
}

const ROW_HEIGHT = 40

/** Chromium holds a scrolled list still when something above what you see comes or goes. */
function heldStill<Row>(before: RowPlaces<Row>, after: RowPlaces<Row>): boolean {
  const firstInView = [...before.topsInList].find(([row, top]) => top >= before.scrolled && after.topsInList.has(row))
  return before.scrolled > 0 && !!firstInView && after.topsInList.get(firstInView[0]) !== firstInView[1]
}

/** How far away each row in view was, and which rows are new there. */
export function rowMoves<Row>(before: RowPlaces<Row>, after: RowPlaces<Row>): { slides: Map<Row, number>; added: Row[] } {
  const slides = new Map<Row, number>()
  const added: Row[] = []
  if (heldStill(before, after)) return { slides, added }
  const inView = (place: number): boolean => place > -ROW_HEIGHT && place < after.height
  for (const [row, top] of after.topsInList) {
    const place = top - after.scrolled
    const topBefore = before.topsInList.get(row)
    if (topBefore === undefined) {
      if (inView(place)) added.push(row)
      continue
    }
    const placeBefore = topBefore - before.scrolled
    if (place === placeBefore || !(inView(place) || inView(placeBefore))) continue
    slides.set(row, Math.max(-after.height, Math.min(after.height, placeBefore - place)))
  }
  return { slides, added }
}
