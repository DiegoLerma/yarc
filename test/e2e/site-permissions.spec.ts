import { expect, test, type Locator, type Page } from '@playwright/test'
import { app, base, dispatch, downloadsGoToNewFolder, hits, openTab, overlay, pageWithUrl, restart, serveDownload, sidebar, space, useApp } from './app'

useApp()

const askForCamera = (page: Page) =>
  page.evaluate(() => navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'allowed', (error: Error) => error.name))
const cameraState = (page: Page) => page.evaluate(() => navigator.permissions.query({ name: 'camera' }).then((permission) => permission.state))
const prompt = async () => (await pageWithUrl('prompt.html')).getByRole('alertdialog', { name: /access your camera/ })

test('a camera request follows its own window’s appearance when an incognito window changes theme', async () => {
  await restart({}, ['--use-fake-device-for-media-stream'])
  await dispatch({ type: 'settings', patch: { theme: 'dark' } })
  const { id } = await space()
  await dispatch({ type: 'updateSpace', id, background: '', appearance: '' })
  await openTab('/video-call')
  const frame = (await sidebar()).locator('html')
  const request = askForCamera(await pageWithUrl('/video-call'))
  const card = await prompt()
  await expect(card).toBeVisible()
  const sheet = (await pageWithUrl('prompt.html')).locator('html')
  await expect(sheet).toHaveAttribute('data-appearance', 'dark')

  await app.evaluate((_electron, url) => {
    const incognito = (globalThis as any).arcBrowser.openIncognito(url)
    return incognito.dispatch({ type: 'settings', patch: { theme: 'light' } })
  }, `${base}/private`)

  expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark')
  await expect(frame).toHaveAttribute('data-appearance', 'dark')
  await expect(sheet).toHaveAttribute('data-appearance', 'dark')
  await dispatch({ type: 'updateSpace', id, appearance: 'light' })
  await expect(frame).toHaveAttribute('data-appearance', 'light')
  await expect(sheet).toHaveAttribute('data-appearance', 'light')
  await card.getByRole('button', { name: 'Not Now' }).click()
  expect(await request).toBe('NotAllowedError')
})

test('Not Now lasts until the page loads again: the site may then ask again, and Settings lists what it was told', async () => {
  await restart({}, ['--use-fake-device-for-media-stream'])
  await downloadsGoToNewFolder()
  await openTab('/video-call')
  const page = await pageWithUrl('/video-call')
  const stateBeforeAsking = await cameraState(page)

  const refused = askForCamera(page)
  await (await prompt()).getByRole('button', { name: 'Not Now' }).click()
  expect(await refused).toBe('NotAllowedError')
  expect(await cameraState(page)).toBe('denied')
  expect(await askForCamera(page)).toBe('NotAllowedError')

  serveDownload('minutes.txt', 'the page stays where it is')
  await page.evaluate(() => location.assign('/minutes.txt'))
  await expect.poll(() => hits).toContain('/minutes.txt')
  expect(await askForCamera(page)).toBe('NotAllowedError')

  await Promise.all([page.waitForEvent('load'), dispatch({ type: 'reload' })])
  expect(await cameraState(page)).toBe(stateBeforeAsking)
  const askedAgain = askForCamera(page)
  await expect(await prompt()).toBeVisible()
  await (await pageWithUrl('prompt.html')).keyboard.press('Escape')
  expect(await askedAgain).toBe('NotAllowedError')

  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'sites' } })
  const settings = await overlay()
  const camera = settings.locator('.set-row', { hasText: new URL(base).host })
  await expect(camera).toContainText('Camera · not now')
  await camera.getByRole('button', { name: 'Forget' }).click()
  await expect(camera).toHaveCount(0)
})

test('the buttons of the screen picker sit together at its right, clear of its edges', async () => {
  await app.evaluate(() =>
    (globalThis as any).arcBrowser.setOverlay({ kind: 'share-picker', id: 'asked', site: 'meet.example', sources: [{ id: 'screen:1', name: 'Screen 1', screen: true }], systemAudio: false })
  )
  const picker = (await overlay()).getByRole('dialog', { name: 'Choose what to share with meet.example' })
  const measure = async (part: Locator) => (await part.boundingBox())!

  const card = await measure(picker)
  const cancel = await measure(picker.getByRole('button', { name: 'Cancel' }))
  const share = await measure(picker.getByRole('button', { name: 'Share' }))

  expect(cancel.x).toBeGreaterThan(card.x + card.width / 2)
  expect(card.x + card.width - (share.x + share.width)).toBeGreaterThan(10)
  expect(card.y + card.height - (share.y + share.height)).toBeGreaterThan(10)
})
