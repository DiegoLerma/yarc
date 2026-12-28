import { expect, test, type Locator, type Page } from '@playwright/test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PinnedFolder } from '../../src/shared/types'
import {
  activeTabId,
  answerSaveDialogWith,
  app,
  askForFullScreen,
  base,
  captureNextMenu,
  capturedMenuLabels,
  chooseFromCapturedMenu,
  dispatch,
  downloadsGoToNewFolder,
  fillsWindow,
  hits,
  inActiveTab,
  mod,
  openTab,
  otherSite,
  overlay,
  overlayKind,
  pageHasClosed,
  pageWithUrl,
  publicSite,
  pressInActiveTab,
  restart,
  scratchFolder,
  serveFeed,
  sidebar,
  space,
  state,
  toasts,
  useApp,
  userData
} from './app'

useApp()

test('a link that opens in a new window opens as an active tab above its opener in Today', async () => {
  await openTab('/one')

  await (await pageWithUrl('/one')).locator('#blank').click()

  await expect.poll(async () => (await space()).today[0]?.url).toBe(`${base}/child-of-one`)
  await expect.poll(async () => (await space()).activeItemId).toBe((await space()).today[0].id)
})

test('links opened or duplicated from a Today tab appear right above it', async () => {
  const opener = await openTab('/one')
  await openTab('/above-a')
  await openTab('/above-b')
  await dispatch({ type: 'activate', id: opener })

  await (await pageWithUrl('/one')).locator('#blank').click()
  await expect.poll(async () => (await space()).today.map((tab) => tab.url.replace(base, ''))).toEqual([
    '/above-b',
    '/above-a',
    '/child-of-one',
    '/one'
  ])

  await dispatch({ type: 'duplicate', id: opener })
  await expect.poll(async () => (await space()).today.map((tab) => tab.url.replace(base, ''))).toEqual([
    '/above-b',
    '/above-a',
    '/child-of-one',
    '/one',
    '/one'
  ])
  const afterDuplicate = (await space()).today
  expect(afterDuplicate[3].id).not.toBe(opener)
  expect(afterDuplicate[4].id).toBe(opener)
})

test('duplicating a pinned tab opens the copy at the top of Today', async () => {
  await openTab('/existing-today')
  const pinned = await openTab('/pin-opener')
  await dispatch({ type: 'togglePin', id: pinned })

  await dispatch({ type: 'duplicate', id: pinned })
  await expect.poll(async () => (await space()).today.map((tab) => tab.url.replace(base, ''))).toEqual([
    '/pin-opener',
    '/existing-today'
  ])
})

test('a link opened from the later pane of a Today split lands above the split row without separating its panes', async () => {
  const leftId = await openTab('/left')
  await dispatch({ type: 'open', url: `${base}/right`, where: 'split' })
  await expect.poll(async () => (await state()).layout.views.length).toBe(2)
  const rightId = (await space()).activeItemId!
  await openTab('/top-tab')
  expect((await space()).today.map((tab) => tab.id).slice(1)).toEqual([rightId, leftId])

  await dispatch({ type: 'activate', id: leftId })
  await (await pageWithUrl('/left')).locator('#blank').click()

  await expect.poll(async () => (await space()).today.map((tab) => tab.url.replace(base, ''))).toEqual([
    '/top-tab',
    '/child-of-left',
    '/right',
    '/left'
  ])
  expect((await space()).today.map((tab) => tab.id).slice(2)).toEqual([rightId, leftId])
})

test('a pinned tab remembers its address, and closing it goes back there', async () => {
  const id = await openTab('/one')
  await dispatch({ type: 'togglePin', id })
  await (await pageWithUrl('/one')).locator('#same').click()
  await expect.poll(async () => (await state()).live[id]?.url).toBe(`${base}/next-one`)
  await expect((await sidebar()).locator('.row .slash')).toHaveCount(1)

  await dispatch({ type: 'close', id })

  const pinned = (await space()).pinned.find((node) => node.id === id)
  expect(pinned?.kind === 'tab' && pinned.url).toBe(`${base}/one`)
  expect((await state()).live[id]).toBeUndefined()
})

test("a live folder fills itself from a site's feed, follows it on refresh, and takes its tabs with it when deleted", async () => {
  const folder = async () => (await space()).pinned.find((node): node is PinnedFolder => node.kind === 'folder' && !!node.live)
  const posts = async () => (await folder())?.children.map((child) => (child.kind === 'tab' ? child.savedTitle : child.kind))
  serveFeed(['a', 'b'])

  await dispatch({ type: 'saveLiveFolder', name: '', source: { kind: 'feed', url: `${base}/blog` } })

  await expect.poll(posts).toEqual(['Post a', 'Post b'])
  expect((await folder())?.name).toBe('127.0.0.1')
  await expect((await sidebar()).locator('.row', { hasText: 'Post b' })).toBeVisible()

  const firstPost = (await folder())!.children[0]
  serveFeed(['c', 'a'])
  await dispatch({ type: 'refreshLiveFolder', id: (await folder())!.id })

  await expect.poll(posts).toEqual(['Post c', 'Post a'])
  expect((await folder())!.children[1].id, 'a post still in the feed keeps its tab').toBe(firstPost.id)

  await dispatch({ type: 'deleteFolder', id: (await folder())!.id })

  expect(await folder()).toBeUndefined()
  expect((await space()).pinned.some((node) => node.id === firstPost.id)).toBe(false)
})

test('closing a Today tab archives it, and it can be reopened', async () => {
  const id = await openTab('/left')

  await dispatch({ type: 'close', id })

  expect((await space()).today.some((tab) => tab.id === id)).toBe(false)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.store.state.archive[0].url)).toBe(`${base}/left`)

  await dispatch({ type: 'reopenClosed' })

  await expect.poll(async () => (await space()).today[0]?.url).toBe(`${base}/left`)
})

const archivedPaths = () => app.evaluate((_electron, site) => (globalThis as any).arcBrowser.state.archive.map((tab: { url: string }) => tab.url.replace(site, '')), base)
const todayPaths = async () => (await space()).today.map((tab) => tab.url.replace(base, ''))

test('a reopened tab can still go back to the pages before it, and is no longer in the archive', async () => {
  const id = await openTab('/first')
  const closedPage = await pageWithUrl('/first')
  await closedPage.locator('#same').click()
  await expect.poll(async () => (await state()).live[id]).toMatchObject({ url: `${base}/next-first`, loading: false })
  await dispatch({ type: 'close', id })
  expect(await archivedPaths()).toEqual(['/next-first'])

  await dispatch({ type: 'reopenClosed' })
  await pageHasClosed(closedPage)

  await expect((await pageWithUrl('/next-first')).locator('h1')).toHaveText('next-first')
  expect(await archivedPaths()).toEqual([])
  await dispatch({ type: 'back' })
  await expect((await pageWithUrl('/first')).locator('h1')).toHaveText('first')
})

test('after a restart the last tab closed by hand can be reopened, not one YARC archived by itself, and with none left it says so', async () => {
  const closedByHand = await openTab('/closed-by-hand')
  const forgotten = await openTab('/forgotten')
  await openTab('/in-front')
  await dispatch({ type: 'close', id: closedByHand })
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.space.today.find((tab: { id: string }) => tab.id === id).lastActive = 0
    browser.tabs.autoArchive()
  }, forgotten)
  expect(await archivedPaths()).toEqual(['/forgotten', '/closed-by-hand'])
  await restart()

  await dispatch({ type: 'reopenClosed' })

  expect(await todayPaths()).toEqual(['/closed-by-hand', '/in-front'])
  await expect((await pageWithUrl('/closed-by-hand')).locator('h1')).toHaveText('closed-by-hand')
  expect(await archivedPaths()).toEqual(['/forgotten'])

  await dispatch({ type: 'reopenClosed' })

  await expect((await toasts()).locator('.toast')).toHaveText('No closed tab to reopen')
  expect(await todayPaths()).toEqual(['/closed-by-hand', '/in-front'])
})

test('a tab restored from the archive isn’t reopened a second time', async () => {
  const id = await openTab('/restored')
  await dispatch({ type: 'close', id })
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'archive' } })

  await (await overlay()).locator('.lib-row', { hasText: 'Page restored' }).click()

  await expect.poll(todayPaths).toEqual(['/restored'])
  await dispatch({ type: 'reopenClosed' })
  await expect((await toasts()).locator('.toast')).toHaveText('No closed tab to reopen')
  expect(await todayPaths()).toEqual(['/restored'])
})

test('a cleared archive leaves no closed tab to reopen', async () => {
  const id = await openTab('/cleared')
  await dispatch({ type: 'close', id })
  await dispatch({ type: 'archiveClear' })

  await dispatch({ type: 'reopenClosed' })

  await expect((await toasts()).locator('.toast')).toHaveText('No closed tab to reopen')
  expect(await todayPaths()).toEqual([])
})

test('a tab closed in an incognito window is reopened there, never in a normal window', async () => {
  await app.evaluate((_electron, url) => void ((globalThis as any).incognito = (globalThis as any).arcBrowser.openIncognito(url)), `${base}/secret`)
  const secret = await pageWithUrl('/secret')
  await secret.locator('#same').click()
  await expect((await pageWithUrl('/next-secret')).locator('h1')).toHaveText('next-secret')
  const incognitoPaths = () => app.evaluate((_electron, site) => (globalThis as any).incognito.space.today.map((tab: { url: string }) => tab.url.replace(site, '')), base)
  await app.evaluate(() => {
    const { incognito } = globalThis as any
    incognito.dispatch({ type: 'close', id: incognito.space.activeItemId })
  })
  expect(await incognitoPaths()).toEqual([])

  await dispatch({ type: 'reopenClosed' })
  await expect((await toasts()).locator('.toast')).toHaveText('No closed tab to reopen')
  expect(await todayPaths()).toEqual([])

  await app.evaluate(() => (globalThis as any).incognito.dispatch({ type: 'reopenClosed' }))
  expect(await incognitoPaths()).toEqual(['/next-secret'])
  await expect.poll(() => app.evaluate(() => (globalThis as any).incognito.activeTab().wc.navigationHistory.canGoBack())).toBe(true)
})

test('find in page counts the matches and steps through them, forward and back, starting over after the last', async () => {
  await openTab('/findpage')
  await dispatch({ type: 'overlay', mode: { kind: 'find' } })
  const bar = (await overlay()).locator('.findbar')
  const query = bar.getByPlaceholder('Find in page')
  const count = bar.locator('.count')

  await query.fill('findme')
  await expect(count).toHaveText('1/3')
  for (const match of ['2/3', '3/3', '1/3', '2/3', '3/3']) {
    await query.press('Enter')
    await expect(count).toHaveText(match)
  }
  for (const match of ['2/3', '1/3', '3/3']) {
    await query.press('Shift+Enter')
    await expect(count).toHaveText(match)
  }
  await bar.getByTitle('Next').click()
  await expect(count).toHaveText('1/3')
  await bar.getByTitle('Previous').click()
  await expect(count).toHaveText('3/3')
  await (process.platform === 'darwin' ? pressInActiveTab('G', ['meta']) : pressInActiveTab('F3', []))
  await expect(count).toHaveText('1/3')
})

test('Find in Page shows its count when the page answers before the bar is drawn', async () => {
  await openTab('/findpage')
  await dispatch({ type: 'overlay', mode: { kind: 'find' } })
  const bar = (await overlay()).locator('.findbar')
  await bar.getByPlaceholder('Find in page').fill('findme')
  await expect(bar.locator('.count')).toHaveText('1/3')
  await bar.getByTitle('Close').click()
  await expect(bar).toHaveCount(0)

  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.window.sendToOverlay('arc:find', { matches: 3, active: 2 })
    browser.setOverlay({ kind: 'find' })
  })

  await expect(bar.locator('.count')).toHaveText('2/3')
})

test('Find in Page opens with the words it had, and F3 with its bar closed opens it and goes on from the last match', async () => {
  await openTab('/findpage')
  await dispatch({ type: 'overlay', mode: { kind: 'find' } })
  const bar = (await overlay()).locator('.findbar')
  const words = bar.getByPlaceholder('Find in page')
  const count = bar.locator('.count')
  const closeBar = async () => {
    await bar.getByTitle('Close').click()
    await expect(bar).toHaveCount(0)
  }
  const pressFindNext = (...held: string[]) => (process.platform === 'darwin' ? pressInActiveTab('G', ['meta', ...held]) : pressInActiveTab('F3', held))
  await words.fill('findme')
  await expect(count).toHaveText('1/3')

  await closeBar()
  await pressFindNext()
  await expect(count).toHaveText('2/3')
  await expect(words).toBeFocused()

  await closeBar()
  await pressFindNext('shift')
  await expect(count).toHaveText('1/3')

  await closeBar()
  await dispatch({ type: 'overlay', mode: { kind: 'find' } })
  await expect(words).toHaveValue('findme')
  await words.press('Enter')
  await expect(count).toHaveText('2/3')

  await closeBar()
  await openTab('/findme')
  await pressFindNext()
  await expect(count).toHaveText('1/4')
})

test('the find bar counts the page under it, after switching tabs, waking one and following a link, and goes where there is no page', async () => {
  const four = await openTab('/findme')
  const three = await openTab('/other')
  await dispatch({ type: 'overlay', mode: { kind: 'find' } })
  const bar = (await overlay()).locator('.findbar')
  await bar.locator('input').fill('findme')
  await expect(bar.locator('.count')).toHaveText(/\/3$/)

  await dispatch({ type: 'activate', id: four })
  await expect(bar.locator('.count')).toHaveText(/\/4$/)
  await dispatch({ type: 'activate', id: three })
  await expect(bar.locator('.count')).toHaveText(/\/3$/)
  await dispatch({ type: 'unload', id: four })
  await dispatch({ type: 'activate', id: four })
  await expect(bar.locator('.count')).toHaveText(/\/4$/)

  await dispatch({ type: 'activate', id: three })
  await bar.locator('input').fill('next-other')
  await expect(bar.locator('.count')).toHaveText('0/0')
  await inActiveTab(`document.getElementById('same').click()`)
  await expect(bar.locator('.count')).toHaveText('1/1')

  await dispatch({ type: 'showStart' })
  await expect.poll(overlayKind).toBe('none')
})

test('Find in Page again, with its bar open, selects what was typed so the next words replace it', async () => {
  await openTab('/findpage')
  await dispatch({ type: 'overlay', mode: { kind: 'find' } })
  const input = (await overlay()).locator('.findbar input')
  await input.fill('findme')
  const selected = () => input.evaluate((field: HTMLInputElement) => field.value.slice(field.selectionStart!, field.selectionEnd!))
  expect(await selected()).toBe('')

  await app.evaluate((_electron, held) => (globalThis as any).arcBrowser.window.overlay.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F', modifiers: [held] }), mod)

  await expect.poll(selected).toBe('findme')
})

const switcherKey = (view: 'page' | 'switcher', type: 'keyDown' | 'keyUp', keyCode: string, modifiers: string[]) =>
  app.evaluate(
    (_electron, [view, type, keyCode, modifiers]) => {
      const browser = (globalThis as any).arcBrowser
      const wc = view === 'page' ? browser.activeTab().wc : browser.window.overlay.webContents
      wc.sendInputEvent({ type, keyCode, modifiers })
    },
    [view, type, keyCode, modifiers] as const
  )
const titleOfOpenTab = async () => (await state()).live[await activeTabId()].title

test('letting go of Ctrl opens the tab the switcher highlights, forward and back, with more tabs open than it shows', async () => {
  // A page still loading takes the keyboard when it finishes, which would close the switcher: openTab waits for each.
  for (let number = 1; number <= 10; number++) await openTab(`/switch-${number}`)

  await switcherKey('page', 'keyDown', 'Tab', ['control'])
  const highlighted = (await overlay()).locator('.switch-card.sel')
  await expect(highlighted).toContainText('Page switch-9')
  // Chromium drops a view's key-ups after a key-down the browser handled: the switcher has the keyboard now, so it handles the next Tab, and must still hear Ctrl go up.
  for (const next of [8, 7, 6, 5, 4, 3, 10, 9]) {
    await switcherKey('switcher', 'keyDown', 'Tab', ['control'])
    await expect(highlighted).toContainText(`Page switch-${next}`)
  }
  await switcherKey('switcher', 'keyUp', 'Control', [])
  await expect.poll(overlayKind).toBe('none')
  expect(await titleOfOpenTab()).toBe('Page switch-9')

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(620, 600))
  await switcherKey('page', 'keyDown', 'Tab', ['control', 'shift'])
  await expect(highlighted).toContainText('Page switch-3')
  await expect(highlighted, 'the last card shows in a narrow window too').toBeInViewport({ ratio: 1 })
  await switcherKey('switcher', 'keyUp', 'Control', [])
  await expect.poll(overlayKind).toBe('none')
  expect(await titleOfOpenTab()).toBe('Page switch-3')
})

test('in the tab switcher, moving the pointer over a card selects it and clicking a card opens its tab', async () => {
  for (const path of ['/point-a', '/point-b', '/point-c']) await openTab(path)
  await switcherKey('page', 'keyDown', 'Tab', ['control'])
  const cards = (await overlay()).locator('.switch-card')
  await expect(cards).toHaveCount(3)

  await cards.nth(2).hover({ position: { x: 20, y: 20 } })
  await cards.nth(2).hover({ position: { x: 60, y: 40 } })
  await expect(cards.nth(2)).toHaveClass(/sel/)
  await switcherKey('switcher', 'keyUp', 'Control', [])
  await expect.poll(overlayKind).toBe('none')
  expect(await titleOfOpenTab()).toBe('Page point-a')

  await switcherKey('page', 'keyDown', 'Tab', ['control'])
  await expect(cards.nth(1)).toHaveClass(/sel/)
  await cards.filter({ hasText: 'point-b' }).click()
  await expect.poll(overlayKind).toBe('none')
  await expect.poll(titleOfOpenTab).toBe('Page point-b')
})

test('Ctrl and the mouse wheel zoom the page in and out, and one message says how far', async () => {
  test.skip(process.platform === 'darwin', 'macOS zooms with a pinch: Chromium reports no wheel zoom there')
  await openTab('/wheel-zoom')
  const turnWheel = (ticks: 1 | -1) =>
    app.evaluate(
      (_electron, ticks) => (globalThis as any).arcBrowser.activeTab().wc.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, deltaX: 0, deltaY: ticks * 120, wheelTicksY: ticks, modifiers: ['control'] }),
      ticks
    )
  const zoom = () => app.evaluate(() => Math.round((globalThis as any).arcBrowser.activeTab().wc.getZoomFactor() * 100))
  const messageSaysTheZoom = async () => (await (await toasts()).locator('.toast').allTextContents()).join() === `Zoom ${await zoom()}%`

  await turnWheel(1)
  await expect.poll(zoom).toBeGreaterThan(100)
  await expect.poll(messageSaysTheZoom).toBe(true)

  await expect
    .poll(async () => {
      await turnWheel(-1)
      return zoom()
    })
    .toBeLessThan(100)
  await expect.poll(messageSaysTheZoom).toBe(true)
})

test('a finished download can be dragged out of the Downloads panel as its file', async () => {
  const folder = await downloadsGoToNewFolder()
  await openTab('/download-from-here')
  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.activeTab().wc.downloadURL(url), `${base}/report.txt`)
  await expect.poll(async () => (await state()).downloads[0]?.state).toBe('completed')
  const file = (await state()).downloads[0].path
  expect(file).toBe(join(folder, 'report.txt'))
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'downloads' } })
  const row = (await overlay()).locator('.lib-row', { hasText: 'report.txt' })
  await expect(row).toHaveAttribute('draggable', 'true')
  // A test can't make a real drag out of the window, so keep the one main starts.
  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.window.overlay.webContents.startDrag = (item: Electron.Item) => {
      ;(globalThis as any).dragged = { file: item.file, icon: typeof item.icon !== 'string' && !item.icon.isEmpty() }
    }
  })

  // Main ignores a drag until the file's icon, fetched when the download finished, is ready: so drag until it starts one.
  await expect
    .poll(async () => {
      await row.dispatchEvent('dragstart')
      return app.evaluate(() => (globalThis as any).dragged)
    })
    .toEqual({ file, icon: true })
})

test('a page is not offered the sign-in prompt YARC cannot show, so sign-in buttons open their popup instead', async () => {
  await openTab('/sign-in')
  expect(await inActiveTab('typeof IdentityCredential')).toBe('undefined')
})

test('a page cannot make itself an area that drags the window', async () => {
  // Like Linear's web app: a page-sized `-webkit-app-region: drag` would otherwise swallow
  // every click over the page, including on the overlay panels above it.
  const html = '<div id="d" style="-webkit-app-region: drag !important; position: fixed; inset: 0">drag me</div>'

  await dispatch({ type: 'open', url: `data:text/html,${encodeURIComponent(html)}`, where: 'tab' })

  const page = await pageWithUrl('data:text/html')
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.getElementById('d')!).getPropertyValue('-webkit-app-region'))).toBe('no-drag')
})

test('Whole Page captures the full length of a page, past what is on screen', async () => {
  await openTab(`data:text/html,${encodeURIComponent('<!doctype html><title>Long page</title><body style="margin:0"><div style="height:3000px;background:linear-gradient(red,blue)"></div>')}`)
  await expect.poll(() => inActiveTab('performance.getEntriesByType("paint").length'), 'the page has painted').toBeGreaterThan(0)

  await app.evaluate(({ clipboard }) => {
    const browser = (globalThis as any).arcBrowser
    clipboard.clear()
    return browser.canvases.capture(browser.activeTab(), { x: 0, y: 0, width: 10, height: 10 }, 'copy', true)
  })
  await expect((await toasts()).locator('.toast').last()).toContainText('Copied')

  const copiedSize = () =>
    app.evaluate(async ({ clipboard, nativeImage }) => {
      const [copied] = await clipboard.read()
      if (!copied?.types.includes('image/png')) return undefined
      const png = await copied.getType('image/png')
      return nativeImage.createFromBuffer(Buffer.from(await png.arrayBuffer())).getSize()
    })
  let copied: { width: number; height: number } | undefined
  // macOS can hand back the pasteboard without the picture right after the write.
  await expect.poll(async () => (copied = await copiedSize()), 'the picture is on the clipboard').toBeDefined()
  const image = copied!
  const tab = await app.evaluate(() => {
    const active = (globalThis as any).arcBrowser.activeTab()
    return { view: active.view.getBounds(), attached: active.wc.debugger.isAttached() }
  })

  expect(image.height).toBeGreaterThan(tab.view.height)
  expect(image.height / image.width).toBeGreaterThan(2)
  expect(tab.attached, 'the debugger it borrows is let go').toBe(false)
})

test('an area captured for a canvas is that part of the page, and the page still fills the whole screen after', async () => {
  await openTab(`data:text/html,${encodeURIComponent('<!doctype html><title>Blue square</title><body style="margin:0;background:red"><div style="position:absolute;left:100px;top:60px;width:80px;height:50px;background:blue"></div>')}`)
  const page = await pageWithUrl('data:text/html')
  const square = { x: 100, y: 60, width: 80, height: 50 }
  const captured = () =>
    app.evaluate(async (_electron, rect) => {
      const picture = await (globalThis as any).arcBrowser.activeTab().capturePart(rect).catch(() => undefined)
      if (!picture) return 'not drawn yet'
      const { width, height } = picture.getSize()
      const pixels: Buffer = picture.toBitmap()
      const isBlue = (at: number) => pixels[at] > 200 && pixels[at + 2] < 50
      return { shape: width / height, blue: Array.from({ length: pixels.length / 4 }, (_pixel, index) => isBlue(index * 4)).every(Boolean) }
    }, square)
  await expect.poll(captured).toEqual({ shape: 80 / 50, blue: true })

  await app.evaluate((_electron, rect) => {
    const browser = (globalThis as any).arcBrowser
    return browser.canvases.capture(browser.activeTab(), rect, 'new')
  }, square)
  await expect((await toasts()).locator('.toast').last()).toContainText('Added to')
  await askForFullScreen('body')

  await expect.poll(() => fillsWindow(page)).toBe(true)
})

test('Whole Page gives no picture when the page moves on before it is taken', async () => {
  await openTab('/before-moving-on')

  await app.evaluate((_electron, elsewhere) => {
    const browser = (globalThis as any).arcBrowser
    const tab = browser.activeTab()
    const send = tab.wc.debugger.sendCommand.bind(tab.wc.debugger)
    // As Chromium answers for a page that hasn't drawn yet.
    tab.wc.debugger.sendCommand = async (method: string, params: object) => {
      if (method !== 'Page.captureScreenshot' || tab.wc.getURL() === elsewhere) return send(method, params)
      tab.load(elsewhere)
      throw new Error('Unable to capture screenshot')
    }
    return browser.canvases.capture(tab, { x: 0, y: 0, width: 10, height: 10 }, 'copy', true)
  }, `${base}/moved-on`)

  await expect((await toasts()).locator('.toast').last()).toContainText('Couldn’t capture this page')
})

test('the menu of a page offers to print it, saves it to a file and shows its source in a new tab, which it still shows after a restart', async () => {
  await openTab('/page-menu')
  const page = await pageWithUrl('/page-menu')
  const savedTo = join(scratchFolder(), 'page.html')
  await answerSaveDialogWith(savedTo)
  await captureNextMenu('saveMenu')
  await page.mouse.click(600, 400, { button: 'right' })
  expect(await capturedMenuLabels('saveMenu')).toEqual(expect.arrayContaining(['Save Page As…', 'Print…', 'View Page Source']))

  await chooseFromCapturedMenu('saveMenu', 'Save Page As…')

  await expect.poll(() => existsSync(savedTo) && readFileSync(savedTo, 'utf8')).toContain('page-menu')

  await captureNextMenu('sourceMenu')
  await page.mouse.click(600, 400, { button: 'right' })
  await capturedMenuLabels('sourceMenu')

  await chooseFromCapturedMenu('sourceMenu', 'View Page Source')

  const sourceTab = async () => {
    const { live } = await state()
    return (await space()).today.find((tab) => live[tab.id]?.title === `view-source:${base.replace('http://', '')}/page-menu` && live[tab.id]?.loading === false)
  }
  await expect.poll(sourceTab, { message: 'a new tab has loaded the page’s source' }).toBeTruthy()
  expect((await sourceTab())!.url, 'the tab keeps the source’s address once Chromium reports the navigation').toBe(`view-source:${base}/page-menu`)

  await restart()

  expect((await space()).today.map((tab) => tab.url)).toContain(`view-source:${base}/page-menu`)
})

test('under memory pressure the background tab used longest ago sleeps first, even when it is pinned', async () => {
  const oldestPinned = await openTab('/oldest-pinned')
  await dispatch({ type: 'togglePin', id: oldestPinned })
  const middleToday = await openTab('/middle-today')
  const recentToday = await openTab('/recent-today')
  await openTab('/front')

  const slept = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const start = Date.now()
    browser.tabs.unloadHiddenTabs({ now: start, underPressure: true, maxHidden: 2 })
    return browser.tabs.unloadHiddenTabs({ now: start + 15 * 60_000, underPressure: true, maxHidden: 2 })
  })
  expect(slept).toEqual([oldestPinned])
  expect(await app.evaluate((_electron, ids) => ids.map((id: string) => (globalThis as any).arcBrowser.live.has(id)), [oldestPinned, middleToday, recentToday])).toEqual([false, true, true])
})

test('under memory pressure, a tab recently focused in split view stays loaded while an older hidden tab sleeps', async () => {
  const leftId = await openTab('/split-left')
  await dispatch({ type: 'open', url: `${base}/split-right`, where: 'split' })
  await expect.poll(async () => (await state()).layout.views.length).toBe(2)
  const rightId = (await space()).activeItemId!
  const olderHiddenId = await openTab('/older-hidden')

  await dispatch({ type: 'activate', id: rightId })
  await expect.poll(async () => (await state()).layout.views.length).toBe(2)
  const olderLastActive = (await space()).today.find((item) => item.id === olderHiddenId)!.lastActive
  await expect.poll(() => app.evaluate(() => Date.now())).toBeGreaterThan(olderLastActive)

  await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.live.get(id).wc.focus(), leftId)
  await expect.poll(async () => (await space()).activeItemId).toBe(leftId)
  await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.live.get(id).wc.focus(), rightId)
  await expect.poll(async () => (await space()).activeItemId).toBe(rightId)

  await dispatch({ type: 'unsplit' })
  await expect.poll(async () => (await state()).layout.views.length).toBe(1)

  const slept = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const start = Date.now()
    browser.tabs.unloadHiddenTabs({ now: start, underPressure: true, maxHidden: 1 })
    return browser.tabs.unloadHiddenTabs({ now: start + 15 * 60_000, underPressure: true, maxHidden: 1 })
  })
  expect(slept).toEqual([olderHiddenId])
  expect(await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.live.has(id), leftId)).toBe(true)
})

test('a hidden tab with an active microphone grant stays loaded under memory pressure until the grant expires', async () => {
  await restart({}, ['--use-fake-device-for-media-stream'])

  const callTab = await openTab('/call-page')
  await app.evaluate((_electron, origin) => {
    const browser = (globalThis as any).arcBrowser
    browser.profiles.decisions(browser.space.profileId).set(origin, 'media:audio', 'allow')
  }, base)
  const granted = await (await pageWithUrl('/call-page')).evaluate(() =>
    navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => stream.getTracks().length > 0)
  )
  expect(granted).toBe(true)
  await expect.poll(() => app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.profiles.hasActiveMediaGrant((globalThis as any).arcBrowser.live.get(tabId).wc.id), callTab)).toBe(true)

  const idleTab = await openTab('/idle-page')
  await openTab('/front')

  const sleptUnderPressure = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const start = Date.now()
    browser.tabs.unloadHiddenTabs({ now: start, underPressure: false })
    return browser.tabs.unloadHiddenTabs({ now: start + 20 * 60_000, underPressure: true, maxHidden: 0 })
  })
  expect(sleptUnderPressure).toEqual([idleTab])
  expect(await app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.live.has(tabId), callTab)).toBe(true)

  const sleptAfterExpiry = await app.evaluate(() => (globalThis as any).arcBrowser.tabs.unloadHiddenTabs({ now: Date.now() + 65 * 60_000, underPressure: false }))
  expect(sleptAfterExpiry).toEqual([callTab])
})

const sleepHiddenTabs = async () => {
  const pages: Record<string, Page> = {}
  for (const [id, { url }] of Object.entries((await state()).live)) pages[id] = await pageWithUrl(url)
  const slept: string[] = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const start = Date.now()
    browser.tabs.unloadHiddenTabs({ now: start, underPressure: false })
    return browser.tabs.unloadHiddenTabs({ now: start + 3600_000, underPressure: false })
  })
  for (const id of slept) await pageHasClosed(pages[id])
  return slept
}

const visitsTo = (url: string) =>
  app.evaluate((_electron, target) => {
    const browser = (globalThis as any).arcBrowser
    const row = browser.profiles
      .history(browser.space.profileId)
      .search(target)
      .find((entry: { url: string }) => entry.url === target)
    return row?.visitCount ?? 0
  }, url)

test('a tab put to sleep wakes with its back history, scroll position, and no duplicate history visit', async () => {
  const sleeper = await openTab('/tall-first')
  await (await pageWithUrl('/tall-first')).locator('#next').click()
  const second = await pageWithUrl('/tall-next')
  await expect(second.locator('h1')).toHaveText('tall-next')
  const beforeScrollState = await app.evaluate((_electron, tabId) => {
    const tab = (globalThis as any).arcBrowser.live.get(tabId)
    const entries = tab.wc.navigationHistory.getAllEntries()
    return entries[tab.wc.navigationHistory.getActiveIndex()]?.pageState ?? ''
  }, sleeper)
  await second.evaluate(() => window.scrollTo(0, 700))
  await expect.poll(() => second.evaluate(() => window.scrollY)).toBe(700)

  const visitsBefore = await visitsTo(`${base}/tall-next`)
  expect(visitsBefore).toBe(1)

  // Chromium commits scroll into NavigationEntry.pageState on an interval; wait until it commits before hiding.
  await expect
    .poll(() =>
      app.evaluate(
        (_electron, [tabId, prior]) => {
          const tab = (globalThis as any).arcBrowser.live.get(tabId)
          const entries = tab.wc.navigationHistory.getAllEntries()
          const current = entries[tab.wc.navigationHistory.getActiveIndex()]?.pageState ?? ''
          return current.length > 0 && current !== prior
        },
        [sleeper, beforeScrollState] as const
      )
    )
    .toBe(true)

  await openTab('/stay-awake')

  expect(await sleepHiddenTabs()).toEqual([sleeper])
  expect(await app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.live.has(tabId), sleeper)).toBe(false)

  await dispatch({ type: 'activate', id: sleeper })
  const woken = await pageWithUrl('/tall-next')
  await expect(woken.locator('h1')).toHaveText('tall-next')
  await expect.poll(() => woken.evaluate(() => window.scrollY)).toBe(700)
  expect(await app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.live.get(tabId).wc.navigationHistory.canGoBack(), sleeper)).toBe(true)
  expect(await visitsTo(`${base}/tall-next`)).toBe(visitsBefore)

  await dispatch({ type: 'back' })
  await expect((await pageWithUrl('/tall-first')).locator('h1')).toHaveText('tall-first')
})

test('a sleeping tab that redirects on wake records the new page in history', async () => {
  const redirectingTab = await openTab('/redirect-on-wake')
  await openTab('/front-wake')

  expect(await sleepHiddenTabs()).toEqual([redirectingTab])

  await dispatch({ type: 'activate', id: redirectingTab })
  await expect((await pageWithUrl('/wake-redirected')).locator('h1')).toHaveText('wake-redirected')
  await expect.poll(() => visitsTo(`${base}/wake-redirected`)).toBe(1)
})

test('a sleeping tab that briefly loses connection on wake retries and restores', async () => {
  const flakyTab = await openTab('/down-on-wake')
  await openTab('/front-wake')

  expect(await sleepHiddenTabs()).toEqual([flakyTab])

  await dispatch({ type: 'activate', id: flakyTab })
  await expect((await pageWithUrl('/down-on-wake')).locator('h1')).toHaveText('down-on-wake')
  await expect.poll(() => visitsTo(`${base}/down-on-wake`)).toBe(1)
})

test('a sleeping tab whose wake response is cut off after starting still reloads cleanly', async () => {
  const cutTab = await openTab('/truncated-on-wake')
  await openTab('/front-wake')

  expect(await sleepHiddenTabs()).toEqual([cutTab])

  await dispatch({ type: 'activate', id: cutTab })
  await expect((await pageWithUrl('/truncated-on-wake')).locator('h1')).toHaveText('truncated-on-wake')
  await expect((await sidebar()).getByRole('alert')).toHaveCount(0)
  await expect.poll(() => visitsTo(`${base}/truncated-on-wake`)).toBe(1)
})

test('manual unload resets a sleeping pinned tab back to its saved address', async () => {
  const pinned = await openTab('/pin-home')
  await dispatch({ type: 'togglePin', id: pinned })
  await (await pageWithUrl('/pin-home')).locator('#same').click()
  await expect((await pageWithUrl('/next-pin-home')).locator('h1')).toHaveText('next-pin-home')
  await expect.poll(async () => (await state()).live[pinned]?.loading).toBe(false)
  await openTab('/front-pin')

  expect(await sleepHiddenTabs()).toEqual([pinned])

  await dispatch({ type: 'unload', id: pinned })
  const pinnedNode = (await space()).pinned.find((node) => node.id === pinned)
  expect(pinnedNode?.kind === 'tab' && pinnedNode.url).toBe(`${base}/pin-home`)

  await dispatch({ type: 'activate', id: pinned })
  await expect((await pageWithUrl('/pin-home')).locator('h1')).toHaveText('pin-home')
})

test('a tab’s favicon shows in the sidebar and stays there after a restart', async () => {
  const id = await openTab('/with-favicon')
  const iconDrawn = async () => {
    const image = (await sidebar()).locator('.row', { hasText: 'With favicon' }).locator('img.fav-img')
    if ((await image.count()) === 0) return false
    return image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)
  }

  await expect.poll(iconDrawn).toBe(true)
  const cachedUrl = (await state()).live[id]?.favicon ?? ''
  expect(cachedUrl).toMatch(/^yarc:\/\/favicon\/[0-9a-f]{64}\.png$/)

  // A web page in a profile session cannot read cached icons.
  const pageProbe = await (await pageWithUrl('/with-favicon')).evaluate(async (url) => {
    try {
      return (await fetch(url)).status
    } catch {
      return 'blocked'
    }
  }, cachedUrl)
  expect(pageProbe === 404 || pageProbe === 'blocked').toBe(true)

  await openTab('/other-active')
  hits.length = 0
  await restart()

  await expect.poll(iconDrawn).toBe(true)
  expect(await app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.live.has(tabId), id)).toBe(false)
  expect(hits).not.toContain('/favicon.png')
  expect(readFileSync(join(userData, 'state.json'), 'utf8')).not.toContain('data:image/')
})

test('an incognito window leaves no favicons on disk', async () => {
  const cacheDir = join(userData, 'Favicons')
  await app.evaluate((_electron, targetUrl) => {
    ;(globalThis as any).incognitoTestBrowser = (globalThis as any).arcBrowser.openIncognito(targetUrl)
  }, `${base}/with-favicon`)

  await expect
    .poll(() => app.evaluate(() => (globalThis as any).incognitoTestBrowser.space.today[0]?.favicon ?? ''))
    .toMatch(/^data:image\/png;base64,/)
  expect(existsSync(cacheDir) ? readdirSync(cacheDir) : []).toEqual([])
})

test('a page that fails to load leaves only its site in the log, in an incognito window too', async () => {
  const log = () => readFileSync(join(userData, 'logs', 'main.log'), 'utf8')
  // Chromium refuses port 1 at once, so the load fails without a server.
  await dispatch({ type: 'open', url: 'http://127.0.0.1:1/account(b)?token=from-a-tab', where: 'tab' })
  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.openIncognito(url), "http://127.0.0.1:1/it's-private?q=from-incognito")

  await expect.poll(() => log().match(/Failed to load URL: http:\/\/127\.0\.0\.1:1 with/g)?.length ?? 0).toBe(2)
  expect(log()).not.toMatch(/account|from-a-tab|private|from-incognito/)
})

test('with Library open, after the page takes the keyboard and the window is laid out again, typing goes to Library', async () => {
  const tabId = await openTab('/lib-focus')
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'archive' } })
  const panel = await overlay()
  const search = panel.getByPlaceholder('Search archived tabs')
  await expect(search).toBeVisible()
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.overlay.webContents.isFocused())).toBe(true)

  await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.live.get(id).wc.focus(), tabId)
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.overlay.webContents.isFocused())).toBe(false)

  await app.evaluate(() => (globalThis as any).arcBrowser.layout())
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.overlay.webContents.isFocused())).toBe(true)

  await app.evaluate(({ webContents }) => {
    const focused = webContents.getFocusedWebContents()
    for (const ch of 'abc') {
      focused?.sendInputEvent({ type: 'keyDown', keyCode: ch })
      focused?.sendInputEvent({ type: 'char', keyCode: ch })
      focused?.sendInputEvent({ type: 'keyUp', keyCode: ch })
    }
  })
  await expect(search).toHaveValue('abc')
})

test('Library keeps archived tabs across background updates and updates when tabs are closed or restored', async () => {
  const first = await openTab('/lib-one')
  const second = await openTab('/lib-two')
  await dispatch({ type: 'close', id: first })
  await dispatch({ type: 'close', id: second })
  const liveOne = await openTab('/lib-live-one')
  const liveTwo = await openTab('/lib-live-two')

  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'archive' } })
  const panel = await overlay()
  await expect(panel.locator('.lib-row', { hasText: 'Page lib-one' })).toBeVisible()
  await expect(panel.locator('.lib-row', { hasText: 'Page lib-two' })).toBeVisible()

  await panel.evaluate(() => {
    const win = window as any
    win.__overlayUpdate = undefined
    win.arc.onState((incoming: any) => {
      win.__overlayUpdate = { activeItemId: incoming.spaces[0]?.activeItemId, hasArchive: incoming.archive !== undefined }
    })
  })
  await dispatch({ type: 'activate', id: liveOne })
  await expect.poll(() => panel.evaluate(() => (window as any).__overlayUpdate)).toEqual({ activeItemId: liveOne, hasArchive: false })
  await panel.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await expect(panel.locator('.lib-row', { hasText: 'Page lib-one' })).toBeVisible()
  await expect(panel.locator('.lib-row', { hasText: 'Page lib-two' })).toBeVisible()

  await dispatch({ type: 'close', id: liveTwo })
  await expect(panel.locator('.lib-row', { hasText: 'Page lib-live-two' })).toBeVisible()

  await panel.locator('.lib-row', { hasText: 'Page lib-one' }).click()
  await expect.poll(overlayKind).toBe('none')

  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'archive' } })
  await expect(panel.locator('.lib-row', { hasText: 'Page lib-one' })).toHaveCount(0)
  await expect(panel.locator('.lib-row', { hasText: 'Page lib-two' })).toBeVisible()
  await expect(panel.locator('.lib-row', { hasText: 'Page lib-live-two' })).toBeVisible()
})

const pageColorAt = (tabId: string) => () =>
  app.evaluate(async (_electron, targetId) => {
    const tab = (globalThis as any).arcBrowser.live.get(targetId)
    if (!tab) return 'no tab'
    try {
      const image = await tab.wc.capturePage({ x: 250, y: 250, width: 4, height: 4 })
      const bitmap = image.toBitmap()
      return [bitmap[2], bitmap[1], bitmap[0]]
    } catch (error) {
      return String(error)
    }
  }, tabId)

test('in dark mode, a page with no background of its own still paints white', async () => {
  await dispatch({ type: 'settings', patch: { theme: 'dark' } })
  const id = await openTab('/dark-plain')
  await expect.poll(pageColorAt(id)).toEqual([255, 255, 255])
})

test('in dark mode, a site-opened blank popup written with document.write paints white', async () => {
  await dispatch({ type: 'settings', patch: { theme: 'dark' } })
  const openerId = await openTab('/dark-opener')
  const page = await pageWithUrl('/dark-opener')
  await page.evaluate(() => {
    const popup = window.open('')
    if (!popup) throw new Error('popup blocked')
    popup.document.write('<body>written</body>')
    popup.document.close()
  })
  await expect.poll(activeTabId).not.toBe(openerId)
  const popupId = await activeTabId()
  await expect.poll(pageColorAt(popupId)).toEqual([255, 255, 255])
})

test('in dark mode, an unstyled page that is still loading already shows white', async () => {
  await dispatch({ type: 'settings', patch: { theme: 'dark' } })
  await dispatch({ type: 'open', url: `${base}/streaming-unstyled`, where: 'tab' })
  const id = await activeTabId()
  await expect.poll(async () => (await state()).live[id]?.title).toBe('Streaming')
  await expect.poll(pageColorAt(id)).toEqual([255, 255, 255])
  expect((await state()).live[id]?.loading).toBe(true)
})

const pressInPopup = (keyCode: string, modifiers: string[]) =>
  app.evaluate(
    ({ BrowserWindow }, [key, held]) => {
      const main = (globalThis as any).arcBrowser.window.win
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate !== main)!
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: held as any })
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers: held as any })
    },
    [keyCode, modifiers] as const
  )

test('a sized popup window respects reload and close shortcuts, including custom ones', async () => {
  await openTab('/popup-keys-opener')
  const opener = await pageWithUrl('/popup-keys-opener')
  await opener.evaluate(() => {
    if (!window.open('/popup-keys-target', '_blank', 'width=420,height=520')) throw new Error('popup blocked')
  })
  await expect.poll(() => hits.filter((hit) => hit === '/popup-keys-target').length).toBe(1)
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(2)

  const mod = process.platform === 'darwin' ? 'meta' : 'control'
  await pressInPopup('R', [mod])
  await expect.poll(() => hits.filter((hit) => hit === '/popup-keys-target').length).toBe(2)

  await pressInPopup('R', [mod, 'shift'])
  await expect.poll(() => hits.filter((hit) => hit === '/popup-keys-target').length).toBe(3)

  const customReload = process.platform === 'darwin' ? 'Cmd+Shift+U' : 'Ctrl+Shift+U'
  await dispatch({ type: 'settings', patch: { shortcuts: { reload: [customReload] } } })
  await pressInPopup('U', [mod, 'shift'])
  await expect.poll(() => hits.filter((hit) => hit === '/popup-keys-target').length).toBe(4)

  await pressInPopup('T', [mod])
  await pressInPopup('W', [mod])
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  expect(await overlayKind()).toBe('none')
})

test('a popup window whose page fails to load says so in its title and recovers on reload', async () => {
  await openTab('/popup-fail-opener')
  const opener = await pageWithUrl('/popup-fail-opener')
  const target = `${publicSite()}/down-once`
  await opener.evaluate((url) => {
    if (!window.open(url, '_blank', 'width=420,height=520')) throw new Error('popup blocked')
  }, target)
  const popupTitleNow = () =>
    app.evaluate(({ BrowserWindow }) => {
      const main = (globalThis as any).arcBrowser.window.win
      return BrowserWindow.getAllWindows().find((win) => win !== main)?.getTitle()
    })
  await expect.poll(popupTitleNow).toBe('Couldn’t load – shop.test')

  const mod = process.platform === 'darwin' ? 'meta' : 'control'
  await pressInPopup('R', [mod])
  await expect.poll(() => hits.filter((hit) => hit === '/down-once').length).toBe(2)
  await expect.poll(popupTitleNow).toBe(`Not Secure – ${new URL(target).host}`)
})

test('chained unrequested popups share the opener tab’s limit across nested popup windows', async () => {
  await openTab('/popup-chain-opener')
  const opener = await pageWithUrl('/popup-chain-opener')
  await opener.evaluate(() => {
    const button = document.createElement('button')
    button.textContent = 'Open A'
    button.addEventListener('click', () => {
      window.open('/popup-chain-a', '_blank', 'width=420,height=520')
    })
    document.body.prepend(button)
  })
  await opener.getByRole('button', { name: 'Open A' }).click()
  const popupA = await pageWithUrl('/popup-chain-a')

  const openedB = await popupA.evaluate(() => Boolean(window.open('/popup-chain-b', '_blank', 'width=400,height=400')))
  expect(openedB).toBe(true)
  const popupB = await pageWithUrl('/popup-chain-b')

  const openedC = await popupB.evaluate(() => Boolean(window.open('/popup-chain-c', '_blank', 'width=400,height=400')))
  expect(openedC).toBe(false)
  await expect((await toasts()).locator('.toasts .toast', { hasText: 'Blocked a pop-up' })).toBeVisible()
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(3)
  expect(hits.filter((hit) => hit === '/popup-chain-c')).toHaveLength(0)
})

test('a blocked popup toast coalesces per tab and its Open button opens the page in the opener’s profile', async () => {
  await dispatch({ type: 'createSpace', name: 'Work', emoji: '🧪', color: '#3fa7d6', profileId: 'new' })
  const workSpace = await space()
  const openerId = await openTab('/popup-block-opener')
  const opener = await pageWithUrl('/popup-block-opener')
  const secondHost = otherSite()

  await opener.evaluate(() => {
    window.open('/popup-allowed-first', '_blank', 'width=400,height=400')
    window.open('/popup-blocked-first', '_blank', 'width=400,height=400')
  })

  const toastPage = await toasts()
  const cards = toastPage.locator('.toasts .toast')
  await expect(cards).toHaveCount(1)
  await expect(cards.first()).toContainText('Blocked a pop-up')
  await expect(cards.first()).toContainText('127.0.0.1')
  const openButton = cards.first().getByRole('button', { name: 'Open' })
  await expect(openButton).toBeVisible()

  // Holding mouse down while another blocked popup replaces the toast must not release-click the new URL.
  const box = (await openButton.boundingBox())!
  await toastPage.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await toastPage.mouse.down()
  await opener.evaluate((other) => {
    window.open(`${other}/popup-blocked-latest`, '_blank', 'width=400,height=400')
  }, secondHost)
  await expect(cards).toHaveCount(1)
  await expect(cards.first()).toContainText('localhost')
  await toastPage.mouse.up()

  expect(await activeTabId()).toBe(openerId)
  expect(hits.filter((hit) => hit === '/popup-blocked-first')).toHaveLength(0)
  expect(hits.filter((hit) => hit === '/popup-blocked-latest')).toHaveLength(0)
  await expect(openButton).toBeVisible()

  // A click arriving from an earlier, superseded toast must neither open the newer URL nor drop it.
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    const current = browser.blockedPopups.get(id)
    browser.toastPressed({ kind: 'openPopup', tabId: id, id: current.id - 1 })
  }, openerId)
  expect(await activeTabId()).toBe(openerId)
  expect(hits.filter((hit) => hit === '/popup-blocked-latest')).toHaveLength(0)

  await openButton.click()
  await expect.poll(activeTabId).not.toBe(openerId)
  const openedId = await activeTabId()
  await expect.poll(async () => (await state()).live[openedId]?.url).toBe(`${secondHost}/popup-blocked-latest`)
  const openedProfileId = await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.live.get(id)?.profileId as string | undefined, openedId)
  expect(openedProfileId).toBe(workSpace.profileId)
  expect((await space()).id).toBe(workSpace.id)
})

test('a blocked non-web popup shows no Open button, even after replacing a web popup toast', async () => {
  await openTab('/popup-nonweb-opener')
  const opener = await pageWithUrl('/popup-nonweb-opener')
  await opener.evaluate(() => {
    window.open('/popup-nonweb-first', '_blank', 'width=400,height=400')
    window.open('/popup-nonweb-web-blocked', '_blank', 'width=400,height=400')
  })

  const cards = (await toasts()).locator('.toasts .toast')
  await expect(cards).toHaveCount(1)
  await expect(cards.first().getByRole('button', { name: 'Open' })).toBeVisible()

  await opener.evaluate(() => {
    window.open('data:text/html,<p>nope</p>', '_blank')
  })

  await expect(cards).toHaveCount(1)
  await expect(cards.first()).toContainText('Blocked a pop-up')
  await expect(cards.first().getByRole('button', { name: 'Open' })).toHaveCount(0)
})

test('a blocked popup Open button does nothing after the opener navigates to another site', async () => {
  const openerId = await openTab('/popup-stale-opener')
  const opener = await pageWithUrl('/popup-stale-opener')
  const secondHost = otherSite()
  await opener.evaluate(() => {
    window.open('/popup-stale-allowed', '_blank', 'width=400,height=400')
    window.open('/popup-stale-blocked', '_blank', 'width=400,height=400')
  })

  const cards = (await toasts()).locator('.toasts .toast')
  const openButton = cards.first().getByRole('button', { name: 'Open' })
  await expect(openButton).toBeVisible()
  await cards.first().hover()

  await opener.evaluate((other) => {
    location.href = `${other}/moved-elsewhere`
  }, secondHost)
  await expect.poll(async () => (await state()).live[openerId]?.url).toBe(`${secondHost}/moved-elsewhere`)

  const tabsBefore = (await space()).today.length
  await openButton.click()
  await expect(cards).toHaveCount(0)

  const moved = await pageWithUrl('/moved-elsewhere')
  await moved.evaluate(() => {
    window.open('/popup-fresh-blocked', '_blank', 'width=400,height=400')
  })
  await expect(cards.first()).toContainText('localhost')
  await expect(cards.first().getByRole('button', { name: 'Open' })).toBeVisible()
  await cards.first().getByRole('button', { name: 'Open' }).click()

  await expect.poll(activeTabId).not.toBe(openerId)
  const openedId = await activeTabId()
  await expect.poll(async () => (await state()).live[openedId]?.url).toBe(`${secondHost}/popup-fresh-blocked`)
  expect((await space()).today.length).toBe(tabsBefore + 1)
  expect(hits.filter((hit) => hit === '/popup-stale-blocked')).toHaveLength(0)
})

test('a popup left open after its opener moves to another site cannot block or toast over the new site', async () => {
  const openerId = await openTab('/popup-moved-opener')
  const opener = await pageWithUrl('/popup-moved-opener')
  await opener.evaluate(() => {
    const button = document.createElement('button')
    button.textContent = 'Open popup'
    button.addEventListener('click', () => {
      window.open('/popup-moved-child-a', '_blank', 'width=420,height=520')
    })
    document.body.prepend(button)
  })
  await opener.getByRole('button', { name: 'Open popup' }).click()
  const popupA = await pageWithUrl('/popup-moved-child-a')

  const secondHost = otherSite()
  await opener.evaluate((other) => {
    location.href = `${other}/popup-moved-next-site`
  }, secondHost)
  await expect.poll(async () => (await state()).live[openerId]?.url).toBe(`${secondHost}/popup-moved-next-site`)

  const openedB = await popupA.evaluate(() => Boolean(window.open('/popup-moved-child-b', '_blank', 'width=400,height=400')))
  expect(openedB).toBe(true)
  const popupB = await pageWithUrl('/popup-moved-child-b')
  const openedC = await popupB.evaluate(() => Boolean(window.open('/popup-moved-child-c', '_blank', 'width=400,height=400')))
  expect(openedC).toBe(false)

  // Expire the click from the old site so the new site relies strictly on its own unrequested-popup quota.
  const stillActivated = await app.evaluate((_electron, id) => {
    const tab = (globalThis as any).arcBrowser.live.get(id)
    tab.lastActivation = 0
    return tab.userActivated as boolean
  }, openerId)
  expect(stillActivated).toBe(false)

  const nextSite = await pageWithUrl('/popup-moved-next-site')
  const openedFromNextSite = await nextSite.evaluate(() => Boolean(window.open('/popup-moved-next-allowed', '_blank', 'width=400,height=400')))
  expect(openedFromNextSite).toBe(true)
  await pageWithUrl('/popup-moved-next-allowed')

  expect(await app.evaluate(() => (globalThis as any).arcBrowser.blockedPopups.size)).toBe(0)
  await nextSite.evaluate(() => {
    window.open('/popup-moved-next-blocked', '_blank', 'width=400,height=400')
  })
  const cards = (await toasts()).locator('.toasts .toast')
  await expect(cards).toHaveCount(1)
  await expect(cards.first()).toContainText('Blocked a pop-up from localhost')
  expect(hits.filter((hit) => hit === '/popup-moved-child-c')).toHaveLength(0)
})

const wireExternalLinkTestDouble = (answer: { response: number; checkboxChecked: boolean }) =>
  app.evaluate(({ dialog, shell }, reply) => {
    const browser = (globalThis as any).arcBrowser
    const profileSession = browser.profiles.get(browser.space.profileId).session
    profileSession.protocol.handle('https', (request: Request) => {
      const parsed = new URL(request.url)
      if (parsed.hostname === 'other.example') {
        return new Response(
          `<!doctype html><title>Frame</title>
          <button type="button" onclick="window.open('zoommtg://other.example/from-iframe-open')">Open from frame</button>
          <a href="zoommtg://other.example/from-iframe-top" target="_top">Top from frame</a>`,
          { headers: { 'content-type': 'text/html' } }
        )
      }
      if (parsed.hostname === 'accounts.example') {
        return new Response(
          `<!doctype html><title>OAuth</title>
          <a href="com.googleusercontent.apps.1234567890-abcdef:/oauth2redirect">Return to app</a>`,
          { headers: { 'content-type': 'text/html' } }
        )
      }
      if (parsed.pathname === '/with-frame') {
        return new Response(
          `<!doctype html><title>Zoom With Frame</title>
          <button type="button" onclick="window.open('zoommtg://zoom.example/from-main-open')">Open popup link</button>
          <iframe src="https://other.example/frame" width="400" height="200"></iframe>`,
          { headers: { 'content-type': 'text/html' } }
        )
      }
      if (parsed.pathname === '/meeting-auto') {
        return new Response(
          `<!doctype html><title>Zoom Auto</title>
          <button type="button" onclick="location.href='zoommtg://zoom.example/join'">Join</button>
          <script>location.href = 'zoommtg://zoom.example/auto-on-load'</script>`,
          { headers: { 'content-type': 'text/html' } }
        )
      }
      return new Response(
        `<!doctype html><title>Zoom</title>
        <button type="button" onclick="location.href='zoommtg://zoom.example/join'">Join</button>
        <button type="button" onclick="location.href='zoommtg://zoom.example/click-first'; setTimeout(() => { location.href='zoommtg://zoom.example/click-second' }, 0)">Double</button>`,
        { headers: { 'content-type': 'text/html' } }
      )
    })
    const log = { dialogs: [] as { checkboxLabel?: string }[], opened: [] as string[] }
    ;(globalThis as any).__externalLog = log
    dialog.showMessageBox = (async (...args: any[]) => {
      const options = args.length > 1 ? args[1] : args[0]
      log.dialogs.push({ checkboxLabel: options?.checkboxLabel })
      return reply
    }) as typeof dialog.showMessageBox
    shell.openExternal = (async (targetUrl: string) => {
      log.opened.push(targetUrl)
    }) as typeof shell.openExternal
  }, answer)

const controlRect = async (page: Awaited<ReturnType<typeof pageWithUrl>>, label: string) =>
  page.evaluate((name) => {
    const element = Array.from(document.querySelectorAll('button, a')).find((node) => node.textContent?.trim() === name)
    if (!element) throw new Error(`missing control ${name}`)
    const rect = element.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }, label)

const clickControl = async (page: Awaited<ReturnType<typeof pageWithUrl>>, label: string) => {
  // Playwright's locator actions on the main frame wait for scheduled navigations, which never clear after will-navigate cancels a custom scheme.
  const point = await controlRect(page, label)
  await page.mouse.click(point.x, point.y)
}

// On macOS Playwright's mouse click lands on the page around a frame from another site, never in the frame.
const clickInFrame = (control: Locator) => control.evaluate((element) => (element as HTMLElement).click())

const focusControl = async (page: Awaited<ReturnType<typeof pageWithUrl>>, label: string) => {
  await page.evaluate((name) => {
    const element = Array.from(document.querySelectorAll('button, a')).find((node) => node.textContent?.trim() === name) as HTMLElement | undefined
    if (!element) throw new Error(`missing control ${name}`)
    element.focus()
  }, label)
}

test('always allowing an external app link from an HTTPS site persists across restart, allows one auto-launch per tab, requires fresh gestures after, and can be blocked or forgotten in Settings', async () => {
  await wireExternalLinkTestDouble({ response: 0, checkboxChecked: true })
  await dispatch({ type: 'open', url: 'https://zoom.example/meeting', where: 'tab' })
  const zoomPage = await pageWithUrl('https://zoom.example/meeting')
  await expect(zoomPage.getByRole('button', { name: 'Join' })).toBeVisible()

  await clickControl(zoomPage, 'Join')
  await expect.poll(() => app.evaluate(() => (globalThis as any).__externalLog)).toEqual({
    dialogs: [{ checkboxLabel: 'Always allow zoom.example to open zoommtg: links' }],
    opened: ['zoommtg://zoom.example/join']
  })

  await clickControl(zoomPage, 'Double')
  await expect.poll(() => app.evaluate(() => (globalThis as any).__externalLog.opened)).toEqual([
    'zoommtg://zoom.example/join',
    'zoommtg://zoom.example/click-first'
  ])
  await zoomPage.evaluate(() => {
    location.href = 'zoommtg://zoom.example/auto-blocked'
  })
  await zoomPage.evaluate(() => {
    location.href = 'mailto:sentinel@zoom.example'
  })
  await expect.poll(() => app.evaluate(() => (globalThis as any).__externalLog.dialogs.length)).toBe(2)
  expect(await app.evaluate(() => (globalThis as any).__externalLog.opened)).toEqual([
    'zoommtg://zoom.example/join',
    'zoommtg://zoom.example/click-first',
    'mailto:sentinel@zoom.example'
  ])

  await focusControl(zoomPage, 'Join')
  await zoomPage.keyboard.press('Enter')
  await expect.poll(() => app.evaluate(() => (globalThis as any).__externalLog.opened)).toEqual([
    'zoommtg://zoom.example/join',
    'zoommtg://zoom.example/click-first',
    'mailto:sentinel@zoom.example',
    'zoommtg://zoom.example/join'
  ])

  await zoomPage.keyboard.press(' ')
  await expect.poll(() => app.evaluate(() => (globalThis as any).__externalLog.opened)).toEqual([
    'zoommtg://zoom.example/join',
    'zoommtg://zoom.example/click-first',
    'mailto:sentinel@zoom.example',
    'zoommtg://zoom.example/join',
    'zoommtg://zoom.example/join'
  ])

  await openTab('/before-restart')
  await restart()
  await wireExternalLinkTestDouble({ response: 0, checkboxChecked: false })
  await dispatch({ type: 'open', url: 'https://zoom.example/meeting-auto', where: 'tab' })
  const autoZoom = await pageWithUrl('https://zoom.example/meeting-auto')
  await expect.poll(() => app.evaluate(() => (globalThis as any).__externalLog)).toEqual({
    dialogs: [],
    opened: ['zoommtg://zoom.example/auto-on-load']
  })

  // A second gesture-free launch in the same tab is ignored until the user acts again.
  await autoZoom.evaluate(() => {
    location.href = 'zoommtg://zoom.example/auto-second'
  })
  await autoZoom.evaluate(() => {
    location.href = 'mailto:sentinel-after-auto@zoom.example'
  })
  await expect.poll(() => app.evaluate(() => (globalThis as any).__externalLog.opened)).toEqual([
    'zoommtg://zoom.example/auto-on-load',
    'mailto:sentinel-after-auto@zoom.example'
  ])
  expect(await app.evaluate(() => (globalThis as any).__externalLog.dialogs)).toEqual([])

  await clickControl(autoZoom, 'Join')
  await expect.poll(() => app.evaluate(() => (globalThis as any).__externalLog.opened)).toEqual([
    'zoommtg://zoom.example/auto-on-load',
    'mailto:sentinel-after-auto@zoom.example',
    'zoommtg://zoom.example/join'
  ])

  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'sites' } })
  const settings = await overlay()
  const zoomRow = settings.locator('.set-row', { hasText: 'Links to Zoom' })
  await expect(zoomRow).toContainText('zoom.example')
  await zoomRow.getByRole('combobox').selectOption('block')

  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
  await clickControl(autoZoom, 'Join')
  await autoZoom.evaluate(() => {
    location.href = 'mailto:after-block@zoom.example'
  })
  await expect.poll(() => app.evaluate(() => (globalThis as any).__externalLog.opened)).toEqual([
    'zoommtg://zoom.example/auto-on-load',
    'mailto:sentinel-after-auto@zoom.example',
    'zoommtg://zoom.example/join',
    'mailto:after-block@zoom.example'
  ])

  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'sites' } })
  const settingsAgain = await overlay()
  await settingsAgain.locator('.set-row', { hasText: 'Links to Zoom' }).getByRole('button', { name: 'Forget' }).click()
  await expect(settingsAgain.locator('.set-row', { hasText: 'Links to Zoom' })).toHaveCount(0)

  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
  await clickControl(autoZoom, 'Join')
  await expect.poll(() => app.evaluate(() => (globalThis as any).__externalLog.dialogs.length)).toBe(1)
  expect(await app.evaluate(() => (globalThis as any).__externalLog.opened)).toEqual([
    'zoommtg://zoom.example/auto-on-load',
    'mailto:sentinel-after-auto@zoom.example',
    'zoommtg://zoom.example/join',
    'mailto:after-block@zoom.example',
    'zoommtg://zoom.example/join'
  ])
})

test('a third-party frame and popup links fall back to a one-time dialog instead of inheriting saved Always allow', async () => {
  await wireExternalLinkTestDouble({ response: 0, checkboxChecked: false })
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.profiles.setSitePermission(browser.space.profileId, 'https://zoom.example', 'external:zoommtg', 'allow')
  })

  await dispatch({ type: 'open', url: 'https://zoom.example/with-frame', where: 'tab' })
  const hostPage = await pageWithUrl('https://zoom.example/with-frame')
  const frame = hostPage.frameLocator('iframe')
  await expect(frame.getByRole('button', { name: 'Open from frame' })).toBeVisible()

  await clickInFrame(frame.getByRole('button', { name: 'Open from frame' }))
  await expect.poll(() => app.evaluate(() => (globalThis as any).__externalLog)).toEqual({
    dialogs: [{ checkboxLabel: undefined }],
    opened: ['zoommtg://other.example/from-iframe-open']
  })

  await clickInFrame(frame.getByRole('link', { name: 'Top from frame' }))
  await expect.poll(() => app.evaluate(() => (globalThis as any).__externalLog)).toEqual({
    dialogs: [{ checkboxLabel: undefined }, { checkboxLabel: undefined }],
    opened: ['zoommtg://other.example/from-iframe-open', 'zoommtg://other.example/from-iframe-top']
  })

  await hostPage.getByRole('button', { name: 'Open popup link' }).click()
  await expect.poll(() => app.evaluate(() => (globalThis as any).__externalLog)).toEqual({
    dialogs: [{ checkboxLabel: undefined }, { checkboxLabel: undefined }, { checkboxLabel: undefined }],
    opened: [
      'zoommtg://other.example/from-iframe-open',
      'zoommtg://other.example/from-iframe-top',
      'zoommtg://zoom.example/from-main-open'
    ]
  })
})

test('long reverse-DNS schemes still get a one-time dialog, plain HTTP cannot save Always allow, and blocked schemes are always refused', async () => {
  await wireExternalLinkTestDouble({ response: 0, checkboxChecked: true })

  await dispatch({ type: 'open', url: 'https://accounts.example/oauth', where: 'tab' })
  const oauthPage = await pageWithUrl('https://accounts.example/oauth')
  await expect(oauthPage.getByRole('link', { name: 'Return to app' })).toBeVisible()
  await clickControl(oauthPage, 'Return to app')
  await expect.poll(() => app.evaluate(() => (globalThis as any).__externalLog)).toEqual({
    dialogs: [{ checkboxLabel: undefined }],
    opened: ['com.googleusercontent.apps.1234567890-abcdef:/oauth2redirect']
  })

  await app.evaluate(() => {
    ;(globalThis as any).__externalLog.dialogs.length = 0
    ;(globalThis as any).__externalLog.opened.length = 0
  })

  await openTab('/plain-http')
  const httpPage = await pageWithUrl('/plain-http')
  await httpPage.evaluate(() => {
    location.href = 'zoommtg://zoom.example/from-http'
  })
  await expect.poll(() => app.evaluate(() => (globalThis as any).__externalLog)).toEqual({
    dialogs: [{ checkboxLabel: undefined }],
    opened: ['zoommtg://zoom.example/from-http']
  })

  const rejected = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const profileId = browser.space.profileId
    return [
      browser.profiles.setSitePermission(profileId, 'http://zoom.example', 'external:zoommtg', 'allow'),
      browser.profiles.setSitePermission(profileId, 'https://zoom.example', 'external:ms-msdt', 'allow'),
      browser.profiles.setSitePermission(profileId, 'https://accounts.example', 'external:com.googleusercontent.apps.1234567890-abcdef', 'allow')
    ]
  })
  expect(rejected).toEqual([false, false, false])

  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.profiles.decisions(browser.space.profileId).set('https://zoom.example', 'external:ms-msdt', 'allow')
    ;(globalThis as any).__externalLog.dialogs.length = 0
    ;(globalThis as any).__externalLog.opened.length = 0
  })
  await dispatch({ type: 'open', url: 'https://zoom.example/meeting', where: 'tab' })
  const zoomPage = await pageWithUrl('https://zoom.example/meeting')
  await expect(zoomPage.getByRole('button', { name: 'Join' })).toBeVisible()
  await zoomPage.evaluate(() => {
    location.href = 'ms-msdt:/id%20PCWDiagnostic'
  })
  await clickControl(zoomPage, 'Join')
  await expect.poll(() => app.evaluate(() => (globalThis as any).__externalLog.opened)).toEqual(['zoommtg://zoom.example/join'])
  expect(await app.evaluate(() => (globalThis as any).__externalLog.dialogs.length)).toBe(1)
})

const pinchOut = () =>
  app.evaluate(async () => {
    const page = (globalThis as any).arcBrowser.activeTab().wc
    page.debugger.attach()
    await page.debugger.sendCommand('Input.synthesizePinchGesture', { x: 200, y: 200, scaleFactor: 2 })
    page.debugger.detach()
  })

test('pinching a page zooms it in, also after going to another site', async () => {
  await openTab('/one')
  await pinchOut()
  await expect.poll(() => inActiveTab<number>('visualViewport.scale')).toBeGreaterThan(1.5)

  await inActiveTab(`location.href = ${JSON.stringify(`${otherSite()}/two`)}`)
  await pageWithUrl(`${otherSite()}/two`)
  await pinchOut()
  await expect.poll(() => inActiveTab<number>('visualViewport.scale')).toBeGreaterThan(1.5)
})

test('a page that keeps opening messages can be told to stop from its second one on', async () => {
  await openTab('/shouting')
  const page = await pageWithUrl('/shouting')
  // Without a listener Playwright closes the messages itself.
  page.on('dialog', () => {})
  await app.evaluate(({ dialog }) => {
    const shown: string[] = []
    ;(globalThis as any).shownMessages = shown
    dialog.showMessageBox = (async (_window: unknown, options: Electron.MessageBoxOptions) => {
      shown.push(options.message)
      return { response: 0, checkboxChecked: options.checkboxLabel === 'Don’t let this page show more messages' }
    }) as typeof dialog.showMessageBox
  })

  await page.evaluate(() => ['first', 'second', 'third', 'fourth'].forEach((message) => alert(message)))

  expect(await app.evaluate(() => (globalThis as any).shownMessages)).toEqual(['first', 'second'])
})
