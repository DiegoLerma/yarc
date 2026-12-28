import { expect, test, type Page } from '@playwright/test'
import { activeTabId, app, askForFullScreen, base, dispatch, hits, openTab, otherSite, overlay, pageWithUrl, selectInNewWindow, serveDownloadInHalves, sidebar, space, state, useApp } from './app'

useApp()

const PRESENT = `
  window.answer = navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }).then(async (stream) => {
    window.tracks = stream.getTracks()
    for (const track of tracks) track.onended = () => (document.title = 'Nothing shared')
    document.title = 'Presenting'
    const video = Object.assign(document.createElement('video'), { muted: true, srcObject: stream })
    document.body.append(video)
    await video.play()
    return 'shown'
  }, (error) => error.name); 0`

/** Many pages only play what they get and never look at its tracks. */
const ONLY_PLAY = `
  navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }).then((stream) => {
    document.body.append(Object.assign(document.createElement('video'), { muted: true, autoplay: true, srcObject: stream }))
  }); 0`

/** In two places, one after the other. Chromium draws a tab anew for a site that wants it larger, which would bring a picture by itself. */
const PRESENT_TWICE = `
  window.answer = navigator.mediaDevices.getDisplayMedia({ video: { height: { max: 720 } } }).then(async (stream) => {
    for (const place of ['large', 'small']) {
      const video = Object.assign(document.createElement('video'), { muted: true, srcObject: stream, className: place })
      document.body.append(video)
      await video.play()
    }
    return 'shown'
  }); 0`

/** In place of the computer's own windows and screens. They are found only once `systemAnswers()` is called. */
const systemHas = (names: Record<'window' | 'screen', string[]>) =>
  app.evaluate(({ desktopCapturer, nativeImage, systemPreferences }, names) => {
    const system = globalThis as any
    systemPreferences.getMediaAccessStatus = () => 'granted'
    system.askedFor = []
    const answered = new Promise<void>((resolve) => (system.answers = resolve))
    desktopCapturer.getSources = async ({ types }) => {
      system.askedFor.push(...types)
      await answered
      return types.flatMap((type) => names[type].map((name, index) => ({ id: `${type}:${index}:0`, name, thumbnail: nativeImage.createEmpty(), appIcon: nativeImage.createEmpty(), display_id: '' })))
    }
  }, names)
const systemAnswers = () => app.evaluate(() => (globalThis as any).answers())
const systemAskedFor = () => app.evaluate(() => (globalThis as any).askedFor as string[])
const picker = async (site = base) => (await overlay()).getByRole('dialog', { name: `Choose what to share with ${new URL(site).host}` })
const tabsToPick = async () => (await picker()).getByRole('radiogroup', { name: 'Tab' }).getByRole('radio')
const answerTo = (meeting: Page) => meeting.evaluate(() => (window as any).answer as Promise<string>)
const trackStates = (meeting: Page) => meeting.evaluate(() => (window as any).tracks.map((track: MediaStreamTrack) => track.readyState))
const stopButton = async (site = base) => (await sidebar()).getByRole('button', { name: `Stop Sharing with ${new URL(site).host}`, includeHidden: true })
const paint = (page: Page, colour: string) => page.evaluate((colour) => (document.documentElement.style.background = colour), colour)

async function openMeeting(path = '/meeting'): Promise<Page> {
  await openTab(path)
  return pageWithUrl(path)
}

// Chromium lets a page ask for the screen only right after a click, which Playwright's own evaluate isn't.
const presentIn = (path: string, script = PRESENT) =>
  app.evaluate((_electron, [end, code]) => {
    const pages = [...(globalThis as any).arcBrowser.live.values()].flatMap(({ wc }) => wc.mainFrame.framesInSubtree as Electron.WebFrameMain[])
    return pages.find((page) => page.url.endsWith(end))!.executeJavaScript(code, true)
  }, [path, script])
const present = async () => presentIn(new URL((await state()).live[await activeTabId()].url).pathname)

async function share(title: string, site = base): Promise<void> {
  const dialog = await picker(site)
  await dialog.getByRole('radio', { name: title }).click()
  await dialog.getByRole('button', { name: 'Share' }).click()
}

/** The page answers nothing, as one that hangs, until its download goes on. */
async function hang(page: Page): Promise<{ goesOn: () => void }> {
  const { sendTheRest } = serveDownloadInHalves('held-up.txt', 'held up')
  void page.evaluate(() => {
    const request = new XMLHttpRequest()
    request.open('GET', '/held-up.txt', false)
    request.send()
  })
  await expect.poll(() => hits, { message: 'the page hangs' }).toContain('/held-up.txt')
  return { goesOn: sendTheRest }
}

/** Playwright's focus emulation counts as a capture of every page, so here the page that asked says whether it has the tab. */
const captureIsWhatTheSiteHas = (sharedId: string, path: string) =>
  app.evaluate((_electron, [id, end]) => {
    const { live } = (globalThis as any).arcBrowser
    const hasTheTab = '[...document.querySelectorAll("video")].some((video) => video.srcObject.active)'
    let captured = false
    const ask = async () => {
      const page = [...live.values()].flatMap(({ wc }) => wc.mainFrame.framesInSubtree as Electron.WebFrameMain[]).find((frame) => frame.url.endsWith(end))
      captured = (await page?.executeJavaScript(hasTheTab).catch(() => false)) === true
      setTimeout(ask, 20)
    }
    live.get(id).wc.isBeingCaptured = () => captured
    void ask()
  }, [sharedId, path])

async function writeNote(page: Page): Promise<void> {
  const note = page.getByLabel('Note')
  await note.focus()
  await app.evaluate(() => {
    for (const type of ['keyDown', 'char', 'keyUp']) (globalThis as any).arcBrowser.activeTab().wc.sendInputEvent({ type, keyCode: 'a' })
  })
  await expect(note).toHaveValue('a')
}

const strongestColour = (meeting: Page) =>
  meeting.evaluate(() => {
    const pixel = new OffscreenCanvas(1, 1).getContext('2d')!
    pixel.drawImage(document.querySelector('video')!, 0, 0, 1, 1)
    const [red, green, blue] = pixel.getImageData(0, 0, 1, 1).data
    return Math.max(red, green, blue) - Math.min(red, green, blue) < 50 ? 'none' : red > green && red > blue ? 'red' : green > blue ? 'green' : 'blue'
  })

test('a site is offered the other tabs of its own profile, the last used first, and learns nothing of them unless one is picked', async () => {
  const { id: personal, profileId } = await space()
  await openTab('/agenda')
  await openTab('/minutes')
  await dispatch({ type: 'createSpace', name: 'Work', color: '#1d4ed8', profileId })
  await openTab('/budget')
  await dispatch({ type: 'createSpace', name: 'Private', color: '#1d4ed8', profileId: 'new' })
  await openTab('/of-another-profile')
  await app.evaluate((_electron, url) => void (globalThis as any).arcBrowser.openIncognito(url), `${base}/of-an-incognito-window`)
  await pageWithUrl('/of-an-incognito-window')
  await dispatch({ type: 'switchSpace', id: personal })
  const meeting = await openMeeting()

  await present()

  await expect(await tabsToPick()).toHaveText([/Page minutes/, /Page budget/, /Page agenda/])
  await expect((await picker()).getByRole('button', { name: 'Share' })).toBeDisabled()
  await (await picker()).getByRole('button', { name: 'Cancel' }).click()
  expect(await answerTo(meeting)).toBe('AbortError')
})

test('sharing a tab doesn’t look at your windows and screens, for which a Mac first asks its permission', async () => {
  await systemHas({ window: [], screen: [] })
  await systemAnswers()
  await openTab('/slides')
  const meeting = await openMeeting()

  await present()
  await share('Page slides')

  expect(await answerTo(meeting)).toBe('shown')
  expect(await systemAskedFor()).toEqual([])
})

test('your windows and screens are looked up when you go to them, with a spinner until they are there, and only the one screen is picked for you', async () => {
  await systemHas({ window: ['Budget', 'Agenda'], screen: ['Screen 1'] })
  await openTab('/slides')
  await openMeeting()
  await present()
  const dialog = await picker()
  const spinner = dialog.getByRole('progressbar', { name: 'Loading' })
  const shareButton = dialog.getByRole('button', { name: 'Share' })

  await dialog.getByRole('radio', { name: 'Window' }).click()
  await expect(spinner).toBeVisible()
  await expect(dialog).not.toContainText('No windows to share')
  expect(await systemAskedFor()).toEqual(['window'])
  await systemAnswers()
  await expect(dialog.getByRole('radiogroup', { name: 'Window' }).getByRole('radio')).toHaveText(['Budget', 'Agenda'])
  await expect(spinner).toHaveCount(0)
  await expect(shareButton).toBeDisabled()

  await dialog.getByRole('radio', { name: 'Entire Screen' }).click()
  await expect(dialog.getByRole('radio', { name: 'Entire screen', exact: true })).toBeChecked()
  await expect(shareButton).toBeEnabled()
})

test('without another tab to share, the picker starts with the screen', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: a Mac may ask for its permission there')
  await systemHas({ window: [], screen: ['Screen 1'] })
  await systemAnswers()
  await openMeeting()

  await present()

  await expect((await picker()).getByRole('radio', { name: 'Entire screen', exact: true })).toBeChecked()
})

test('a Mac that doesn’t allow windows and screens says so there, opens the right page of System Settings, and shows them once it does', async () => {
  await app.evaluate(({ desktopCapturer, shell, systemPreferences }) => {
    desktopCapturer.getSources = () => Promise.reject(new Error('Failed to get sources.'))
    systemPreferences.getMediaAccessStatus = () => 'denied'
    shell.openExternal = async (address) => void ((globalThis as any).openedAddress = address)
  })
  await openTab('/slides')
  await openMeeting()
  await present()
  const dialog = await picker()
  await expect(await tabsToPick()).toHaveCount(1)
  await expect(dialog).not.toContainText('macOS')

  await dialog.getByRole('radio', { name: 'Window' }).click()
  await expect(dialog).toContainText('Turn YARC on in System Settings')
  await expect(dialog).not.toContainText('No windows to share')
  await dialog.getByRole('button', { name: 'Open System Settings' }).click()
  await expect.poll(() => app.evaluate(() => (globalThis as any).openedAddress)).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture')

  await systemHas({ window: [], screen: ['Screen 1'] })
  await systemAnswers()
  await dialog.getByRole('radio', { name: 'Entire Screen' }).click()
  await expect(dialog.getByRole('radio', { name: 'Entire screen', exact: true })).toBeChecked()
})

test('a tab that slept is shown with its sound, behind the meeting and on the next site too, and the site isn’t told its title', async () => {
  const slides = await openTab('/slides')
  const meeting = await openMeeting()
  await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.sleepLive(id), slides)

  await present()
  await share('Page slides')

  expect(await answerTo(meeting)).toBe('shown')
  expect(await meeting.evaluate(() => (window as any).tracks.map(({ kind, label }: MediaStreamTrack) => [kind, label]))).toEqual([['audio', 'Tab audio'], ['video', 'Tab']])
  const shared = await pageWithUrl('/slides')
  await paint(shared, 'red')
  await expect.poll(() => strongestColour(meeting)).toBe('red')
  await paint(shared, 'blue')
  await expect.poll(() => strongestColour(meeting)).toBe('blue')

  await shared.evaluate((url) => location.assign(url), `${otherSite()}/next-slides`)
  await paint(await pageWithUrl('/next-slides'), 'green')
  await expect.poll(() => strongestColour(meeting)).toBe('green')
})

test('a page that stands still is shown too when its window first draws it while the share starts', async () => {
  const slides = await openTab('/slides')
  const meeting = await openMeeting()
  const meetingId = await activeTabId()
  await selectInNewWindow(slides)
  await app.evaluate(() => (globalThis as any).arcBrowser.wins[1].main.win.hide())
  await captureIsWhatTheSiteHas(slides, '/meeting')

  await presentIn('/meeting', PRESENT_TWICE)
  await share('Page slides')
  // Chromium's fault needs a site that already waits for the picture when the window draws: looking at another page gives it that time.
  await openTab('/agenda')
  await dispatch({ type: 'activate', id: meetingId })
  await paint(await pageWithUrl('/slides'), 'red')
  await app.evaluate(() => (globalThis as any).arcBrowser.wins[1].main.win.showInactive())

  expect(await answerTo(meeting)).toBe('shown')
  await expect.poll(() => strongestColour(meeting)).toBe('red')
})

test('a video in a tab you share still fills the whole screen', async () => {
  const clip = await openTab('/clip')
  const meeting = await openMeeting()
  await present()
  await share((await state()).live[clip].title)
  expect(await answerTo(meeting)).toBe('shown')

  await dispatch({ type: 'activate', id: clip })
  await askForFullScreen('video')

  const page = await pageWithUrl('/clip')
  // A shared page is as large as the screen in full screen, and the window isn't always: the Linux runner has nothing that makes it so.
  await expect
    .poll(async () => {
      const { inFullScreen, width, height } = await page.evaluate(() => ({ inFullScreen: !!document.fullscreenElement, width: innerWidth, height: innerHeight }))
      const window = await app.evaluate(() => (globalThis as any).arcBrowser.cur.fullscreenTab?.view.getBounds())
      return inFullScreen && width >= window?.width && height >= window?.height
    })
    .toBe(true)
})

test('a video in a tab you never looked at plays, with its sound, for those you share it with', async () => {
  await dispatch({ type: 'open', url: `${base}/clip`, where: 'background' })
  const clip = await pageWithUrl('/clip')
  const did = () => clip.evaluate('happened')
  await expect.poll(did).toEqual(['play', 'pause'])
  const meeting = await openMeeting()

  await present()
  await share('Clip')

  expect(await answerTo(meeting)).toBe('shown')
  await expect.poll(did).toEqual(['play', 'pause', 'play'])
})

test('the shared tab is marked until the site stops, and its mark stops the site and leaves the page as it was', async () => {
  const slides = await openTab('/slides')
  const shared = await pageWithUrl('/slides')
  await shared.evaluate(() => ((window as any).atSlide = 7))
  const meeting = await openMeeting()
  await captureIsWhatTheSiteHas(slides, '/meeting')
  const row = (await sidebar()).getByRole('treeitem', { name: 'Page slides' })

  await present()
  await share('Page slides')
  await expect(row).toHaveAccessibleName(`Page slides, shared with ${new URL(base).host}`)
  expect(await answerTo(meeting)).toBe('shown')
  await meeting.evaluate(() => (window as any).tracks.forEach((track: MediaStreamTrack) => track.stop()))
  await expect(row).toHaveAccessibleName('Page slides')

  await present()
  await share('Page slides')
  expect(await answerTo(meeting)).toBe('shown')
  await (await stopButton()).click()

  await expect(await stopButton()).toHaveCount(0)
  expect(await trackStates(meeting)).toEqual(['ended', 'ended'])
  expect(await shared.evaluate(() => (window as any).atSlide)).toBe(7)
})

for (const [frame, site] of [['the meeting’s own site', () => base], ['another site', otherSite]] as const)
  test(`stopping also ends a share that a frame of ${frame} holds, and leaves the shared page as it was`, async () => {
    const slides = await openTab('/slides')
    const shared = await pageWithUrl('/slides')
    await shared.evaluate(() => ((window as any).atSlide = 7))
    const meeting = await openMeeting()
    await meeting.evaluate((url) => document.body.append(Object.assign(document.createElement('iframe'), { src: url, allow: 'display-capture' })), `${site()}/call`)
    const call = meeting.frameLocator('iframe')
    await expect(call.getByRole('heading', { name: 'call' })).toBeVisible()
    await captureIsWhatTheSiteHas(slides, '/call')

    await presentIn('/call')
    await share('Page slides', site())
    await expect(call.locator('video')).toBeVisible()
    await (await stopButton(site())).click()

    await expect(await stopButton(site())).toHaveCount(0)
    expect(await call.locator('video').evaluate((video: HTMLVideoElement) => (video.srcObject as MediaStream).active)).toBe(false)
    expect(await shared.evaluate(() => (window as any).atSlide)).toBe(7)
  })

test('stopping also ends a share of a site that only plays it, and leaves the shared page as it was', async () => {
  const slides = await openTab('/slides')
  const shared = await pageWithUrl('/slides')
  await shared.evaluate(() => ((window as any).atSlide = 7))
  const meeting = await openMeeting()
  await captureIsWhatTheSiteHas(slides, '/meeting')

  await presentIn('/meeting', ONLY_PLAY)
  await share('Page slides')
  await expect(meeting.locator('video')).toBeVisible()
  await (await stopButton()).click()

  await expect(await stopButton()).toHaveCount(0)
  expect(await meeting.locator('video').evaluate((video: HTMLVideoElement) => (video.srcObject as MediaStream).active)).toBe(false)
  expect(await shared.evaluate(() => (window as any).atSlide)).toBe(7)
})

test('stopping also ends the share while the site hangs', async () => {
  await openTab('/slides')
  const meeting = await openMeeting()
  await present()
  await share('Page slides')
  expect(await answerTo(meeting)).toBe('shown')
  const site = await hang(meeting)

  await (await stopButton()).click()

  await expect(await stopButton()).toHaveCount(0)
  site.goesOn()
  await expect.poll(() => trackStates(meeting)).toEqual(['ended', 'ended'])
})

test('a site that only starts to show your tab long after you picked it still gets its picture, and the tab its mark', async () => {
  const slides = await openTab('/slides')
  const meeting = await openMeeting()
  await app.evaluate((_electron, id) => void ((globalThis as any).arcBrowser.live.get(id).wc.isBeingCaptured = () => (globalThis as any).siteHasStarted === true), slides)
  await presentIn('/meeting', PRESENT_TWICE)
  await expect(await picker()).toBeVisible()
  const site = await hang(meeting)
  await share('Page slides')
  await expect(await stopButton()).toHaveCount(1)
  await expect(await stopButton()).toHaveCount(0)

  site.goesOn()
  await app.evaluate(() => void ((globalThis as any).siteHasStarted = true))

  await expect(await stopButton()).toHaveCount(1)
  expect(await answerTo(meeting)).toBe('shown')
})

test('a site is told at once that it can’t have a tab that has crashed, and the tab isn’t marked as shared', async () => {
  const slides = await openTab('/slides')
  const meeting = await openMeeting()
  await present()
  await expect(await picker()).toBeVisible()
  // From outside: on the Linux runner forcefullyCrashRenderer doesn't take the page down.
  await app.evaluate((_electron, id) => void process.kill((globalThis as any).arcBrowser.live.get(id).wc.getOSProcessId(), 'SIGKILL'), slides)
  await expect.poll(() => app.evaluate((_electron, id) => (globalThis as any).arcBrowser.live.get(id).wc.isCrashed(), slides)).toBe(true)

  await share('Page slides')

  expect(await answerTo(meeting)).toBe('AbortError')
  await expect(await stopButton()).toHaveCount(0)
})

test('a site is told that it can’t have a tab that hangs, which isn’t marked then, and gets it once the tab goes on', async () => {
  await dispatch({ type: 'open', url: `${base}/slides`, where: 'background' })
  const slides = await pageWithUrl('/slides')
  const meeting = await openMeeting()
  await present()
  await expect(await picker()).toBeVisible()
  const tab = await hang(slides)

  await share('Page slides')
  expect(await answerTo(meeting)).toBe('AbortError')
  await expect(await stopButton()).toHaveCount(0)

  tab.goesOn()
  await present()
  await share('Page slides')
  expect(await answerTo(meeting)).toBe('shown')
})

test('a site doesn’t get a tab that hangs either when you had it in front before', async () => {
  await openTab('/slides')
  const slides = await pageWithUrl('/slides')
  const meeting = await openMeeting()
  await present()
  await expect(await picker()).toBeVisible()
  const tab = await hang(slides)

  await share('Page slides')

  expect(await answerTo(meeting)).toBe('AbortError')
  await expect(await stopButton()).toHaveCount(0)

  tab.goesOn()
  expect(await slides.evaluate(() => document.title), 'the page goes on').toBe('Page slides')
})

test('stopping before a site has the tab leaves the tab’s page as it is', async () => {
  await openTab('/slides')
  const slides = await pageWithUrl('/slides')
  await slides.evaluate(() => (document.title = 'Unsaved slides'))
  const meeting = await openMeeting()
  await present()
  await expect(await picker()).toBeVisible()
  const tab = await hang(slides)
  await share('Unsaved slides')

  await (await stopButton()).click()

  await expect(await stopButton()).toHaveCount(0)
  tab.goesOn()
  expect(await answerTo(meeting)).toBe('AbortError')
  expect(await slides.evaluate(() => document.title)).toBe('Unsaved slides')
})

test('stopping one of the two tabs a site is shown leaves the other, whose mark names every site that sees it', async () => {
  await openTab('/slides')
  await openTab('/notes')
  const meeting = await openMeeting()
  await present()
  await share('Page slides')
  expect(await answerTo(meeting)).toBe('shown')
  await meeting.evaluate(() => ((window as any).slidesTracks = (window as any).tracks))
  await present()
  await share('Page notes')
  expect(await answerTo(meeting)).toBe('shown')
  const slides = (await sidebar()).getByRole('treeitem', { name: 'Page slides' })
  await slides.getByRole('button', { name: 'Stop Sharing', includeHidden: true }).click()

  await expect(slides).toHaveAccessibleName('Page slides')
  expect(await meeting.evaluate(() => (window as any).slidesTracks.map((track: MediaStreamTrack) => track.readyState))).toEqual(['ended', 'ended'])
  expect(await trackStates(meeting)).toEqual(['live', 'live'])

  await openTab(`${otherSite()}/second-meeting`)
  await present()
  await share('Page notes', otherSite())
  await expect((await sidebar()).getByRole('treeitem', { name: 'Page notes' })).toHaveAccessibleName(`Page notes, shared with ${new URL(base).host} and ${new URL(otherSite()).host}`)
})

test('a shared video goes on showing when its floating player is put away', async () => {
  const video = await openTab('/video-page')
  await expect.poll(async () => (await pageWithUrl('/video-page')).evaluate(() => document.querySelector('video')!.readyState)).toBeGreaterThanOrEqual(2)
  const meeting = await openMeeting()
  await expect.poll(async () => (await state()).media.floating).toBe(video)
  await present()
  await share('Video page')
  expect(await answerTo(meeting)).toBe('shown')

  await app.evaluate(() => (globalThis as any).arcBrowser.media.minimizeFloating())

  expect(await meeting.evaluate(async () => {
    const nextPicture = () => new Promise((shown) => document.querySelector('video')!.requestVideoFrameCallback(shown))
    for (let pictures = 0; pictures < 10; pictures++) await nextPicture()
    return 'ten more pictures'
  })).toBe('ten more pictures')
})

test('a page that two windows have open stays in the window that shows it when a share starts', async () => {
  const agenda = await openTab('/agenda')
  await openTab('/slides')
  const meeting = await openMeeting()
  await dispatch({ type: 'splitWith', id: agenda })
  await selectInNewWindow(agenda)
  const inFirstWindow = () => app.evaluate((_electron, id) => {
    const { wins, live } = (globalThis as any).arcBrowser
    return wins[0].main.isShown(live.get(id).view) as boolean
  }, agenda)
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[0], () => browser.activate(id))
  }, agenda)
  expect(await inFirstWindow()).toBe(true)

  await presentIn('/meeting')
  await share('Page slides')
  expect(await answerTo(meeting)).toBe('shown')

  expect(await inFirstWindow()).toBe(true)
})

test('a shared tab and its meeting don’t sleep and aren’t cleared, and closing the tab ends the share though you wrote in it', async () => {
  const draft = await openTab('/writing')
  const meeting = await openMeeting()
  const meetingId = await activeTabId()
  await present()
  await share('Writing')
  expect(await answerTo(meeting)).toBe('shown')
  await openTab('/in-front')

  const slept = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const start = Date.now()
    browser.tabs.unloadHiddenTabs({ now: start, underPressure: false })
    return browser.tabs.unloadHiddenTabs({ now: start + 24 * 3600_000, underPressure: true, maxHidden: 0 })
  })
  await dispatch({ type: 'clearToday' })
  expect(slept).toEqual([])
  expect((await space()).today.map((tab) => tab.id)).toEqual(expect.arrayContaining([draft, meetingId]))

  await dispatch({ type: 'activate', id: draft })
  await writeNote(await pageWithUrl('/writing'))
  await dispatch({ type: 'close', id: draft })
  await expect.poll(() => trackStates(meeting)).toEqual(['ended', 'ended'])
})

test('closing the meeting ends the share at once, though you wrote in it', async () => {
  await openTab('/slides')
  const meeting = await openMeeting('/writing-together')
  await writeNote(meeting)
  await present()
  await share('Page slides')
  expect(await answerTo(meeting)).toBe('shown')
  await expect(await stopButton()).toHaveCount(1)

  await dispatch({ type: 'close', id: await activeTabId() })

  await expect(await stopButton()).toHaveCount(0)
})

test('closing the meeting takes the mark off a tab that is still loading', async () => {
  await dispatch({ type: 'open', url: `${base}/never-loads`, where: 'background' })
  await openMeeting()
  await present()
  await (await tabsToPick()).click()
  await (await picker()).getByRole('button', { name: 'Share' }).click()
  await expect(await stopButton()).toHaveCount(1)

  await dispatch({ type: 'close', id: await activeTabId() })

  await expect(await stopButton()).toHaveCount(0)
})
