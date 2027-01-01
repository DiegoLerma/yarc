import assert from 'node:assert/strict'
import { test } from 'node:test'
import { favoritesDropIndex, favoritesSlotAt, favoritesVisualOrder, inColumn, inColumnAbove, type FavoritesGridMetrics } from '../../src/renderer/src/favorites-drag.ts'

const grid = (overrides: Partial<FavoritesGridMetrics> = {}): FavoritesGridMetrics => ({
  left: 10,
  top: 90,
  width: 244,
  scrollTop: 0,
  gap: 8,
  tileHeight: 48,
  columns: 3,
  ...overrides
})

/** Mirrors src/main/features/tabs.ts:move() for favorites so unit tests verify the real landing order. */
function applyFavoritesMove(favorites: string[], id: string, toIndex: number): string[] {
  const next = [...favorites]
  const from = next.indexOf(id)
  let index = toIndex
  if (from >= 0) {
    if (from < toIndex) index -= 1
    next.splice(from, 1)
  }
  next.splice(Math.max(0, Math.min(index, next.length)), 0, id)
  return next
}

test('inserting a tab into a partially filled row picks the cell under the pointer or the end slot', () => {
  const metrics = grid()
  // 3 columns: cellWidth = (244 - 16) / 3 = 76, stepX = 84; cols at left 10, 94, 178
  assert.equal(favoritesSlotAt(metrics, 1, { x: 40, y: 110 }, false), 0)
  assert.equal(favoritesSlotAt(metrics, 1, { x: 120, y: 110 }, false), 1)
  assert.equal(favoritesSlotAt(metrics, 1, { x: 210, y: 110 }, false), 1)

  assert.equal(favoritesSlotAt(metrics, 2, { x: 40, y: 110 }, false), 0)
  assert.equal(favoritesSlotAt(metrics, 2, { x: 120, y: 110 }, false), 1)
  assert.equal(favoritesSlotAt(metrics, 2, { x: 210, y: 110 }, false), 2)
})

test('inserting into a full row opens the last slot when past the midpoint of the final tile or on the next row', () => {
  const metrics = grid()
  // 3 favorites fill row 0; tile 2 spans x = 178..254, midpoint = 216
  assert.equal(favoritesSlotAt(metrics, 3, { x: 40, y: 110 }, false), 0)
  assert.equal(favoritesSlotAt(metrics, 3, { x: 120, y: 110 }, false), 1)
  assert.equal(favoritesSlotAt(metrics, 3, { x: 195, y: 110 }, false), 2)
  assert.equal(favoritesSlotAt(metrics, 3, { x: 225, y: 110 }, false), 3)
  assert.equal(favoritesSlotAt(metrics, 3, { x: 40, y: 165 }, false), 3)
})

test('reordering an existing favorite stays within existing slots and never adds a phantom trailing slot', () => {
  const metrics = grid()
  assert.equal(favoritesSlotAt(metrics, 3, { x: 225, y: 110 }, true), 2)
  assert.equal(favoritesSlotAt(metrics, 3, { x: 40, y: 170 }, true), 2)
  assert.equal(favoritesSlotAt(metrics, 4, { x: 40, y: 160 }, true), 3)
  assert.equal(favoritesSlotAt(metrics, 4, { x: 210, y: 160 }, true), 3)
})

test('overshooting above a scrolled favorites grid targets the first visible row rather than a hidden row above it', () => {
  const scrolled = grid({ scrollTop: 56, padTop: 4 })
  // One full row (48 + 8 = 56px) is scrolled out of sight; visible top row starts at index 3.
  assert.equal(favoritesSlotAt(scrolled, 6, { x: 40, y: 95 }, false), 3)
  assert.equal(favoritesSlotAt(scrolled, 6, { x: 40, y: 40 }, false), 3)
  assert.equal(favoritesSlotAt(scrolled, 6, { x: 120, y: 0 }, false), 4)
  assert.equal(favoritesSlotAt(scrolled, 6, { x: 195, y: 0 }, false), 5)
  assert.equal(favoritesSlotAt(scrolled, 6, { x: 225, y: 0 }, false), 6)
  assert.equal(favoritesSlotAt(scrolled, 6, { x: 225, y: 0 }, true), 5)

  // With padTop=4, tileHeight=48, gap=8: row 0 ends at y=52, so scrollTop=54 leaves only the gap and row 1 visible, while scrollTop=51 still shows 1px of row 0.
  assert.equal(favoritesSlotAt(grid({ scrollTop: 54, padTop: 4 }), 6, { x: 40, y: 0 }, false), 3)
  assert.equal(favoritesSlotAt(grid({ scrollTop: 52, padTop: 4 }), 6, { x: 40, y: 0 }, false), 3)
  assert.equal(favoritesSlotAt(grid({ scrollTop: 51, padTop: 4 }), 6, { x: 40, y: 0 }, false), 0)
})

test('visual order opens a gap for incoming tabs and shifts neighbors cleanly when reordering a favorite', () => {
  assert.deepEqual(favoritesVisualOrder(3, -1, undefined), { tileOrders: [0, 1, 2], slotOrder: undefined })
  assert.deepEqual(favoritesVisualOrder(3, -1, 1), { tileOrders: [0, 2, 3], slotOrder: 1 })
  assert.deepEqual(favoritesVisualOrder(3, -1, 3), { tileOrders: [0, 1, 2], slotOrder: 3 })

  // Move index 0 to index 2 -> neighbors 1 and 2 shift left to 0 and 1
  assert.deepEqual(favoritesVisualOrder(4, 0, 2), { tileOrders: [2, 0, 1, 3], slotOrder: undefined })
  // Move index 3 to index 1 -> neighbors 1 and 2 shift right to 2 and 3
  assert.deepEqual(favoritesVisualOrder(4, 3, 1), { tileOrders: [0, 2, 3, 1], slotOrder: undefined })
  // Same slot -> unchanged
  assert.deepEqual(favoritesVisualOrder(4, 1, 1), { tileOrders: [0, 1, 2, 3], slotOrder: undefined })
})

test('favoritesDropIndex lands every insertion and reorder in the exact visual slot', () => {
  const start = ['a', 'b', 'c', 'd']
  for (let slot = 0; slot <= start.length; slot++) {
    const landed = applyFavoritesMove(start, 'new', favoritesDropIndex(-1, slot))
    assert.equal(landed.indexOf('new'), slot)
  }
  for (let from = 0; from < start.length; from++) {
    for (let slot = 0; slot < start.length; slot++) {
      const id = start[from]
      const landed = applyFavoritesMove(start, id, favoritesDropIndex(from, slot))
      assert.equal(landed.indexOf(id), slot)
    }
  }
})

test('column hit checks stay inside the sidebar column and above the given edge', () => {
  const leftSidebar = { left: 0, right: 260 }
  const rightSidebar = { left: 740, right: 1000 }
  assert.equal(inColumn(leftSidebar, 120), true)
  assert.equal(inColumn(leftSidebar, 261), false)
  assert.equal(inColumnAbove(leftSidebar, 90, { x: 120, y: 12 }), true)
  assert.equal(inColumnAbove(leftSidebar, 90, { x: 120, y: 95 }), false)
  assert.equal(inColumnAbove(rightSidebar, 90, { x: 800, y: 12 }), true)
  assert.equal(inColumnAbove(rightSidebar, 90, { x: 400, y: 12 }), false)
})
