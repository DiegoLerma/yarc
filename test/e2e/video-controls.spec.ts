import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { activeTabId, app, base, captureNextMenu, capturedMenuLabels, chooseFromCapturedMenu, dispatch, inActiveTab, openTab, pageWithUrl, pressInFocusedView, space, state, useApp } from './app'

useApp()

const PAGE_ITEMS = ['Back', 'Forward', 'Reload', '', 'Inspect']

interface Clip {
  paused: boolean
  muted: boolean
  loop: boolean
  controls: boolean
  time: number
}

const clipIn = (id: string) =>
  app.evaluate(
    (_electron, tabId) =>
      (globalThis as any).arcBrowser.live.get(tabId)?.wc.executeJavaScript(`(() => {
        const media = document.querySelector('video, audio')
        return { paused: media.paused, muted: media.muted, loop: media.loop, controls: media.controls, time: media.currentTime }
      })()`),
    id
  ) as Promise<Clip>

/** Through the debugger, because `sendInputEvent` never reaches a frame of another site. */
async function rightClickMedia(menu: string): Promise<string[]> {
  await expect.poll(() => inClickedFrame("document.querySelector('video, audio')?.readyState")).toBeGreaterThan(0)
  const at = await inActiveTab<{ x: number; y: number }>("(({ left, top, width, height }) => ({ x: Math.round(left + width / 2), y: Math.round(top + height / 2) }))(document.querySelector('video, audio, iframe').getBoundingClientRect())")
  await captureNextMenu(menu)
  await app.evaluate(async (_electron, { x, y }) => {
    const page = (globalThis as any).arcBrowser.activeTab().wc.debugger
    page.attach()
    for (const type of ['mousePressed', 'mouseReleased']) await page.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: 'right', clickCount: 1 })
    page.detach()
  }, at)
  return capturedMenuLabels(menu)
}

/** In the page of the tab on screen, or in the frame it has. */
const inClickedFrame = (code: string) => app.evaluate((_electron, source) => (globalThis as any).arcBrowser.activeTab().wc.mainFrame.framesInSubtree.at(-1).executeJavaScript(source), code)

const floating = async () => (await state()).media.floating
const player = () => pageWithUrl('float.html')

test('a video’s menu pauses and plays it, mutes it, loops it and shows its controls, and says how each is now', async () => {
  const id = await openTab('/clip')

  expect(await rightClickMedia('playing')).toEqual(['Pause', 'Mute', 'Loop', 'Show Controls', '', 'Picture in Picture', '', 'Save Video As…', 'Copy Video Address', '', ...PAGE_ITEMS])
  for (const item of ['Pause', 'Mute', 'Loop', 'Show Controls']) await chooseFromCapturedMenu('playing', item)

  await expect.poll(() => clipIn(id)).toMatchObject({ paused: true, muted: true, loop: true, controls: true })
  expect((await rightClickMedia('paused')).slice(0, 2)).toEqual(['Play', 'Unmute'])
  await chooseFromCapturedMenu('paused', 'Play')
  await expect.poll(() => clipIn(id)).toMatchObject({ paused: false })
})

test('Copy Video Address copies where the video comes from', async () => {
  await openTab('/clip')
  // Caught in main, without touching the machine's clipboard.
  await app.evaluate(({ clipboard }) => {
    Object.defineProperty(clipboard, 'writeText', { value: (text: string) => ((globalThis as any).copied = text), configurable: true })
  })
  await rightClickMedia('video')

  await chooseFromCapturedMenu('video', 'Copy Video Address')

  expect(await app.evaluate(() => (globalThis as any).copied)).toBe(`${base}/clip.webm`)
})

test('Save Video As… asks where to, and puts the whole video there', async ({}, testInfo) => {
  await openTab('/clip')
  const saved = testInfo.outputPath('saved.webm')
  // A test can't answer the system's own dialog, so it does what choosing there does, once YARC has asked for one.
  await app.evaluate((_electron, path) => {
    ;(globalThis as any).arcBrowser.activeTab().session.once('will-download', (_event: unknown, item: Electron.DownloadItem) => {
      ;(globalThis as any).askedWhere = item.getSavePath() === ''
      item.setSavePath(path)
    })
  }, saved)
  await rightClickMedia('video')

  await chooseFromCapturedMenu('video', 'Save Video As…')

  await expect.poll(() => existsSync(saved) && readFileSync(saved).equals(readFileSync(join('test', 'e2e', 'clip.webm')))).toBe(true)
  expect(await app.evaluate(() => (globalThis as any).askedWhere)).toBe(true)
})

test('a video the page makes itself has no address, so its menu doesn’t offer to save or copy one', async () => {
  await openTab('/video-page')

  const labels = await rightClickMedia('video')

  expect(labels).toContain('Pause')
  expect(labels).not.toContain('Save Video As…')
  expect(labels).not.toContain('Copy Video Address')
})

test('a sound’s menu plays it and copies its address, without what only a video has', async () => {
  const id = await openTab('/sound')

  expect(await rightClickMedia('sound')).toEqual(['Play', 'Mute', 'Loop', '', 'Save Audio As…', 'Copy Audio Address', '', ...PAGE_ITEMS])
  await chooseFromCapturedMenu('sound', 'Play')

  await expect.poll(() => clipIn(id)).toMatchObject({ paused: false })
})

test('Picture in Picture floats the video you clicked, also a paused one, and shows the tab you came from', async () => {
  const before = await openTab('/one')
  const id = await openTab('/clip')
  await inActiveTab("document.querySelector('video').pause()")
  await rightClickMedia('video')

  await chooseFromCapturedMenu('video', 'Picture in Picture')

  await expect.poll(floating).toBe(id)
  expect(await activeTabId()).toBe(before)
  expect(await clipIn(id)).toMatchObject({ paused: true })
})

test('Picture in Picture in a split leaves the tab beside it on screen', async () => {
  const beside = await openTab('/one')
  const id = await openTab('/clip')
  await dispatch({ type: 'addSplit', id: beside, side: 'right' })
  await dispatch({ type: 'activate', id })
  await rightClickMedia('video')

  await chooseFromCapturedMenu('video', 'Picture in Picture')

  await expect.poll(floating).toBe(id)
  expect(await activeTabId()).toBe(beside)
  expect((await space()).splits).toEqual([])
})

test('Picture in Picture for a video in full screen leaves full screen and floats it', async () => {
  await openTab('/one')
  const id = await openTab('/clip')
  const isFullScreen = () => app.evaluate(() => (globalThis as any).arcBrowser.window.win.isFullScreen() as boolean)
  await app.evaluate(() => (globalThis as any).arcBrowser.activeTab().wc.executeJavaScript("document.querySelector('video').requestFullscreen()", true))
  await expect.poll(isFullScreen).toBe(true)
  await rightClickMedia('video')

  await chooseFromCapturedMenu('video', 'Picture in Picture')

  await expect.poll(floating).toBe(id)
  await expect.poll(isFullScreen).toBe(false)
})

test('Picture in Picture for a video in a frame of another site opens Chromium’s own window, and the page stays where it is', async () => {
  const id = await openTab('/clip-of-another-site')
  await rightClickMedia('video')

  await chooseFromCapturedMenu('video', 'Picture in Picture')

  await expect.poll(() => inClickedFrame('!!document.pictureInPictureElement')).toBe(true)
  expect(await activeTabId()).toBe(id)
  expect(await floating()).toBeUndefined()
})

async function floatingClip(): Promise<string> {
  await openTab('/one')
  const id = await openTab('/clip')
  await rightClickMedia('video')
  await chooseFromCapturedMenu('video', 'Picture in Picture')
  await expect.poll(floating).toBe(id)
  await expect((await player()).locator('.float')).toBeVisible()
  return id
}

test('the floating player rests as nothing but the picture, and shows how far the video is under the pointer', async () => {
  await floatingClip()
  const controls = await player()
  const bar = controls.getByRole('slider', { name: 'Position in the video' })
  await expect(controls.locator('.float-top')).toHaveCSS('opacity', '0')

  await controls.locator('.float').hover()

  await expect(controls.locator('.float-top')).toHaveCSS('opacity', '1')
  await expect(controls.locator('.float-time')).toHaveText(/^0:\d\d \/ 1:00$/)
  await expect(bar).toHaveAttribute('aria-valuetext', /^0:\d\d of 1:00$/)
})

test('the floating player opens calm again after Back to Tab, which hid it from under the pointer', async () => {
  const id = await floatingClip()
  const top = (await player()).locator('.float-top')
  await (await player()).getByRole('button', { name: 'Back to Tab' }).click()
  await expect.poll(floating).toBeUndefined()

  await openTab('/two')

  await expect.poll(floating).toBe(id)
  await expect(top).toHaveCSS('opacity', '0')
})

test('a page whose video floats gets no user gesture from that, which it could open windows with', async () => {
  const id = await floatingClip()
  const controls = await player()
  // A gesture from before, such as the right click, lasts five seconds.
  await expect.poll(() => inFloatingPage(id, 'navigator.userActivation.isActive')).toBe(false)

  await controls.locator('.float').hover()
  await expect(controls.locator('.float-time')).toBeVisible()

  expect(await inFloatingPage(id, 'navigator.userActivation.isActive')).toBe(false)
})

test('a press on the floating player’s bar goes to that moment, and the arrow keys go 15 seconds from there', async () => {
  const id = await floatingClip()
  await inFloatingPage(id, "document.querySelector('video').pause()")
  const controls = await player()
  await controls.locator('.float').hover()
  const bar = controls.getByRole('slider', { name: 'Position in the video' })
  const { width, height } = (await bar.boundingBox())!

  await bar.click({ position: { x: width / 2, y: height - 3 } })

  await expect.poll(async () => Math.round((await clipIn(id)).time)).toBe(30)
  await controls.keyboard.press('ArrowRight')
  await expect.poll(async () => Math.round((await clipIn(id)).time)).toBe(45)
  await expect(controls.locator('.float-time')).toHaveText('0:45 / 1:00')
})

test('the floating player’s speaker silences the tab, and brings the sound back also when the page itself had muted the video', async () => {
  const id = await floatingClip()
  await inFloatingPage(id, "document.querySelector('video').muted = true")
  const controls = await player()
  await controls.locator('.float').hover()

  await controls.getByRole('button', { name: 'Unmute' }).click()
  await expect(controls.getByRole('button', { name: 'Mute', exact: true })).toBeVisible()
  expect(await clipIn(id)).toMatchObject({ muted: false })

  await controls.keyboard.press('m')
  await expect.poll(async () => (await state()).live[id].muted).toBe(true)
})

test('a video without an end says Live instead of a time, a bar and buttons to skip', async () => {
  await openTab('/one')
  const id = await openTab('/video-page')
  await rightClickMedia('video')
  await chooseFromCapturedMenu('video', 'Picture in Picture')
  await expect.poll(floating).toBe(id)
  const controls = await player()

  await controls.locator('.float').hover()

  await expect(controls.getByText('Live', { exact: true })).toBeVisible()
  await expect(controls.getByRole('slider')).toHaveCount(0)
  await expect(controls.getByRole('button', { name: 'Back 15 Seconds' })).toHaveCount(0)
  await expect(controls.getByRole('button', { name: 'Pause' })).toBeVisible()
})

test('a video whose end is decades away counts as live', async () => {
  await openTab('/one')
  const id = await openTab('/ends-in-decades')
  await rightClickMedia('video')
  await chooseFromCapturedMenu('video', 'Picture in Picture')
  await expect.poll(floating).toBe(id)
  const controls = await player()

  await controls.locator('.float').hover()

  await expect(controls.getByText('Live', { exact: true })).toBeVisible()
  await expect(controls.getByRole('slider')).toHaveCount(0)
})

test('the floating player leaves keys pressed with Ctrl or Cmd to the system and the shortcuts', async () => {
  const id = await floatingClip()
  await inFloatingPage(id, "document.querySelector('video').pause()")
  const { keyboard } = await player()

  await keyboard.press('Control+m')
  await keyboard.press('Meta+k')
  await keyboard.press('ArrowRight')

  await expect.poll(async () => (await clipIn(id)).time).toBeGreaterThan(14)
  expect(await clipIn(id)).toMatchObject({ paused: true })
  expect((await state()).live[id].muted).toBe(false)
})

test('Shift+F6 goes from the page to the floating player, whose Space key pauses the video, and F6 goes back to the page', async () => {
  const id = await floatingClip()
  const hasKeyboard = (view: 'page' | 'player') =>
    app.evaluate((_electron, wanted) => {
      const browser = (globalThis as any).arcBrowser
      return (wanted === 'page' ? browser.activeTab().wc : browser.media.floating.controlsShown).isFocused() as boolean
    }, view)
  await app.evaluate(() => (globalThis as any).arcBrowser.activeTab().wc.focus())
  await expect.poll(() => hasKeyboard('page')).toBe(true)

  await pressInFocusedView('F6', ['shift'])
  await expect.poll(() => hasKeyboard('player')).toBe(true)
  await expect((await player()).getByRole('button', { name: 'Pause' })).toBeFocused()

  await pressInFocusedView('Space')
  await expect.poll(() => clipIn(id)).toMatchObject({ paused: true })

  await pressInFocusedView('F6')
  await expect.poll(() => hasKeyboard('page')).toBe(true)
})

const inFloatingPage = (id: string, code: string) => app.evaluate((_electron, [tabId, source]) => (globalThis as any).arcBrowser.live.get(tabId).wc.executeJavaScript(source), [id, code] as const)
