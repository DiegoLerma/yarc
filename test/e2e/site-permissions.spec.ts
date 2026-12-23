import { expect, test, type Page } from '@playwright/test'
import { base, dispatch, downloadsGoToNewFolder, hits, openTab, overlay, pageWithUrl, restart, serveDownload, useApp } from './app'

useApp()

const askForCamera = (page: Page) =>
  page.evaluate(() => navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'allowed', (error: Error) => error.name))
const cameraState = (page: Page) => page.evaluate(() => navigator.permissions.query({ name: 'camera' }).then((permission) => permission.state))
const prompt = async () => (await pageWithUrl('prompt.html')).getByRole('alertdialog', { name: /access your camera/ })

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
