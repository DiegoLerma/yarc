import { expect, test, type Page } from '@playwright/test'
import { activeTabId, app, base, dispatch, openCommandBar, openTab, overlay, overlayKind, sidebar, space, state, useApp } from './app'

useApp()

type View = 'page' | 'sidebar' | 'overlay'

const pressIn = (view: View, keyCode: string, modifiers: 'shift'[] = []) =>
  app.evaluate(
    (_electron, [name, key, held]) => {
      const browser = (globalThis as any).arcBrowser
      const wc = name === 'page' ? browser.activeTab().wc : name === 'sidebar' ? browser.window.ui : browser.window.overlay.webContents
      wc.focus()
      for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: key, modifiers: held })
    },
    [view, keyCode, modifiers] as const
  )

const viewWithKeyboard = (): Promise<View | undefined> =>
  app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    if (browser.window.ui.isFocused()) return 'sidebar'
    if (browser.window.overlay?.webContents.isFocused()) return 'overlay'
    return browser.activeTab()?.wc.isFocused() ? 'page' : undefined
  })

const row = (ui: Page, name: string) => ui.getByRole('treeitem', { name })

async function newFolderHolding(tab: string): Promise<string> {
  await dispatch({ type: 'togglePin', id: tab })
  await dispatch({ type: 'newFolder', name: 'Reading' })
  const folder = (await space()).pinned.find((node) => node.kind === 'folder')!
  await dispatch({ type: 'move', id: tab, to: { section: 'pinned', folderId: folder.id, index: 0 } })
  return folder.id
}

test('a screen reader hears what each part of the sidebar is, its name, and which one is current or open', async () => {
  await dispatch({ type: 'addFavorite', id: await openTab('/favorite') })
  await newFolderHolding(await openTab('/pinned'))
  const left = await openTab('/left')
  await openTab('/right')
  await dispatch({ type: 'splitWith', id: left })

  await expect((await sidebar()).getByRole('navigation', { name: 'Sidebar' })).toMatchAriaSnapshot(`
    - tablist "Favorites":
      - tab "Page favorite"
    - tree "Pinned Tabs":
      - treeitem "Reading" [expanded]
      - group:
        - treeitem "Page pinned"
    - button "New Tab"
    - tree "Today":
      - treeitem "Page right, in Split View"
      - treeitem "Page left, in Split View" [selected]
    - tablist "Spaces":
      - tab "Personal" [selected]
  `)
  await expect((await sidebar()).getByRole('button', { name: 'Address: 127.0.0.1' })).toBeVisible()
})

test('each part of the sidebar is one Tab stop, and the arrow keys walk its tabs, close and open its folder, and go back up to it', async () => {
  await newFolderHolding(await openTab('/pinned'))
  await openTab('/older')
  await openTab('/newer')
  const ui = await sidebar()
  await expect(ui.locator('[role=tree] [tabindex="0"]')).toHaveCount(2)

  await row(ui, 'Page newer').focus()
  await ui.keyboard.press('ArrowDown')
  await expect(row(ui, 'Page older')).toBeFocused()
  await expect(ui.locator('[role=tree] [tabindex="0"]')).toHaveCount(2)
  await ui.keyboard.press('Shift+Tab')
  await expect(ui.getByRole('button', { name: 'New Tab' })).toBeFocused()

  const folder = row(ui, 'Reading')
  await folder.focus()
  await ui.keyboard.press('ArrowLeft')
  await expect(folder).toHaveAttribute('aria-expanded', 'false')
  await ui.keyboard.press('ArrowRight')
  await expect(folder).toHaveAttribute('aria-expanded', 'true')
  await expect(folder).toBeFocused()
  await ui.keyboard.press('ArrowRight')
  await expect(row(ui, 'Page pinned')).toBeFocused()
  await ui.keyboard.press('ArrowLeft')
  await expect(folder).toBeFocused()
})

test('Enter on a tab in the sidebar opens it and gives its page the keyboard', async () => {
  const older = await openTab('/older')
  await openTab('/newer')
  const ui = await sidebar()
  await row(ui, 'Page older').focus()

  await pressIn('sidebar', 'Return')

  await expect.poll(activeTabId).toBe(older)
  await expect.poll(viewWithKeyboard).toBe('page')
})

test('the mouse still drags a tab up the list, and a click on one gives its page the keyboard', async () => {
  const older = await openTab('/older')
  const newer = await openTab('/newer')
  const ui = await sidebar()

  await row(ui, 'Page older').hover()
  await ui.mouse.down()
  await ui.mouse.move(60, 60, { steps: 3 })
  await expect(ui.locator('.empty-hint'), 'a drag makes room to pin, which moves the list down').toBeVisible()
  const target = (await row(ui, 'Page newer').boundingBox())!
  await ui.mouse.move(target.x + 40, target.y + 4, { steps: 3 })
  await ui.mouse.up()
  await expect.poll(async () => (await space()).today.map((tab) => tab.id)).toEqual([older, newer])

  await row(ui, 'Page older').click()
  await expect.poll(activeTabId).toBe(older)
  await expect.poll(viewWithKeyboard).toBe('page')
  await expect(row(ui, 'Page older')).not.toBeFocused()
})

test('F2 renames the tab the keyboard is on, and the keyboard is back on it afterwards', async () => {
  await openTab('/draft')
  const ui = await sidebar()
  await row(ui, 'Page draft').focus()

  await ui.keyboard.press('F2')
  await expect(ui.getByRole('textbox', { name: 'Name' })).toBeFocused()
  await ui.keyboard.type('Letter')
  await ui.keyboard.press('Enter')

  await expect(row(ui, 'Letter')).toBeFocused()
})

test('Shift+F10 on a tab opens its menu beside it, not where the pointer happens to be', async () => {
  await openTab('/older')
  await openTab('/newer')
  const ui = await sidebar()
  await row(ui, 'Page older').evaluate((element) => Promise.all(element.getAnimations().map((slide) => slide.finished)))
  await row(ui, 'Page older').focus()
  await app.evaluate(({ Menu }) => {
    Menu.prototype.popup = function (options) {
      ;(globalThis as any).menuAt = { x: options!.x, y: options!.y }
    }
  })

  await pressIn('sidebar', 'F10', ['shift'])

  await expect.poll(() => app.evaluate(() => (globalThis as any).menuAt)).toBeTruthy()
  const at = await app.evaluate(() => (globalThis as any).menuAt as { x: number; y: number })
  const box = (await row(ui, 'Page older').boundingBox())!
  expect(at.x).toBeGreaterThan(box.x)
  expect(at.x).toBeLessThan(box.x + box.width)
  expect(at.y).toBeGreaterThan(box.y)
  expect(at.y).toBeLessThan(box.y + box.height)
})

test('closing the tab the keyboard is on moves the keyboard to the next one', async () => {
  const closing = await openTab('/closing')
  await openTab('/older')
  await openTab('/newer')
  const ui = await sidebar()
  await row(ui, 'Page older').focus()
  await ui.keyboard.press('ArrowDown')
  await expect(row(ui, 'Page closing')).toBeFocused()

  await dispatch({ type: 'close', id: closing })

  await expect(row(ui, 'Page older')).toBeFocused()
})

test('clicking a folder opens it and leaves the keyboard with the page', async () => {
  await newFolderHolding(await openTab('/pinned'))
  await openTab('/article')
  const ui = await sidebar()
  const folder = row(ui, 'Reading')
  // As a real click does: Playwright's own doesn't move the keyboard between views.
  await app.evaluate(() => (globalThis as any).arcBrowser.window.ui.focus())

  await folder.click()

  await expect(folder).toHaveAttribute('aria-expanded', 'false')
  await expect(folder).not.toBeFocused()
  await expect.poll(viewWithKeyboard).toBe('page')
})

test('F6 goes from the page to the sidebar, the address and back, Shift+F6 the other way, and Escape in the sidebar returns to the page', async () => {
  await openTab('/reading-here')
  const ui = await sidebar()
  const tab = row(ui, 'Page reading-here')
  const address = ui.getByRole('button', { name: 'Address: 127.0.0.1' })

  await pressIn('page', 'F6')
  await expect(tab).toBeFocused()
  await expect.poll(viewWithKeyboard).toBe('sidebar')
  await pressIn('sidebar', 'F6')
  await expect(address).toBeFocused()
  await pressIn('sidebar', 'F6')
  await expect.poll(viewWithKeyboard).toBe('page')

  await pressIn('page', 'F6', ['shift'])
  await expect.poll(viewWithKeyboard).toBe('sidebar')
  await pressIn('sidebar', 'F6', ['shift'])
  await expect(tab).toBeFocused()
  await pressIn('sidebar', 'Escape')
  await expect.poll(viewWithKeyboard).toBe('page')
})

test('F6 stops at each page of a Split View', async () => {
  const second = await openTab('/second')
  const first = await openTab('/first')
  await dispatch({ type: 'splitWith', id: second })
  await dispatch({ type: 'activate', id: first })

  await pressIn('page', 'F6')

  await expect.poll(activeTabId).toBe(second)
  await expect.poll(viewWithKeyboard).toBe('page')
  await pressIn('page', 'F6', ['shift'])
  await expect.poll(activeTabId).toBe(first)
})

test('with the sidebar hidden, F6 brings it out for the keyboard, and opening a tab or Escape slides it back', async () => {
  const older = await openTab('/older')
  await openTab('/newer')
  await dispatch({ type: 'toggleSidebar' })
  const out = await overlay()

  await pressIn('page', 'F6')
  await expect(row(out, 'Page newer')).toBeFocused()
  await expect.poll(viewWithKeyboard).toBe('overlay')
  await pressIn('overlay', 'Escape')
  await expect.poll(overlayKind).toBe('none')
  await expect(row(out, 'Page newer')).toHaveCount(0)
  await expect.poll(viewWithKeyboard).toBe('page')

  await pressIn('page', 'F6')
  await expect(row(out, 'Page newer')).toBeFocused()
  await pressIn('overlay', 'Down')
  await expect(row(out, 'Page older')).toBeFocused()
  await pressIn('overlay', 'Return')
  await expect.poll(activeTabId).toBe(older)
  await expect.poll(overlayKind).toBe('none')
  await expect.poll(viewWithKeyboard).toBe('page')
})

test('F6 right after Escape starts at the tab in front again, not at the one the arrow keys had reached', async () => {
  await openTab('/older')
  await openTab('/newer')
  await dispatch({ type: 'toggleSidebar' })
  const out = await overlay()
  await pressIn('page', 'F6')
  await expect(row(out, 'Page newer')).toBeFocused()
  await pressIn('overlay', 'Down')
  await expect(row(out, 'Page older')).toBeFocused()

  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    for (const id of ['focusPage', 'focusNextArea']) browser.dispatch({ type: 'command', id })
  })

  await expect(row(out, 'Page newer')).toBeFocused()
})

test('the sidebar that F6 brought out keeps the keyboard when the page behind it finishes loading', async () => {
  await dispatch({ type: 'toggleSidebar' })
  await dispatch({ type: 'open', url: `${base}/agent-slow-page`, where: 'tab' })
  const slowPage = await activeTabId()
  await dispatch({ type: 'command', id: 'focusNextArea' })
  await expect.poll(viewWithKeyboard).toBe('overlay')

  await expect.poll(async () => (await state()).live[slowPage]?.loading).toBe(false)

  await expect(row(await overlay(), 'slow')).toBeFocused()
  expect(await overlayKind()).toBe('sidebar')
})

test('a click on the page slides back the sidebar that F6 brought out', async () => {
  await openTab('/clicked')
  await dispatch({ type: 'toggleSidebar' })
  await dispatch({ type: 'command', id: 'focusNextArea' })
  await expect.poll(viewWithKeyboard).toBe('overlay')

  await app.evaluate(() => {
    const { wc } = (globalThis as any).arcBrowser.activeTab()
    wc.sendInputEvent({ type: 'mouseDown', x: 300, y: 300, button: 'left', clickCount: 1 })
    wc.focus()
  })

  await expect.poll(overlayKind).toBe('none')
  expect(await viewWithKeyboard()).toBe('page')
})

test('the command bar tells a screen reader which result is picked as the arrow keys move', async () => {
  await openTab('/kitchen')
  await openTab('/garden')
  const bar = await openCommandBar()
  const field = bar.getByRole('dialog', { name: 'Command Bar' }).getByRole('combobox', { name: 'Search or Enter URL…' })
  await field.fill('page')
  await expect(field).toHaveAttribute('aria-expanded', 'true')
  const results = bar.getByRole('listbox', { name: 'Results' }).getByRole('option')
  await expect(results.nth(1)).toBeVisible()

  await field.press('ArrowDown')

  await expect(results.nth(1)).toHaveAttribute('aria-selected', 'true')
  await expect(field).toHaveAttribute('aria-activedescendant', (await results.nth(1).getAttribute('id'))!)
})

test('the recent-tab switcher is a list whose picked tab a screen reader follows', async () => {
  const older = await openTab('/older')
  await openTab('/newer')

  await dispatch({ type: 'command', id: 'switcherNext' })

  const list = (await overlay()).getByRole('listbox', { name: 'Recent Tabs' })
  await expect(list).toBeFocused()
  await expect(list.getByRole('option', { name: 'Page older' })).toHaveAttribute('aria-selected', 'true')
  await expect(list).toHaveAttribute('aria-activedescendant', `switch-${older}`)
})

test('Find says which match it is on, and when there is none', async () => {
  await openTab('/findpage')
  await dispatch({ type: 'overlay', mode: { kind: 'find' } })
  const bar = await overlay()
  const field = bar.getByRole('textbox', { name: 'Find in page' })

  await field.fill('findme')
  await expect(bar.getByRole('status')).toHaveText(/^\d of 3$/)
  await field.fill('nowhere')
  await expect(bar.getByRole('status')).toHaveText('No matches')
})

test('a panel or popover is a named dialog with the keyboard inside it', async () => {
  await openTab('/shielded')
  const panels = await overlay()
  const opensAsDialog = async (name: string) => {
    const dialog = panels.getByRole('dialog', { name })
    await expect(dialog).toBeVisible()
    await expect.poll(() => dialog.evaluate((element) => element.contains(document.activeElement)), { message: `${name} has the keyboard` }).toBe(true)
  }

  await dispatch({ type: 'overlay', mode: { kind: 'settings' } })
  await opensAsDialog('Settings')
  await dispatch({ type: 'overlay', mode: { kind: 'library' } })
  await opensAsDialog('Library')
  await dispatch({ type: 'overlay', mode: { kind: 'space-editor' } })
  await opensAsDialog('New Space')
  await dispatch({ type: 'overlay', mode: { kind: 'live-folder' } })
  await opensAsDialog('New Live Folder')
  await dispatch({ type: 'adblockPopover', anchor: { x: 20, y: 20, width: 28, height: 28 } })
  await opensAsDialog('Ad blocking on 127.0.0.1')
})

test('in high contrast the current tab, the picked result and what is switched on stand out', async () => {
  await openTab('/older')
  await openTab('/newer')
  const ui = await sidebar()
  await ui.emulateMedia({ forcedColors: 'active' })
  const background = (page: Page, selector: string) => page.locator(selector).first().evaluate((element) => getComputedStyle(element).backgroundColor)
  const highlight = await ui.evaluate(() => {
    const sample = document.body.appendChild(document.createElement('i'))
    sample.style.cssText = 'forced-color-adjust: none; background: Highlight'
    return getComputedStyle(sample).backgroundColor
  })
  expect(await background(ui, '.row.active')).toBe(highlight)
  expect(await background(ui, '.space-dot.active')).toBe(highlight)

  const bar = await openCommandBar()
  await bar.emulateMedia({ forcedColors: 'active' })
  await bar.getByRole('combobox').fill('page')
  await expect.poll(() => background(bar, '.result.sel')).toBe(highlight)

  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'general' } })
  const switchedOn = bar.getByRole('switch', { name: 'Block ads and trackers' })
  await expect(switchedOn).toBeChecked()
  const switchBackground = () => switchedOn.evaluate((element) => getComputedStyle(element).backgroundColor)
  await expect.poll(switchBackground).toBe(highlight)
  await switchedOn.click()
  await expect.poll(switchBackground).not.toBe(highlight)
})
