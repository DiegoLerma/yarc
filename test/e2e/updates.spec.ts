import { expect, test } from '@playwright/test'
import { app, closeOverlay, dispatch, openCommandBar, overlay, overlayKind, sidebar, toasts, useApp } from './app'

useApp()

const DAY = 24 * 60 * 60_000
const DOWNLOADED = Date.parse('2026-11-02T09:00:00')

// The real check needs the installed app; these pretend it found a release.
const updateFound = () => app.evaluate(() => (globalThis as any).arcBrowser.updater.set({ state: 'available', version: '99.0.0' }))

async function updateDownloaded(): Promise<void> {
  await app.evaluate((_electron, since) => {
    const browser = (globalThis as any).arcBrowser
    browser.updater.set({ state: 'ready', version: '9.0.2', notes: [{ version: '9.0.2', changes: ['Second'], thanks: [] }, { version: '9.0.1', changes: ['First'], thanks: [] }] })
    browser.state.waitingUpdate = { from: '0.0.0', since }
  }, DOWNLOADED)
}

/** The moment YARC asks itself whether to open the relaunch card, `days` after the update was downloaded. */
const relaunchCheck = (days: number) => app.evaluate((_electron, now) => (globalThis as any).arcBrowser.updater.offerRelaunch(now), DOWNLOADED + days * DAY)

const commandBarResults = async (typed: string) => {
  const bar = await openCommandBar()
  await bar.locator('.command input').fill(typed)
  return bar.locator('.result')
}

test('the command bar offers to check for updates, and once one is found, to download it, while the sidebar shows Update Available until hidden', async () => {
  const beforeAnUpdate = await commandBarResults('updates')
  await expect(beforeAnUpdate.filter({ hasText: 'Check for Updates…' })).toHaveCount(1)
  await expect(beforeAnUpdate.filter({ hasText: 'Download YARC' })).toHaveCount(0)

  await updateFound()
  const results = await commandBarResults('download yarc')
  await expect(results.filter({ hasText: 'Download YARC 99.0.0…' })).toHaveCount(1)

  await closeOverlay()
  const ui = await sidebar()
  const pill = ui.getByRole('button', { name: 'Update Available' })
  await expect(pill).toBeVisible()
  await pill.hover()
  await ui.getByRole('button', { name: 'Hide until YARC restarts' }).click()
  await expect(pill).toHaveCount(0)
})

test('in the smallest window a What’s New card scrolls above its buttons, and its dots stay in the middle on every page', async () => {
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(520, 360))
  await dispatch({ type: 'command', id: 'whatsNew' })
  const news = await overlay()
  const pages = news.locator('.tour-dots i')
  await expect(pages.nth(1)).toBeVisible()
  await expect.poll(() => news.evaluate(() => innerHeight)).toBeLessThanOrEqual(360)

  for (let page = 0; page < (await pages.count()); page++) {
    const next = news.locator('.whats-new footer .btn.primary')
    await expect(next).toBeInViewport({ ratio: 1 })
    await expect(news.locator('.whats-new h1')).toBeInViewport({ ratio: 1 })
    const offCentre = () =>
      news.evaluate(() => {
        const [dots, card] = ['.tour-dots', '.whats-new'].map((name) => document.querySelector(name)!.getBoundingClientRect())
        return Math.round(Math.abs(dots.x + dots.width / 2 - (card.x + card.width / 2)))
      })
    await expect.poll(offCentre).toBeLessThanOrEqual(1)
    const lastLine = news.locator('.spotlight-text > :last-child, .release:last-child li:last-child, .intro-body > :last-child').last()
    await lastLine.hover()
    await news.mouse.wheel(0, 1000)
    await expect.poll(async () => (await lastLine.boundingBox())!.y + (await lastLine.boundingBox())!.height, 'the end of the text comes out above the buttons').toBeLessThan((await next.boundingBox())!.y)
    await next.click()
  }

  await expect.poll(overlayKind).toBe('none')
})

test('a found update shows in the app menu', async () => {
  test.skip(process.platform !== 'darwin', 'macOS only: the menu bar')

  await updateFound()

  const labels = await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items[0].submenu!.items.map((item) => item.label))
  expect(labels).toContain('Update Available…')
})

test('a downloaded update shows Restart to Update, and a week later a relaunch card lists what changed, which Later holds until the next day', async () => {
  await updateDownloaded()
  await expect((await sidebar()).getByRole('button', { name: 'Restart to Update' })).toBeVisible()

  await relaunchCheck(6)
  expect(await overlayKind(), 'in the first week').toBe('none')

  await relaunchCheck(7)
  expect(await overlayKind()).toBe('update')
  const card = (await overlay()).locator('.update-ready')
  await expect(card.getByRole('heading', { level: 1 })).toHaveText('2 updates are ready')
  await expect(card.getByRole('listitem')).toHaveText(['Second', 'First'])

  await (await overlay()).getByRole('button', { name: 'Later' }).click()
  await expect.poll(overlayKind).toBe('none')
  await relaunchCheck(7.5)
  expect(await overlayKind(), 'the same day').toBe('none')
  await relaunchCheck(8)
  expect(await overlayKind(), 'a day later').toBe('update')
})

test('restarting to update says YARC installs and opens again, then closes with the installer’s progress in view', async () => {
  test.skip(process.platform !== 'win32', 'Windows only: the installer')
  await updateDownloaded()
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.updater.nsis = { quitAndInstall: (silent = false) => (browser.installer = { silent }) }
  })

  await (await sidebar()).getByRole('button', { name: 'Restart to Update' }).click()

  await expect((await toasts()).getByText('Installing YARC 9.0.2. It closes now and opens again by itself.')).toBeVisible()
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.installer)).toEqual({ silent: false })
})
