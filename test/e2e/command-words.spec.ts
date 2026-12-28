import { expect, test, type Page } from '@playwright/test'
import { activeTabId, answerQuestion, app, base, dispatch, openCommandBar, openTab, overlayKind, question, space, state, useApp } from './app'

useApp()

async function typeInBar(typed: string): Promise<Page> {
  const bar = await openCommandBar()
  await bar.locator('.command input').fill(typed)
  return bar
}

async function typeAndPressEnter(typed: string, row: string): Promise<void> {
  const bar = await typeInBar(typed)
  await expect(bar.locator('.result.sel .t')).toHaveText(row)
  await bar.locator('.command input').press('Enter')
}

const titlesIn = (bar: Page, typed: string) => bar.evaluate(async (text) => ((await (window as any).arc.search(text)) as { title: string }[]).map((row) => row.title), typed)
const titlesFor = async (typed: string) => titlesIn(await openCommandBar(), typed)

test('the tab you are on moves to a space or a folder, and in and out of the favorites, by saying so', async () => {
  const home = (await space()).name
  await dispatch({ type: 'createSpace', name: 'Work', emoji: '💼', color: '#2f8f83', profileId: (await space()).profileId })
  await dispatch({ type: 'switchSpace', id: (await state()).spaces[0].id })
  await dispatch({ type: 'newFolder', name: 'Reading list' })
  const id = await openTab('/one')
  const inFolder = async () => (await space()).pinned.flatMap((node) => (node.kind === 'folder' && node.name === 'Reading list' ? node.children.map((child) => child.id) : []))

  await typeAndPressEnter('move to read', 'Move Tab to Reading list')
  await expect.poll(inFolder).toEqual([id])
  await expect.poll(overlayKind).toBe('none')

  await typeAndPressEnter('move this tab to work', 'Move Tab to Work')
  await expect.poll(async () => (await space()).name).toBe('Work')
  expect(await activeTabId()).toBe(id)

  await typeAndPressEnter('add to favorites', 'Add to Favorites')
  await expect.poll(async () => (await state()).profiles[0].favorites.map((tab) => tab.id)).toEqual([id])
  expect(await titlesFor('move to')).not.toContain(`Move Tab to ${home}`)

  await typeAndPressEnter('remove from favorites', 'Remove from Favorites')
  await expect.poll(async () => (await space()).today.map((tab) => tab.id)).toEqual([id])
})

test('a setting is found by what people call it, and Enter opens Settings at its row', async () => {
  const bar = await typeInBar('dark mode')
  await expect(bar.locator('.result.sel')).toContainText('Settings: Theme')
  await expect(bar.locator('.result.sel')).toContainText('System, light or dark')

  await bar.locator('.command input').press('Enter')

  const theme = bar.locator('[data-setting="theme"]')
  await expect(theme).toBeFocused()
  await expect(theme).toBeInViewport({ ratio: 1 })
})

test('commands are called by what they would do now, and are left out while there is nothing for them to do', async () => {
  const nothingToDo = { reopen: 'Reopen Closed Tab', undo: 'Undo Last Sidebar Change', 'clear tabs': 'Clear Unpinned Tabs', 'close split': 'Close Split View', 'delete space': 'Delete Space…', 'go back': 'Go Back' }
  for (const [typed, title] of Object.entries(nothingToDo)) expect(await titlesFor(typed), typed).not.toContain(title)
  expect(await titlesFor('sidebar')).toContain('Hide Sidebar')

  const id = await openTab('/one')
  await openTab('/two')
  await dispatch({ type: 'close', id: (await activeTabId())! })
  await dispatch({ type: 'activate', id })
  await dispatch({ type: 'createSpace', name: 'Work', color: '#2f8f83' })
  await dispatch({ type: 'switchSpace', id: (await state()).spaces[0].id })
  for (const [typed, title] of Object.entries(nothingToDo).filter(([, title]) => !/Split|Back/.test(title))) expect(await titlesFor(typed), typed).toContain(title)
  expect(await titlesFor('pin')).toContain('Pin Tab')

  await dispatch({ type: 'togglePin', id })
  await dispatch({ type: 'command', id: 'muteTab' })
  await dispatch({ type: 'command', id: 'toggleSidebar' })
  expect(await titlesFor('unpin')).toContain('Unpin Tab')
  expect(await titlesFor('unmute')).toContain('Unmute Tab')
  expect(await titlesFor('sidebar')).toContain('Show Sidebar')
})

test('an incognito window doesn’t offer canvases and Bends, which only work outside it', async () => {
  const onlyOutside = { screenshot: 'Capture to Canvas', 'new canvas': 'New Canvas', bend: 'Bend This Site', zap: 'Zap Something' }
  await openTab('/one')
  for (const [typed, title] of Object.entries(onlyOutside)) expect(await titlesFor(typed), typed).toContain(title)

  await app.evaluate((_electron, url) => void ((globalThis as any).incognito = (globalThis as any).arcBrowser.openIncognito(url)), `${base}/two`)
  await app.evaluate(() => (globalThis as any).incognito.runCommand('newTab'))
  let bar!: Page
  await expect.poll(async () => {
    for (const page of app.windows()) if (page.url().includes('overlay.html') && (await page.evaluate(async () => (await (window as any).arc.getState()).incognito))) bar = page
    return !!bar
  }).toBe(true)

  expect(await titlesIn(bar, 'reload')).toContain('Reload Page')
  for (const [typed, title] of Object.entries(onlyOutside)) expect(await titlesIn(bar, typed), typed).not.toContain(title)
})

test('a space can be deleted by saying so, once the question about it is answered', async () => {
  await dispatch({ type: 'createSpace', name: 'Old plans', color: '#2f8f83' })

  await typeAndPressEnter('delete this space', 'Delete Space…')

  await expect(await question()).toContainText('Old plans')
  await answerQuestion('Delete')
  await expect.poll(async () => (await state()).spaces.map((left) => left.name)).not.toContain('Old plans')
})
