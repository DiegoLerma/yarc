import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { ARC_CLOSES, arcLine, bringLabel, importedLine } from '../../src/shared/onboarding.ts'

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
    assert.equal(importedLine({ spaces: 5, pinnedTabs: 63, bends: 12, browsers: ['Arc'], arc: true }), '5 spaces, 63 pinned tabs, 12 Bends and your history came over from Arc.')
  })

  test('leaves out what there was none of, and names two browsers with an and', () => {
    assert.equal(importedLine({ spaces: 1, pinnedTabs: 0, bends: 0, browsers: ['Arc', 'Chrome'], arc: true }), '1 space and your history came over from Arc and Chrome.')
  })

  test('a fresh start, when nothing was imported', () => {
    assert.equal(importedLine(undefined), 'A fresh start. Your first space is ready.')
  })
})
