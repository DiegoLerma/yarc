import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { Perf, perf, timed } from '../../src/main/core/perf.ts'

function perfWithClock(): { measured: Perf; wait: (milliseconds: number) => void } {
  let time = 0
  return { measured: new Perf(() => time), wait: (milliseconds) => (time += milliseconds) }
}

describe('measuring speed', () => {
  test('without the flag nothing is measured, and the work still runs', () => {
    assert.equal(perf, undefined)
    assert.equal(
      timed('search', () => 'results'),
      'results'
    )
  })

  test('a startup step is marked once, at the time it first happened', () => {
    const { measured, wait } = perfWithClock()
    wait(120)
    measured.mark('window shown')
    wait(300)
    measured.mark('window shown')
    assert.deepEqual(measured.report().marks, { 'window shown': 120 })
  })

  test('repeated work is counted, added up, and its slowest run kept', () => {
    const { measured, wait } = perfWithClock()
    for (const duration of [4, 30, 6]) {
      const done = measured.stopwatch('emit')
      wait(duration)
      done()
    }
    assert.deepEqual(measured.report().tallies, { 'emit ms': { count: 3, total: 40, max: 30 } })
  })

  test('starting a new measurement forgets the counts and keeps the startup marks', () => {
    const { measured } = perfWithClock()
    measured.mark('app ready')
    measured.add('state.json bytes', 2048)
    measured.resetTallies()
    assert.deepEqual(measured.report(), { marks: { 'app ready': 0 }, tallies: {} })
  })
})
