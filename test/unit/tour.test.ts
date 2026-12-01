import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { afterEvent, previousStep, skipStep, startTour, tourComplete, type TourProgress } from '../../src/shared/tour.ts'

describe('A step ticks itself when the user does it', () => {
  test('doing the step the card shows ticks it and moves the card to the next one', () => {
    assert.deepEqual(afterEvent(startTour(), 'toggleSidebar'), { done: ['peek'], current: 'command' })
  })

  test('doing another step ticks that one and leaves the card where it is', () => {
    assert.deepEqual(afterEvent(startTour(), 'togglePin'), { done: ['pin'], current: 'peek' })
  })

  test('making a split view ticks the split step', () => {
    assert.deepEqual(afterEvent(startTour('split'), 'split').done, ['split'])
  })

  test('anything else changes nothing, and a step ticks only once', () => {
    const pinned = afterEvent(startTour(), 'togglePin')
    assert.equal(afterEvent(pinned, 'reload'), pinned)
    assert.equal(afterEvent(pinned, 'togglePin'), pinned)
  })

  test('the card skips steps already done, going round to the start', () => {
    const littleDone: TourProgress = { done: ['peek', 'little'], current: 'split' }
    assert.deepEqual(afterEvent(littleDone, 'split'), { done: ['peek', 'split', 'little'], current: 'command' })
  })

  test('all five done is the end', () => {
    let progress = startTour()
    for (const event of ['littleArc', 'split', 'togglePin', 'newTab', 'toggleSidebar'] as const) progress = afterEvent(progress, event)
    assert.equal(tourComplete(progress), true)
    assert.deepEqual(progress.done, ['peek', 'command', 'pin', 'split', 'little'])
  })
})

describe('Skip and Back move the card without ticking anything', () => {
  test('Skip goes to the next step not done yet', () => {
    assert.deepEqual(skipStep({ done: ['command'], current: 'peek' }), { done: ['command'], current: 'pin' })
  })

  test('Back goes to the step before, round from the first to the last', () => {
    assert.equal(previousStep(startTour('pin')).current, 'command')
    assert.equal(previousStep(startTour()).current, 'little')
  })
})
