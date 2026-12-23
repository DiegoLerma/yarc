import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stillToStart } from '../../src/shared/get-started.ts'

const newInstall = { isDefaultBrowser: false, spaceCount: 1 }

test('a new install is offered all four, in order', () => {
  assert.deepEqual(stillToStart([], newInstall), ['importArc', 'setDefaultBrowser', 'tour', 'newSpace'])
})

test('a suggestion that was used is not offered again', () => {
  assert.deepEqual(stillToStart(['importArc', 'tour'], newInstall), ['setDefaultBrowser', 'newSpace'])
})

test('making YARC the default browser is not suggested before the system has said which browser it is', () => {
  assert.ok(!stillToStart(['importArc'], { isDefaultBrowser: undefined, spaceCount: 1 }).includes('setDefaultBrowser'))
})

test('being the default browser and having a second space count, however they came about', () => {
  assert.deepEqual(stillToStart([], { isDefaultBrowser: true, spaceCount: 2 }), ['importArc', 'tour'])
})
