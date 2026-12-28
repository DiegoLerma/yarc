import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { TOAST_MS, toastMs } from '../../src/shared/ipc.ts'

describe('A toast stays as long as it takes to read', () => {
  test('a few words stay for the shortest time', () => {
    assert.equal(toastMs('Copied', false), TOAST_MS)
  })

  test('longer text stays longer', () => {
    const shorter = toastMs('Couldn’t load it: the folder has no manifest.json', false)
    const longer = toastMs('Welcome skipped. Bring your tabs over from Arc, Chrome or Zen any time in Settings.', false)
    assert.ok(TOAST_MS < shorter && shorter < longer)
  })

  test('never longer than eight seconds', () => {
    assert.equal(toastMs('word '.repeat(100), false), 8000)
    assert.equal(toastMs('word '.repeat(100), true), 8000)
  })

  test('one with a button stays at least six seconds, to notice and reach it', () => {
    assert.equal(toastMs('Folder deleted', true), 6000)
  })
})
