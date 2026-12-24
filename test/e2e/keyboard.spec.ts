// Which part of the window has the keyboard, and what its keys do while a panel is in front.
import { expect, test } from '@playwright/test'
import { activeTabId, app, closeOverlay, dispatch, mod, openCommandBar, openTab, overlay, overlayKind, pressInFocusedView, sidebar, space, state, toasts, useApp } from './app'

useApp()

// As if the user were in YARC: the test window needn't be the foreground app.
test.beforeEach(() => app.evaluate(() => ((globalThis as any).arcBrowser.window.win.isFocused = () => true)))

const pageHasKeyboard = () => app.evaluate(() => !!(globalThis as any).arcBrowser.activeTab()?.wc.isFocused())

async function openTabWithKeyboard(path: string): Promise<string> {
  const id = await openTab(path)
  await expect.poll(pageHasKeyboard, 'the page has the keyboard').toBe(true)
  return id
}

async function newTabShortcutWorks(): Promise<void> {
  await expect.poll(() => pressInFocusedView('T', [mod]), 'something in the window has the keyboard').toBe(true)
  await expect.poll(overlayKind).toBe('command')
  await closeOverlay()
}

test('shortcuts go on working on the start page, in a space whose last tab was closed and in an empty space', async () => {
  const tab = await openTabWithKeyboard('/one')
  await dispatch({ type: 'showStart' })
  await expect((await sidebar()).locator('.start-surface')).toBeVisible()
  await newTabShortcutWorks()

  await dispatch({ type: 'activate', id: tab })
  await expect.poll(pageHasKeyboard).toBe(true)
  await pressInFocusedView('W', [mod])
  await expect.poll(async () => (await space()).today).toEqual([])
  await newTabShortcutWorks()

  await openTabWithKeyboard('/two')
  await dispatch({ type: 'createSpace', name: 'Empty', color: '#3fa7d6' })
  expect((await space()).activeItemId).toBeUndefined()
  await newTabShortcutWorks()
})

test('shortcuts go on working on a page that can’t be found and on one that crashed', async () => {
  const problem = (await sidebar()).getByRole('alert')
  await openTab('http://nowhere.test/')
  await expect(problem).toBeVisible()
  await newTabShortcutWorks()

  const id = await openTabWithKeyboard('/one')
  await app.evaluate((_electron, tabId) => void process.kill((globalThis as any).arcBrowser.live.get(tabId).wc.getOSProcessId(), 'SIGKILL'), id)
  await expect(problem.getByRole('heading')).toHaveText('This page stopped working')
  await dispatch({ type: 'zoom', delta: 1 })
  await newTabShortcutWorks()
})

test('the page has the keyboard again after Undo on a toast, and after a command from the command bar', async () => {
  const tab = await openTabWithKeyboard('/one')
  await dispatch({ type: 'newFolder' })
  await dispatch({ type: 'deleteFolder', id: (await space()).pinned[0].id })
  const toast = (await toasts()).locator('.toast', { hasText: 'Folder deleted' })
  const giveToastTheKeyboard = () =>
    app.evaluate(() => {
      const toastPage = (globalThis as any).arcBrowser.window.toasts.view.webContents
      toastPage.focus()
      return toastPage.isFocused()
    })
  await expect.poll(giveToastTheKeyboard, 'as a click on it does').toBe(true)
  await toast.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(async () => (await space()).pinned.length).toBe(1)
  await expect.poll(pageHasKeyboard).toBe(true)

  const input = (await openCommandBar()).locator('.command input')
  await input.fill('Zoom In')
  await input.press('Enter')
  await expect.poll(async () => (await state()).live[tab].zoom).toBeGreaterThan(0)
  await expect.poll(pageHasKeyboard).toBe(true)
})

test('with Settings in front, Close Tab closes Settings, and the shortcuts that change the tab behind it do nothing', async () => {
  const first = await openTab('/one')
  const second = await openTabWithKeyboard('/two')
  await dispatch({ type: 'overlay', mode: { kind: 'settings' } })
  const settings = (await overlay()).getByRole('tablist', { name: 'Settings' })
  await expect(settings).toBeVisible()

  await pressInFocusedView('D', [mod])
  await pressInFocusedView('=', [mod])
  await pressInFocusedView('1', [mod])
  await pressInFocusedView('W', [mod])

  await expect(settings).toBeHidden()
  expect(await activeTabId()).toBe(second)
  expect((await space()).today.map((tab) => tab.id)).toEqual([second, first])
  expect((await state()).live[second].zoom).toBe(0)
  await expect.poll(pageHasKeyboard).toBe(true)
  await pressInFocusedView('W', [mod])
  await expect.poll(async () => (await space()).today.map((tab) => tab.id)).toEqual([first])
})

test('Close Tab takes back a command bar opened by mistake, and closes the tab while the find bar is open', async () => {
  const tab = await openTabWithKeyboard('/one')
  await openCommandBar()
  await pressInFocusedView('W', [mod])
  await expect.poll(overlayKind).toBe('none')
  expect(await activeTabId()).toBe(tab)

  await expect.poll(pageHasKeyboard).toBe(true)
  await pressInFocusedView('F', [mod])
  await expect((await overlay()).getByPlaceholder('Find in page')).toBeFocused()
  await pressInFocusedView('W', [mod])
  await expect.poll(async () => (await space()).today).toEqual([])
})

test('Find in the Library goes to the search field of the list it shows', async () => {
  await openTab('/one')
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'history' } })
  const library = await overlay()
  const search = library.getByPlaceholder('Search history')
  await search.fill('one')
  await library.getByRole('tab', { name: 'History' }).focus()

  await pressInFocusedView('F', [mod])

  await expect(search).toBeFocused()
  expect(await search.evaluate((field: HTMLInputElement) => field.value.slice(field.selectionStart!, field.selectionEnd!)), 'typing replaces the last search').toBe('one')
  expect(await overlayKind()).toBe('library')
})

test('Escape with a dropdown open in Settings closes the dropdown, and Settings the next time', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: macOS draws the dropdown as a menu of its own, which takes Escape')
  await dispatch({ type: 'overlay', mode: { kind: 'settings' } })
  const engine = (await overlay()).getByRole('combobox', { name: 'Search engine' })
  await engine.click()
  await expect(engine.and((await overlay()).locator(':open'))).toHaveCount(1)

  await pressInFocusedView('Escape')
  await expect(engine.and((await overlay()).locator(':open'))).toHaveCount(0)
  expect(await overlayKind()).toBe('settings')

  await pressInFocusedView('Escape')
  await expect.poll(overlayKind).toBe('none')
})

test('Escape with the colour picker open closes only the picker and keeps what was typed in the space editor', async () => {
  const { id } = await space()
  await dispatch({ type: 'updateSpace', id, background: '' })
  await dispatch({ type: 'overlay', mode: { kind: 'space-editor', spaceId: id } })
  const editor = (await overlay()).locator('.space-editor')
  const name = editor.getByRole('textbox', { name: 'Name', exact: true })
  await name.fill('Renamed')
  const colors = editor.getByLabel('Color', { exact: true })
  await colors.getByRole('button', { name: 'Custom color' }).click()
  await expect(colors.locator('.color-picker')).toBeVisible()

  await pressInFocusedView('Escape')
  await expect(colors.locator('.color-picker')).toBeHidden()
  await expect(name).toHaveValue('Renamed')

  await pressInFocusedView('Escape')
  await expect.poll(overlayKind).toBe('none')
})

test('a panel that breaks closes with a message, and the next panel opens as usual', async () => {
  await openTabWithKeyboard('/one')
  await dispatch({ type: 'overlay', mode: { kind: 'whats-new' } as any })
  await expect((await toasts()).locator('.toast')).toHaveText('Something went wrong in that panel, so it closed. Try opening it again.')
  await expect.poll(overlayKind).toBe('none')
  await expect.poll(pageHasKeyboard).toBe(true)

  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'history' } })
  await expect((await overlay()).getByPlaceholder('Search history')).toBeVisible()
})

test('Settings asked for a section it doesn’t have opens on General', async () => {
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'nope' as any } })

  await expect((await overlay()).getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true')
  await expect((await overlay()).getByRole('combobox', { name: 'Search engine' })).toBeVisible()
})
