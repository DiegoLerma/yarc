import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GET_STARTED, markGetStartedUsed, stillToStart } from '../../src/shared/get-started.ts'

const newInstall = { isDefaultBrowser: false, spaceCount: 1 }

test('a new install is offered its first two steps', () => {
  assert.deepEqual(stillToStart([], newInstall), ['importArc', 'setDefaultBrowser'])
})

test('a step that was used makes room for the next, until none is left', () => {
  assert.deepEqual(stillToStart(['importArc'], newInstall), ['setDefaultBrowser', 'tour'])
  assert.deepEqual(stillToStart(['importArc', 'tour'], newInstall), ['setDefaultBrowser', 'newSpace'])
  assert.deepEqual(stillToStart([...GET_STARTED], newInstall), [])
})

test('making YARC the default browser is not suggested before the system has said which browser it is', () => {
  assert.ok(!stillToStart(['importArc'], { isDefaultBrowser: undefined, spaceCount: 1 }).includes('setDefaultBrowser'))
})

test('being the default browser and having a second space count, however they came about', () => {
  assert.deepEqual(stillToStart([], { isDefaultBrowser: true, spaceCount: 2 }), ['importArc', 'tour'])
})

test('a suggestion is marked used once, any space counts as switching space, and other commands are not kept', () => {
  const state: { getStartedUsed?: string[] } = {}
  assert.deepEqual(['space3', 'space1', 'togglePin', 'reload', 'tab1'].map((command) => markGetStartedUsed(state, command)), [true, false, true, false, false])
  assert.deepEqual(state.getStartedUsed, ['space1', 'togglePin'])
})
