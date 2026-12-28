import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AppState, Space } from '../../src/shared/types.ts'
import { windowTitle } from '../../src/shared/window-title.ts'

const space = (activeItemId?: string): Space => ({
  id: 'work',
  name: 'Work',
  color: '#fff',
  profileId: 'default',
  pinned: [{ kind: 'canvas', id: 'plan', name: 'Launch plan', lastActive: 0 }],
  today: [
    { id: 'news', url: 'https://news.example', title: 'Old headline', lastActive: 0 },
    { id: 'mail', url: 'https://mail.example', title: 'Inbox (3)', savedTitle: 'Mail', lastActive: 0 }
  ],
  splits: [],
  activeItemId
})

const titleShowing = (activeItemId?: string, changes: Partial<AppState> = {}): string =>
  windowTitle({ profiles: [], spaces: [space(activeItemId)], live: { news: { title: 'New headline' } }, platform: 'win32', ...changes } as unknown as AppState, space(activeItemId))

test('a window is called what it shows: the page, a tab by the name you gave it, a canvas, or else the space', () => {
  assert.equal(titleShowing('news'), 'New headline – YARC')
  assert.equal(titleShowing('mail'), 'Mail – YARC')
  assert.equal(titleShowing('plan'), 'Launch plan – YARC')
  assert.equal(titleShowing(), 'Work – YARC')
})

test('on a Mac the title is only the name, as the system shows the app beside it', () => {
  assert.equal(titleShowing('news', { platform: 'darwin' }), 'New headline')
})

test('an incognito window never says which page it shows', () => {
  assert.equal(titleShowing('news', { incognito: true }), 'YARC Incognito')
})
