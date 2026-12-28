import { test } from 'node:test'
import assert from 'node:assert/strict'
import { timeText } from '../../src/renderer/src/time-text.ts'

test('a time in a video reads as minutes and seconds, with hours only once there are any', () => {
  assert.deepEqual([0, 9.9, 724, 2890, 3599, 3600, 4204].map(timeText), ['0:00', '0:09', '12:04', '48:10', '59:59', '1:00:00', '1:10:04'])
})
