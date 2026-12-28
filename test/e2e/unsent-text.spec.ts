import { expect, test, type Page } from '@playwright/test'
import { app, base, dispatch, mod, openTab, pageWithUrl, pressInActiveTab, restart, sidebar, space, state, toasts, useApp } from './app'

useApp()

const DRAFT = 'a reply i have been writing'
const field = (page: Page, name: string) => page.getByLabel(name)
const isLoaded = async (id: string) => !!(await state()).live[id]
const todayIds = async () => (await space()).today.map((tab) => tab.id)
const closedWhileWriting = async () => (await toasts()).locator('.toast', { hasText: 'Closed a page you were writing in' })

async function write(page: Page, name: string, text = DRAFT): Promise<void> {
  await field(page, name).focus()
  await app.evaluate((_electron, typed) => {
    const page = (globalThis as any).arcBrowser.activeTab().wc
    for (const letter of typed) for (const type of ['keyDown', 'char', 'keyUp']) page.sendInputEvent({ type, keyCode: letter === ' ' ? 'Space' : letter })
  }, text)
  const written = () => field(page, name).evaluate((element) => ('value' in element ? String(element.value) : (element.textContent ?? '').replaceAll('\u00a0', ' ')))
  await expect.poll(written).toBe(text)
}

const anHourLater = () =>
  app.evaluate(async () => {
    const browser = (globalThis as any).arcBrowser
    const start = Date.now()
    browser.tabs.unloadHiddenTabs({ now: start, underPressure: false })
    return browser.tabs.unloadHiddenTabs({ now: start + 3600_000, underPressure: false })
  })

const theNextMorning = () =>
  app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    for (const tab of browser.space.today) if (tab.id !== browser.space.activeItemId) tab.lastActive = 0
    browser.tabs.autoArchive()
  })

const openTabInFront = () => openTab('/in-front')

const twoHoursPass = () =>
  app.evaluate(() => {
    const clock = Date.now
    Date.now = () => clock() + 2 * 3600_000
  })

test('a page you are writing in is still there an hour later, until what you wrote is gone from it', async () => {
  const id = await openTab('/writing')
  const page = await pageWithUrl('/writing')
  await write(page, 'Reply')
  const front = await openTabInFront()

  expect(await anHourLater()).toEqual([])
  await expect(field(page, 'Reply')).toHaveText(DRAFT)

  await dispatch({ type: 'activate', id })
  await field(page, 'Reply').evaluate((editor) => (editor.textContent = ''))
  await dispatch({ type: 'activate', id: front })

  await expect.poll(anHourLater).toEqual([id])
})

test('a page where you only typed in its search box, or typed nothing, sleeps after an hour', async () => {
  const searched = await openTab('/writing-to-search')
  await write(await pageWithUrl('/writing-to-search'), 'Search', 'boats')
  const read = await openTab('/writing-of-others')
  await field(await pageWithUrl('/writing-of-others'), 'Reply').evaluate((editor) => (editor.textContent = 'written by the site'))
  await openTabInFront()

  await expect.poll(anHourLater).toEqual([searched, read])
})

test('old Today tabs are archived and unused ones are cleared, but not one you are writing in', async () => {
  const writing = await openTab('/writing')
  await write(await pageWithUrl('/writing'), 'Note')
  const old = await openTab('/old')
  const front = await openTabInFront()

  await theNextMorning()
  expect(await todayIds()).toEqual([front, writing])
  expect(await isLoaded(old)).toBe(false)

  await openTab('/unused')
  await dispatch({ type: 'activate', id: front })
  await dispatch({ type: 'clearToday' })

  expect(await todayIds()).toEqual([front, writing])
  await expect((await toasts()).locator('.toast')).toHaveText(/Kept 2 tabs in use/)
  await expect(field(await pageWithUrl('/writing'), 'Note')).toHaveValue(DRAFT)
})

test('a comment written in a frame of another site keeps the page awake too', async () => {
  const id = await openTab('/comments-of-another-site')
  const comment = (await pageWithUrl('/comments-of-another-site')).frameLocator('iframe').getByLabel('Reply')
  await comment.pressSequentially(DRAFT)
  await pressInActiveTab('A', [])
  await openTabInFront()

  expect(await anHourLater()).toEqual([])
  expect(await isLoaded(id)).toBe(true)
})

test('a Little Window you are writing in is not closed for being left alone', async () => {
  await dispatch({ type: 'littleArc', url: `${base}/writing` })
  const page = await pageWithUrl('/writing')
  await field(page, 'Reply').focus()
  await app.evaluate(() => {
    const [little] = (globalThis as any).arcBrowser.openLittles()
    for (const type of ['keyDown', 'char', 'keyUp']) little.liveTab.wc.sendInputEvent({ type, keyCode: 'a' })
  })
  await expect(field(page, 'Reply')).toHaveText('a')

  const leftAlone = () =>
    app.evaluate(() => {
      const browser = (globalThis as any).arcBrowser
      const [little] = browser.openLittles()
      if (!little) return 'closed'
      // Which window has the focus is up to the operating system.
      little.win.isFocused = () => false
      little.lastActive = 0
      browser.closeIdleLittles()
      return little.win.isDestroyed() ? 'closed' : 'open'
    })
  expect(await leftAlone()).toBe('open')

  await field(page, 'Reply').evaluate((editor) => (editor.textContent = ''))
  await expect.poll(leftAlone).toBe('closed')
})

test('closing a page you are writing in says so, and Undo gives it back with the text and the cursor', async () => {
  await openTab('/one')
  const id = await openTab('/writing')
  const page = await pageWithUrl('/writing')
  await write(page, 'Reply')
  await page.evaluate(() => getSelection()!.modify('move', 'backward', 'word'))

  await pressInActiveTab('W', [mod])
  await expect(await closedWhileWriting()).toBeVisible()
  expect(await isLoaded(id)).toBe(false)
  await (await closedWhileWriting()).getByRole('button', { name: 'Undo' }).click()

  await expect.poll(async () => (await space()).activeItemId).toBe(id)
  await expect(field(page, 'Reply')).toHaveText(DRAFT)
  await expect(field(page, 'Reply')).toBeFocused()
  expect(await page.evaluate(() => getSelection()!.focusOffset)).toBe(DRAFT.lastIndexOf(' ') + 1)
})

test('a page Undo gives back can still go Back, also after a restart', async () => {
  const id = await openTab('/one')
  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.activeTab().load(url), `${base}/writing`)
  await write(await pageWithUrl('/writing'), 'Reply')
  await dispatch({ type: 'close', id })
  await (await closedWhileWriting()).getByRole('button', { name: 'Undo' }).click()
  const back = async () => (await sidebar()).getByRole('button', { name: /^Back/ })
  await expect(await back()).toBeEnabled()

  await restart()

  await (await back()).click()
  await expect((await pageWithUrl('/one')).locator('h1')).toHaveText('one')
})

test('a page closed with text in it makes no sound, and has its sound again once reopened', async () => {
  const id = await openTab('/writing')
  await write(await pageWithUrl('/writing'), 'Reply')
  await app.evaluate(() => ((globalThis as any).closedPage = (globalThis as any).arcBrowser.activeTab().wc))
  const muted = () => app.evaluate(() => (globalThis as any).closedPage.isAudioMuted())

  await dispatch({ type: 'close', id })
  expect(await muted()).toBe(true)
  await dispatch({ type: 'reopenClosed' })

  await expect(field(await pageWithUrl('/writing'), 'Reply')).toHaveText(DRAFT)
  expect(await muted()).toBe(false)
  expect((await space()).today).toHaveLength(1)
})

test('closing a page you are writing in stops what it is still sending, from a frame of another site too', async () => {
  const id = await openTab('/comments-of-another-site')
  const page = await pageWithUrl('/comments-of-another-site')
  const comment = page.frameLocator('iframe').getByLabel('Reply')
  await comment.pressSequentially(DRAFT)
  await pressInActiveTab('A', [])
  const startUpload = () => {
    document.title = 'sending'
    fetch('/never-loads', { method: 'POST', body: 'a photo' }).catch(() => (document.title = 'cut off'))
  }
  for (const frame of page.frames()) await frame.evaluate(startUpload)
  const uploads = () => Promise.all(page.frames().map((frame) => frame.title()))
  expect(await uploads()).toEqual(['sending', 'sending'])

  await dispatch({ type: 'close', id })
  await (await closedWhileWriting()).getByRole('button', { name: 'Undo' }).click()

  await expect.poll(async () => (await space()).activeItemId).toBe(id)
  await expect.poll(uploads).toEqual(['cut off', 'cut off'])
  await expect(comment).toHaveText(DRAFT)
})

test('a page closed in full screen comes back as an ordinary tab', async () => {
  const id = await openTab('/writing')
  const page = await pageWithUrl('/writing')
  await write(page, 'Reply')
  const inFullScreen = () => page.evaluate(() => !!document.fullscreenElement)
  await page.evaluate(() => void document.documentElement.requestFullscreen())
  await expect.poll(inFullScreen).toBe(true)

  await dispatch({ type: 'close', id })
  await (await closedWhileWriting()).getByRole('button', { name: 'Undo' }).click()

  await expect.poll(async () => (await space()).activeItemId).toBe(id)
  await expect.poll(inFullScreen).toBe(false)
  await expect(field(page, 'Reply')).toHaveText(DRAFT)
})

test('closing a page you are writing in puts its floating picture-in-picture video away', async () => {
  const id = await openTab('/writing')
  const page = await pageWithUrl('/writing')
  await write(page, 'Reply')
  const floats = () => page.evaluate(() => !!document.pictureInPictureElement)
  await page.evaluate(async () => {
    const drawing = document.createElement('canvas')
    drawing.getContext('2d')!.fillRect(0, 0, drawing.width, drawing.height)
    const video = Object.assign(document.createElement('video'), { muted: true, srcObject: drawing.captureStream(30) })
    await video.play()
    await video.requestPictureInPicture()
  })
  expect(await floats()).toBe(true)

  await dispatch({ type: 'close', id })
  await (await closedWhileWriting()).getByRole('button', { name: 'Undo' }).click()

  await expect.poll(async () => (await space()).activeItemId).toBe(id)
  await expect.poll(floats).toBe(false)
  await expect(field(page, 'Reply')).toHaveText(DRAFT)
})

test('a pinned tab closed while you were writing in it still has the text when you go back to it', async () => {
  const id = await openTab('/writing')
  await dispatch({ type: 'togglePin', id })
  const page = await pageWithUrl('/writing')
  await write(page, 'Reply')
  await openTab('/one')
  await dispatch({ type: 'activate', id })

  await dispatch({ type: 'close', id })
  await (await closedWhileWriting()).getByRole('button', { name: 'Undo' }).click()

  await expect.poll(async () => (await space()).activeItemId).toBe(id)
  await expect(field(page, 'Reply')).toHaveText(DRAFT)
})

test('closing a page you are writing in closes its Developer Tools, and closes the page itself when it crashed', async () => {
  const id = await openTab('/writing')
  await write(await pageWithUrl('/writing'), 'Reply')
  await dispatch({ type: 'devtools', id })
  const devtools = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((page) => page.getURL().startsWith('devtools:')).length)
  await expect.poll(devtools).toBe(1)

  await dispatch({ type: 'close', id })
  await expect(await closedWhileWriting()).toBeVisible()
  await expect.poll(devtools).toBe(0)

  await dispatch({ type: 'reopenClosed' })
  await app.evaluate(() => {
    const page = ((globalThis as any).crashedPage = (globalThis as any).arcBrowser.activeTab().wc)
    // From outside: on the Linux runner forcefullyCrashRenderer doesn't take the page down.
    process.kill(page.getOSProcessId(), 'SIGKILL')
  })
  await expect.poll(() => app.evaluate(() => (globalThis as any).crashedPage.isCrashed())).toBe(true)
  await dispatch({ type: 'close', id })
  await expect.poll(() => app.evaluate(() => (globalThis as any).crashedPage.isDestroyed())).toBe(true)
})

test('a page is gone at once when it holds a password, was given the microphone or was in an incognito window', async () => {
  await restart({}, ['--use-fake-device-for-media-stream'])
  const kept = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((page) => page.getURL().includes('/writing')).length)
  const signIn = await openTab('/writing-a-sign-up')
  const signUp = await pageWithUrl('/writing-a-sign-up')
  await write(signUp, 'Note')
  await write(signUp, 'Password', 'secret')
  await openTabInFront()
  expect(await anHourLater(), 'only closing ends it').toEqual([])
  await dispatch({ type: 'close', id: signIn })
  await expect.poll(kept, 'the page with a password').toBe(0)

  const call = await openTab('/writing-in-a-call')
  const callPage = await pageWithUrl('/writing-in-a-call')
  await app.evaluate((_electron, site) => (globalThis as any).arcBrowser.siteDecisions((globalThis as any).arcBrowser.space.profileId).set(site, 'media:audio', 'allow'), base)
  await callPage.evaluate(() => navigator.mediaDevices.getUserMedia({ audio: true }).then(() => undefined))
  await write(callPage, 'Reply')
  await twoHoursPass()
  await dispatch({ type: 'close', id: call })
  await expect.poll(kept, 'the page with the microphone').toBe(0)

  await app.evaluate((_electron, url) => void ((globalThis as any).incognito = (globalThis as any).arcBrowser.openIncognito(url)), `${base}/writing-in-secret`)
  const secret = await pageWithUrl('/writing-in-secret')
  await field(secret, 'Reply').focus()
  await app.evaluate(() => {
    const page = (globalThis as any).incognito.activeTab().wc
    for (const type of ['keyDown', 'char', 'keyUp']) page.sendInputEvent({ type, keyCode: 'a' })
  })
  await expect(field(secret, 'Reply')).toHaveText('a')
  await app.evaluate(() => (globalThis as any).incognito.dispatch({ type: 'close', id: (globalThis as any).incognito.space.activeItemId }))
  await expect.poll(kept, 'the incognito page').toBe(0)
})

test('a pinned tab or favorite that may notify you stays awake, and one that may not sleeps after an hour', async () => {
  const mail = await openTab('/mail')
  await dispatch({ type: 'addFavorite', id: mail })
  const allow = (setting: 'allow' | 'block') =>
    app.evaluate((_electron, [site, answer]) => (globalThis as any).arcBrowser.siteDecisions((globalThis as any).arcBrowser.space.profileId).set(site, 'notifications', answer), [base, setting] as const)
  await allow('allow')
  const news = await openTab('/news')
  await openTabInFront()

  expect(await anHourLater()).toEqual([news])
  await allow('block')
  expect(await anHourLater()).toEqual([mail])
})
