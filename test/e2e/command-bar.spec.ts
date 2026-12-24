import { expect, test, type Locator, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  activeTabId, app, base, closeOverlay, compose, dispatch, finishComposing, mod, openCommandBar, openTab, overlay, overlayKind, pageWithUrl, pressInActiveTab, pressInFocusedView, restart, scratchFolder, sidebar, space, state, useApp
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

test('with nothing typed, the command bar lists the tabs used last without the ones on screen, and Enter goes back to the previous one', async () => {
  const [, two, three] = [await openTab('/one'), await openTab('/two'), await openTab('/three')]
  await dispatch({ type: 'activate', id: two })
  const bar = await openCommandBar()
  const rows = bar.locator('.result', { hasText: 'Switch to Tab' }).locator('.t')
  await expect(rows).toHaveText(['Page three', 'Page one'])

  await bar.locator('.command input').press('Enter')

  await expect.poll(activeTabId).toBe(three)
  await openCommandBar()
  await expect(rows).toHaveText(['Page two', 'Page one'])

  await dispatch({ type: 'splitWith', id: two })
  await openCommandBar()
  await expect(rows).toHaveText(['Page one'])
})

test('first steps wait below the open tabs, two at a time, until Hide puts them away, and typing still finds them', async () => {
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.defaultBrowser?.isYarc), { message: 'YARC knows which browser is the default' }).toBe(false)
  const bar = await openCommandBar()
  const input = bar.locator('.command input')
  const rows = bar.locator('.result .t')
  await expect(rows).toHaveText(['Import from Arc', 'Make YARC the Default Browser'])

  await openTab('/one')
  await openTab('/two')
  await openCommandBar()
  await expect(rows).toHaveText(['Page one', 'Import from Arc', 'Make YARC the Default Browser'])

  await bar.getByRole('button', { name: 'Hide' }).click()

  await expect(rows).toHaveText(['Page one'])
  await expect(input).toBeFocused()
  await closeOverlay()
  await openCommandBar()
  await expect(rows).toHaveText(['Page one'])
  await input.fill('import from')
  await expect(rows.first()).toHaveText('Import from Arc')
})

test('the command bar offers to switch to another space, but not to the one you’re in', async () => {
  const here = (await space()).name
  await dispatch({ type: 'createSpace', name: 'Errands', color: '#7c6cf2' })
  const bar = await openCommandBar()

  await bar.locator('.command input').fill('switch to')

  await expect(bar.locator('.result', { hasText: /Switch to/ }).locator('.t')).toHaveText([new RegExp(`${here}$`)])
})

test('search suggestions come before far-fetched matches, and arriving late they leave the row you picked where it is', async () => {
  await openTab('/one')
  await app.evaluate(({ net }) => {
    const suggestionsArrive = new Promise((resolve) => ((globalThis as any).letSuggestionsArrive = resolve))
    net.fetch = async () => {
      ;(globalThis as any).suggestionsAskedFor = true
      await suggestionsArrive
      return new Response(JSON.stringify(['', ['zap sound', 'zap game']]))
    }
  })
  const bar = await openCommandBar()
  const input = bar.locator('.command input')
  await input.fill('zpsmth')
  await expect(bar.locator('.result .t')).toHaveText(['zpsmth', 'Zap Something'])
  await input.press('ArrowDown')
  await expect.poll(() => app.evaluate(() => (globalThis as any).suggestionsAskedFor)).toBe(true)

  const answered = bar.evaluate(() => (window as any).arc.suggest('zpsmth'))
  await app.evaluate(() => (globalThis as any).letSuggestionsArrive())
  expect(await answered).toEqual(['zap sound', 'zap game'])

  await expect(bar.locator('.result.sel .t')).toHaveText('Zap Something')
  await input.fill('zpsmthng')
  await expect(bar.locator('.result .t')).toHaveText(['zpsmthng', 'zap sound', 'zap game', 'Zap Something'])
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

test('a word written with an input method stays as it is written, the Enter that accepts it opens nothing, and the next one does', async () => {
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.profiles.get(browser.space.profileId).history.visit('https://exa.example/', 'Exa')
  })
  const bar = await openCommandBar()
  const input = bar.locator('.command input')
  for (const letters of ['ex', 'exa']) {
    await compose(bar, letters)
    await expect(bar.locator('.result.sel .t'), `the rows for ${letters}`).toHaveText('Exa')
  }

  await pressInOverlay('Enter')
  await compose(bar, 'exam')

  await expect(input).toHaveValue('exam')
  await finishComposing(bar, 'exa')
  await expect(input, 'the finished word is completed').toHaveValue('exa.example')
  expect((await space()).today).toEqual([])
  await pressInOverlay('Enter')
  await expect.poll(async () => (await space()).today.map((tab) => tab.url)).toEqual(['https://exa.example/'])
})

const ignoreTheComputersOwnPointer = () => app.evaluate(() => (globalThis as any).arcBrowser.window.win.setIgnoreMouseEvents(true))

test('a pointer that lies still where the rows appear selects nothing, and moving it selects the row under it', async () => {
  await ignoreTheComputersOwnPointer()
  for (const path of ['/one', '/two', '/three', '/four']) await openTab(path)
  const bar = await openCommandBar()
  const input = bar.locator('.command input')
  const selected = bar.locator('.result.sel .t')
  const { x, y } = (await bar.locator('.result', { hasText: 'Page one' }).boundingBox())!
  const moveWithoutMovement = () => bar.mouse.move(x + 20, y + 20)

  await moveWithoutMovement()
  await input.press('ArrowDown')
  await expect(selected).toHaveText('Page two')

  await bar.mouse.move(x + 21, y + 20)
  await expect(selected).toHaveText('Page one')

  await input.fill('nothing like it')
  await expect(bar.locator('.result')).toHaveCount(1)
  await moveWithoutMovement()
  await input.fill('page')
  await expect(bar.locator('.result:hover')).toHaveCount(1)
  await moveWithoutMovement()
  await input.press('ArrowDown')
  await expect(bar.locator('.result').nth(1)).toHaveClass(/sel/)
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

test('the start page’s search field stays at 35% of the window’s height when the window shrinks just as the sidebar opens', async () => {
  const start = await sidebar()
  await dispatch({ type: 'toggleSidebar' })
  await resizeWindow(1000, 700)
  await expect.poll(() => start.evaluate(() => innerHeight)).toBe(700)

  await dispatch({ type: 'toggleSidebar' })
  await resizeWindow(900, 500)

  await expect.poll(async () => (await start.locator('.start-search').boundingBox())?.y).toBeCloseTo(500 * 0.35, 0)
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

test('the search field keeps its height as you type, a long tab title uses its whole row, and in a short window Worth Knowing makes room for the list', async () => {
  for (const path of ['/one', '/two', '/three', '/four', '/five']) await openTab(path)
  await dispatch({ type: 'rename', id: (await space()).today[1].id, title: 'A title that goes on '.repeat(12) })
  await resizeWindow(1000, 640)
  const bar = await openCommandBar()
  const heightOnScreen = async (selector: string) => (await bar.locator(selector).boundingBox())?.height
  await expect.poll(() => heightOnScreen('.command .field')).toBe(64)
  const [title, row] = [await bar.locator('.result .t').first().boundingBox(), await bar.locator('.result .text').first().boundingBox()]
  expect(title!.width).toBeCloseTo(row!.width, 0)
  await expect(bar.locator('.worth-knowing')).toBeVisible()

  await bar.locator('.command input').fill('p')
  await expect(bar.locator('.worth-knowing')).toHaveCount(0)
  expect(await heightOnScreen('.command .field')).toBe(64)

  await resizeWindow(1000, 500)
  await openCommandBar()
  await expect(bar.locator('.worth-knowing')).toBeHidden()
  await expect.poll(() => heightOnScreen('.command .field')).toBe(64)
  expect(await heightOnScreen('.command .results'), 'four rows fit').toBeGreaterThan(4 * 50)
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
  await openTab('/one')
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

const visitPages = (titles: Record<string, string>, times = 1) =>
  app.evaluate((_electron, [titles, times]) => {
    const browser = (globalThis as any).arcBrowser
    for (const [url, title] of Object.entries(titles)) for (let visit = 0; visit < times; visit++) browser.profiles.get(browser.space.profileId).history.visit(url, title)
  }, [titles, times] as const)
/** What a real paste does to the field, without touching the machine's clipboard. */
const paste = (field: Locator, text: string, { thenEnterAtOnce = false } = {}) =>
  field.evaluate((input, { text, thenEnterAtOnce }) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: text }))
    if (thenEnterAtOnce) input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }))
  }, { text, thenEnterAtOnce })
const visitedAddresses = () =>
  app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    return browser.profiles.get(browser.space.profileId).history.recent().map((visit: { url: string }) => visit.url) as string[]
  })

test('the tab picked for a text is what Enter goes to for it from then on, also after a restart', async () => {
  const tabs = { 'Page one': await openTab('/one'), 'Page two': await openTab('/two') }
  const three = await openTab('/three')
  const pageRows = (bar: Page) => bar.locator('.result .t', { hasText: /^Page (one|two)$/ })
  const bar = await openCommandBar()
  await bar.locator('.command input').fill('page')
  await expect(pageRows(bar)).toHaveCount(2)
  const picked = (await pageRows(bar).nth(1).textContent()) as keyof typeof tabs

  await pageRows(bar).nth(1).click()

  await expect.poll(activeTabId).toBe(tabs[picked])
  await dispatch({ type: 'activate', id: three })
  await openCommandBar()
  await bar.locator('.command input').fill('page')
  await expect(bar.locator('.result.sel .t')).toHaveText(picked)

  await restart()
  await dispatch({ type: 'activate', id: three })
  const barAfter = await openCommandBar()
  await barAfter.locator('.command input').fill('pag')
  await expect(barAfter.locator('.result.sel .t')).toHaveText(picked)
  await barAfter.locator('.command input').press('Enter')
  await expect.poll(activeTabId).toBe(tabs[picked])
})

test('the search picked over a page is what Enter does for that text from then on', async () => {
  await searchEnginesSuggest('exact change')
  await visitPages({ 'https://exa.example/': 'Exa' })
  const bar = await openCommandBar()
  const input = bar.locator('.command input')
  await input.pressSequentially('exa')
  await expect(bar.locator('.result.sel .t')).toHaveText('Exa')

  await input.press('ArrowDown')
  await input.press('Enter')

  await expect.poll(overlayKind).toBe('none')
  await openCommandBar()
  await input.pressSequentially('exa')
  await expect(bar.locator('.result .t').nth(1)).toHaveText('Exa')
  await expect(bar.locator('.result.sel .t')).toHaveText('exa')
  await expect(input).toHaveValue('exa')
  await bar.locator('.result.sel').hover()
  await expect(bar.getByRole('button', { name: 'Remove from Suggestions' })).toHaveCount(0)
})

test('what is picked in an incognito window is remembered nowhere', async () => {
  await openTab('/one')
  await app.evaluate((_electron, url) => void ((globalThis as any).incognito = (globalThis as any).arcBrowser.openIncognito(url)), `${base}/two`)
  await app.evaluate(() => (globalThis as any).incognito.dispatch({ type: 'overlay', mode: { kind: 'command', target: 'tab' } }))
  let bar!: Page
  await expect(async () => {
    for (const page of app.windows().filter((window) => window.url().includes('overlay.html'))) {
      if (await page.evaluate(async () => (await (globalThis as any).arc.getState()).incognito)) bar = page
    }
    await expect(bar.locator('.command input')).toBeFocused({ timeout: 500 })
  }).toPass()

  await bar.locator('.command input').fill('show his')
  await expect(bar.locator('.result.sel .t')).toHaveText('Show History')
  await bar.locator('.command input').press('Enter')

  await expect.poll(() => app.evaluate(() => (globalThis as any).incognito.window.overlayMode.kind)).toBe('library')
  const remembered = await app.evaluate(() =>
    ['incognito', 'arcBrowser'].flatMap((name) => {
      const browser = (globalThis as any)[name]
      return browser.profiles.get(browser.space.profileId).history.picks.matching('show his')
    })
  )
  expect(remembered).toEqual([])
})

test('a page is removed from the suggestions with the button on its row or with a key, and leaves the history under every address its row stood for', async () => {
  await ignoreTheComputersOwnPointer()
  await visitPages({ 'https://port.example/plan?page=2': 'Harbour plan', 'https://port.example/plan': 'Harbour plan', 'https://port.example/map': 'Harbour map', 'https://port.example/tides': 'Harbour tides' })
  const bar = await openCommandBar()
  const input = bar.locator('.command input')
  const rows = bar.locator('.result .t', { hasText: /^Harbour/ })
  await input.fill('harbour')
  await expect(rows).toHaveCount(3)
  const remove = bar.getByRole('button', { name: 'Remove from History' })
  await expect(remove).toHaveCount(0)

  await rows.filter({ hasText: 'plan' }).hover()
  await remove.click()

  await expect(rows.filter({ hasText: 'plan' })).toHaveCount(0)
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('harbour')
  await expect.poll(visitedAddresses).toHaveLength(2)

  await rows.filter({ hasText: 'map' }).hover()
  await input.press(process.platform === 'darwin' ? 'Alt+Meta+Backspace' : 'Shift+Delete')

  await expect(rows).toHaveText(['Harbour tides'])
  await expect(bar.getByRole('status')).toHaveText('Harbour map removed')
  await expect.poll(visitedAddresses).toEqual(['https://port.example/tides'])
  await input.fill('harbou')
  await expect(rows).toHaveText(['Harbour tides'])
})

test('a double click on the button that removes a suggestion removes one page and opens none', async () => {
  await visitPages({ 'https://port.example/plan': 'Harbour plan', 'https://port.example/map': 'Harbour map', 'https://port.example/tides': 'Harbour tides' })
  const bar = await openCommandBar()
  const rows = bar.locator('.result .t', { hasText: /^Harbour/ })
  await bar.locator('.command input').fill('harbour')
  await expect(rows).toHaveCount(3)
  await rows.first().hover()

  await bar.getByRole('button', { name: 'Remove from History' }).dblclick()

  await expect(rows).toHaveCount(2)
  await expect.poll(visitedAddresses).toHaveLength(2)
  expect(await overlayKind()).toBe('command')
})

test('Backspace on a completed address makes Enter open what was typed, and from then on it isn’t completed', async () => {
  await visitPages({ 'https://port.example/plans/one': 'Plan one' }, 4)
  const bar = await openCommandBar()
  const input = bar.locator('.command input')
  await input.pressSequentially('port.example/plans')
  await expect(input).toHaveValue('port.example/plans/one')

  await input.press('Backspace')
  await expect(bar.locator('.result.sel .t')).toHaveText('https://port.example/plans')
  await input.press('Enter')

  await expect.poll(async () => (await space()).today.map((tab) => tab.url)).toEqual(['https://port.example/plans'])
  await openCommandBar()
  await input.pressSequentially('port.example/plans')
  await expect(bar.locator('.result .t', { hasText: 'Plan one' })).toBeVisible()
  await expect(bar.locator('.result.sel .t')).toHaveText('https://port.example/plans')
  await expect(input).toHaveValue('port.example/plans')
})

test('an address typed is completed to the page used often, and one pasted opens exactly that address, also when Enter comes before the rows', async () => {
  await visitPages({ 'https://repo.example/acme/app/pull/408': 'Pull request 408' }, 4)
  const opened = async () => (await space()).today.map((tab) => tab.url)
  const bar = await openCommandBar()
  const input = bar.locator('.command input')

  await input.pressSequentially('repo.example/acme/app')
  await expect(input).toHaveValue('repo.example/acme/app/pull/408')
  await paste(input, 'repo.example/acme/app')

  await expect(bar.locator('.result .t')).toHaveText(['https://repo.example/acme/app', 'Pull request 408'])
  await expect(bar.locator('.result.sel .t')).toHaveText('https://repo.example/acme/app')
  await expect(input).toHaveValue('repo.example/acme/app')
  await input.press('Enter')
  await expect.poll(opened).toEqual(['https://repo.example/acme/app'])

  await openCommandBar()
  await paste(input, 'repo.example/acme/app/pull/40', { thenEnterAtOnce: true })
  await expect.poll(opened).toEqual(['https://repo.example/acme/app/pull/40', 'https://repo.example/acme/app'])
})

test('a pasted word is searched for, and typing it still goes to the site used', async () => {
  await visitPages({ 'https://exa.example/': 'Exa' })
  const bar = await openCommandBar()
  const input = bar.locator('.command input')
  await paste(input, 'exa')
  await expect(bar.locator('.result .t')).toHaveText(['exa', 'Exa'])
  await input.press('Enter')
  await expect.poll(async () => (await space()).today[0]?.url).toContain('q=exa')

  await openCommandBar()
  await input.pressSequentially('exa')

  await expect(bar.locator('.result.sel .t')).toHaveText('Exa')
  await expect(input).toHaveValue('exa.example')
})

test('a typed address goes to a tab with a longer address only when its page is visited often', async () => {
  const one = await openTab('/one')
  await openTab('/two')
  const bar = await openCommandBar()
  const input = bar.locator('.command input')
  await input.pressSequentially(`${base.replace('http://', '')}/on`)
  await expect(bar.locator('.result .t', { hasText: 'Page one' })).toBeVisible()
  await expect(bar.locator('.result.sel .t')).toHaveText(`${base}/on`)

  await visitPages({ [`${base}/one`]: 'Page one' }, 3)
  await input.press('e')
  await input.press('Backspace')

  await expect(bar.locator('.result.sel .t')).toHaveText('Page one')
  await input.press('Enter')
  await expect.poll(activeTabId).toBe(one)
})

test('removing a command that was picked before only forgets the pick', async () => {
  const bar = await openCommandBar()
  const input = bar.locator('.command input')
  await input.fill('hist')
  await bar.locator('.result .t', { hasText: 'Show History' }).click()
  await expect.poll(overlayKind).toBe('library')
  await openCommandBar()
  await input.fill('hist')
  await expect(bar.locator('.result.sel .t')).toHaveText('Show History')
  await bar.locator('.result.sel').hover()
  await expect(bar.getByRole('button', { name: 'Remove from Suggestions' })).toBeVisible()

  await input.press('Shift+Delete')

  await expect(bar.locator('.result.sel .t')).toHaveText('hist')
  await input.fill('his')
  await expect(bar.locator('.result .t', { hasText: 'Show History' })).toBeVisible()
  await input.fill('hist')
  await expect(bar.locator('.result .t', { hasText: 'Show History' })).toBeVisible()
  await expect(bar.locator('.result.sel .t')).toHaveText('hist')
})

test('typing the address of the page in front offers to open it again, because switching to it would do nothing', async () => {
  await openTab('/one')
  const bar = await openCommandBar()
  const input = bar.locator('.command input')

  await input.pressSequentially(base.replace('http://', '').slice(0, -1))
  await expect(bar.locator('.result', { hasText: 'Page one' })).toBeVisible()

  await expect(bar.locator('.result', { hasText: 'Switch to Tab' })).toHaveCount(0)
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
