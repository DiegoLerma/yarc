import { expect, test, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  answerQuestion,
  app,
  base,
  captureNextMenu,
  chooseFromCapturedMenu,
  compose,
  dispatch,
  mod,
  openTab,
  otherSite,
  overlayKind,
  pageWithUrl,
  publicSite,
  restart,
  scratchFolder,
  selectInNewWindow,
  space,
  state,
  useApp,
  userData
} from './app'

useApp()

type LittleInfo = { profile: string; url: string; size: number[] }
const littles = (): Promise<LittleInfo[]> =>
  app.evaluate(() => (globalThis as any).arcBrowser.openLittles().map((little: any) => ({ profile: little.profile.id, url: little.url, size: little.win.getSize() })))

/** The page whose address has `fragment` in the main window `wins[index]`, or the Little Window `openLittles()[index]`. */
async function pageOfWindow(fragment: string, kind: 'main' | 'little', index: number): Promise<Page> {
  let found: Page | undefined
  // A page still listed while its window closes has no window to find.
  const isTheWindow = (page: Page) =>
    app
      .browserWindow(page)
      .then((window) =>
        window.evaluate((win, [wanted, at]) => {
          const browser = (globalThis as any).arcBrowser
          return win === (wanted === 'main' ? browser.wins[at]?.main.win : browser.openLittles()[at]?.win)
        }, [kind, index] as const)
      )
      .catch(() => false)
  await expect
    .poll(async () => {
      for (const page of app.windows().filter((candidate) => candidate.url().includes(fragment) && !candidate.isClosed())) if (await isTheWindow(page)) found = page
      return !!found
    })
    .toBe(true)
  return found!
}

const littleToolbar = () => pageOfWindow('little.html', 'little', 0)

const openInLittleWindow = async (path: string) => {
  await dispatch({ type: 'littleArc', url: `${base}${path}` })
  await pageWithUrl(path)
}

test('Little Window opens a page in a small window of its own, which moves into the main window as a new tab that can be left and selected again', async () => {
  await dispatch({ type: 'littleArc', url: `${base}/little` })

  await littleToolbar()
  await pageWithUrl(`${base}/little`)
  expect((await littles()).map((little) => little.url)).toEqual([`${base}/little`])

  await (await littleToolbar()).getByTitle('Move this page into the main window').click()

  await expect.poll(async () => (await space()).today[0]?.url).toBe(`${base}/little`)
  const moved = (await space()).today[0].id
  expect((await space()).activeItemId).toBe(moved)
  await expect.poll(async () => (await littles()).length).toBe(0)

  await openTab('/after-little')

  await dispatch({ type: 'activate', id: moved })

  expect((await state()).layout.views.map((view) => view.id)).toEqual([moved])
})

const pressInLittleWindow = (keyCode: string, modifiers: string[]) =>
  app.evaluate((_electron, [key, held]) => (globalThis as any).arcBrowser.openLittles()[0].liveTab.wc.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: held }), [
    keyCode,
    modifiers
  ] as const)

const pressInLittleToolbar = (keyCode: string) =>
  app.evaluate((_electron, key) => (globalThis as any).arcBrowser.openLittles()[0].win.webContents.sendInputEvent({ type: 'keyDown', keyCode: key }), keyCode)

const pageFillsLittleWindow = () =>
  app.evaluate(() => {
    const little = (globalThis as any).arcBrowser.openLittles()[0]
    return little.win.contentView.children.includes(little.liveTab.view)
  })

test('a Little Window names the site it opens and shows that it is loading before the page arrives, and can already move it into the main window', async () => {
  await dispatch({ type: 'littleArc', url: `${base}/never-loads` })

  const bar = await littleToolbar()
  await expect(bar.getByText('127.0.0.1')).toBeVisible()
  await expect(bar.getByRole('progressbar', { name: 'Loading' })).toBeVisible()

  await bar.getByTitle('Move this page into the main window').click()

  await expect.poll(async () => (await space()).today[0]?.url).toBe(`${base}/never-loads`)
})

test('a Little Window says whose site it is and that a page isn’t secure, however narrow it is', async () => {
  await dispatch({ type: 'littleArc', url: `${publicSite('www.paypal.com.secure-account-verification.customer-support.shop.test')}/sign-in` })
  const bar = await littleToolbar()
  await expect(bar.getByText('Not Secure')).toBeVisible()

  await app.evaluate(() => (globalThis as any).arcBrowser.openLittles()[0].win.setSize(440, 400))

  await expect.poll(() => bar.evaluate(() => innerWidth)).toBeLessThan(450)
  await expect(bar.locator('b', { hasText: new URL(publicSite()).host })).toBeInViewport({ ratio: 1 })
  await expect(bar.getByText('Not Secure')).toBeHidden()
  await expect(bar.getByTitle(/^Not secure: /)).toBeVisible()
})

test('a page that can’t be reached says so in its Little Window, and Try Again shows it once the site is back', async () => {
  await dispatch({ type: 'littleArc', url: `${base}/down-once` })
  const problem = (await littleToolbar()).getByRole('alert')
  await expect(problem.getByRole('heading')).toHaveText('Can’t reach 127.0.0.1')
  expect(await pageFillsLittleWindow()).toBe(false)

  await problem.getByRole('button', { name: 'Try Again' }).click()

  await expect((await pageWithUrl('/down-once')).locator('h1')).toHaveText('down-once')
  await expect(problem).toHaveCount(0)
  expect(await pageFillsLittleWindow()).toBe(true)
})

test('in a Little Window, Find in Page and zoom work on its page', async () => {
  await openTab('/in-the-main-window')
  await openInLittleWindow('/in-the-little-window')
  const bar = await littleToolbar()

  await pressInLittleWindow('F', [mod])

  const field = bar.getByPlaceholder('Find in page')
  await expect(field).toBeFocused()
  await field.fill('in-the-little-window')
  await expect(bar.getByText('1/1')).toBeVisible()

  await pressInLittleWindow('Escape', [])
  await expect(field).toHaveCount(0)

  await (process.platform === 'darwin' ? pressInLittleWindow('G', ['meta']) : pressInLittleWindow('F3', []))
  await expect(field).toHaveValue('in-the-little-window')
  await expect(bar.getByText('1/1')).toBeVisible()

  await pressInLittleWindow('=', [mod])

  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.openLittles()[0].liveTab.wc.getZoomLevel())).toBeGreaterThan(0)
})

test('the address of a Little Window can be typed over: an address opens there, and words are searched with the chosen search engine', async () => {
  await dispatch({ type: 'settings', patch: { searchEngine: 'duckduckgo' } })
  await openInLittleWindow('/one')
  const bar = await littleToolbar()
  const field = bar.getByRole('textbox', { name: 'Address' })

  await pressInLittleWindow('L', [mod])

  await expect(field).toHaveValue(`${base}/one`)
  await field.fill(`${base}/two`)
  await field.press('Enter')
  await expect((await pageWithUrl('/two')).locator('h1')).toHaveText('two')
  await expect(field).toHaveCount(0)

  await bar.getByRole('button', { name: '127.0.0.1' }).click()
  await field.fill(`${otherSite()}/never-loads`)
  await field.press('Enter')
  await expect(bar.getByRole('button', { name: 'localhost' }), 'the site on its way').toBeVisible()

  await pressInLittleWindow('L', [mod])
  await field.fill('harbour lights')
  await field.press('Enter')

  await expect.poll(async () => (await littles())[0].url).toBe('https://duckduckgo.com/?q=harbour%20lights')
})

test('in the address of a Little Window, Escape belongs to the word being written with an input method, and after it leaves the address', async () => {
  await openInLittleWindow('/one')
  const bar = await littleToolbar()
  const field = bar.getByRole('textbox', { name: 'Address' })
  await pressInLittleWindow('L', [mod])
  await expect(field).toBeFocused()

  await compose(bar, '日本')
  await pressInLittleToolbar('Escape')
  await compose(bar, '日本語')

  await expect(field).toHaveValue('日本語')
  await compose(bar, '')
  await pressInLittleToolbar('Escape')
  await expect(field).toHaveCount(0)
})

test('a new Little Window opens the chosen search engine', async () => {
  await dispatch({ type: 'settings', patch: { searchEngine: 'duckduckgo' } })

  await dispatch({ type: 'littleArc' })

  await expect((await littleToolbar()).getByText('duckduckgo.com', { exact: true })).toBeVisible()
})

const addProfile = (id: string, name: string) => app.evaluate((_electron, profile) => (globalThis as any).arcBrowser.state.profiles.push({ ...profile, favorites: [] }), { id, name })

test("picking another profile on the chip of a Little Window reopens its page with that profile, and the site's next Little Window opens with it, at the size the last one was left at", async () => {
  await addProfile('p-little', 'Chip')
  await openInLittleWindow('/little-profile')
  expect((await littles())[0].profile).not.toBe('p-little')
  await captureNextMenu('profileMenu')

  await (await littleToolbar()).getByTitle('Open this page with another profile').click()
  await chooseFromCapturedMenu('profileMenu', 'Chip')

  await expect.poll(async () => (await littles()).map((little) => little.profile)).toEqual(['p-little'])
  await expect((await littleToolbar()).locator('.little-profile')).toHaveText('Chip')
  // Electron sends 'resized' only for a resize by hand.
  await app.evaluate(() => {
    const { win } = (globalThis as any).arcBrowser.openLittles()[0]
    win.setSize(720, 520)
    win.emit('resized')
    win.close()
  })
  await expect.poll(async () => (await littles()).length).toBe(0)

  await dispatch({ type: 'littleArc', url: `${base}/another-page-of-the-site` })

  await expect.poll(async () => (await littles()).map((little) => little.profile)).toEqual(['p-little'])
  await expect.poll(async () => (await littles()).map((little) => little.size)).toEqual([[720, 520]])
})

// What Windows/macOS do when YARC is the default browser: start a second instance with the URL.
function launchSecondInstance(arg: string, cwd = process.cwd()): void {
  const exe = process.env.YARC_EXE
  const env = { ...process.env, YARC_USER_DATA: userData, YARC_TEST: '1' }
  const child = exe
    ? spawn(exe, ['--', arg], { cwd, env, stdio: 'ignore' })
    : spawn(require('electron') as unknown as string, [join(process.cwd(), 'out/main/index.js'), arg], { cwd, env, stdio: 'ignore' })
  child.unref()
}

test('a Little Window closed by hand can be reopened as a tab, but not one YARC closed for being left alone', async () => {
  await openInLittleWindow('/read-and-closed')
  await app.evaluate(() => (globalThis as any).arcBrowser.openLittles()[0].win.close())
  await expect.poll(littles).toEqual([])
  await openInLittleWindow('/left-alone')
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const [little] = browser.openLittles()
    // Which window has the focus is up to the operating system.
    little.win.isFocused = () => false
    little.lastActive = 0
    browser.closeIdleLittles()
  })
  await expect.poll(littles).toEqual([])
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.state.archive.length)).toBe(2)

  await dispatch({ type: 'reopenClosed' })
  await dispatch({ type: 'reopenClosed' })

  expect((await space()).today.map((tab) => tab.url)).toEqual([`${base}/read-and-closed`])
})

test('a Little Window reopened as a tab can still go back', async () => {
  await openInLittleWindow('/first')
  await (await pageWithUrl('/first')).evaluate(() => document.getElementById('same')!.click())
  await expect.poll(async () => (await littles())[0].url).toBe(`${base}/next-first`)
  await app.evaluate(() => (globalThis as any).arcBrowser.openLittles()[0].win.close())
  await expect.poll(littles).toEqual([])

  await dispatch({ type: 'reopenClosed' })
  await expect.poll(async () => (await state()).live[(await space()).activeItemId!]).toMatchObject({ url: `${base}/next-first`, canGoBack: true, loading: false })
  await dispatch({ type: 'back' })

  await expect.poll(async () => (await state()).live[(await space()).activeItemId!].url).toBe(`${base}/first`)
})

test('links and .html files from other apps open in Little Windows, also a file named relative to the other app’s folder, accents and all', async () => {
  launchSecondInstance(`${base}/from-slack`)

  await expect.poll(async () => (await littles()).map((little) => little.url)).toEqual([`${base}/from-slack`])

  const file = join(scratchFolder(), 'local page.html')
  writeFileSync(file, '<title>Local file</title><h1>local</h1>')

  launchSecondInstance(file)

  await expect.poll(async () => (await littles()).length).toBe(2)
  await pageWithUrl('local%20page.html')

  const site = join(scratchFolder(), 'site')
  mkdirSync(site)
  writeFileSync(join(site, 'Résumé.html'), '<title>Résumé</title>')

  launchSecondInstance('Résumé.html', site)

  await expect.poll(async () => (await littles()).length).toBe(3)
  await pageWithUrl('site/R%C3%A9sum%C3%A9.html')
})

test('Traffic Control opens matching links from other apps in their space instead of a Little Window', async () => {
  const home = (await state()).activeSpaceId
  await dispatch({ type: 'createSpace', name: 'Routed', emoji: '🚦', color: '#3fa7d6' })
  const routed = (await state()).activeSpaceId
  await dispatch({ type: 'switchSpace', id: home })
  await dispatch({ type: 'settings', patch: { linkRoutes: [{ match: `${base}/routed/`, spaceId: routed }] } })
  expect((await state()).settings.linkRoutes, 'a route keeps only the host and path').toEqual([{ match: `${new URL(base).host}/routed`, spaceId: routed }])

  launchSecondInstance(`${base}/routed/page`)

  await expect.poll(async () => (await state()).activeSpaceId).toBe(routed)
  await expect.poll(async () => (await space()).today[0]?.url).toBe(`${base}/routed/page`)
  expect(await littles()).toEqual([])
})

/** For each main window: whether it shows the tab or canvas `id` live, as a still, or not at all. */
const whereShown = (id: string) =>
  app.evaluate((_electron, tabId) => {
    const browser = (globalThis as any).arcBrowser
    const { view } = browser.shownAs(tabId)
    return browser.wins.map((appWindow: any) => (appWindow.main.isShown(view) ? 'live' : appWindow.layout.views.some((entry: any) => entry.id === tabId && entry.elsewhere) ? 'still' : 'none'))
  }, id)

/** The colour in the middle of the still the first window shows, once it has one, each channel rounded to eighths for the JPEG's noise. */
const stillColourInFirstWindow = async (): Promise<number[] | undefined> =>
  (await pageOfWindow('index.html', 'main', 0)).evaluate(() => {
    const still = document.querySelector<HTMLImageElement>('.content-elsewhere img')
    if (!still?.complete || !still.naturalWidth) return undefined
    const paint = new OffscreenCanvas(1, 1).getContext('2d')!
    paint.drawImage(still, still.naturalWidth / 2, still.naturalHeight / 2, 1, 1, 0, 0, 1, 1)
    return [...paint.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((channel) => Math.round(channel / 32))
  })

test('a tab selected in a new window moves there, the first window shows a still that follows its page, and gets the page back live once the new window selects another tab', async () => {
  const other = await openTab('/other')
  const id = await openTab('/shared')

  await selectInNewWindow(id)

  await expect.poll(() => whereShown(id)).toEqual(['still', 'live'])
  await expect((await pageOfWindow('index.html', 'main', 0)).getByTitle('Open in another window. Click to show it here.').locator('img')).toBeVisible()
  await expect.poll(stillColourInFirstWindow, 'a still of the white page').toEqual([8, 8, 8])

  await app.evaluate((_electron, [tabId, url]) => (globalThis as any).arcBrowser.live.get(tabId).wc.loadURL(url), [id, 'data:text/html,<body style="background:rgb(0,0,255)">'] as const)

  await expect.poll(stillColourInFirstWindow, 'a still of the blue page').toEqual([0, 0, 8])

  await app.evaluate((_electron, tabId) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[1], () => browser.activate(tabId))
  }, other)

  await expect.poll(() => whereShown(id)).toEqual(['live', 'none'])
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.mirror.subs.size), 'no window is sent stills of it any more').toBe(0)
})

test('a question follows a theme change in another window and still takes its answer', async () => {
  await dispatch({ type: 'settings', patch: { theme: 'dark' } })
  const personal = await space()
  await dispatch({ type: 'createSpace', name: 'Work', color: '#1d4ed8', profileId: personal.profileId })
  const tab = await openTab('/reading')
  // The dispatch waits for the answer.
  await app.evaluate((_electron, id) => void (globalThis as any).arcBrowser.dispatch({ type: 'deleteSpace', id, ask: true }), personal.id)
  const card = await pageWithUrl('question.html')
  await expect(card.getByRole('alertdialog')).toContainText(personal.name)
  await expect(card.locator('html')).toHaveAttribute('data-appearance', 'dark')
  await selectInNewWindow(tab)

  await dispatch({ type: 'settings', patch: { theme: 'light' } })

  await expect(card.locator('html')).toHaveAttribute('data-appearance', 'light')
  await expect(card.getByRole('alertdialog')).toContainText(personal.name)
  await answerQuestion('Delete')
  await expect.poll(async () => (await state()).spaces.map((entry) => entry.name)).toEqual(['Work'])
})

test('changing the theme updates the window buttons in the background and keeps a Colour space’s own appearance', async () => {
  test.skip(process.platform === 'darwin', 'macOS draws its own traffic lights')
  await dispatch({ type: 'settings', patch: { theme: 'dark' } })
  const personal = await space()
  await dispatch({ type: 'updateSpace', id: personal.id, background: 'harbour', appearance: 'light' })
  const tab = await openTab('/reading')
  await selectInNewWindow(tab)
  const darkCaptions = () => app.evaluate(() => (globalThis as any).arcBrowser.wins.map((window: any) => window.main.captionDark))
  await expect.poll(darkCaptions).toEqual([true, true])

  await dispatch({ type: 'updateSpace', id: personal.id, background: '' })
  await expect.poll(darkCaptions).toEqual([false, false])
  await dispatch({ type: 'updateSpace', id: personal.id, appearance: '' })
  await expect.poll(darkCaptions).toEqual([true, true])
  await expect.poll(() => whereShown(tab)).toEqual(['still', 'live'])

  await dispatch({ type: 'createSpace', name: 'Work', color: '#1d4ed8', appearance: 'dark', profileId: personal.profileId })
  await dispatch({ type: 'settings', patch: { theme: 'light' } })

  await expect((await pageOfWindow('index.html', 'main', 0)).locator('html')).toHaveAttribute('data-appearance', 'light')
  await expect.poll(darkCaptions).toEqual([false, true])
  await dispatch({ type: 'settings', patch: { theme: 'dark' } })
  await expect.poll(darkCaptions).toEqual([true, true])

  await app.evaluate(() => (globalThis as any).arcBrowser.wins[0].main.win.focus())
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow() === (globalThis as any).arcBrowser.wins[0].main.win)).toBe(true)
  await dispatch({ type: 'settings', patch: { theme: 'light' } })
  await expect.poll(darkCaptions).toEqual([false, true])
})

test('a canvas open in two windows is live in the one that opened it last and a still in the other, and deleting it empties both', async () => {
  const other = await openTab('/other')
  const id: string = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const canvas = browser.canvases.create(browser.space, 'Holiday')
    browser.activate(canvas.id)
    return canvas.id
  })
  const selectInFirstWindow = (itemId: string) =>
    app.evaluate((_electron, chosen) => {
      const browser = (globalThis as any).arcBrowser
      browser.inWin(browser.wins[0], () => browser.activate(chosen))
    }, itemId)

  await selectInNewWindow(id)
  await expect.poll(() => whereShown(id)).toEqual(['still', 'live'])
  const still = (await pageOfWindow('index.html', 'main', 0)).getByTitle('Open in another window. Click to show it here.')
  await expect(still.locator('img')).toBeVisible()

  await still.click()
  await expect.poll(() => whereShown(id)).toEqual(['live', 'still'])

  const board = await pageWithUrl(id)
  await board.evaluate(() => {
    const page = window as any
    page.told = []
    page.arc.onCanvasShown((shown: boolean) => page.told.push(shown))
  })
  await selectInFirstWindow(other)
  await expect.poll(() => whereShown(id)).toEqual(['none', 'live'])
  expect(await board.evaluate(() => (window as any).told), 'its live cards go on').toEqual([])

  await selectInFirstWindow(id)
  await captureNextMenu('canvasMenu')
  await dispatch({ type: 'canvasMenu', id, x: 0, y: 0 })
  await chooseFromCapturedMenu('canvasMenu', 'Delete Canvas…')
  await answerQuestion('Delete')
  for (const window of [0, 1]) await expect((await pageOfWindow('index.html', 'main', window)).locator('.start-surface')).toBeVisible()
})

test('the canvas What’s New opened leaves every window that has it when another takes its place, and when it is closed', async () => {
  const openBoardIn = (index: number, spotlight: string): Promise<string> =>
    app.evaluate((_electron, [at, chosen]) => {
      const browser = (globalThis as any).arcBrowser
      browser.inWin(browser.wins[at], () => browser.whatsNew.openBoard(chosen))
      return browser.wins[at].layout.views[0].id
    }, [index, spotlight] as const)
  const startSurface = async (index: number) => (await pageOfWindow('index.html', 'main', index)).locator('.start-surface')
  await selectInNewWindow(await openTab('/other'))
  await openBoardIn(0, 'sea')

  const board = await openBoardIn(1, 'bends')
  await expect(await startSurface(0)).toBeVisible()

  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[0], () => browser.activate(id))
  }, board)
  await expect.poll(() => whereShown(board)).toEqual(['live', 'still'])
  await dispatch({ type: 'close', id: board })
  for (const window of [0, 1]) await expect(await startSurface(window)).toBeVisible()
})

test('making the sidebar wider moves the page beside it in every window', async () => {
  const inFirstWindow = await openTab('/beside-the-first-sidebar')
  const inSecondWindow = await openTab('/beside-the-second-sidebar')
  await dispatch({ type: 'activate', id: inFirstWindow })
  await selectInNewWindow(inSecondWindow)
  const pageStarts = () => app.evaluate((_electron, ids) => ids.map((id) => (globalThis as any).arcBrowser.live.get(id).view.getBounds().x), [inFirstWindow, inSecondWindow])
  await expect.poll(pageStarts).toEqual([260, 260])

  await dispatch({ type: 'settings', patch: { sidebarWidth: 420 } })

  await expect.poll(pageStarts).toEqual([420, 420])
  expect([await whereShown(inFirstWindow), await whereShown(inSecondWindow)]).toEqual([['live', 'none'], ['none', 'live']])
})

test('spaces, pinned tabs and favorites survive a restart', async () => {
  await dispatch({ type: 'togglePin', id: await openTab('/kept-pinned') })
  await dispatch({ type: 'addFavorite', id: await openTab('/kept-favorite') })
  await dispatch({ type: 'createSpace', name: 'Kept', emoji: '📌', color: '#3fa7d6' })
  const before = await state()
  expect([before.spaces.length, before.spaces[0].pinned.length, before.profiles[0].favorites.length]).toEqual([2, 1, 1])

  await restart()

  const after = await state()
  expect(after.spaces.map((kept) => kept.name)).toEqual(before.spaces.map((kept) => kept.name))
  expect(after.spaces[0].pinned.map((pinned) => pinned.id)).toEqual(before.spaces[0].pinned.map((pinned) => pinned.id))
  expect(after.profiles[0].favorites.map((favorite) => favorite.url)).toEqual([`${base}/kept-favorite`])
})

test('a window restored behind the front one opens its panels once you switch to it', async () => {
  await openTab('/bg-first')
  await app.evaluate(() => (globalThis as any).arcBrowser.openNewWindow())
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(2)

  await restart()

  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.map((window: any) => window.main.win.isVisible()))).toEqual([true, true])
  const overlaysAtLaunch = await app.evaluate(() => (globalThis as any).arcBrowser.wins.map((window: any) => !!window.main.overlay))
  expect(overlaysAtLaunch).toEqual([false, true])

  await app.evaluate(() => (globalThis as any).arcBrowser.wins[0].main.win.focus())
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).arcBrowser.wins[0].main.overlay)).toBe(true)

  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[0], () => browser.dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'archive' } }))
  })
  const backgroundOverlay = await pageOfWindow('overlay.html', 'main', 0)
  await expect(backgroundOverlay.getByRole('tablist', { name: 'Library' })).toBeVisible()
})

const windowCount = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)

test('on macOS, New Tab in the menu bar opens a window again after the last one closed', async () => {
  test.skip(process.platform !== 'darwin', 'macOS keeps the app running without windows')
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.close())
  await expect.poll(windowCount).toBe(0)

  await app.evaluate(({ Menu }) => {
    const items = (menu: Electron.Menu): Electron.MenuItem[] => menu.items.flatMap((item) => [item, ...(item.submenu ? items(item.submenu) : [])])
    items(Menu.getApplicationMenu()!).find((item) => item.label === 'New Tab')!.click()
  })

  await expect.poll(windowCount).toBe(1)
  await expect.poll(overlayKind).toBe('command')
})

test('on macOS, a Little Window can move its page into a new main window after the last one closed', async () => {
  test.skip(process.platform !== 'darwin', 'macOS keeps the app running without windows')
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.close())
  await expect.poll(windowCount).toBe(0)
  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.openLittle(url), `${base}/little-closed`)
  await pageWithUrl('/little-closed')

  await app.evaluate(() => (globalThis as any).arcBrowser.openLittles()[0].op('openInMain'))

  await expect.poll(async () => (await space()).today.some((tab) => tab.url.endsWith('/little-closed'))).toBe(true)
  await expect.poll(windowCount).toBe(1)
})

async function pageOfIncognito(fragment: string): Promise<Page> {
  let found: Page | undefined
  await expect
    .poll(async () => {
      for (const page of app.windows()) if (page.url().includes(fragment) && (await page.evaluate(async () => (await (globalThis as any).arc.getState()).incognito))) found = page
      return !!found
    })
    .toBe(true)
  return found!
}

test('windows are told apart by the page each one shows, and an incognito one keeps its page to itself', async () => {
  const titles = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => window.getTitle()).sort())
  const suffix = process.platform === 'darwin' ? '' : ' – YARC'
  const spaceName = (await space()).name
  await openTab('/first-page')
  await expect.poll(titles).toEqual([`Page first-page${suffix}`])

  await dispatch({ type: 'command', id: 'newWindow' })
  await expect.poll(titles).toEqual([`Page first-page${suffix}`, `${spaceName}${suffix}`].sort())

  await app.evaluate((_electron, url) => void ((globalThis as any).incognito = (globalThis as any).arcBrowser.openIncognito(url)), `${base}/secret-page`)
  await pageWithUrl('/secret-page')
  await expect.poll(titles).toEqual([`Page first-page${suffix}`, `${spaceName}${suffix}`, 'YARC Incognito'].sort())

  await app.evaluate((_electron, url) => void (globalThis as any).incognito.openLittle(url), `${base}/secret-little`)
  await pageWithUrl('/secret-little')
  await expect.poll(titles).toEqual([`Page first-page${suffix}`, `${spaceName}${suffix}`, 'YARC Incognito', 'YARC Incognito'].sort())

  await app.evaluate((_electron, url) => (globalThis as any).incognito.activeTab().wc.mainFrame.executeJavaScript(`void open('${url}', '_blank', 'width=420,height=520')`, true), `${publicSite()}/secret-popup`)
  await expect.poll(titles).toContain(`Incognito – Not Secure – ${new URL(publicSite()).host}`)
})

test('an incognito landscape can match YARC again after choosing its own theme', async () => {
  await dispatch({ type: 'settings', patch: { theme: 'dark' } })
  await app.evaluate((_electron, url) => void ((globalThis as any).incognito = (globalThis as any).arcBrowser.openIncognito(url)), `${base}/private`)
  const frame = await pageOfIncognito('index.html')
  // Playwright otherwise reports Light even when Electron has switched to Dark.
  await frame.emulateMedia({ colorScheme: null })
  await app.evaluate(async () => {
    const browser = (globalThis as any).incognito
    await browser.dispatch({ type: 'updateSpace', id: browser.space.id, background: 'harbour' })
    browser.setOverlay({ kind: 'settings', section: 'general' })
  })
  const settings = await pageOfIncognito('overlay.html')
  const themes = settings.getByRole('radiogroup', { name: 'Theme' })
  await themes.getByRole('radio', { name: 'Light' }).click()
  await expect(frame.locator('html')).toHaveAttribute('data-appearance', 'light')

  await themes.getByRole('radio', { name: 'Match YARC' }).click()
  await expect(frame.locator('html')).toHaveAttribute('data-appearance', 'dark')

  await dispatch({ type: 'settings', patch: { theme: 'light' } })
  await expect(frame.locator('html')).toHaveAttribute('data-appearance', 'light')
})

test('an incognito window opens at night and says what is forgotten, kept and still visible, instead of tips', async () => {
  await app.evaluate(() => void ((globalThis as any).incognito = (globalThis as any).arcBrowser.openIncognito()))
  const start = await pageOfIncognito('index.html')
  const about = start.getByRole('region', { name: 'About this incognito window' })
  await expect(about.getByRole('term')).toHaveText(['Forgotten when you close this window', 'Kept', 'Still visible'])
  await expect(about.getByRole('definition')).toHaveText(['History, cookies and sign-ins', 'Files you download', 'To the sites you visit and to your network'])
  await expect(start.locator('.harbour[data-night]')).toBeVisible()

  const commandBar = (await pageOfIncognito('overlay.html')).getByRole('dialog', { name: 'Command Bar' })
  await expect(commandBar).toBeVisible()
  await expect(commandBar.getByText('Worth knowing')).toHaveCount(0)
  await app.evaluate(() => (globalThis as any).incognito.setOverlay({ kind: 'none' }))
  await expect(start.locator('.start-search')).toBeVisible()

  await app.evaluate(() => (globalThis as any).incognito.window.win.setContentSize(520, 360))
  await expect.poll(() => start.locator('.start-surface').evaluate((surface) => surface.getBoundingClientRect().bottom)).toBeLessThanOrEqual(360)
  const passwords = about.getByText('Extensions are off here, so your password manager is too.')
  await passwords.scrollIntoViewIfNeeded()
  await expect(passwords).toBeInViewport({ ratio: 1 })
  await expect(start.getByRole('button', { name: 'Explore YARC' })).toHaveCount(0)

  await app.evaluate((_electron, url) => void (globalThis as any).incognito.tabs.newTab(url), `${base}/a-page`)
  await expect(about).toHaveCount(0)
})
