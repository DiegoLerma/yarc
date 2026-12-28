import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileNameFrom } from '../../src/shared/file-name.ts'

test('a page’s title is its file’s name, without what a disk refuses in one', () => {
  assert.equal(fileNameFrom('Four days in Lisbon'), 'Four days in Lisbon')
  assert.equal(fileNameFrom('Trains: 08:12 / 09:40?'), 'Trains- 08-12 - 09-40-')
  assert.equal(fileNameFrom('One\nTwo'), 'One-Two')
})

test('a very long title is cut, without breaking a letter or an emoji in two', () => {
  assert.equal(fileNameFrom('⛵'.repeat(200)), '⛵'.repeat(60))
  assert.equal(fileNameFrom('🌊'.repeat(200)), '🌊'.repeat(60))
  assert.ok(Buffer.byteLength(`${fileNameFrom('🌊'.repeat(200))}.html`) <= 255, 'Linux counts bytes, and allows 255')
})

test('a page without a title still gets a name', () => {
  assert.equal(fileNameFrom('  '), 'Page')
})
