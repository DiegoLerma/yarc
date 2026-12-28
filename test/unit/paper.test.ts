import assert from 'node:assert/strict'
import { test } from 'node:test'
import { paperUsedIn } from '../../src/shared/paper.ts'

test('a page is saved on Letter where people print on it, and on A4 everywhere else', () => {
  for (const country of ['US', 'CA', 'MX', 'PH']) assert.equal(paperUsedIn(country), 'Letter', country)
  for (const country of ['NL', 'GB', 'BR', 'JP', 'AU']) assert.equal(paperUsedIn(country), 'A4', country)
})

test('a computer that doesn’t say its country prints on A4', () => {
  assert.equal(paperUsedIn(''), 'A4')
})
