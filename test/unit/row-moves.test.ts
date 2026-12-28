import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rowMoves } from '../../src/renderer/src/row-moves.ts'

const ROW_AND_GAP = 42
const list = (names: string, { scrolled = 0, height = 300 } = {}) => ({ scrolled, height, topsInList: new Map(Array.from(names, (name, index) => [name, index * ROW_AND_GAP])) })

test('closing a tab brings only the rows under it up, by one row', () => {
  assert.deepEqual(rowMoves(list('abcd'), list('acd')), {
    slides: new Map([
      ['c', ROW_AND_GAP],
      ['d', ROW_AND_GAP]
    ]),
    added: []
  })
})

test('a new tab pushes the rows under it down and is the only new one', () => {
  assert.deepEqual(rowMoves(list('ab'), list('nab')), {
    slides: new Map([
      ['a', -ROW_AND_GAP],
      ['b', -ROW_AND_GAP]
    ]),
    added: ['n']
  })
})

test('with hundreds of tabs only the rows you see move, and none comes from farther than the list is high', () => {
  const names = Array.from({ length: 300 }, (_unused, index) => String.fromCharCode(1000 + index)).join('')
  const remaining = names.slice(290)

  const { slides } = rowMoves(list(names), list(remaining))
  assert.equal(slides.size, 8)
  assert.deepEqual(new Set(slides.values()), new Set([300]))

  assert.equal(rowMoves(list(names), list(names.slice(1))).slides.size, 8)
})

test('a tab closed at the end of a scrolled list lets the rows above it down', () => {
  const { slides } = rowMoves(list('abcdefghij', { scrolled: 120 }), list('abcdefghi', { scrolled: 78 }))

  assert.equal(slides.get('d'), -ROW_AND_GAP)
  assert.equal(slides.get('i'), -ROW_AND_GAP)
})

test('nothing moves in a scrolled list when a tab opens above what you see', () => {
  assert.deepEqual(rowMoves(list('abcdefghijkl', { scrolled: 100 }), list('nabcdefghijkl', { scrolled: 100 })), { slides: new Map(), added: [] })
})
