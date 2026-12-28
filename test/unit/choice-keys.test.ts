import assert from 'node:assert/strict'
import { test } from 'node:test'
import { indexForKey } from '../../src/renderer/src/panels/choice-keys.ts'

test('in a single row every arrow goes one along and round the ends, and Home and End go to them', () => {
  const inRow = (key: string, from: number) => indexForKey(key, from, 3, 3)
  assert.equal(inRow('ArrowRight', 0), 1)
  assert.equal(inRow('ArrowDown', 2), 0)
  assert.equal(inRow('ArrowLeft', 0), 2)
  assert.equal(inRow('ArrowUp', 1), 0)
  assert.equal(inRow('Home', 2), 0)
  assert.equal(inRow('End', 0), 2)
})

test('in a grid Up and Down go a row, and stay put where there is no row that way', () => {
  const inGrid = (key: string, from: number) => indexForKey(key, from, 11, 4)
  assert.equal(inGrid('ArrowDown', 1), 5)
  assert.equal(inGrid('ArrowUp', 9), 5)
  assert.equal(inGrid('ArrowUp', 2), 2)
  assert.equal(inGrid('ArrowDown', 7), 7)
  assert.equal(inGrid('ArrowRight', 3), 4)
  assert.equal(inGrid('ArrowRight', 10), 0)
})

test('one below the other, Up and Down go through them all', () => {
  assert.equal(indexForKey('ArrowDown', 1, 2, 1), 0)
  assert.equal(indexForKey('ArrowUp', 1, 2, 1), 0)
})

test('any other key is left alone', () => {
  assert.equal(indexForKey('Enter', 1, 3, 3), undefined)
  assert.equal(indexForKey('a', 1, 3, 3), undefined)
})
