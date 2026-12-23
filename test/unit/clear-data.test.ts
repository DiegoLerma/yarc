import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rangeStart } from '../../src/shared/clear-data.ts'

test('a range starts an hour ago, at midnight, a week ago or at the very beginning', () => {
  const now = new Date(2026, 11, 23, 14, 30).getTime()
  assert.equal(rangeStart('hour', now), new Date(2026, 11, 23, 13, 30).getTime())
  assert.equal(rangeStart('day', now), new Date(2026, 11, 23).getTime())
  assert.equal(rangeStart('week', now), new Date(2026, 11, 16, 14, 30).getTime())
  assert.equal(rangeStart('all', now), 0)
})
