import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nextZoom } from '../../src/main/features/zoom-steps.ts'

const zoomSteps = (from: number, delta: 1 | -1, times: number) => {
  const seen = [from]
  for (let time = 0; time < times; time++) seen.push(nextZoom(seen.at(-1)!, delta))
  return seen
}

test('zooming in and out goes through the percentages other browsers use, and stops at 500% and 25%', () => {
  assert.deepEqual(zoomSteps(100, 1, 10), [100, 110, 125, 150, 175, 200, 250, 300, 400, 500, 500])
  assert.deepEqual(zoomSteps(100, -1, 8), [100, 90, 80, 75, 67, 50, 33, 25, 25])
})

test('a page zoomed to a size in between goes to the next one in that direction', () => {
  assert.equal(nextZoom(130, 1), 150)
  assert.equal(nextZoom(130, -1), 125)
  assert.equal(nextZoom(516, 1), 516)
  assert.equal(nextZoom(516, -1), 500)
})

test('resetting goes back to 100% from any size', () => {
  for (const percent of [25, 100, 130, 500]) assert.equal(nextZoom(percent, 0), 100)
})
