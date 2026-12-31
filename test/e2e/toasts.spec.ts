import { expect, test, type Page } from '@playwright/test'
import { TOAST_MS } from '../../src/shared/ipc'
import { app, base, dispatch, downloadsGoToNewFolder, openTab, overlayKind, state, toasts, useApp } from './app'

useApp()

const toast = (text: string) => app.evaluate((_electron, sent) => (globalThis as any).arcBrowser.toast(sent), text)
const toastView = (): Promise<{ onTop: boolean; bounds: { x: number; y: number; width: number; height: number } }> =>
  app.evaluate(() => {
    const main = (globalThis as any).arcBrowser.window
    const children = main.win.contentView.children
    return { onTop: children.at(-1) === main.toasts.view, bounds: main.toasts.view.getBounds() }
  })
const cards = (page: Page) => page.locator('.toasts .toast')

async function firstToast(text: string): Promise<Page> {
  await openTab('/toast-page')
  await toast(text)
  const page = await toasts()
  await expect(cards(page)).toHaveText([text])
  return page
}

async function firstToastOnAStoppedClock(text: string): Promise<Page> {
  // An installed clock still runs at the real pace, and a slow runner would let a toast run out between two steps.
  await app.context().clock.install({ time: new Date('2000-01-01T00:00:00') })
  await app.context().clock.pauseAt(new Date('2000-01-01T00:00:01'))
  const page = await firstToast(text)
  expect(await page.evaluate(() => new Date().getFullYear()), 'the toasts run on the test’s clock').toBe(2000)
  return page
}

const pointerLeaves = (page: Page) =>
  page.evaluate(() => document.querySelector('.toasts')!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: null })))

async function expectOnTop(page: Page, text: string): Promise<void> {
  await expect(cards(page).filter({ hasText: text })).toBeVisible()
  await expect.poll(async () => (await toastView()).onTop).toBe(true)
}

test('a toast is a card at the bottom centre of the page, with the sidebar on either side or hidden', async () => {
  const page = await firstToast('Opening')
  await expect(cards(page)).toHaveCount(0)
  for (const settings of [{ sidebarVisible: true, sidebarRight: false }, { sidebarVisible: true, sidebarRight: true }, { sidebarVisible: false, sidebarRight: false }]) {
    await dispatch({ type: 'settings', patch: settings })
    await dispatch({ type: 'copyUrl' })
    await expectOnTop(page, 'Copied URL')
    const content = (await state()).layout.content
    const placement = async () => {
      const view = (await toastView()).bounds
      const card = (await cards(page).first().boundingBox())!
      const gap = content.y + content.height - (view.y + card.y + card.height)
      return {
        centred: Math.abs(view.x + card.x + card.width / 2 - (content.x + content.width / 2)) <= 1,
        nearTheBottom: gap >= 0 && gap < 24,
        narrow: view.width < content.width / 2
      }
    }
    await expect.poll(placement).toEqual({ centred: true, nearTheBottom: true, narrow: true })
    expect(await overlayKind()).toBe('none')
    await expect(cards(page)).toHaveCount(0)
  }
})

test('a long toast on a narrow page wraps to the page, and widens again with it', async () => {
  const long = 'This toast says a great deal, far more than fits on one line of a narrow page, so it has to wrap'
  const page = await firstToast('Opening')
  const wide = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())
  const fitted = async () => {
    const view = (await toastView()).bounds
    const content = (await state()).layout.content
    const stack = await page.evaluate(() => {
      const box = document.querySelector('.toasts')!.getBoundingClientRect()
      return { left: box.left, right: box.right, room: innerWidth, showing: !!document.querySelector('.toast') }
    })
    return { width: view.width, insidePage: view.width <= content.width, stackInsideView: stack.showing && stack.left >= 0 && stack.right <= stack.room }
  }

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(520, 600))
  await expect.poll(async () => (await state()).layout.content.width).toBeLessThan(400)
  await toast(long)
  await expect(cards(page).filter({ hasText: long })).toBeVisible()
  await expect.poll(fitted).toMatchObject({ insidePage: true, stackInsideView: true })
  const narrow = (await fitted()).width

  await app.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0].setBounds(bounds), wide)
  await toast(long)
  await expect.poll(async () => (await fitted()).width).toBeGreaterThan(narrow)
  await expect.poll(fitted).toMatchObject({ insidePage: true, stackInsideView: true })
})

test('a toast shows over a full-height panel, the find bar and Peek, and leaves them open', async () => {
  const page = await firstToast('Opening')
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'history' } })
  await expect.poll(overlayKind).toBe('library')
  await toast('Over the library')
  await expectOnTop(page, 'Over the library')
  expect(await overlayKind()).toBe('library')

  await dispatch({ type: 'overlay', mode: { kind: 'find' } })
  await expect.poll(overlayKind).toBe('find')
  await toast('Over the find bar')
  await expectOnTop(page, 'Over the find bar')
  expect(await overlayKind()).toBe('find')

  await app.evaluate((_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    browser.openPeek(browser.activeTab().profileId, url)
  }, `${base}/peeked`)
  await expect.poll(overlayKind).toBe('peek')
  await toast('Over Peek')
  await expectOnTop(page, 'Over Peek')
  expect(await overlayKind()).toBe('peek')
})

test('zooming several steps shows one message, with the size the page has now', async () => {
  const page = await firstToastOnAStoppedClock('Opening')
  for (let step = 0; step < 4; step++) await dispatch({ type: 'zoom', delta: 1 })
  await expect(cards(page)).toHaveText(['Opening', 'Zoom 175%'])

  await dispatch({ type: 'zoom', delta: 0 })
  await expect(cards(page)).toHaveText(['Opening', 'Zoom 100%'])
})

test('at most three toasts show; the next waits until one closes', async () => {
  const page = await firstToast('First')
  for (const text of ['Second', 'Third', 'Fourth']) await toast(text)
  await expect(cards(page)).toHaveText(['First', 'Second', 'Third'])
  await cards(page).filter({ hasText: 'First' }).dispatchEvent('mousedown')
  await expect(cards(page)).toHaveText(['Second', 'Third', 'Fourth'])
})

test('the same toast twice is one card', async () => {
  const page = await firstToast('Copied')
  await toast('Copied')
  await toast('Sent after the second one')
  await expect(cards(page)).toHaveText(['Copied', 'Sent after the second one'])
})

test('a toast follows the new theme without starting its time over', async () => {
  await dispatch({ type: 'settings', patch: { theme: 'dark' } })
  const page = await firstToastOnAStoppedClock('Copied')
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark')
  await app.context().clock.runFor(TOAST_MS - 100)

  await dispatch({ type: 'settings', patch: { theme: 'light' } })

  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light')
  await expect(cards(page)).toHaveText(['Copied'])
  await app.context().clock.runFor(200)
  await expect(cards(page)).toHaveCount(0)
})

test('a toast stays while the pointer is over it, and goes once the pointer leaves', async () => {
  const page = await firstToastOnAStoppedClock('Read me slowly')
  await cards(page).hover()
  await app.context().clock.runFor(TOAST_MS * 2)
  await expect(cards(page)).toHaveText(['Read me slowly'])

  await pointerLeaves(page)
  await app.context().clock.runFor(TOAST_MS)
  await expect(cards(page)).toHaveCount(0)
})

test('a toast with a button stays longer than one without, so there is time to press it', async () => {
  const page = await firstToastOnAStoppedClock('Copied')
  await app.evaluate(() => (globalThis as any).arcBrowser.toast('Folder deleted', { press: { kind: 'undo', step: 1 } }))
  await expect(cards(page)).toHaveCount(2)

  await app.context().clock.runFor(TOAST_MS)
  await expect(cards(page).getByRole('button', { name: 'Undo' })).toBeVisible()
  await expect(cards(page)).toHaveCount(1)

  await app.context().clock.runFor(TOAST_MS * 2)
  await expect(cards(page)).toHaveCount(0)
})

test('closing one toast while the pointer is over another keeps that one', async () => {
  const page = await firstToastOnAStoppedClock('Close me')
  await toast('Keep me')
  await expect(cards(page)).toHaveText(['Close me', 'Keep me'])
  await cards(page).nth(1).hover()
  await cards(page).nth(0).dispatchEvent('mousedown')
  await expect(cards(page)).toHaveText(['Keep me'])
  await app.context().clock.runFor(TOAST_MS * 2)
  await expect(cards(page)).toHaveText(['Keep me'])
})

test('replacing a keyed toast after time has passed resets its full duration without subtracting elapsed time', async () => {
  const page = await firstToastOnAStoppedClock('Initial')
  await cards(page).dispatchEvent('mousedown')
  await expect(cards(page)).toHaveCount(0)

  await app.evaluate(() => (globalThis as any).arcBrowser.toast('First pass', { key: 'clearToday', ms: 4500 }))
  await expect(cards(page)).toHaveText(['First pass'])
  await app.context().clock.runFor(3000)
  await expect(cards(page)).toHaveText(['First pass'])

  await app.evaluate(() => (globalThis as any).arcBrowser.toast('Today cleared', { key: 'clearToday' }))
  await expect(cards(page)).toHaveText(['Today cleared'])
  await app.context().clock.runFor(TOAST_MS - 100)
  await expect(cards(page)).toHaveText(['Today cleared'])

  await app.context().clock.runFor(200)
  await expect(cards(page)).toHaveCount(0)
})

test('a toast during full screen leaves the full-screen warning showing', async () => {
  const page = await firstToast('Opening')
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.onTabFullscreen(browser.activeTab(), true)
  })
  await expect.poll(overlayKind).toBe('notice')
  await toast('During full screen')
  await expectOnTop(page, 'During full screen')
  expect(await overlayKind()).toBe('notice')
  const notice = await app.evaluate(() => (globalThis as any).arcBrowser.window.overlay.getBounds())
  const view = (await toastView()).bounds
  expect(view.y).toBeGreaterThanOrEqual(notice.y + notice.height)
})

test('a download has one toast, which says Downloaded once the file is there, and pressing it opens the file', async () => {
  await downloadsGoToNewFolder()
  // A test can't open a file in another app, so note what YARC would open.
  await app.evaluate(({ shell }) => {
    ;(globalThis as any).openedOutside = []
    shell.openPath = async (path: string) => ((globalThis as any).openedOutside.push(path), '')
  })
  await openTab('/download-from-here')

  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.activeTab().wc.downloadURL(url), `${base}/report.txt`)

  const page = await toasts()
  await expect(cards(page)).toHaveText(['Downloaded report.txt'])
  await page.getByRole('button', { name: 'Downloaded report.txt' }).click()
  await expect.poll(() => app.evaluate(() => (globalThis as any).openedOutside.map((path: string) => path.split(/[\\/]/).pop()))).toEqual(['report.txt'])
})
