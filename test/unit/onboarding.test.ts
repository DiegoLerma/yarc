import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { ARC_CLOSES, arcLine, bringLabel, importedLine, importProblemLines, type ImportSummary } from '../../src/shared/onboarding.ts'

const imported = (what: Partial<ImportSummary>): ImportSummary => ({ spaces: 1, pinnedTabs: 0, bends: 0, history: false, browsers: ['Arc'], arc: true, failedBrowsers: [], browsersWithUnreadHistory: [], ...what })

describe('Changing ships? names what its button does', () => {
  test('it counts the browsers that are ticked', () => {
    assert.equal(bringLabel(2), 'Bring 2 Aboard')
  })

  test('with nothing ticked it just goes on', () => {
    assert.equal(bringLabel(0), 'Continue')
  })
})

describe('The Arc line changes the day Arc closes', () => {
  const day = 24 * 60 * 60 * 1000

  test('before 22 December it says when Arc goes down', () => {
    assert.match(arcLine(ARC_CLOSES - day), /goes down on 22 December/)
  })

  test('from 22 December it says Arc has closed', () => {
    assert.match(arcLine(ARC_CLOSES), /^Arc has closed\./)
  })
})

describe('All aboard says what came over', () => {
  test('counts, history and the browsers it came from', () => {
    assert.equal(importedLine(imported({ spaces: 5, pinnedTabs: 63, bends: 12, history: true })), '5 spaces, 63 pinned tabs, 12 Bends and your history came over from Arc.')
  })

  test('leaves out what there was none of, and names two browsers with an and', () => {
    assert.equal(importedLine(imported({ history: true, browsers: ['Arc', 'Chrome'] })), '1 space and your history came over from Arc and Chrome.')
  })

  test('history only when some came', () => {
    assert.equal(importedLine(imported({ spaces: 0, bends: 12 })), '12 Bends came over from Arc.')
  })

  test('a fresh start, when nothing was imported or nothing came', () => {
    assert.equal(importedLine(undefined), 'A fresh start. Your first space is ready.')
    assert.equal(importedLine(imported({ spaces: 0 })), 'A fresh start. Your first space is ready.')
  })

  test('which browser or history didn’t come, and how to get it', () => {
    assert.deepEqual(importProblemLines(imported({ failedBrowsers: ['Zen'], browsersWithUnreadHistory: ['Chrome'] })), [
      'Zen couldn’t be imported. Quit Zen, then try again in Settings › Import & Export.',
      'Chrome’s history couldn’t be read. Quit Chrome, then import it again in Settings › Import & Export.'
    ])
  })
})
