import { expect, test } from '@playwright/test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  activeTabId,
  answerSaveDialogWith,
  app,
  base,
  capturedMenuLabels,
  captureNextMenu,
  chooseFromCapturedMenu,
  compose,
  dispatch,
  finishComposing,
  inActiveTab,
  mod,
  openCommandBar,
  openTab,
  overlay,
  overlayKind,
  pageWithUrl,
  pressInActiveTab,
  scratchFolder,
  sidebar,
  space,
  state,
  useApp
} from './app'

useApp()

const notOnMac = 'Windows and Linux only: a Mac’s menu bar ignores keys sent by a test'

/** The system's print dialog can't be answered by a test: note which pages would be printed. */
const notePrintedPages = () =>
  app.evaluate(() => {
    const printed: string[] = ((globalThis as any).printed = [])
    const { wc } = (globalThis as any).arcBrowser.activeTab()
    wc.print = () => printed.push(wc.getTitle())
  })
const printedPages = () => app.evaluate(() => (globalThis as any).printed as string[])

/** Chromium gives a window's menu its keys only while that window is in front, and other apps share the desktop. */
const bringToFront = () =>
  expect
    .poll(() =>
      app.evaluate(() => {
        const { win } = (globalThis as any).arcBrowser.window
        win.focus()
        return win.isFocused()
      })
    )
    .toBe(true)

const fillsTheScreen = () => app.evaluate(() => (globalThis as any).arcBrowser.window.win.isFullScreen())

async function rowsFor(typed: string): Promise<string[]> {
  const bar = await openCommandBar()
  await bar.locator('.command input').fill(typed)
  await expect(bar.locator('.result', { hasText: 'Search Google' })).toContainText(typed)
  return bar.locator('.result .t').allTextContents()
}

/** Goes from /one through /two to /three in one tab. */
async function visitThreePages(): Promise<string> {
  const id = await openTab('/one')
  for (const name of ['two', 'three']) {
    await dispatch({ type: 'open', url: `${base}/${name}`, where: 'current' })
    await expect.poll(async () => (await state()).live[id]?.title).toBe(`Page ${name}`)
  }
  return id
}

test('Ctrl+P prints the page and Ctrl+U shows its source', async () => {
  test.skip(process.platform === 'darwin', notOnMac)
  await openTab('/report')
  await notePrintedPages()
  await bringToFront()

  await pressInActiveTab('P', ['control'])
  await expect.poll(printedPages).toEqual(['Page report'])

  await pressInActiveTab('U', ['control'])
  await expect.poll(async () => (await space()).today.map((tab) => tab.url)).toEqual([`view-source:${base}/report`, `${base}/report`])
})

test('a page with its own use for Ctrl+U and Ctrl+P, like an editor that underlines, keeps them', async () => {
  test.skip(process.platform === 'darwin', notOnMac)
  await openTab('/editor')
  await notePrintedPages()
  await bringToFront()
  await inActiveTab(`window.keys = []; addEventListener('keydown', (event) => { keys.push(event.key); if (event.key !== 'q') event.preventDefault() })`)

  await pressInActiveTab('U', ['control'])
  await pressInActiveTab('P', ['control'])
  // Keys reach a page in the order they were sent: once Q has arrived, the page has answered for the others.
  await pressInActiveTab('Q', [])

  await expect.poll(() => inActiveTab('keys.join()')).toBe('u,p,q')
  expect(await printedPages()).toEqual([])
  expect((await space()).today).toHaveLength(1)
})

test('new keys for Print print, and its old ones no longer do', async () => {
  test.skip(process.platform === 'darwin', notOnMac)
  await openTab('/report')
  await notePrintedPages()
  await bringToFront()

  await dispatch({ type: 'settings', patch: { shortcuts: { print: ['Ctrl+Alt+Up'] } } })
  await pressInActiveTab('P', ['control'])
  await pressInActiveTab('Up', ['control', 'alt'])

  await expect.poll(printedPages).toEqual(['Page report'])
})

test('F11 fills the screen, and F11 again gives the window back', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: F11')
  await openTab('/wide')

  await pressInActiveTab('F11', [])
  await expect.poll(fillsTheScreen).toBe(true)

  await pressInActiveTab('F11', [])
  await expect.poll(fillsTheScreen).toBe(false)
})

test('in a Little Window, F11 fills the screen with it, Ctrl+P prints its page and Ctrl+U shows its source in a tab', async () => {
  test.skip(process.platform === 'darwin', notOnMac)
  await openTab('/in-the-main-window')
  await notePrintedPages()
  await dispatch({ type: 'littleArc', url: `${base}/little` })
  await pageWithUrl('/little')
  const littleFillsTheScreen = () => app.evaluate(() => (globalThis as any).arcBrowser.openLittles()[0].win.isFullScreen() as boolean)
  const pressInLittleWindow = (keyCode: string, modifiers: string[] = []) =>
    app.evaluate((_electron, input) => (globalThis as any).arcBrowser.openLittles()[0].liveTab.wc.sendInputEvent(input), { type: 'keyDown', keyCode, modifiers })
  const bringLittleWindowToFront = () =>
    app.evaluate(() => {
      const { win } = (globalThis as any).arcBrowser.openLittles()[0]
      win.focus()
      return win.isFocused() as boolean
    })
  await app.evaluate(() => {
    const { wc } = (globalThis as any).arcBrowser.openLittles()[0].liveTab
    wc.print = () => (globalThis as any).printed.push(wc.getTitle())
  })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.openLittles()[0].liveTab.wc.getTitle())).toBe('Page little')

  await pressInLittleWindow('F11')
  await expect.poll(littleFillsTheScreen).toBe(true)
  await pressInLittleWindow('F11')
  await expect.poll(littleFillsTheScreen).toBe(false)
  expect(await fillsTheScreen()).toBe(false)

  await expect.poll(bringLittleWindowToFront).toBe(true)
  await pressInLittleWindow('P', ['control'])
  await expect.poll(printedPages).toEqual(['Page little'])
  await pressInLittleWindow('U', ['control'])
  await expect.poll(async () => (await space()).today.map((tab) => tab.url)).toContain(`view-source:${base}/little`)
})

test('the command bar finds everyday commands by the words people type, and offers those for a page only when one is open', async () => {
  const forPages = { print: 'Print', 'save page': 'Save Page As', 'save as pdf': 'Save as PDF', 'view source': 'View Page Source', mute: 'Mute / Unmute Tab', 'rename tab': 'Rename Tab', screenshot: 'Capture to Canvas' }
  expect(await rowsFor('private window')).toContain('New Incognito Window')
  expect(await rowsFor('full screen')).toContain('Full Screen')
  for (const [words, command] of Object.entries(forPages)) expect(await rowsFor(words), `${words}, with no page`).not.toContain(command)

  await openTab('/one')

  for (const [words, command] of Object.entries(forPages)) expect(await rowsFor(words), `${words}, on a page`).toContain(command)
})

test('Save Page As saves the page, and Rename Tab opens the tab’s name for typing', async () => {
  const id = await openTab('/one')
  const file = join(scratchFolder(), 'one.html')
  await answerSaveDialogWith(file)

  await dispatch({ type: 'command', id: 'savePage' })
  await expect.poll(() => existsSync(file)).toBe(true)

  await rowsFor('rename tab')
  await (await overlay()).locator('.result .t').getByText('Rename Tab', { exact: true }).click()
  const name = (await sidebar()).locator('input.rename')
  await expect(name).toBeFocused()
  await name.fill('Quarterly report')
  await name.press('Enter')

  await expect((await sidebar()).getByRole('treeitem', { selected: true }).locator('.title')).toHaveText('Quarterly report')
  expect(await activeTabId()).toBe(id)
})

test('the Enter that accepts a word written with an input method leaves a tab’s name open for the next word', async () => {
  await openTab('/one')
  await dispatch({ type: 'command', id: 'renameTab' })
  const ui = await sidebar()
  const name = ui.locator('input.rename')
  await expect(name).toBeFocused()

  await compose(ui, '日本')
  await name.press('Enter')
  await compose(ui, '日本語')
  await finishComposing(ui, '日本語')

  await expect(name).toHaveValue('日本語')
  await name.press('Enter')
  await expect(ui.locator('.row.active .title')).toHaveText('日本語')
})

test('Mute / Unmute Tab mutes the tab, and again lets it sound', async () => {
  const id = await openTab('/one')
  const muted = async () => (await state()).live[id]?.muted

  await dispatch({ type: 'command', id: 'muteTab' })
  await expect.poll(muted).toBe(true)

  await dispatch({ type: 'command', id: 'muteTab' })
  await expect.poll(muted).toBe(false)
})

test('the menu button’s menu has the page’s and the tab’s commands, each with the keys it has now', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: a Mac has a menu bar')
  await openTab('/one')
  await dispatch({ type: 'settings', patch: { shortcuts: { fullScreen: ['Ctrl+Alt+F'] } } })
  await captureNextMenu('appMenu')

  await (await sidebar()).getByRole('button', { name: 'Menu', exact: true }).click()

  await capturedMenuLabels('appMenu')
  const keysByLabel = await app.evaluate(() => {
    const entries = (menu: Electron.Menu): [string, string][] => menu.items.flatMap((item) => [[item.label, String(item.accelerator ?? '')] as [string, string], ...(item.submenu ? entries(item.submenu) : [])])
    return Object.fromEntries(entries((globalThis as any).appMenu))
  })
  expect(keysByLabel).toMatchObject({
    'Print…': 'Ctrl+P',
    'Save Page As…': '',
    'View Page Source': 'Ctrl+U',
    'Full Screen': 'Ctrl+Alt+F',
    'Rename Tab…': '',
    'Mute / Unmute Tab': '',
    'Close Tab': 'Ctrl+W'
  })
})

test('right-clicking Back or Forward lists the pages that way, nearest first, and choosing one goes straight to it', async () => {
  const id = await visitThreePages()
  const ui = await sidebar()
  await captureNextMenu('behind')

  await ui.getByRole('button', { name: /^Back/ }).click({ button: 'right' })

  expect(await capturedMenuLabels('behind')).toEqual(['Page two', 'Page one', '', 'Show Full History'])
  await chooseFromCapturedMenu('behind', 'Page one')
  await expect.poll(async () => (await state()).live[id]?.title).toBe('Page one')

  await captureNextMenu('ahead')
  await ui.getByRole('button', { name: /^Forward/ }).click({ button: 'right' })
  expect(await capturedMenuLabels('ahead')).toEqual(['Page two', 'Page three', '', 'Show Full History'])
  await chooseFromCapturedMenu('ahead', 'Show Full History')
  await expect.poll(overlayKind).toBe('library')
})

test('holding Back opens the same list without going back; a short press goes back', async () => {
  const id = await visitThreePages()
  const ui = await sidebar()
  const back = ui.getByRole('button', { name: /^Back/ })
  await captureNextMenu('behind')

  await back.hover()
  await ui.mouse.down()
  expect(await capturedMenuLabels('behind')).toContain('Page one')
  await ui.mouse.up()
  await back.click()

  await expect.poll(async () => (await state()).live[id]?.title).toBe('Page two')
  await expect(ui.getByRole('button', { name: /^Forward/ })).toBeEnabled()
  expect((await state()).live[id].canGoBack, 'one page back, not two').toBe(true)
})

test('a middle click or Ctrl/Cmd-click on Back opens the previous page in a new tab behind this one', async () => {
  const id = await visitThreePages()
  const back = (await sidebar()).getByRole('button', { name: /^Back/ })

  await back.click({ button: 'middle' })
  await expect.poll(async () => (await space()).today.map((tab) => tab.url).sort()).toEqual([`${base}/three`, `${base}/two`])

  await back.click({ modifiers: ['ControlOrMeta'] })
  await expect.poll(async () => (await space()).today.length).toBe(3)
  expect(await activeTabId()).toBe(id)
  expect((await state()).live[id].title).toBe('Page three')
})

test('a tab goes into a new folder from its menu, with the folder’s name ready to type, and another tab into that folder', async () => {
  const one = await openTab('/one')
  const two = await openTab('/two')
  const ui = await sidebar()
  const moveToFolder = async (tab: string, folder: string) => {
    await captureNextMenu('tabMenu')
    await dispatch({ type: 'itemMenu', id: tab, x: 0, y: 0 })
    await capturedMenuLabels('tabMenu')
    await app.evaluate((_electron, wanted) => {
      const { submenu } = (globalThis as any).tabMenu.items.find((item: Electron.MenuItem) => item.label === 'Move to Folder')
      submenu.items.find((item: Electron.MenuItem) => item.label === wanted).click()
    }, folder)
  }

  await moveToFolder(one, 'New Folder')
  await expect(ui.locator('input.rename')).toBeFocused()
  await ui.locator('input.rename').fill('Reading')
  await ui.locator('input.rename').press('Enter')
  await expect(ui.locator('.row.folder')).toHaveText('Reading')

  await moveToFolder(two, 'Reading')
  await expect(ui.locator('.children .row .title')).toHaveText(['Page one', 'Page two'])

  await dispatch({ type: 'undo' })
  await expect(ui.locator('.children .row .title')).toHaveText(['Page one'])
})

test('New Folder in the sidebar’s menu makes one with its name selected, and Escape keeps that name', async () => {
  const ui = await sidebar()
  await captureNextMenu('sidebarMenu')
  await dispatch({ type: 'sidebarMenu', x: 0, y: 0 })
  await capturedMenuLabels('sidebarMenu')

  await chooseFromCapturedMenu('sidebarMenu', 'New Folder')

  const name = ui.locator('input.rename')
  await expect(name).toBeFocused()
  expect(await name.evaluate((input: HTMLInputElement) => input.value.slice(input.selectionStart!, input.selectionEnd!))).toBe('New Folder')
  await name.press('Escape')
  await expect(ui.locator('.row.folder')).toHaveText('New Folder')
})

test('the hints of Back, Forward, Reload, Library and the tab’s ✕ name their keys', async () => {
  await visitThreePages()
  await dispatch({ type: 'back' })
  const ui = await sidebar()
  const hints = mod === 'meta' ? ['Back (⌘[)', 'Forward (⌘])', 'Reload (⌘R)', 'Library (⌘⇧L)'] : ['Back (Alt+←)', 'Forward (Alt+→)', 'Reload (Ctrl+R)', 'Library (Ctrl+Shift+L)']

  for (const hint of hints) await expect(ui.getByTitle(hint, { exact: true })).toBeVisible()
  await expect(ui.locator('.row.active').getByTitle(mod === 'meta' ? 'Close Tab (⌘W)' : 'Close Tab (Ctrl+W)')).toHaveCount(1)
})
