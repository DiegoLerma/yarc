import { expect, test } from '@playwright/test'
import { app, base, dispatch, inActiveTab, openTab, pageWithUrl, restart, sidebar, space, state, useApp } from './app'

useApp()

const cameraAndMicrophone = () => inActiveTab<string[]>(`Promise.all(['camera', 'microphone'].map((name) => navigator.permissions.query({ name }).then((permission) => permission.state)))`)

test('a site finds camera and microphone allowed, so sites like Meet ask for them, and denied once they are blocked for it', async () => {
  await openTab('/media')

  expect(await cameraAndMicrophone()).toEqual(['granted', 'granted'])

  // Blocking is remembered per profile, site and device (SiteDecisions).
  await app.evaluate((_electron, origin) => {
    const browser = (globalThis as any).arcBrowser
    const decisions = browser.profiles.decisions(browser.space.profileId)
    for (const key of ['media:video', 'media:audio']) decisions.set(origin, key, 'block')
  }, base)

  expect(await cameraAndMicrophone()).toEqual(['denied', 'denied'])
})

type ListedDevice = { kind: string; label: string; deviceId: string }
const listedDevices = () =>
  inActiveTab<ListedDevice[]>(`navigator.mediaDevices.enumerateDevices().then((devices) => devices.map(({ kind, label, deviceId }) => ({ kind, label, deviceId })))`)

async function allowMedia(page: Awaited<ReturnType<typeof pageWithUrl>>, constraints: { audio?: true; video?: true }): Promise<void> {
  const request = page.evaluate(
    (requested) =>
      navigator.mediaDevices.getUserMedia(requested).then((stream) => {
        stream.getTracks().forEach((track) => track.stop())
        return true
      }),
    constraints
  )
  const prompt = (await pageWithUrl('prompt.html')).getByRole('alertdialog')
  const allow = prompt.getByRole('button', { name: 'Allow', exact: true })
  await expect(allow).toBeEnabled()
  await allow.click()
  await expect(prompt).toBeHidden()
  expect(await request).toBe(true)
}

test('camera, microphone and speaker names stay hidden until the site is granted access, while Meet still sees camera and microphone askable', async () => {
  await restart({}, ['--use-fake-device-for-media-stream'])
  await openTab('/media-devices')
  const page = await pageWithUrl('/media-devices')

  expect(await cameraAndMicrophone()).toEqual(['granted', 'granted'])
  const before = await listedDevices()
  expect(before.length).toBeGreaterThan(0)
  expect(before.filter((device) => device.label || device.deviceId)).toEqual([])

  await allowMedia(page, { audio: true })
  const afterAudio = await listedDevices()
  expect(afterAudio.some((device) => device.kind === 'audioinput' && device.label.length > 0 && device.deviceId.length > 0)).toBe(true)
  expect(afterAudio.some((device) => device.kind === 'audiooutput' && device.label.length > 0 && device.deviceId.length > 0)).toBe(true)
  expect(afterAudio.filter((device) => device.kind === 'videoinput' && (device.label || device.deviceId))).toEqual([])

  await allowMedia(page, { video: true })
  const afterVideo = await listedDevices()
  expect(afterVideo.some((device) => device.kind === 'videoinput' && device.label.length > 0 && device.deviceId.length > 0)).toBe(true)
})

const isPlaying = (id: string) => app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.live.get(tabId).playing as boolean, id)
const inTab = <T>(id: string, code: string) => app.evaluate((_electron, [tabId, source]) => (globalThis as any).arcBrowser.live.get(tabId).wc.executeJavaScript(source), [id, code] as const) as Promise<T>

/** A tab whose video plays and has painted: a hidden tab paints no canvas, so a stream left before its first frame never gets one, and a video without a frame doesn't float. */
async function playingVideo(): Promise<string> {
  const id = await openTab('/video-page')
  await expect.poll(() => isPlaying(id)).toBe(true)
  await expect.poll(() => inTab(id, '(video => video.readyState >= 2 && video.videoWidth > 0)(document.getElementById("v"))')).toBe(true)
  return id
}

/** What the app and the page know about the video, for a failure message: CI keeps no logs of the app. */
const mediaReport = (id: string) =>
  app.evaluate(async (_electron, tabId) => {
    const browser = (globalThis as any).arcBrowser
    const tab = browser.live.get(tabId)
    const video = '(video => video && { paused: video.paused, readyState: video.readyState, videoWidth: video.videoWidth, popover: video.matches(":popover-open"), hidden: document.hidden })(document.getElementById("v"))'
    const page = tab && !tab.destroyed ? await tab.wc.executeJavaScript(video).catch((error: Error) => error.message) : 'no live tab'
    return JSON.stringify({ media: browser.media.state, floatVideos: browser.state.settings.floatVideos, onScreen: browser.media.onScreen.has(tabId), playerTab: browser.media.floating.tabId, playing: tab?.playing, audible: tab?.wc.isCurrentlyAudible(), page })
  }, id)

async function untilFloating(id: string): Promise<void> {
  try {
    await expect.poll(async () => (await state()).media.floating).toBe(id)
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${await mediaReport(id)}`)
  }
}

/** A video that floats because its tab was left. */
async function floatingVideo(): Promise<string> {
  const video = await playingVideo()
  await openTab('/after-video')
  await untilFloating(video)
  return video
}

async function openInBackground(path: string): Promise<string> {
  await dispatch({ type: 'open', url: `${base}${path}`, where: 'background' })
  return (await space()).today.find((tab) => tab.url.endsWith(path))!.id
}

const isSilent = (id: string) => app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.live.get(tabId).wc.isAudioMuted() as boolean, id)

/** Starts and stops of the clip on /clip, or in the frame of another site. */
const whatClipDid = (id: string) =>
  app.evaluate((_electron, tabId) => {
    const frames = (globalThis as any).arcBrowser.live.get(tabId).wc.mainFrame.framesInSubtree
    return frames.at(-1).executeJavaScript('typeof happened === "undefined" ? [] : happened') as Promise<string[]>
  }, id)

const floatingPlayer = () =>
  app.evaluate(({ BaseWindow }) => {
    const player = BaseWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'Floating Player' && candidate.isVisible())
    return player ? { onTop: player.isAlwaysOnTop(), resizable: player.isResizable() } : null
  })

test('a page can’t read this computer’s network addresses through WebRTC', async () => {
  await openTab('/webrtc-addresses')
  const addresses = await inActiveTab<string[]>(`new Promise((resolve) => {
    const connection = new RTCPeerConnection()
    const found = []
    connection.createDataChannel('probe')
    connection.onicecandidate = (event) => (event.candidate ? found.push(event.candidate.address) : resolve(found))
    void connection.createOffer().then((offer) => connection.setLocalDescription(offer))
  })`)
  expect(addresses.filter((address) => address && !address.endsWith('.local'))).toEqual([])
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.activeTab().wc.getWebRTCIPHandlingPolicy())).toBe('default_public_interface_only')
})

test('a playing video floats above other windows when you leave its tab, and goes back into its page, still playing, when you return', async () => {
  const video = await playingVideo()

  await openTab('/after-video')

  await untilFloating(video)
  expect(await floatingPlayer()).toEqual({ onTop: true, resizable: true })
  await dispatch({ type: 'activate', id: video })
  await expect.poll(async () => (await state()).media.floating).toBeUndefined()
  expect(await floatingPlayer()).toBeNull()
  expect(await isPlaying(video)).toBe(true)
})

async function floatAgainWithPicture(video: string, width: number, height: number): Promise<void> {
  await dispatch({ type: 'activate', id: video })
  await expect.poll(async () => (await state()).media.floating).toBeUndefined()
  await inTab(video, `Object.assign(canvas, { width: ${width}, height: ${height} }); 0`)
  await expect.poll(() => inTab(video, 'video.videoHeight / video.videoWidth')).toBe(height / width)
  await openTab('/after-video')
  await untilFloating(video)
}

const roomAroundThePlayer = () =>
  app.evaluate(({ BaseWindow }) => {
    const player = BaseWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'Floating Player')!.getBounds()
    const window = (globalThis as any).arcBrowser.window.win.getBounds()
    return { left: player.x - window.x, below: window.y + window.height - player.y - player.height, above: player.y - window.y }
  })

test('the floating player sits in the same corner of the window whether the next picture is flatter or taller, and gets smaller when a tall one wouldn’t fit', async () => {
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(900, 500))
  const video = await floatingVideo()
  const { left, below } = await roomAroundThePlayer()

  for (const [width, height] of [[640, 510], [360, 640], [640, 360]]) {
    await floatAgainWithPicture(video, width, height)
    const room = await roomAroundThePlayer()
    expect(room, `with a picture of ${width} by ${height}`).toMatchObject({ left, below })
    expect(room.above).toBeGreaterThan(0)
  }
})

test('the floating player opens again where you dragged it, and moves up only as far as a taller picture needs to stay in the window', async () => {
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(900, 600))
  const video = await floatingVideo()
  await app.evaluate(() => {
    const player = (globalThis as any).arcBrowser.media.floating
    for (const [phase, x, y] of [['start', 0, 0], ['move', 200, -30], ['end', 200, -30]]) player.op({ kind: 'drag', phase, x, y })
  })
  const dragged = await roomAroundThePlayer()

  await floatAgainWithPicture(video, 320, 180)
  expect(await roomAroundThePlayer()).toEqual(dragged)

  await floatAgainWithPicture(video, 640, 510)
  expect(await roomAroundThePlayer()).toMatchObject({ left: dragged.left, below: 0 })
})

test("the floating player's – keeps the video playing as a card in the sidebar, whose button floats it again until its tab is closed", async () => {
  const video = await floatingVideo()

  await app.evaluate(() => (globalThis as any).arcBrowser.media.minimizeFloating())

  expect((await state()).media).toEqual({ cards: [video], floating: undefined, videos: [video], songs: {} })
  expect(await isPlaying(video)).toBe(true)
  const card = (await sidebar()).locator('.media-card')
  await expect(card).toHaveCount(1)
  await card.hover()
  await card.getByRole('button', { name: 'Float the Video' }).click()
  await untilFloating(video)
  await expect(card).toHaveCount(0)

  await dispatch({ type: 'close', id: video })

  await expect.poll(async () => (await state()).media.floating).toBeUndefined()
  expect(await floatingPlayer()).toBeNull()
})

for (const [where, path] of [['a page', '/clip'], ['a frame of another site', '/clip-of-another-site']])
  test(`a video in ${where} waits in silence while its tab is only opened in the background, plays once you look at the tab, and goes on when you leave it`, async () => {
    const id = await openInBackground(path)

    await expect.poll(() => whatClipDid(id)).toEqual(['play', 'pause'])
    expect(await isSilent(id)).toBe(true)
    expect((await state()).live[id]).toMatchObject({ audible: false, muted: false })

    await dispatch({ type: 'activate', id })
    await expect.poll(() => whatClipDid(id)).toEqual(['play', 'pause', 'play'])
    expect(await isSilent(id)).toBe(false)

    await openTab('/after-clip')
    expect(await isPlaying(id)).toBe(true)
    expect(await isSilent(id)).toBe(false)
  })

test('a video that still loads isn’t stopped when another one in its unseen tab is, so the site’s play() doesn’t fail', async () => {
  const id = await openInBackground('/clip-beside-one-still-loading')

  await expect.poll(() => whatClipDid(id)).toEqual(['play', 'pause'])
})

test('a tab you mute before you ever look at it is still muted when you do', async () => {
  const id = await openInBackground('/clip')
  await dispatch({ type: 'mute', id })

  await dispatch({ type: 'activate', id })

  expect((await state()).live[id].muted).toBe(true)
  expect(await isSilent(id)).toBe(true)
})

test('a video paused before you leave its tab gets no player and no card', async () => {
  const video = await playingVideo()
  await inTab(video, 'document.getElementById("v").pause()')
  await expect.poll(() => isPlaying(video)).toBe(false)
  // Chromium reports the tab audible for a moment after the pause, and an audible tab gets a card.
  await expect.poll(() => app.evaluate((_electron, id) => (globalThis as any).arcBrowser.live.get(id).wc.isCurrentlyAudible(), video)).toBe(false)

  // A silent tab that plays nothing is let go the moment it leaves the screen, which happens while the new tab opens.
  await openTab('/after-paused-video')

  expect((await state()).media).toEqual({ cards: [], floating: undefined, videos: [], songs: {} })
})

test('a page can keep the screen awake and release the lock', async () => {
  await openTab('/wake-lock')
  expect(await inActiveTab<string>(`navigator.permissions.query({ name: 'screen-wake-lock' }).then((permission) => permission.state)`)).toBe('granted')
  const result = await inActiveTab<{ type: string; active: boolean; releasedAfter: boolean; eventFired: boolean }>(`(async () => {
    const lock = await navigator.wakeLock.request('screen')
    let eventFired = false
    lock.addEventListener('release', () => { eventFired = true })
    const active = !lock.released
    await lock.release()
    return { type: lock.type, active, releasedAfter: lock.released, eventFired }
  })()`)
  expect(result).toEqual({ type: 'screen', active: true, releasedAfter: true, eventFired: true })
})
