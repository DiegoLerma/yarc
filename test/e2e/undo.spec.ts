import { expect, test } from '@playwright/test'
import { app, base, dispatch, mod, openTab, pageHasClosed, pageWithUrl, pressInActiveTab, space, state, toasts, useApp } from './app'

useApp()

const todayUrls = async () => (await space()).today.map((tab) => tab.url.replace(base, ''))
const archivedUrls = () => app.evaluate(() => (globalThis as any).arcBrowser.store.state.archive.map((tab: { url: string }) => tab.url))
// Playwright's synthetic keys skip Electron's before-input-event, so send real input events.
const pressUndoInSidebar = () =>
  app.evaluate((_electron, held) => {
    const sidebar = (globalThis as any).arcBrowser.window.ui
    sidebar.focus()
    sidebar.sendInputEvent({ type: 'keyDown', keyCode: 'Z', modifiers: [held] })
    sidebar.sendInputEvent({ type: 'keyUp', keyCode: 'Z', modifiers: [held] })
  }, mod)

test('a closed tab can be brought back with Undo: it returns to its place, selected, and leaves the archive', async () => {
  await openTab('/one')
  const two = await openTab('/two')
  await openTab('/three')
  await dispatch({ type: 'activate', id: two })
  await dispatch({ type: 'close', id: two })
  expect(await todayUrls()).toEqual(['/three', '/one'])

  await dispatch({ type: 'command', id: 'undoSidebar' })

  expect(await todayUrls()).toEqual(['/three', '/two', '/one'])
  expect((await space()).activeItemId).toBe(two)
  expect(await archivedUrls()).toEqual([])
})

test('clearing Today keeps the active tab on the first pass, clears it on the second, and Undo restores each step', async () => {
  await openTab('/one')
  await openTab('/two')
  const three = await openTab('/three')
  await dispatch({ type: 'clearToday' })
  expect(await todayUrls()).toEqual(['/three'])
  expect((await space()).activeItemId).toBe(three)

  const firstToast = (await toasts()).locator('.toast', { hasText: 'Kept 1 tab in use · Clear again to close it' })
  await firstToast.getByRole('button', { name: 'Undo' }).click()

  await expect.poll(todayUrls).toEqual(['/three', '/two', '/one'])
  expect((await space()).activeItemId).toBe(three)

  await dispatch({ type: 'clearToday' })
  expect(await todayUrls()).toEqual(['/three'])
  await dispatch({ type: 'clearToday' })
  expect(await todayUrls()).toEqual([])

  const secondToast = (await toasts()).locator('.toast', { hasText: 'Today cleared' })
  await expect(secondToast).toHaveCount(1)
  await secondToast.getByRole('button', { name: 'Undo' }).click()

  await expect.poll(todayUrls).toEqual(['/three'])
  expect((await space()).activeItemId).toBe(three)
})

test('undoing a closed background tab puts it back without stealing focus from the active tab', async () => {
  const one = await openTab('/one')
  const two = await openTab('/two')
  await dispatch({ type: 'close', id: one })
  expect(await todayUrls()).toEqual(['/two'])
  expect((await space()).activeItemId).toBe(two)

  await dispatch({ type: 'command', id: 'undoSidebar' })

  expect(await todayUrls()).toEqual(['/two', '/one'])
  expect((await space()).activeItemId).toBe(two)
})

test('Ctrl/Cmd+Z in the sidebar takes back the last change there, one change at a time', async () => {
  const one = await openTab('/one')
  await openTab('/two')
  await openTab('/three')
  await dispatch({ type: 'move', id: one, to: { section: 'today', index: 0 } })
  await dispatch({ type: 'togglePin', id: one })
  expect(await todayUrls()).toEqual(['/three', '/two'])

  await pressUndoInSidebar()
  await expect.poll(todayUrls, 'the tab is unpinned again').toEqual(['/one', '/three', '/two'])

  await pressUndoInSidebar()
  await expect.poll(todayUrls, 'and back at the bottom').toEqual(['/three', '/two', '/one'])
})

test('a tab closed with Ctrl/Cmd+W comes back with Undo', async () => {
  await openTab('/one')
  await openTab('/two')
  await pressInActiveTab('W', [mod])
  await expect.poll(todayUrls).toEqual(['/one'])

  await dispatch({ type: 'command', id: 'undoSidebar' })

  expect(await todayUrls()).toEqual(['/two', '/one'])
})

test('a closed tab brought back with Undo can still go back to the page before it', async () => {
  const id = await openTab('/first')
  const closedPage = await pageWithUrl('/first')
  await closedPage.locator('#same').click()
  await expect.poll(async () => (await state()).live[id]).toMatchObject({ url: `${base}/next-first`, loading: false })
  await dispatch({ type: 'close', id })

  await dispatch({ type: 'command', id: 'undoSidebar' })
  await pageHasClosed(closedPage)
  await expect((await pageWithUrl('/next-first')).locator('h1')).toHaveText('next-first')
  await dispatch({ type: 'back' })

  await expect((await pageWithUrl('/first')).locator('h1')).toHaveText('first')
})
