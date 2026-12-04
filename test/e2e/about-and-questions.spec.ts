import { expect, test } from '@playwright/test'
import { answerQuestion, app, dispatch, mod, openTab, overlay, question, sidebar, space, state, toasts, useApp } from './app'

useApp()

// The window's own state only carries the archive while the Library shows it.
const archived = () => app.evaluate(() => (globalThis as any).arcBrowser.store.state.archive.length as number)

test('a button’s hint in the sidebar names the keys its command has now', async () => {
  const keys = mod === 'meta' ? ['Cmd+J', '⌘J'] : ['Ctrl+J', 'Ctrl+J']
  await expect((await sidebar()).getByTitle(/^Toggle sidebar \(.+S\)$/)).toBeVisible()

  await dispatch({ type: 'settings', patch: { shortcuts: { toggleSidebar: [keys[0]] } } })

  await expect((await sidebar()).getByTitle(`Toggle sidebar (${keys[1]})`)).toBeVisible()
})

test('About says which YARC this is, and shows where its log is kept', async () => {
  // A test can't open the file manager, so note what YARC would show in it.
  await app.evaluate(({ shell }) => {
    ;(globalThis as any).shownInFolder = []
    shell.showItemInFolder = (path: string) => void (globalThis as any).shownInFolder.push(path)
  })
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'about' } })
  const about = (await overlay()).locator('.set-about')
  await expect(about).toContainText(/Version \d|Development build/)

  await about.getByRole('button', { name: 'Show the log file' }).click()

  await expect.poll(() => app.evaluate(() => (globalThis as any).shownInFolder.map((path: string) => path.split(/[\\/]/).pop()))).toEqual(['main.log'])
})

test('clearing the archive asks first: Cancel keeps it, Clear empties it', async () => {
  const id = await openTab('/read-later')
  await dispatch({ type: 'close', id })
  expect(await archived()).toBe(1)
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'archive' } })
  const clear = (await overlay()).getByRole('button', { name: /^Clear/ })

  await clear.click()
  await expect(await question()).toContainText('Clear the archive?')
  await answerQuestion('Cancel')
  expect(await archived(), 'the question was answered with Cancel').toBe(1)

  await clear.click()
  await answerQuestion('Clear')
  await expect.poll(archived).toBe(0)
})

test('deleting a space from its editor asks first, and closes the editor once it is deleted', async () => {
  await dispatch({ type: 'createSpace', name: 'Work', color: '#7c6cf2' })
  const work = (await state()).spaces.find((candidate) => candidate.name === 'Work')!
  await dispatch({ type: 'overlay', mode: { kind: 'space-editor', spaceId: work.id } })

  await (await overlay()).getByRole('button', { name: /^Delete/ }).click()
  await expect(await question()).toContainText('Delete the space “Work”?')
  await answerQuestion('Delete')

  await expect.poll(async () => (await state()).spaces.map((candidate) => candidate.name)).not.toContain('Work')
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.overlayMode.kind)).toBe('none')
  expect((await space()).name).not.toBe('Work')
})

test('Esc on a question means Cancel, and nothing is deleted', async () => {
  const id = await openTab('/read-later')
  await dispatch({ type: 'close', id })
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'archive' } })
  await (await overlay()).getByRole('button', { name: /^Clear/ }).click()
  const card = await question()
  await expect(card.getByRole('button', { name: 'Cancel' })).toBeFocused()

  await card.press('Escape')

  await expect(card).toHaveCount(0)
  expect(await archived()).toBe(1)
})

test('when the question’s card stops working, nothing is deleted, YARC says so, and the next question works', async () => {
  const id = await openTab('/read-later')
  await dispatch({ type: 'close', id })
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'archive' } })
  const clear = (await overlay()).getByRole('button', { name: /^Clear/ })
  await clear.click()
  await expect(await question()).toContainText('Clear the archive?')

  // The card's process is ended from outside, as a crash would end it.
  await app.evaluate(() => void process.kill((globalThis as any).arcBrowser.window.questions.view.webContents.getOSProcessId(), 'SIGKILL'))

  await expect((await toasts()).locator('.toast', { hasText: 'couldn’t ask its question' })).toBeVisible()
  expect(await archived()).toBe(1)
  await clear.click()
  await answerQuestion('Clear')
  await expect.poll(archived).toBe(0)
})
