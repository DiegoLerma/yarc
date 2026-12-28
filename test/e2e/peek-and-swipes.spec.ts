import { expect, test } from '@playwright/test'
import {
  app,
  base,
  captureNextMenu,
  capturedMenuLabels,
  chooseFromCapturedMenu,
  dispatch,
  inActiveTab,
  mod,
  openTab,
  otherSite,
  overlay,
  overlayKind,
  pageWithUrl,
  pressInActiveTab,
  sidebar,
  space,
  state,
  useApp
} from './app'

useApp()

/** A real click: Playwright's waits for a navigation the app may cancel. `tabId` 'peek' is the open Peek's page. */
const clickInPage = (tabId: string, selector: string, options: { button?: 'left' | 'right'; modifiers?: string[] } = {}) =>
  app.evaluate(
    async (_electron, [id, selector, button, modifiers]) => {
      const browser = (globalThis as any).arcBrowser
      const contents = id === 'peek' ? browser.cur.peek.tab.wc : browser.live.get(id).wc
      const rect = await contents.executeJavaScript(`JSON.parse(JSON.stringify(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()))`)
      const at = { x: Math.round(rect.x + 4), y: Math.round(rect.y + 4) }
      for (const type of ['mouseDown', 'mouseUp']) contents.sendInputEvent({ type, ...at, button, clickCount: 1, modifiers })
    },
    [tabId, selector, options.button ?? 'left', options.modifiers ?? []] as const
  )

const peekUrl = async () => (await state()).peek?.url

test('a link from a pinned tab to another site opens in Peek, and the tab stays on its page; links in Peek offer a new tab, not Peek again, and Escape closes it', async () => {
  const id = await openTab('/peekhome')
  await dispatch({ type: 'togglePin', id })
  await inActiveTab(`document.body.insertAdjacentHTML('beforeend', '<a id="away" href="${otherSite()}/elsewhere">away</a>')`)

  await clickInPage(id, '#away')

  await expect.poll(peekUrl).toBe(`${otherSite()}/elsewhere`)
  expect((await state()).live[id], 'the tab did not start to leave').toMatchObject({ url: `${base}/peekhome`, loading: false })
  const buttons = (await overlay()).locator('.peek-buttons')
  for (const title of ['Close (Esc)', /^Open as a Tab/, 'Open in Split View']) await expect(buttons.getByTitle(title)).toBeVisible()

  await pageWithUrl('/elsewhere')
  await captureNextMenu('peekLinkMenu')
  await clickInPage('peek', '#same', { button: 'right' })

  const labels = await capturedMenuLabels('peekLinkMenu')
  expect(labels).toContain('Open Link in New Tab')
  expect(labels).not.toContain('Open Link in Peek')

  await app.evaluate(() => (globalThis as any).arcBrowser.cur.peek.tab.wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }))

  await expect.poll(peekUrl).toBeUndefined()
})

test('shift-clicking a link opens it in Peek instead of in the tab, Open as a Tab moves it to a new tab in front, and Open Link in Peek in the menu of a link opens Peek again', async () => {
  const id = await openTab('/shiftpeek')
  let tabCount = (await space()).today.length

  await clickInPage(id, '#same', { modifiers: ['shift'] })

  await expect.poll(peekUrl).toBe(`${base}/next-shiftpeek`)
  expect((await space()).today.length).toBe(tabCount)
  expect((await state()).live[id]).toMatchObject({ url: `${base}/shiftpeek`, loading: false })

  await (await overlay()).getByTitle(/^Open as a Tab/).click()

  await expect.poll(async () => (await space()).today[0]?.url).toBe(`${base}/next-shiftpeek`)
  const current = await space()
  expect(current.activeItemId).toBe(current.today[0].id)
  expect(await peekUrl()).toBeUndefined()

  const opened = current.today[0].id
  tabCount = current.today.length
  await captureNextMenu('tabLinkMenu')
  await clickInPage(opened, '#blank', { button: 'right' })
  expect(await capturedMenuLabels('tabLinkMenu')).toContain('Open Link in Peek')

  await chooseFromCapturedMenu('tabLinkMenu', 'Open Link in Peek')

  await expect.poll(peekUrl).toBe(`${base}/child-of-next-shiftpeek`)
  expect((await space()).today.length).toBe(tabCount)
})

const startPeek = (path: string) =>
  app.evaluate((_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    browser.openPeek(browser.space.profileId, url)
  }, `${base}${path}`)

const openPeek = async (path: string) => {
  await startPeek(path)
  await expect.poll(async () => (await state()).peek?.loading).toBe(false)
}

test('clicking the address in Peek offers its URL in the command bar for a new tab and leaves the tab under Peek alone; opening Bends turns Peek into a tab first', async () => {
  const id = await openTab('/peek-owner')
  await openPeek('/peeked')

  const address = (await sidebar()).locator('.urlbar')
  await expect(address, 'the address shows the Peek page').toHaveAttribute('title', `${base}/peeked`)
  await address.click()

  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.overlayMode)).toMatchObject({ kind: 'command', target: 'tab', initial: `${base}/peeked` })
  expect((await state()).live[id]?.url).toBe(`${base}/peek-owner`)

  await openPeek('/peeked-again')
  await dispatch({ type: 'bend', op: 'popover', anchor: { x: 10, y: 10, width: 28, height: 24 } })

  await expect.poll(overlayKind).toBe('bends')
  const current = await space()
  expect(current.today.find((item) => item.id === current.activeItemId)?.url).toBe(`${base}/peeked-again`)
  expect(await peekUrl()).toBeUndefined()
})

const peekedPageCoversTheCard = () =>
  app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    return browser.window.win.contentView.children.includes(browser.cur.peek.tab.view)
  })

test('a page that can’t be reached says so in Peek’s card, and Try Again shows it there once the site is back', async () => {
  // Chromium repeats a failed request by itself on a connection an earlier page opened, so that page is another site's.
  await openTab(`${otherSite()}/behind`)
  await openPeek('/down-once')
  const problem = (await overlay()).getByRole('alert')
  await expect(problem.getByRole('heading')).toHaveText('Can’t reach 127.0.0.1')
  expect(await peekedPageCoversTheCard()).toBe(false)

  await problem.getByRole('button', { name: 'Try Again' }).click()

  await expect((await pageWithUrl('/down-once')).locator('h1')).toHaveText('down-once')
  await expect(problem).toHaveCount(0)
  expect(await peekedPageCoversTheCard()).toBe(true)
  expect(await peekUrl()).toBe(`${base}/down-once`)
})

test('Peek shows that a page is loading until it arrives, and Escape closes it before that', async () => {
  await openTab('/behind')
  await openPeek('/one')
  const loading = (await overlay()).getByRole('progressbar', { name: 'Loading' })
  await expect((await overlay()).getByTitle('Close (Esc)')).toBeVisible()
  await expect(loading).toHaveCount(0)

  await startPeek('/never-loads')

  await expect(loading).toBeVisible()
  await pressInActiveTab('Escape', [])
  await expect.poll(peekUrl).toBeUndefined()
})

test('Find in Page searches the page in Peek, and Escape closes the find bar first and Peek after it', async () => {
  await openTab('/behind')
  await openPeek('/only-in-peek')

  await pressInActiveTab('F', [mod])

  const card = await overlay()
  const field = card.getByPlaceholder('Find in page')
  await expect(field).toBeFocused()
  await field.fill('only-in-peek')
  await expect(card.getByText('1/1')).toBeVisible()

  await app.evaluate(() => (globalThis as any).arcBrowser.window.overlay.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }))
  await expect(field).toHaveCount(0)
  expect(await peekUrl()).toBe(`${base}/only-in-peek`)

  await (process.platform === 'darwin' ? pressInActiveTab('G', ['meta']) : pressInActiveTab('F3', []))
  await expect(field).toHaveValue('only-in-peek')
  await expect(card.getByText('1/1')).toBeVisible()
  await field.press('Escape')
  await expect(field).toHaveCount(0)

  await pressInActiveTab('Escape', [])
  await expect.poll(peekUrl).toBeUndefined()
})

test('Pin Tab in Peek pins the page in Peek, and the tab behind it stays pinned', async () => {
  const behind = await openTab('/behind')
  await dispatch({ type: 'togglePin', id: behind })
  await openPeek('/in-peek')

  await pressInActiveTab('D', [mod])

  await expect.poll(async () => (await space()).pinned.map((item) => 'url' in item && item.url)).toEqual([`${base}/behind`, `${base}/in-peek`])
  expect((await space()).today).toEqual([])
  await expect.poll(peekUrl).toBeUndefined()
})

/** Opens /`name` and follows its link to /next-`name`, so the tab can go back; gives the tab's id. */
async function tabThatCanGoBack(name: string): Promise<string> {
  const id = await openTab(`/${name}`)
  await clickInPage(id, '#same')
  await expect.poll(async () => (await state()).live[id]).toMatchObject({ url: `${base}/next-${name}`, loading: false })
  return id
}

const urlOf = async (id: string) => (await state()).live[id]?.url

const emitOnWindow = (eventName: string, argument: string) =>
  app.evaluate((_electron, [name, sent]) => (globalThis as any).arcBrowser.window.win.emit(name, {}, sent), [eventName, argument] as const)

test('a three-finger swipe and the back and forward buttons of a mouse go back and forward', async () => {
  const id = await tabThatCanGoBack('swipe')

  await emitOnWindow('swipe', 'left')
  await expect.poll(() => urlOf(id)).toBe(`${base}/swipe`)

  await emitOnWindow('swipe', 'right')
  await expect.poll(() => urlOf(id)).toBe(`${base}/next-swipe`)

  await emitOnWindow('app-command', 'browser-backward')
  await expect.poll(() => urlOf(id)).toBe(`${base}/swipe`)

  await emitOnWindow('app-command', 'browser-forward')
  await expect.poll(() => urlOf(id)).toBe(`${base}/next-swipe`)
})

const pageX = (id: string): Promise<number> => app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.live.get(tabId).view.getBounds().x, id)
const slidBy = async (id: string, restingX: number) => Math.abs((await pageX(id)) - restingX)

/** The tab is on its page, done loading, and not slid aside. */
const restsOn = async (id: string, url: string, restingX: number) =>
  expect({ ...(await state()).live[id], x: await pageX(id) }).toMatchObject({ url, loading: false, x: restingX })

// A page takes wheel events in its first moments for the leftover momentum of the swipe that brought it there, and ignores them.
const waitPastMomentum = () =>
  expect
    .poll(() => inActiveTab<boolean>(`(() => { const loaded = performance.getEntriesByType('navigation')[0].loadEventEnd; return loaded > 0 && performance.now() - loaded > 200 })()`))
    .toBe(true)

/**
 * Puts two fingers on the tab's page and moves them sideways `moves` times by `deltaX`. Resolves once the page has had every move
 * and told main about it. Chromium's wheel deltas point the other way from the page's: a positive one scrolls left, toward the previous page.
 */
async function slideFingers(id: string, deltaX: number, moves: number): Promise<void> {
  await inActiveTab(
    `window.travelled = 0; if (!window.countsWheels) addEventListener('wheel', (event) => { travelled += Math.abs(event.deltaX) }, { passive: true }); window.countsWheels = true`
  )
  await app.evaluate(
    (_electron, [tabId, delta, count]) => {
      const contents = (globalThis as any).arcBrowser.live.get(tabId).wc
      // sendInputEvent ends the scroll gesture after every wheel event: keep the fingers down by hiding those ends until they lift.
      const emit = contents.emit
      contents.emit = (event: string, ...args: any[]) => (event === 'input-event' && args[1]?.type === 'gestureScrollEnd') || emit.call(contents, event, ...args)
      for (let sent = 0; sent < count; sent++)
        contents.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, deltaX: delta, deltaY: 0, hasPreciseScrollingDeltas: true, canScroll: true })
    },
    [id, deltaX, moves] as const
  )
  await expect.poll(() => inActiveTab<number>('travelled')).toBe(Math.abs(deltaX) * moves)
  // The page reports a swipe from a timer and then a frame after each wheel event; its messages reach main before this answer does.
  await app.evaluate(
    (_electron, tabId) => (globalThis as any).arcBrowser.live.get(tabId).wc.mainFrame.executeJavaScript('new Promise((done) => setTimeout(() => requestAnimationFrame(() => done(true))))'),
    id
  )
}

const liftFingers = (id: string) =>
  app.evaluate((_electron, tabId) => {
    const contents = (globalThis as any).arcBrowser.live.get(tabId).wc
    delete contents.emit
    contents.emit('input-event', { preventDefault() {} }, { type: 'gestureScrollEnd' })
  }, id)

test('a short two-finger swipe slides the page and lets it back, and one let go past 70 points goes back, or forward the other way', async () => {
  const id = await tabThatCanGoBack('swipe-short')
  const restingX = await pageX(id)
  await waitPastMomentum()

  await slideFingers(id, 30, 3)
  await expect.poll(() => slidBy(id, restingX)).toBeGreaterThanOrEqual(20)
  await liftFingers(id)

  await expect.poll(() => pageX(id)).toBe(restingX)
  await restsOn(id, `${base}/next-swipe-short`, restingX)

  await slideFingers(id, 30, 8)
  await expect.poll(() => slidBy(id, restingX)).toBeGreaterThanOrEqual(70)
  await liftFingers(id)

  await expect.poll(() => urlOf(id)).toBe(`${base}/swipe-short`)
  await expect.poll(async () => (await state()).live[id]).toMatchObject({ url: `${base}/swipe-short`, loading: false })
  await expect.poll(() => pageX(id)).toBe(restingX)
  await waitPastMomentum()

  await slideFingers(id, -30, 8)
  await expect.poll(() => slidBy(id, restingX)).toBeGreaterThanOrEqual(70)
  await liftFingers(id)

  await expect.poll(() => urlOf(id)).toBe(`${base}/next-swipe-short`)
})

test('a two-finger swipe does nothing while the macOS setting for it is off', async () => {
  test.skip(process.platform !== 'darwin', 'only macOS has the setting')
  const id = await tabThatCanGoBack('swipe-setting')
  const restingX = await pageX(id)
  await app.evaluate(({ systemPreferences }) => {
    systemPreferences.isSwipeTrackingFromScrollEventsEnabled = () => false
  })
  await waitPastMomentum()

  await slideFingers(id, 30, 8)
  await liftFingers(id)

  await restsOn(id, `${base}/next-swipe-setting`, restingX)
})

test('a two-finger swipe on a page that scrolls sideways scrolls the page instead of going back', async () => {
  const id = await tabThatCanGoBack('swipe-scroller')
  const restingX = await pageX(id)
  await waitPastMomentum()
  // Chromium scrolls for wheel events off the page's thread: wait until a frame has carried the wider page there.
  await inActiveTab('document.body.style.width = "5000px"; scrollTo(2000, 0); new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted)))')

  await slideFingers(id, 30, 8)
  await liftFingers(id)

  await expect.poll(() => inActiveTab<number>('scrollX')).toBeLessThan(2000)
  await restsOn(id, `${base}/next-swipe-scroller`, restingX)
})
