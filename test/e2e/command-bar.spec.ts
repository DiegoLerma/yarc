import { expect, test, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  activeTabId, app, base, closeOverlay, dispatch, mod, openCommandBar, openTab, overlay, overlayKind, pageWithUrl, pressInActiveTab, restart, scratchFolder, sidebar, space, state, useApp
} from './app'

useApp()

const pressInOverlay = (keyCode: string) =>
  app.evaluate((_electron, keyCode) => {
    const wc = (globalThis as any).arcBrowser.window.overlay.webContents
    for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode })
  }, keyCode)

const overlayMode = () => app.evaluate(() => (globalThis as any).arcBrowser.window.overlayMode)

test('the New Tab button opens a page from the command bar at the top of Today', async () => {
  await (await sidebar()).locator('.newtab').click()
  const input = (await overlay()).locator('.command input')
  await expect(input).toBeFocused()

  await input.fill(`${base}/one`)
  await input.press('Enter')

  await expect.poll(async () => (await space()).today[0]?.url).toBe(`${base}/one`)
  await expect((await sidebar()).locator('.row.active .title')).toHaveText('Page one')
})

test('Ctrl/Cmd+T on a web page opens the command bar', async () => {
  const one = await openTab('/one')

  await pressInActiveTab('T', [mod])

  const input = (await overlay()).locator('.command input')
  await expect.poll(overlayKind).toBe('command')
  await input.fill(`${base}/two`)
  await input.press('Enter')
  await expect.poll(async () => (await space()).today.map((tab) => tab.url)).toEqual([`${base}/two`, `${base}/one`])
  expect((await space()).today[1].id).toBe(one)
})

test('the command bar finds an open tab and switches to it', async () => {
  const one = await openTab('/one')
  await openTab('/two')
  const bar = await openCommandBar()

  await bar.locator('.command input').fill('page one')

  await expect(bar.locator('.result').first()).toContainText('Page one')
  await expect(bar.locator('.result.sel .hint')).toContainText('Switch to Tab')
  await bar.locator('.command input').press('Enter')
  await expect.poll(activeTabId).toBe(one)
})

test('typing a canvas’s name offers it, and Enter opens it', async () => {
  const canvasId: string = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    return browser.canvases.create(browser.space, 'Kitchen moodboard').id
  })
  const bar = await openCommandBar()

  await bar.locator('.command input').fill('kitchen mood')

  await expect(bar.locator('.result').first()).toContainText('Kitchen moodboard')
  await expect(bar.locator('.result.sel .hint')).toHaveText('Open Canvas')
  await bar.locator('.command input').press('Enter')
  await expect.poll(activeTabId).toBe(canvasId)
  await expect.poll(overlayKind).toBe('none')
})

test('the command bar stays open while a page behind it finishes loading', async () => {
  // Windows gives the keyboard to a page whenever it commits a navigation; that blur used to close the bar.
  // As if the user were in YARC: the test window needn't be the foreground app (leaving the window still closes the bar).
  await app.evaluate(() => ((globalThis as any).arcBrowser.window.win.isFocused = () => true))
  await dispatch({ type: 'open', url: `${base}/agent-slow-page`, where: 'tab' })
  const slowPage = await activeTabId()
  await openCommandBar()

  await expect.poll(async () => (await state()).live[slowPage]?.loading, { message: 'the page behind the bar finished loading' }).toBe(false)

  // Main hands the keyboard back to the bar 50 ms after a blur, or closes it: the bar holding the keyboard means that has happened.
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.overlay.webContents.isFocused())).toBe(true)
  expect(await overlayKind()).toBe('command')
})

test('the command bar completes the address of a site you have open as you type, and Backspace takes the completion back', async () => {
  await openTab('/one')
  const input = (await openCommandBar()).locator('.command input')

  await input.pressSequentially('127.0.0')

  await expect(input).toHaveValue(/^127\.0\.0\.1:\d+\//)
  expect(await input.evaluate((field: HTMLInputElement) => field.selectionStart), 'the completed part is selected').toBe('127.0.0'.length)
  await input.press('Backspace')
  await expect(input).toHaveValue('127.0.0')
})

test('a site name then Tab searches that site, and Backspace in the empty search leaves it and puts back the site name', async () => {
  const bar = await openCommandBar()
  const input = bar.locator('.command input')
  await input.pressSequentially('you')
  await expect(bar.locator('.command .tab-hint')).toContainText('Search YouTube')

  await pressInOverlay('Tab')

  // The chip's icon can't load offline, and its stand-in letter is text too.
  await expect(bar.locator('.command .site-chip')).toHaveText(/YouTube$/)
  await expect(input).toHaveValue('')
  await expect(input).toHaveAttribute('placeholder', 'Search YouTube…')
  await pressInOverlay('Backspace')
  await expect(bar.locator('.command .site-chip')).toHaveCount(0)
  await expect(input).toHaveValue('you')
  await expect(bar.locator('.command .tab-hint')).toContainText('Search YouTube')

  await pressInOverlay('Tab')

  await expect(bar.locator('.command .site-chip')).toHaveText(/YouTube$/)
  await input.pressSequentially('lofi beats')
  await expect(bar.locator('.result.sel')).toContainText('Search YouTube')
  await input.press('Enter')
  await expect.poll(async () => (await space()).today[0]?.url).toBe('https://www.youtube.com/results?search_query=lofi%20beats')
})

test('launching to an empty window shows the start surface, whose search field opens the command bar, and ⌘T opens it again after Escape closed it', async () => {
  const pressInFocusedView = (keyCode: string, modifiers: string[] = []) =>
    app.evaluate(({ webContents }, [key, held]) => {
      const focused = webContents.getFocusedWebContents()
      if (!focused) return false
      focused.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: held as any })
      focused.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers: held as any })
      return true
    }, [keyCode, modifiers] as const)
  expect((await space()).activeItemId, 'a new profile has no tab open').toBeUndefined()

  await restart({ YARC_STARTUP_SCREENS: '1' })

  const start = await sidebar()
  await expect(start.locator('.start-surface')).toBeVisible()
  expect(await overlayKind()).toBe('none')
  await app.evaluate(() => {
    const window = (globalThis as any).arcBrowser.window.win
    window.show()
    window.focus()
  })
  await start.locator('.start-search').click()
  await expect.poll(overlayKind).toBe('command')
  expect(await pressInFocusedView('Escape')).toBe(true)
  await expect.poll(overlayKind).toBe('none')
  expect(await pressInFocusedView('T', [mod])).toBe(true)
  await expect.poll(overlayKind).toBe('command')
})

test('with the command bar open, a click on New Tab keeps it open, and a click on a tab in the sidebar selects it and closes the bar', async () => {
  const first = await openTab('/bar-first')
  await openTab('/bar-second')
  await dispatch({ type: 'overlay', mode: { kind: 'command' } })
  const overlayBounds = await app.evaluate(() => (globalThis as any).arcBrowser.window.overlay.getBounds())
  expect(overlayBounds.x, 'the bar leaves the sidebar free to click').toBeGreaterThanOrEqual((await state()).layout.content.x)

  await (await sidebar()).locator('.newtab').click()

  // The New Tab button asks for a bar for a new tab; the one opened above had no target.
  await expect.poll(overlayMode).toMatchObject({ kind: 'command', target: 'tab' })
  await (await sidebar()).locator('.row', { hasText: 'Page bar-first' }).click()
  await expect.poll(activeTabId).toBe(first)
  await expect.poll(overlayKind).toBe('none')
})

const resizeWindow = (width: number, height: number) =>
  app.evaluate((_electron, [width, height]) => (globalThis as any).arcBrowser.window.win.setContentSize(width, height), [width, height] as const)

test('Explore YARC opens only on request, and hiding the invitation lasts across restarts', async () => {
  const start = await sidebar()
  const invitation = start.getByRole('button', { name: 'Explore YARC', exact: true })
  const tips = start.getByRole('navigation', { name: 'Explore YARC' })
  await expect(invitation).toBeVisible()
  await expect(tips).toBeHidden()

  await invitation.press('Enter')
  await expect(tips).toBeVisible()
  await start.keyboard.press('Tab')
  await expect(tips.getByRole('button', { name: 'Set Up Sync' })).toBeFocused()
  await start.keyboard.press('Escape')
  await expect(tips).toBeHidden()
  await expect(invitation).toBeFocused()
  await invitation.click()
  await tips.getByRole('button', { name: 'Set Up Sync' }).click()
  await expect.poll(overlayMode).toMatchObject({ kind: 'settings', section: 'sync' })
  await closeOverlay()
  await expect(tips).toBeHidden()

  await start.getByRole('button', { name: 'Hide Explore YARC for good' }).click()
  await expect(invitation).toBeHidden()
  await restart()
  const reopened = await sidebar()
  await expect(reopened.locator('.start-search')).toBeVisible()
  await expect(reopened.locator('.start-guide')).toHaveCount(0)
})

test('Explore YARC leaves search usable in the smallest window', async () => {
  const start = await sidebar()
  await resizeWindow(520, 360)
  await expect.poll(() => start.evaluate(() => [innerWidth, innerHeight])).toEqual([520, 360])
  const search = start.locator('.start-search')
  const tips = start.getByRole('navigation', { name: 'Explore YARC' })
  await start.getByRole('button', { name: 'Explore YARC', exact: true }).click()
  await expect(tips).toBeVisible()
  const field = (await search.boundingBox())!
  expect((await tips.boundingBox())!.y).toBeGreaterThan(field.y + field.height)
  await search.click()
  await expect.poll(overlayKind).toBe('command')
  await expect(tips).toBeHidden()
})

test('once the system has said that another browser opens links, the command bar offers to make YARC the default', async () => {
  await app.evaluate(({ app: electronApp }) => {
    electronApp.getApplicationNameForProtocol = () => 'Another Browser'
  })

  const offered = async () => {
    const bar = await openCommandBar()
    await expect(bar.locator('.result').first()).toBeVisible()
    return bar.locator('.result .t').allTextContents()
  }
  await expect.poll(offered).toContain('Make YARC the Default Browser')
})

/** Where the bar is on the window, once the overlay has been laid out for the window's current size. */
async function barOnWindow(bar: Page) {
  const box = (await bar.locator('.panel.command').boundingBox())!
  const viewport = await bar.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  const { bounds, size, content } = await app.evaluate(() => {
    const window = (globalThis as any).arcBrowser.window
    const [width, height] = window.win.getContentSize()
    return { bounds: window.overlay.getBounds(), size: { width, height }, content: (globalThis as any).arcBrowser.snapshot().layout.content }
  })
  return {
    size,
    laidOut: viewport.width === bounds.width && viewport.height === bounds.height,
    centred: Math.abs(bounds.x + box.x + box.width / 2 - size.width / 2) <= 1,
    atAThirdDown: Math.abs(bounds.y + box.y - size.height * 0.35) <= 1,
    clearOfSidebar: bounds.x + box.x >= content.x,
    insideWindow: box.y + box.height <= viewport.height
  }
}

test('the command bar sits centred on the window at 35% of its height with the sidebar shown or hidden, moves right of the sidebar in a narrow window, and keeps its results inside a short one', async () => {
  // Small enough for the macOS runners' screen, which shrinks a taller window.
  await resizeWindow(1400, 600)
  for (const sidebarVisible of [false, true]) {
    await dispatch({ type: 'settings', patch: { sidebarVisible } })
    const bar = await openCommandBar()
    await expect.poll(() => barOnWindow(bar), `sidebar ${sidebarVisible ? 'shown' : 'hidden'}`).toMatchObject({ size: { width: 1400, height: 600 }, laidOut: true, centred: true, atAThirdDown: true })
  }

  await resizeWindow(760, 600)

  const narrowBar = await openCommandBar()
  await expect.poll(() => barOnWindow(narrowBar)).toMatchObject({ size: { width: 760, height: 600 }, laidOut: true, clearOfSidebar: true })

  await resizeWindow(760, 360)
  await closeOverlay()
  await dispatch({ type: 'overlay', mode: { kind: 'command', initial: 'e' } })

  const shortBar = await overlay()
  await expect(shortBar.locator('.command .result').first()).toBeVisible()
  await expect.poll(() => barOnWindow(shortBar)).toMatchObject({ size: { width: 760, height: 360 }, laidOut: true, insideWindow: true })
})

test('searching inside a site whose query starts like its own address does not autocomplete the site URL', async () => {
  const bar = await openCommandBar()
  const input = bar.locator('.command input')
  await input.pressSequentially('you')
  await expect(bar.locator('.command .tab-hint')).toContainText('Search YouTube')

  await pressInOverlay('Tab')
  await expect(bar.locator('.command .site-chip')).toHaveText(/YouTube$/)

  await input.pressSequentially('yoga')
  await expect(input).toHaveValue('yoga')
  await input.press('Enter')
  await expect.poll(async () => (await space()).today[0]?.url).toBe('https://www.youtube.com/results?search_query=yoga')
})

test('pressing Enter immediately after changing the query opens the new query instead of the previous top hit', async () => {
  const one = await openTab('/one')
  await openTab('/two')
  const bar = await openCommandBar()
  const input = bar.locator('.command input')

  await input.fill('page one')
  await expect(bar.locator('.result.sel')).toContainText('Page one')

  await input.fill('page one extra')
  await input.press('Enter')

  await expect.poll(async () => (await space()).today.length).toBe(3)
  expect(await activeTabId()).not.toBe(one)
  expect((await space()).today[0]?.url).toContain('page%20one%20extra')
})

test('editing the query resets arrow selection even when returning to the same text', async () => {
  const one = await openTab('/one')
  await openTab('/two')
  const bar = await openCommandBar()
  const input = bar.locator('.command input')

  await input.fill('one')
  await expect(bar.locator('.result.sel .t')).toHaveText('one')
  await expect(bar.locator('.result').nth(1).locator('.t')).toHaveText('Page one')

  await input.press('ArrowDown')
  await expect(bar.locator('.result.sel .t')).toHaveText('Page one')

  await input.press('x')
  await input.press('Backspace')
  await expect(bar.locator('.result.sel .t')).toHaveText('one')

  await input.press('Enter')
  await expect.poll(async () => (await space()).today.length).toBe(3)
  expect(await activeTabId()).not.toBe(one)
})

test('short command prefixes yield to visited sites and web search while strong command queries still win Enter', async () => {
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.profiles.get(browser.space.profileId).history.visit('https://exa.example/', 'Exa')
  })
  const bar = await openCommandBar()
  const input = bar.locator('.command input')

  await input.pressSequentially('ex')
  await expect(bar.locator('.result.sel .t')).toHaveText('Exa')
  await expect(input).toHaveValue('exa.example')

  await input.fill('cl')
  await expect(bar.locator('.result.sel .t')).toHaveText('cl')
  await expect(bar.locator('.result').nth(1).locator('.t')).toHaveText('Close Tab')

  await input.fill('setti')
  await expect(bar.locator('.result.sel .t')).toHaveText('Settings')
})

/** Every search engine suggests `suggestion` from now on. */
const searchEnginesSuggest = (suggestion: string) =>
  app.evaluate(({ session }, suggestion) => {
    const asked: string[] = ((globalThis as any).suggestionsAskedFrom = [])
    session.defaultSession.protocol.handle('https', (request) => {
      asked.push(request.url)
      return Response.json(['', [suggestion]])
    })
  }, suggestion)
const suggestionsAskedFrom = (): Promise<string[]> => app.evaluate(() => (globalThis as any).suggestionsAskedFrom)

test('with Kagi as the search engine, what you type goes to Kagi for suggestions and to nobody else', async () => {
  await searchEnginesSuggest('zebra crossing')
  await dispatch({ type: 'settings', patch: { searchEngine: 'kagi' } })
  const bar = await openCommandBar()

  await bar.locator('.command input').fill('zebra')

  await expect(bar.locator('.result', { hasText: 'zebra crossing' })).toBeVisible()
  expect(await suggestionsAskedFrom()).toEqual(['https://kagisuggest.com/api/autosuggest?q=zebra'])
})

test('a file’s path typed in the command bar opens the file, and no search engine hears of it', async () => {
  await searchEnginesSuggest('zebra crossing')
  const path = join(scratchFolder(), 'My page.html')
  writeFileSync(path, '<!doctype html><title>My page</title><h1>From this computer</h1>')
  const bar = await openCommandBar()
  const input = bar.locator('.command input')
  await input.fill('zebra')
  const suggested = bar.locator('.result', { hasText: 'zebra crossing' })
  await expect(suggested).toBeVisible()
  const askedForZebra = await suggestionsAskedFrom()

  await input.fill(path)

  await expect(bar.locator('.result.sel')).toContainText('Open File')
  // The last suggestions stay on screen until the ones for the path are in: none.
  await expect(suggested).toHaveCount(0)
  expect(await suggestionsAskedFrom()).toEqual(askedForZebra)
  await input.press('Enter')
  await expect((await pageWithUrl('My%20page.html')).getByRole('heading')).toHaveText('From this computer')
})

test('typing node.js searches for it, and its address is the second choice', async () => {
  const bar = await openCommandBar()
  const input = bar.locator('.command input')

  await input.fill('node.js')

  await expect(bar.locator('.result')).toHaveText([/node\.js\s*Search Google/, /https:\/\/node\.js\s*Open URL/])
  await input.press('Enter')
  await expect.poll(async () => (await space()).today[0]?.url).toBe('https://www.google.com/search?q=node.js')
})
