import { expect, test, type Page } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { activeTabId, app, base, dispatch, hits, openTab, overlay, pageWithUrl, restart, selectInNewWindow, sidebar, space, state, useApp, userData } from './app'

useApp()

const line = (ui: Page) => ui.getByRole('treeitem', { name: 'put away' })
const putAwayRows = (ui: Page) => ui.getByRole('tree', { name: 'Today' }).getByRole('group').locator('.title')
const todayPaths = async () => (await space()).today.map((tab) => tab.url.replace(base, ''))

const archivedPaths = () => app.evaluate(() => (globalThis as any).arcBrowser.state.archive.map((tab: { url: string }) => new URL(tab.url).pathname))

async function browseFrom(path: string): Promise<string> {
  const id = await openTab(path)
  await (await pageWithUrl(path)).locator('#same').click()
  await expect((await pageWithUrl(`/next-${path.slice(1)}`)).locator('h1')).toHaveText(`next-${path.slice(1)}`)
  return id
}

/** As YARC's regular tidying does with tabs that were not used for longer than the setting keeps them. */
async function putAwayOvernight(...ids: string[]): Promise<void> {
  await app.evaluate((_electron, ids) => {
    const browser = (globalThis as any).arcBrowser
    for (const space of browser.state.spaces) for (const tab of space.today) if (ids.includes(tab.id)) tab.lastActive = 0
    browser.tabs.autoArchive()
    browser.tabs.unloadHiddenTabs({ underPressure: false })
  }, ids)
}

test('the sidebar says how many tabs were put away, and a click on one opens it where it was, with the pages before it', async () => {
  const bottom = await openTab('/bottom')
  const middle = await browseFrom('/one')
  await openTab('/top')
  await putAwayOvernight(bottom, middle)
  await restart()
  const ui = await sidebar()
  await expect(line(ui)).toHaveText('2 tabs put away')
  await expect(putAwayRows(ui)).toHaveCount(0)

  await line(ui).click()
  await expect(putAwayRows(ui)).toHaveText(['Page next-one', 'Page bottom', 'Bring Back All'])
  await putAwayRows(ui).first().click()

  await expect((await pageWithUrl('/next-one')).locator('h1')).toHaveText('next-one')
  expect(await todayPaths()).toEqual(['/top', '/next-one'])
  expect(await activeTabId()).toBe(middle)
  await expect(line(ui)).toHaveText('1 tab put away')
  await ui.getByRole('button', { name: /^Back/ }).click()
  await expect((await pageWithUrl('/one')).locator('h1')).toHaveText('one')
})

test('Bring Back All returns every tab to its place under the name it was given, and opens none of them', async () => {
  const last = await openTab('/last')
  const renamed = await openTab('/renamed')
  await openTab('/in-front')
  const first = await openTab('/first')
  await dispatch({ type: 'rename', id: renamed, title: 'My own name' })
  await dispatch({ type: 'activate', id: (await space()).today[1].id })
  await putAwayOvernight(first)
  await putAwayOvernight(last, renamed)
  const pagesAsked = () => hits.filter((path) => path !== '/favicon.ico')
  const askedBefore = pagesAsked()
  const ui = await sidebar()

  await line(ui).click()
  await ui.getByRole('treeitem', { name: 'Bring Back All' }).click()

  await expect(line(ui)).toHaveCount(0)
  await expect(ui.getByRole('tree', { name: 'Today' }).locator('.title')).toHaveText(['Page first', 'Page in-front', 'My own name', 'Page last'])
  expect((await state()).live[renamed]).toBeUndefined()
  expect(pagesAsked()).toEqual(askedBefore)
  await putAwayOvernight()
  expect(await todayPaths(), 'what came back is not put away again at once').toEqual(['/first', '/in-front', '/renamed', '/last'])
})

test('the line leaves with its x or once ten other tabs were opened, and the tabs stay in the Library', async () => {
  const [one, two] = [await openTab('/one'), await openTab('/two')]
  const [hidden, outlived] = [await openTab('/hidden'), await browseFrom('/outlived')]
  await dispatch({ type: 'activate', id: one })
  await putAwayOvernight(hidden)
  const ui = await sidebar()
  await line(ui).hover()
  await line(ui).getByRole('button', { name: 'Hide' }).click()
  await expect(line(ui)).toHaveCount(0)

  await putAwayOvernight(outlived)
  await dispatch({ type: 'toggleSidebar' })
  for (const id of [two, one, two, one, two, one, two, one, two, one]) await dispatch({ type: 'activate', id })
  await dispatch({ type: 'toggleSidebar' })
  await expect(line(ui), 'the line waited while the sidebar was hidden').toHaveText('1 tab put away')
  for (const id of [two, one, two, one, two, one, two, one, two]) await dispatch({ type: 'activate', id })
  await dispatch({ type: 'activate', id: two })
  await expect(line(ui)).toHaveText('1 tab put away')
  await dispatch({ type: 'activate', id: one })

  await expect(line(ui)).toHaveCount(0)
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'archive' } })
  await expect((await overlay()).locator('.lib-row')).toHaveText([/Page next-outlived/, /Page hidden/])
  await (await overlay()).locator('.lib-row', { hasText: 'Page next-outlived' }).click()
  await expect((await pageWithUrl('/next-outlived')).locator('h1')).toHaveText('next-outlived')
  await expect(ui.getByRole('button', { name: /^Back/ })).toBeEnabled()
})

test('a space tells only of its own tabs, in every window that shows it', async () => {
  const personal = (await space()).id
  const forgotten = await openTab('/forgotten')
  const inFront = await openTab('/in-front')
  await putAwayOvernight(forgotten)
  const ui = await sidebar()
  await expect(line(ui)).toBeVisible()

  await dispatch({ type: 'createSpace', name: 'Work', color: '#4f7cf3' })
  await expect(ui.locator('.space-name')).toHaveText('Work')
  await expect(line(ui)).toHaveCount(0)

  await dispatch({ type: 'switchSpace', id: personal })
  await expect(line(ui)).toBeVisible()
  await selectInNewWindow(inFront)
  const otherSidebars = () => app.windows().filter((page) => page !== ui && page.url().includes('index.html'))
  await expect.poll(() => otherSidebars().length).toBe(1)
  const [newWindow] = otherSidebars()
  await expect(line(newWindow)).toBeVisible()
  await line(newWindow).hover()
  await line(newWindow).getByRole('button', { name: 'Hide' }).click()

  await expect(line(newWindow)).toHaveCount(0)
  await expect(line(ui)).toHaveCount(0)
})

test('a file from this computer stays in Today, because the archive only keeps web pages', async () => {
  const letter = join(userData, 'letter.html')
  writeFileSync(letter, '<!doctype html><title>Letter</title>')
  const ids = [await openTab(pathToFileURL(letter).href), await openTab('/forgotten')]
  await openTab('/in-front')

  await putAwayOvernight(...ids)

  const ui = await sidebar()
  await expect(line(ui)).toHaveText('1 tab put away')
  await expect(ui.getByRole('tree', { name: 'Today' }).getByRole('treeitem', { name: 'Letter' })).toBeVisible()
})

test('undoing an older close brings back a tab that was put away since, once', async () => {
  const reopened = await openTab('/reopened')
  const inFront = await openTab('/in-front')
  await dispatch({ type: 'close', id: reopened })
  await dispatch({ type: 'reopenClosed' })
  await dispatch({ type: 'activate', id: inFront })
  await putAwayOvernight(reopened)
  const ui = await sidebar()
  await expect(line(ui)).toBeVisible()

  await dispatch({ type: 'undo' })

  expect((await todayPaths()).sort()).toEqual(['/in-front', '/reopened'])
  await expect(line(ui)).toHaveCount(0)
  expect(await archivedPaths()).toEqual([])
})

test('clearing the archive takes the line, and forgets the pages the tabs put away had been on', async () => {
  const forgotten = await browseFrom('/forgotten')
  await openTab('/in-front')
  await putAwayOvernight(forgotten)
  const ui = await sidebar()
  await expect(line(ui)).toBeVisible()
  const file = join(userData, 'tab-histories.json')
  const saved = () => (existsSync(file) ? readFileSync(file, 'utf8') : '')
  await expect.poll(saved).toContain('/next-forgotten')

  await dispatch({ type: 'archiveClear' })

  await expect(line(ui)).toHaveCount(0)
  await expect.poll(saved).not.toContain('forgotten')
})

test('the keyboard alone opens the list, brings a tab back and hides the line', async () => {
  const [one, two] = [await openTab('/one'), await openTab('/two')]
  await openTab('/in-front')
  await putAwayOvernight(one, two)
  const ui = await sidebar()
  await expect(line(ui)).toBeVisible()
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.webContents.focus())
  await ui.getByRole('treeitem', { name: 'Page in-front' }).focus()

  await ui.keyboard.press('ArrowDown')
  await expect(line(ui)).toBeFocused()
  await ui.keyboard.press('ArrowRight')
  await expect(line(ui)).toHaveAttribute('aria-expanded', 'true')
  await ui.keyboard.press('ArrowRight')
  await expect(ui.getByRole('treeitem', { name: 'Page two' })).toBeFocused()
  await ui.keyboard.press('Enter')
  await expect(line(ui)).toHaveText('1 tab put away')
  expect(await todayPaths()).toEqual(['/in-front', '/two'])

  await line(ui).focus()
  await ui.keyboard.press('Tab')
  await expect(line(ui).getByRole('button', { name: 'Hide' })).toBeFocused()
  await ui.keyboard.press('Enter')
  await expect(line(ui)).toHaveCount(0)
})
