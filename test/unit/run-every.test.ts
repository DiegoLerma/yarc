import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runEvery } from '../../src/main/core/run-every.ts'

test('when saving one thing fails while quitting, everything after it is still saved', () => {
  const saved: string[] = []
  runEvery([
    () => saved.push('bends'),
    () => {
      throw new Error('EBUSY: resource busy or locked, open state.json.tmp')
    },
    () => saved.push('session cookies')
  ])
  assert.deepEqual(saved, ['bends', 'session cookies'])
})
