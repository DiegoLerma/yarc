import { expect, test, type Frame, type Locator, type Page } from '@playwright/test'
import { app, base, dispatch, downloadsGoToNewFolder, hits, openTab, otherSite, overlay, pageWithUrl, publicSite, restart, serveDownload, sidebar, space, useApp } from './app'

useApp()

const askForCamera = (page: Page) =>
  page.evaluate(() => navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'allowed', (error: Error) => error.name))
const cameraState = (page: Page) => page.evaluate(() => navigator.permissions.query({ name: 'camera' }).then((permission) => permission.state))
const prompt = async (wants = 'access your camera') => (await pageWithUrl('prompt.html')).getByRole('alertdialog', { name: wants })
const readsAboutNotifications = (page: Page | Frame) =>
  page.evaluate(async () => [Notification.permission, (await navigator.permissions.query({ name: 'notifications' })).state])
const answerInPanel = async (setting: 'allow' | 'block' | 'reset') =>
  dispatch({ type: 'sitePermission', profileId: (await space()).profileId, origin: base, key: 'notifications', setting })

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

test('a site that offers notifications only to somebody who never answered gets to offer them, and Allow turns them on', async () => {
  await openTab('/chat')
  const chat = await pageWithUrl('/chat')
  const offer = chat.getByRole('button', { name: 'Turn on notifications' })
  expect(await readsAboutNotifications(chat)).toEqual(['default', 'prompt'])

  await offer.click()
  await (await prompt('send you notifications')).getByRole('button', { name: 'Allow' }).click()

  await expect(offer).toBeHidden()
  expect(await readsAboutNotifications(chat)).toEqual(['granted', 'granted'])
})

test('Not Now on notifications lasts until the page loads again, and what you choose in the panel counts at once', async () => {
  await openTab('/chat')
  const chat = await pageWithUrl('/chat')
  const offer = chat.getByRole('button', { name: 'Turn on notifications' })
  await offer.click()
  await (await prompt('send you notifications')).getByRole('button', { name: 'Not Now' }).click()
  await expect.poll(() => readsAboutNotifications(chat)).toEqual(['denied', 'denied'])

  await Promise.all([chat.waitForEvent('load'), dispatch({ type: 'reload' })])
  await expect(offer).toBeVisible()
  const askedBefore = await chat.evaluateHandle(() => navigator.permissions.query({ name: 'notifications' }))
  const readsNow = async () => [...(await readsAboutNotifications(chat)), await askedBefore.evaluate((permission) => permission.state)]
  expect(await readsNow()).toEqual(['default', 'prompt', 'prompt'])

  await answerInPanel('allow')
  expect(await readsNow()).toEqual(['granted', 'granted', 'granted'])
  await answerInPanel('block')
  expect(await readsNow()).toEqual(['denied', 'denied', 'denied'])
  await answerInPanel('reset')
  expect(await readsNow()).toEqual(['default', 'prompt', 'prompt'])
})

test('a frame hears about notifications what its page does, unless it is another site’s or the page came unencrypted', async () => {
  await openTab('/with-frames')
  const page = await pageWithUrl('/with-frames')

  expect(await readsAboutNotifications(page.frame({ url: `${base}/framed` })!)).toEqual(['default', 'prompt'])
  expect(await readsAboutNotifications(page.frame({ url: `${otherSite()}/framed` })!)).toEqual(['denied', 'denied'])
  expect(
    await page.evaluate(() => {
      const empty = document.body.appendChild(document.createElement('iframe'))
      return (empty.contentWindow as typeof globalThis & Window).Notification.permission
    })
  ).toBe('default')

  await openTab(`${publicSite()}/unencrypted`)
  expect(await readsAboutNotifications(await pageWithUrl('/unencrypted'))).toEqual(['denied', 'denied'])
})

test('the buttons of the screen picker sit together at its right, clear of its edges', async () => {
  await app.evaluate(() =>
    (globalThis as any).arcBrowser.setOverlay({ kind: 'share-picker', id: 'asked', site: 'meet.example', tabs: [], withSound: [] })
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
