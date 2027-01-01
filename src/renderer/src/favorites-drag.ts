export interface FavoritesGridMetrics {
  left: number
  top: number
  width: number
  scrollTop: number
  padTop?: number
  gap: number
  tileHeight: number
  columns: number
}

export function favoritesSlotAt(
  metrics: FavoritesGridMetrics,
  count: number,
  point: { x: number; y: number },
  reordering: boolean
): number {
  if (count <= 0) return 0
  const columns = Math.max(1, metrics.columns)
  const cellWidth = Math.max(1, (metrics.width - metrics.gap * (columns - 1)) / columns)
  const stepX = cellWidth + metrics.gap
  const stepY = metrics.tileHeight + metrics.gap
  const relX = Math.max(0, point.x - metrics.left)
  const relY = Math.max(0, point.y - metrics.top) + metrics.scrollTop
  const firstVisibleRow = Math.max(0, Math.floor((metrics.scrollTop - (metrics.padTop ?? 0) + metrics.gap) / stepY))
  const col = Math.min(columns - 1, Math.floor(relX / stepX))
  const row = Math.max(firstVisibleRow, Math.floor(relY / stepY))
  const raw = row * columns + col
  if (reordering) return Math.min(count - 1, raw)
  if (count % columns === 0 && raw === count - 1) {
    const inCellX = relX - col * stepX
    if (inCellX >= cellWidth / 2) return count
  }
  return Math.min(count, raw)
}

export function favoritesVisualOrder(
  count: number,
  draggedIndex: number,
  slot: number | undefined
): { tileOrders: number[]; slotOrder: number | undefined } {
  const tileOrders = Array.from({ length: count }, (_unused, index) => index)
  if (slot === undefined) return { tileOrders, slotOrder: undefined }
  if (draggedIndex < 0) {
    for (let index = 0; index < count; index++) tileOrders[index] = index < slot ? index : index + 1
    return { tileOrders, slotOrder: slot }
  }
  for (let index = 0; index < count; index++) {
    if (index === draggedIndex) tileOrders[index] = slot
    else if (draggedIndex < slot && index > draggedIndex && index <= slot) tileOrders[index] = index - 1
    else if (draggedIndex > slot && index >= slot && index < draggedIndex) tileOrders[index] = index + 1
  }
  return { tileOrders, slotOrder: undefined }
}

export function favoritesDropIndex(draggedIndex: number, slot: number): number {
  if (draggedIndex < 0) return slot
  return slot > draggedIndex ? slot + 1 : slot
}

export function inColumn(column: { left: number; right: number }, x: number): boolean {
  return x >= column.left && x <= column.right
}

export function inColumnAbove(column: { left: number; right: number }, bottom: number, point: { x: number; y: number }): boolean {
  return inColumn(column, point.x) && point.y <= bottom
}
