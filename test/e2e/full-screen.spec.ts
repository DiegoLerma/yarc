import { expect, test } from '@playwright/test'
import { app, base, dispatch, inActiveTab, openTab, pageWithUrl, pressInActiveTab, useApp } from './app'

useApp()

const windowFillsScreen = () => app.evaluate(() => (globalThis as any).arcBrowser.window.win.isFullScreen() as boolean)
const tabFillsWindow = () => app.evaluate(() => !!(globalThis as any).arcBrowser.cur.fullscreenTab)
const pagesOpen = (path: string) => app.evaluate(({ webContents }, ending) => webContents.getAllWebContents().filter((page) => page.getURL().endsWith(ending)).length, path)
const videoFillsPage = () => inActiveTab<boolean>('!!document.fullscreenElement')
const clickOnPage = (code: string) => app.evaluate((_electron, source) => void (globalThis as any).arcBrowser.activeTab().wc.executeJavaScript(`void ${source}`, true), code)

async function videoToFullScreen(): Promise<void> {
  await clickOnPage("document.querySelector('video').requestFullscreen()")
  await expect.poll(videoFillsPage).toBe(true)
  await expect.poll(windowFillsScreen).toBe(true)
}

const waysOut = {
  'its own button': () => clickOnPage('document.exitFullscreen()'),
  Escape: () => pressInActiveTab('Escape', []),
  'the full screen command of the window': () => app.evaluate(() => (globalThis as any).arcBrowser.window.win.setFullScreen(false))
}
for (const [way, leave] of Object.entries(waysOut))
  test(`a video that leaves full screen with ${way} is back in its place on the page`, async () => {
    await openTab('/clip')
    await videoToFullScreen()

    await leave()

    await expect.poll(videoFillsPage).toBe(false)
    await expect.poll(windowFillsScreen).toBe(false)
  })

async function windowToFullScreen(): Promise<void> {
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setFullScreen(true))
  await expect.poll(windowFillsScreen).toBe(true)
}

test('a window that filled the screen before the video did still fills it after', async () => {
  await openTab('/clip')
  await windowToFullScreen()

  await videoToFullScreen()
  await clickOnPage('document.exitFullscreen()')

  await expect.poll(videoFillsPage).toBe(false)
  await expect.poll(tabFillsWindow).toBe(false)
  expect(await windowFillsScreen()).toBe(true)
})

test('closing a tab while its video is in full screen brings the window back', async () => {
  const id = await openTab('/clip')
  await videoToFullScreen()

  await dispatch({ type: 'close', id })

  await expect.poll(windowFillsScreen).toBe(false)
  expect(await pagesOpen('/clip')).toBe(0)
})

test('closing a tab while its video is in full screen leaves a window full that already was', async () => {
  const id = await openTab('/clip')
  await windowToFullScreen()
  await videoToFullScreen()

  await dispatch({ type: 'close', id })

  await expect.poll(() => pagesOpen('/clip')).toBe(0)
  expect(await windowFillsScreen()).toBe(true)
})

test('a video in a Little Window fills all of it, and goes back below its bar', async () => {
  await dispatch({ type: 'littleArc', url: `${base}/clip` })
  const page = await pageWithUrl('/clip')
  await expect(page.locator('video')).toBeVisible()
  const askPage = (code: string) => app.evaluate((_electron, source) => void (globalThis as any).arcBrowser.openLittles()[0].liveTab.wc.executeJavaScript(`void ${source}`, true), code)
  const heightAbovePage = () =>
    app.evaluate(() => {
      const [little] = (globalThis as any).arcBrowser.openLittles()
      return (little.win.getContentSize()[1] - little.liveTab.view.getBounds().height) as number
    })
  const bar = await heightAbovePage()
  expect(bar).toBeGreaterThan(0)

  await askPage("document.querySelector('video').requestFullscreen()")
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true)
  await expect.poll(heightAbovePage).toBe(0)

  await askPage('document.exitFullscreen()')
  await expect.poll(heightAbovePage).toBe(bar)
})
