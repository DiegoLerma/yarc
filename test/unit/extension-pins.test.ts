import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hiddenPinsFirst, pinnedOf, withPin } from '../../src/shared/extension-pins.ts'

test('pinned extensions come in pin order, only those installed', () => {
  const installed = [
    { id: 'a', name: 'A' },
    { id: 'b', name: 'B' },
    { id: 'c', name: 'C' }
  ]
  assert.deepEqual(
    pinnedOf({ id: 'p', name: 'P', favorites: [], pinnedExtensions: ['c', 'gone', 'a'] }, installed).map((extension) => extension.id),
    ['c', 'a']
  )
  assert.deepEqual(pinnedOf({ id: 'p', name: 'P', favorites: [] }, installed), [])
})

test('pinning appends once and unpinning removes', () => {
  assert.deepEqual(withPin(['a'], 'b', true), ['a', 'b'])
  assert.deepEqual(withPin(['a', 'b'], 'a', true), ['a', 'b'])
  assert.deepEqual(withPin(['a', 'b'], 'a', false), ['b'])
})

test('pins that don’t fit in the address field come first in the list, in pin order, then the rest as installed', () => {
  const installed = ['a', 'b', 'c', 'd'].map((id) => ({ id }))
  assert.deepEqual(hiddenPinsFirst(installed, ['d', 'b', 'gone']).map((extension) => extension.id), ['d', 'b', 'a', 'c'])
  assert.deepEqual(hiddenPinsFirst(installed, []).map((extension) => extension.id), ['a', 'b', 'c', 'd'])
})
