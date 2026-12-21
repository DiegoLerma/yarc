import { expect, test, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  app,
  base,
  captureNextMenu,
  chooseFromCapturedMenu,
  dispatch,
  inActiveTab,
  openCommandBar,
  openTab,
  overlayKind,
  pageWithUrl,
  restart,
  scratchFolder,
  sidebar,
  space,
  state,
  toasts,
  useApp,
  userData
} from './app'

useApp()

type LittleInfo = { profile: string; url: string; size: number[] }
const littles = (): Promise<LittleInfo[]> =>
  app.evaluate(() => (globalThis as any).arcBrowser.openLittles().map((little: any) => ({ profile: little.profile.id, url: little.url, size: little.win.getSize() })))

/** The page whose address has `fragment` in the main window `wins[index]`, or the Little Window `openLittles()[index]`. */
async function pageOfWindow(fragment: string, kind: 'main' | 'little', index: number): Promise<Page> {
  let found: Page | undefined
  // A page still listed while its window closes has no window to find.
  const isTheWindow = (page: Page) =>
    app
      .browserWindow(page)
      .then((window) =>
        window.evaluate((win, [wanted, at]) => {
          const browser = (globalThis as any).arcBrowser
          return win === (wanted === 'main' ? browser.wins[at]?.main.win : browser.openLittles()[at]?.win)
        }, [kind, index] as const)
      )
      .catch(() => false)
  await expect
    .poll(async () => {
      for (const page of app.windows().filter((candidate) => candidate.url().includes(fragment) && !candidate.isClosed())) if (await isTheWindow(page)) found = page
      return !!found
    })
    .toBe(true)
  return found!
}

const littleToolbar = () => pageOfWindow('little.html', 'little', 0)

const openInLittleWindow = async (path: string) => {
  await dispatch({ type: 'littleArc', url: `${base}${path}` })
  await pageWithUrl(path)
}

test('Little Window opens a page in a small window of its own, which moves into the main window as a new tab that can be left and selected again', async () => {
  await dispatch({ type: 'littleArc', url: `${base}/little` })

  await littleToolbar()
  await pageWithUrl(`${base}/little`)
  expect((await littles()).map((little) => little.url)).toEqual([`${base}/little`])

  await (await littleToolbar()).getByTitle('Move this page into the main window').click()

  await expect.poll(async () => (await space()).today[0]?.url).toBe(`${base}/little`)
  const moved = (await space()).today[0].id
  expect((await space()).activeItemId).toBe(moved)
  await expect.poll(async () => (await littles()).length).toBe(0)

  await openTab('/after-little')

  await dispatch({ type: 'activate', id: moved })

  expect((await state()).layout.views.map((view) => view.id)).toEqual([moved])
})

const addProfile = (id: string, name: string) => app.evaluate((_electron, profile) => (globalThis as any).arcBrowser.state.profiles.push({ ...profile, favorites: [] }), { id, name })

test("picking another profile on the chip of a Little Window reopens its page with that profile, and the site's next Little Window opens with it, at the size the last one was left at", async () => {
  await addProfile('p-little', 'Chip')
  await openInLittleWindow('/little-profile')
  expect((await littles())[0].profile).not.toBe('p-little')
  await captureNextMenu('profileMenu')

  await (await littleToolbar()).getByTitle('Open this page with another profile').click()
  await chooseFromCapturedMenu('profileMenu', 'Chip')

  await expect.poll(async () => (await littles()).map((little) => little.profile)).toEqual(['p-little'])
  await expect((await littleToolbar()).locator('.little-profile')).toHaveText('Chip')
  // Electron sends 'resized' only for a resize by hand.
  await app.evaluate(() => {
    const { win } = (globalThis as any).arcBrowser.openLittles()[0]
    win.setSize(720, 520)
    win.emit('resized')
    win.close()
  })
  await expect.poll(async () => (await littles()).length).toBe(0)

  await dispatch({ type: 'littleArc', url: `${base}/another-page-of-the-site` })

  await expect.poll(async () => (await littles()).map((little) => little.profile)).toEqual(['p-little'])
  await expect.poll(async () => (await littles()).map((little) => little.size)).toEqual([[720, 520]])
})

// What Windows/macOS do when YARC is the default browser: start a second instance with the URL.
function launchSecondInstance(arg: string, cwd = process.cwd()): void {
  const exe = process.env.YARC_EXE
  const env = { ...process.env, YARC_USER_DATA: userData, YARC_TEST: '1' }
  const child = exe
    ? spawn(exe, ['--', arg], { cwd, env, stdio: 'ignore' })
    : spawn(require('electron') as unknown as string, [join(process.cwd(), 'out/main/index.js'), arg], { cwd, env, stdio: 'ignore' })
  child.unref()
}

test('links and .html files from other apps open in Little Windows, also a file named relative to the other app’s folder, accents and all', async () => {
  launchSecondInstance(`${base}/from-slack`)

  await expect.poll(async () => (await littles()).map((little) => little.url)).toEqual([`${base}/from-slack`])

  const file = join(scratchFolder(), 'local page.html')
  writeFileSync(file, '<title>Local file</title><h1>local</h1>')

  launchSecondInstance(file)

  await expect.poll(async () => (await littles()).length).toBe(2)
  await pageWithUrl('local%20page.html')

  const site = join(scratchFolder(), 'site')
  mkdirSync(site)
  writeFileSync(join(site, 'Résumé.html'), '<title>Résumé</title>')

  launchSecondInstance('Résumé.html', site)

  await expect.poll(async () => (await littles()).length).toBe(3)
  await pageWithUrl('site/R%C3%A9sum%C3%A9.html')
})

test('Traffic Control opens matching links from other apps in their space instead of a Little Window', async () => {
  const home = (await state()).activeSpaceId
  await dispatch({ type: 'createSpace', name: 'Routed', emoji: '🚦', color: '#3fa7d6' })
  const routed = (await state()).activeSpaceId
  await dispatch({ type: 'switchSpace', id: home })
  await dispatch({ type: 'settings', patch: { linkRoutes: [{ match: `${base}/routed/`, spaceId: routed }] } })
  expect((await state()).settings.linkRoutes, 'a route keeps only the host and path').toEqual([{ match: `${new URL(base).host}/routed`, spaceId: routed }])

  launchSecondInstance(`${base}/routed/page`)

  await expect.poll(async () => (await state()).activeSpaceId).toBe(routed)
  await expect.poll(async () => (await space()).today[0]?.url).toBe(`${base}/routed/page`)
  expect(await littles()).toEqual([])
})

/** For each main window: whether it shows the tab `id` live, as a still, or not at all. */
const whereShown = (id: string) =>
  app.evaluate((_electron, tabId) => {
    const browser = (globalThis as any).arcBrowser
    const view = browser.live.get(tabId).view
    return browser.wins.map((appWindow: any) => (appWindow.main.isShown(view) ? 'live' : appWindow.layout.views.some((entry: any) => entry.id === tabId && entry.elsewhere) ? 'still' : 'none'))
  }, id)

/** Opens a second main window and, once it is in front, selects the tab `id` in it: a window that comes to the front takes back the pages it shares. */
async function selectInNewWindow(id: string): Promise<void> {
  await app.evaluate(() => (globalThis as any).arcBrowser.openNewWindow())
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow() === (globalThis as any).arcBrowser.wins[1].main.win)).toBe(true)
  await app.evaluate((_electron, tabId) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[1], () => browser.activate(tabId))
  }, id)
}

/** The colour in the middle of the still the first window shows, once it has one, each channel rounded to eighths for the JPEG's noise. */
const stillColourInFirstWindow = async (): Promise<number[] | undefined> =>
  (await pageOfWindow('index.html', 'main', 0)).evaluate(() => {
    const still = document.querySelector<HTMLImageElement>('.content-elsewhere img')
    if (!still?.complete || !still.naturalWidth) return undefined
    const paint = new OffscreenCanvas(1, 1).getContext('2d')!
    paint.drawImage(still, still.naturalWidth / 2, still.naturalHeight / 2, 1, 1, 0, 0, 1, 1)
    return [...paint.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((channel) => Math.round(channel / 32))
  })

test('a tab selected in a new window moves there, the first window shows a still that follows its page, and gets the page back live once the new window selects another tab', async () => {
  const other = await openTab('/other')
  const id = await openTab('/shared')

  await selectInNewWindow(id)

  await expect.poll(() => whereShown(id)).toEqual(['still', 'live'])
  await expect((await pageOfWindow('index.html', 'main', 0)).getByTitle('Open in another window. Click to show it here.').locator('img')).toBeVisible()
  await expect.poll(stillColourInFirstWindow, 'a still of the white page').toEqual([8, 8, 8])

  await app.evaluate((_electron, [tabId, url]) => (globalThis as any).arcBrowser.live.get(tabId).wc.loadURL(url), [id, 'data:text/html,<body style="background:rgb(0,0,255)">'] as const)

  await expect.poll(stillColourInFirstWindow, 'a still of the blue page').toEqual([0, 0, 8])

  await app.evaluate((_electron, tabId) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[1], () => browser.activate(tabId))
  }, other)

  await expect.poll(() => whereShown(id)).toEqual(['live', 'none'])
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.mirror.subs.size), 'no window is sent stills of it any more').toBe(0)
  const reclaimedExt = await app.evaluate((_electron, tabId) => {
    const browser = (globalThis as any).arcBrowser
    const profileId = browser.state.spaces[0].profileId
    const ext = browser.extensions.byProfile.get(profileId)?.library
    const wc = browser.live.get(tabId)?.wc
    const details = ext && wc ? ext.api.tabs.getTabDetails(wc) : undefined
    return { windowMatch: details?.windowId === browser.wins[0].main.win.id, active: details?.active }
  }, id)
  expect(reclaimedExt).toEqual({ windowMatch: true, active: true })
})

test('spaces, pinned tabs and favorites survive a restart', async () => {
  await dispatch({ type: 'togglePin', id: await openTab('/kept-pinned') })
  await dispatch({ type: 'addFavorite', id: await openTab('/kept-favorite') })
  await dispatch({ type: 'createSpace', name: 'Kept', emoji: '📌', color: '#3fa7d6' })
  const before = await state()
  expect([before.spaces.length, before.spaces[0].pinned.length, before.profiles[0].favorites.length]).toEqual([2, 1, 1])

  await restart()

  const after = await state()
  expect(after.spaces.map((kept) => kept.name)).toEqual(before.spaces.map((kept) => kept.name))
  expect(after.spaces[0].pinned.map((pinned) => pinned.id)).toEqual(before.spaces[0].pinned.map((pinned) => pinned.id))
  expect(after.profiles[0].favorites.map((favorite) => favorite.url)).toEqual([`${base}/kept-favorite`])
})

test('a window restored behind the front one opens its panels once you switch to it', async () => {
  await openTab('/bg-first')
  await app.evaluate(() => (globalThis as any).arcBrowser.openNewWindow())
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(2)

  await restart()

  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.map((window: any) => window.main.win.isVisible()))).toEqual([true, true])
  const overlaysAtLaunch = await app.evaluate(() => (globalThis as any).arcBrowser.wins.map((window: any) => !!window.main.overlay))
  expect(overlaysAtLaunch).toEqual([false, true])

  await app.evaluate(() => (globalThis as any).arcBrowser.wins[0].main.win.focus())
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).arcBrowser.wins[0].main.overlay)).toBe(true)

  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[0], () => browser.dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'archive' } }))
  })
  const backgroundOverlay = await pageOfWindow('overlay.html', 'main', 0)
  await expect(backgroundOverlay.getByRole('tablist', { name: 'Library' })).toBeVisible()
})

const windowCount = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)

test('on macOS, New Tab in the menu bar opens a window again after the last one closed', async () => {
  test.skip(process.platform !== 'darwin', 'macOS keeps the app running without windows')
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.close())
  await expect.poll(windowCount).toBe(0)

  await app.evaluate(({ Menu }) => {
    const items = (menu: Electron.Menu): Electron.MenuItem[] => menu.items.flatMap((item) => [item, ...(item.submenu ? items(item.submenu) : [])])
    items(Menu.getApplicationMenu()!).find((item) => item.label === 'New Tab')!.click()
  })

  await expect.poll(windowCount).toBe(1)
  await expect.poll(overlayKind).toBe('command')
})

test('on macOS, a Little Window can move its page into a new main window after the last one closed', async () => {
  test.skip(process.platform !== 'darwin', 'macOS keeps the app running without windows')
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.close())
  await expect.poll(windowCount).toBe(0)
  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.openLittle(url), `${base}/little-closed`)
  await pageWithUrl('/little-closed')

  await app.evaluate(() => (globalThis as any).arcBrowser.openLittles()[0].op('openInMain'))

  await expect.poll(async () => (await space()).today.some((tab) => tab.url.endsWith('/little-closed'))).toBe(true)
  await expect.poll(windowCount).toBe(1)
})

test('Open in New Window moves the live tab with its form input and scroll position, advances the origin window without a still, and survives a restart', async () => {
  const firstTab = await openTab('/stay-in-origin')
  const detachedTab = await openTab('/tall-detach')

  const wcIdBefore = await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.live.get(id).wc.id, detachedTab)
  await inActiveTab(`(() => {
    const input = document.createElement('input')
    input.id = 'draft'
    input.value = 'unsaved-note'
    document.body.prepend(input)
    window.scrollTo(0, 720)
  })()`)
  await expect.poll(() => inActiveTab<number>('window.scrollY')).toBeGreaterThan(500)

  await captureNextMenu('detachMenu')
  await dispatch({ type: 'itemMenu', id: detachedTab })
  await chooseFromCapturedMenu('detachMenu', 'Move to Blank Window')

  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(2)
  await expect.poll(() => whereShown(detachedTab)).toEqual(['none', 'live'])
  await expect.poll(() => whereShown(firstTab)).toEqual(['live', 'none'])

  const preserved = await app.evaluate(
    async (_electron, id) => {
      const browser = (globalThis as any).arcBrowser
      const tab = browser.live.get(id)
      const [draft, scrollY] = await tab.wc.mainFrame.executeJavaScript(`[document.getElementById('draft')?.value, window.scrollY]`)
      return {
        wcId: tab.wc.id,
        draft,
        scrollY,
        overlay: browser.wins[1].main.overlayMode.kind,
        isBlank: !!browser.wins[1].blank,
        persistedWindowCount: browser.state.windows.length
      }
    },
    detachedTab
  )
  expect(preserved.wcId).toBe(wcIdBefore)
  expect(preserved.draft).toBe('unsaved-note')
  expect(preserved.scrollY).toBeGreaterThan(500)
  expect(preserved.overlay).toBe('none')
  expect(preserved.isBlank).toBe(true)
  expect(preserved.persistedWindowCount).toBe(1)

  // Clear Today in the main window must NOT archive or destroy a Today tab held in a Blank Window.
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[0], () => browser.tabs.clearToday())
  })
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(2)
  expect(await whereShown(detachedTab)).toEqual(['none', 'live'])

  // Refocusing the origin window must not steal the detached tab back.
  // Wait for the new Blank Window's ready-to-show before refocusing so macOS show() cannot steal focus afterward.
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins[1].main.win.isVisible())).toBe(true)
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) => {
        const origin = (globalThis as any).arcBrowser.wins[0].main.win
        if (BrowserWindow.getFocusedWindow() !== origin) origin.focus()
        return BrowserWindow.getFocusedWindow() === origin
      })
    )
    .toBe(true)
  expect(await whereShown(detachedTab)).toEqual(['none', 'live'])

  // Returning the tab via Return button / action brings the exact same WebContents back live and closes the empty Blank Window.
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[1], () => void browser.dispatch({ type: 'returnFromBlank', id }))
  }, detachedTab)
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(1)
  await expect.poll(() => whereShown(detachedTab)).toEqual(['live'])
  const returned = await app.evaluate(
    async (_electron, id) => {
      const tab = (globalThis as any).arcBrowser.live.get(id)
      const draft = await tab.wc.mainFrame.executeJavaScript(`document.getElementById('draft')?.value`)
      return { wcId: tab.wc.id, draft }
    },
    detachedTab
  )
  expect(returned).toEqual({ wcId: wcIdBefore, draft: 'unsaved-note' })

  // Move to Blank Window again and restart: Blank Windows are temporary, so only the main window restores and the tab stays safe in its space.
  await captureNextMenu('detachBeforeRestart')
  await dispatch({ type: 'itemMenu', id: detachedTab })
  await chooseFromCapturedMenu('detachBeforeRestart', 'Move to Blank Window')
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(2)

  await restart()

  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(1)
  const stillInSpace = await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.state.spaces[0].today.some((item: any) => item.id === id), detachedTab)
  expect(stillInSpace).toBe(true)
})

test('Open Tab in New Window detaches a split pane (active or hidden) while keeping its partner live, and detaching a background tab leaves the origin active tab untouched', async () => {
  const left = await openTab('/split-left')
  const right = await openTab('/split-right')
  await dispatch({ type: 'splitWith', id: left })
  await expect.poll(() => whereShown(left)).toEqual(['live'])
  await expect.poll(() => whereShown(right)).toEqual(['live'])

  await captureNextMenu('splitDetachMenu')
  await dispatch({ type: 'splitMenu', id: right, x: 100, y: 100 })
  await chooseFromCapturedMenu('splitDetachMenu', 'Move Tab to Blank Window')

  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(2)
  await expect.poll(() => whereShown(right)).toEqual(['none', 'live'])
  await expect.poll(() => whereShown(left)).toEqual(['live', 'none'])
  const originSplits = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    return browser.wins[0].view.splits[browser.wins[0].view.activeSpaceId] ?? []
  })
  expect(originSplits).toEqual([])

  // Hidden split in origin: detaching one pane while viewing another tab removes it from that hidden split so returning to its partner doesn't steal it back.
  const hiddenPartner = await app.evaluate(
    (_electron, url) => {
      const browser = (globalThis as any).arcBrowser
      let createdId = ''
      browser.inWin(browser.wins[0], () => {
        createdId = browser.tabs.newTab(url).id
      })
      return createdId
    },
    `${base}/hidden-split-partner`
  )
  await expect.poll(() => whereShown(hiddenPartner)).toEqual(['live', 'none'])
  const hiddenDetached = await app.evaluate(
    (_electron, url) => {
      const browser = (globalThis as any).arcBrowser
      let createdId = ''
      browser.inWin(browser.wins[0], () => {
        createdId = browser.tabs.newTab(url, { activate: false }).id
        browser.splits.splitWith(createdId)
      })
      return createdId
    },
    `${base}/hidden-split-detached`
  )
  await expect.poll(() => whereShown(hiddenDetached)).toEqual(['live', 'none'])
  // Switch window 0 away from that split to `left`, then detach `hiddenDetached` from window 0's sidebar.
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[0], () => browser.activate(id))
  }, left)
  await expect.poll(() => whereShown(left)).toEqual(['live', 'none'])

  await captureNextMenu('hiddenSplitMenu')
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[0], () => void browser.dispatch({ type: 'itemMenu', id }))
  }, hiddenDetached)
  await chooseFromCapturedMenu('hiddenSplitMenu', 'Move to Blank Window')

  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(3)
  await expect.poll(() => whereShown(left)).toEqual(['live', 'none', 'none'])
  await expect.poll(() => whereShown(hiddenDetached)).toEqual(['none', 'none', 'live'])

  // Switching back to `hiddenPartner` in window 0 must NOT re-open `hiddenDetached` or turn window 2 into a still.
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[0], () => browser.activate(id))
  }, hiddenPartner)
  await expect.poll(() => whereShown(hiddenPartner)).toEqual(['live', 'none', 'none'])
  expect(await whereShown(hiddenDetached)).toEqual(['none', 'none', 'live'])
})

test('Open Tab in New Window works from the command bar, keeps an active canvas selected when detaching a background tab, and refuses while Peek or full screen is open', async () => {
  const stay = await openTab('/cmd-stay')
  const detach = await openTab('/cmd-detach')

  const bar = await openCommandBar()
  await bar.locator('.command input').fill('Move Tab to Blank Window')
  await bar.getByText('Move Tab to Blank Window').first().click()

  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(2)
  await expect.poll(() => whereShown(detach)).toEqual(['none', 'live'])
  await expect.poll(() => whereShown(stay)).toEqual(['live', 'none'])

  // Peek active: running the command shows a toast and does not open a third window.
  await app.evaluate((_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[0], () => browser.openPeek(browser.space.profileId, url))
  }, `${base}/peek-page`)
  await expect.poll(async () => app.evaluate(() => !!((globalThis as any).arcBrowser.wins[0].peek))).toBe(true)
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[0], () => browser.runCommand('openTabInNewWindow'))
  })
  await expect((await toasts()).getByText('Open Peek as a tab first')).toBeVisible()
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(2)
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[0], () => browser.closePeek())
  })

  // Page full screen: menu item is disabled and command refuses with a toast.
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.wins[0].fullscreenTab = browser.live.get(id)
  }, stay)
  await captureNextMenu('fsMenu')
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[0], () => void browser.dispatch({ type: 'itemMenu', id }))
  }, stay)
  const enabledInFs = await app.evaluate(() => (globalThis as any).fsMenu.items.find((item: Electron.MenuItem) => item.label === 'Move to Blank Window').enabled)
  expect(enabledInFs).toBe(false)
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[0], () => browser.runCommand('openTabInNewWindow'))
  })
  await expect((await toasts()).getByText('Exit full screen first')).toBeVisible()
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(2)
  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.wins[0].fullscreenTab = undefined
  })

  // Active canvas in window 0 stays selected when detaching a background tab from window 0.
  const canvasId = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    let created = ''
    browser.inWin(browser.wins[0], () => {
      browser.newCanvas()
      created = browser.space.activeItemId
    })
    return created
  })
  await captureNextMenu('canvasBgMenu')
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[0], () => void browser.dispatch({ type: 'itemMenu', id }))
  }, stay)
  await chooseFromCapturedMenu('canvasBgMenu', 'Move to Blank Window')

  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(3)
  const originActive = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    return browser.wins[0].view.selected[browser.wins[0].view.activeSpaceId]
  })
  expect(originActive).toBe(canvasId)
})

test('detaching a tab in an incognito window opens a second incognito window inside the same private controller', async () => {
  const mainWindowsBefore = await app.evaluate(() => (globalThis as any).arcBrowser.wins.length)
  const incognitoInfo = await app.evaluate(
    (_electron, [firstUrl, secondUrl]) => {
      const main = (globalThis as any).arcBrowser
      const incognito = main.openIncognito(firstUrl)
      ;(globalThis as any).__testIncognito = incognito
      const firstId = incognito.space.activeItemId
      const secondId = incognito.tabs.newTab(secondUrl).id
      return { firstId, secondId, wcId: incognito.live.get(secondId).wc.id }
    },
    [`${base}/incog-one`, `${base}/incog-two`] as const
  )
  await pageWithUrl('/incog-two')

  await app.evaluate(() => {
    const incognito = (globalThis as any).__testIncognito
    incognito.runCommand('openTabInNewWindow')
  })

  await expect.poll(() => app.evaluate(() => (globalThis as any).__testIncognito.wins.length)).toBe(2)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(mainWindowsBefore)

  const stateAfterDetach = await app.evaluate((_electron, secondId) => {
    const incognito = (globalThis as any).__testIncognito
    const live = incognito.live.get(secondId)
    return {
      incognito: incognito.incognito,
      wcId: live.wc.id,
      shownInFirst: incognito.wins[0].main.isShown(live.view),
      shownInSecond: incognito.wins[1].main.isShown(live.view),
      controllersCount: incognito.everyController().length
    }
  }, incognitoInfo.secondId)
  expect(stateAfterDetach).toEqual({
    incognito: true,
    wcId: incognitoInfo.wcId,
    shownInFirst: false,
    shownInSecond: true,
    controllersCount: 2
  })

  // Closing the first incognito window keeps the second alive; closing the last disposes the private controller.
  await app.evaluate(() => (globalThis as any).__testIncognito.wins[0].main.win.close())
  await expect.poll(() => app.evaluate(() => (globalThis as any).__testIncognito.wins.length)).toBe(1)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.everyController().length)).toBe(2)

  await app.evaluate(() => (globalThis as any).__testIncognito.wins[0].main.win.close())
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.everyController().length)).toBe(1)
})

test('dragging a tab outside all windows opens it in a new window and clears a revealed sidebar, while drops inside do not', async () => {
  const stay = await openTab('/drag-stay')
  const dragged = await openTab('/drag-out')
  const originalWcId = await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.live.get(id).wc.id, dragged)

  // Control the reported screen pointer directly so CI display sizes (1024×768) and macOS menu-bar parking (0,0) stay deterministic.
  const setPointer = (point: { x: number; y: number }) =>
    app.evaluate(({ screen }, next) => {
      ;(globalThis as any).__origCursorPoint ??= screen.getCursorScreenPoint.bind(screen)
      screen.getCursorScreenPoint = () => next
    }, point)

  try {
    const area = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
    await app.evaluate((_electron, bounds) => (globalThis as any).arcBrowser.wins[0].main.win.setBounds(bounds), {
      x: area.x + 10,
      y: area.y + 10,
      width: 520,
      height: 360
    })
    await expect
      .poll(() =>
        app.evaluate((_electron, target) => {
          const b = (globalThis as any).arcBrowser.wins[0].main.win.getBounds()
          return Math.abs(b.x - target.x) <= 10 && Math.abs(b.y - target.y) <= 10 && b.width <= 540 && b.height <= 380
        }, { x: area.x + 10, y: area.y + 10 })
      )
      .toBe(true)
    const b0 = await app.evaluate(() => (globalThis as any).arcBrowser.wins[0].main.win.getBounds())

    // Pointer inside window 0: tabDragOut must clear drag state without opening a window.
    await setPointer({ x: b0.x + Math.round(b0.width / 2), y: b0.y + Math.round(b0.height / 2) })
    await app.evaluate((_electron, id) => {
      const browser = (globalThis as any).arcBrowser
      browser.inWin(browser.wins[0], () => {
        void browser.dispatch({ type: 'tabDrag', id })
        void browser.dispatch({ type: 'tabDragOut', id })
      })
    }, dragged)
    expect(await app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(1)
    expect(await app.evaluate(() => (globalThis as any).arcBrowser.wins[0].tabDrag)).toBeUndefined()

    // Pointer well outside window 0 (past the 28px margin).
    await setPointer({ x: b0.x + b0.width + 80, y: b0.y + b0.height + 80 })

    // A synthetic (untrusted) DOM dragend clears drag state without detaching even when the OS cursor sits outside the window.
    const ui = await sidebar()
    await expect(ui.locator('.row .title', { hasText: 'Page drag-out' })).toBeVisible()
    await ui.evaluate(() => {
      const row = [...document.querySelectorAll('.row')].find((candidate) => candidate.querySelector('.title')?.textContent === 'Page drag-out')!
      const transfer = new DataTransfer()
      ;(window as unknown as { __syntheticDragTransfer?: DataTransfer }).__syntheticDragTransfer = transfer
      row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    })
    await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins[0].tabDrag)).toBe(dragged)
    await ui.evaluate(() => {
      const row = [...document.querySelectorAll('.row')].find((candidate) => candidate.querySelector('.title')?.textContent === 'Page drag-out')!
      const transfer = (window as unknown as { __syntheticDragTransfer?: DataTransfer }).__syntheticDragTransfer
      row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    })
    await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins[0].tabDrag)).toBeUndefined()
    expect(await app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(1)

    // A stray tabDragOut without an active tabDrag does nothing.
    await app.evaluate((_electron, id) => {
      const browser = (globalThis as any).arcBrowser
      browser.inWin(browser.wins[0], () => void browser.dispatch({ type: 'tabDragOut', id }))
    }, dragged)
    expect(await app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(1)

    // Dragging out from a revealed floating sidebar detaches the live tab and dismisses the floating sidebar.
    await app.evaluate((_electron, id) => {
      const browser = (globalThis as any).arcBrowser
      browser.inWin(browser.wins[0], () => {
        void browser.dispatch({ type: 'toggleSidebar' })
        void browser.dispatch({ type: 'sidebarReveal', show: true })
        void browser.dispatch({ type: 'tabDrag', id })
        void browser.dispatch({ type: 'tabDragOut', id })
      })
    }, dragged)

    await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(2)
    await expect.poll(() => whereShown(dragged)).toEqual(['none', 'live'])
    await expect.poll(() => whereShown(stay)).toEqual(['live', 'none'])

    const result = await app.evaluate((_electron, id) => {
      const browser = (globalThis as any).arcBrowser
      return {
        wcId: browser.live.get(id).wc.id,
        tabDrag: browser.wins[0].tabDrag,
        sidebarReveal: browser.wins[0].sidebarReveal,
        overlayKind: browser.wins[0].main.overlayMode.kind
      }
    }, dragged)
    expect(result).toEqual({
      wcId: originalWcId,
      tabDrag: undefined,
      sidebarReveal: false,
      overlayKind: 'none'
    })

    // Dragging the only tab of a Blank Window back over the main window returns it live and closes the Blank Window.
    const blankTarget = { x: area.x + area.width - 530, y: area.y + area.height - 370, width: 520, height: 360 }
    await app.evaluate((_electron, bounds) => (globalThis as any).arcBrowser.wins[1].main.win.setBounds(bounds), blankTarget)
    const inMain = { x: b0.x + 40, y: b0.y + 40 }
    await expect
      .poll(() =>
        app.evaluate((_electron, point) => {
          const browser = (globalThis as any).arcBrowser
          const mainBounds = browser.wins[0].main.win.getBounds()
          const blankBounds = browser.wins[1].main.win.getBounds()
          const hit = (rect: { x: number; y: number; width: number; height: number }) =>
            point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height
          return hit(mainBounds) && !hit(blankBounds)
        }, inMain)
      )
      .toBe(true)
    await setPointer(inMain)
    await app.evaluate((_electron, id) => {
      const browser = (globalThis as any).arcBrowser
      browser.inWin(browser.wins[1], () => {
        void browser.dispatch({ type: 'tabDrag', id })
        void browser.dispatch({ type: 'tabDragOut', id })
      })
    }, dragged)
    await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(1)
    await expect.poll(() => whereShown(dragged)).toEqual(['live'])
    expect(await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.live.get(id).wc.id, dragged)).toBe(originalWcId)
  } finally {
    await app.evaluate(({ screen }) => {
      if ((globalThis as any).__origCursorPoint) screen.getCursorScreenPoint = (globalThis as any).__origCursorPoint
    })
  }
})

test('Blank Window protects pinned tabs, supports local splits, and returns all tabs without archiving when closed with ×', async () => {
  const stay = await openTab('/blank-stay')
  const pinnedTab = await openTab('/blank-pinned')
  await dispatch({ type: 'togglePin', id: pinnedTab })
  const pinnedWcBefore = await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.live.get(id).wc.id, pinnedTab)

  await dispatch({ type: 'moveToBlankWindow', id: pinnedTab })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(2)

  // Clicking the pinned tab in the main window focuses the Blank Window instead of stealing it with a still.
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[0], () => browser.activate(id))
  }, pinnedTab)
  expect(await whereShown(pinnedTab)).toEqual(['none', 'live'])
  expect(await whereShown(stay)).toEqual(['live', 'none'])

  // Open a second tab inside the Blank Window and split it locally: main space splits remain untouched.
  const secondInBlank = await app.evaluate(
    (_electron, url) => {
      const browser = (globalThis as any).arcBrowser
      let createdId = ''
      browser.inWin(browser.wins[1], () => {
        createdId = browser.tabs.newTab(url).id
        browser.splits.splitWith(browser.wins[1].blank.held.find((id: string) => id !== createdId))
      })
      return createdId
    },
    `${base}/blank-second`
  )
  await expect.poll(() => whereShown(secondInBlank)).toEqual(['none', 'live'])
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.state.spaces[0].splits.length)).toBe(0)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.wins[1].blank.splits.length)).toBe(1)

  // Closing the Blank Window with × (Decision 2B) returns BOTH tabs to the main window without archiving.
  const archiveCountBefore = await app.evaluate(() => (globalThis as any).arcBrowser.state.archive.length)
  await app.evaluate(() => (globalThis as any).arcBrowser.wins[1].main.win.close())
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(1)

  const afterClose = await app.evaluate(
    (_electron, [pinId, secondId]) => {
      const browser = (globalThis as any).arcBrowser
      const space = browser.state.spaces[0]
      return {
        archiveCount: browser.state.archive.length,
        hasSecondInToday: space.today.some((item: any) => item.id === secondId),
        pinnedWcId: browser.live.get(pinId)?.wc.id,
        heldCount: browser.heldTabIds().size
      }
    },
    [pinnedTab, secondInBlank] as const
  )
  expect(afterClose).toEqual({
    archiveCount: archiveCountBefore,
    hasSecondInToday: true,
    pinnedWcId: pinnedWcBefore,
    heldCount: 0
  })
})

test('Blank Window survives addressInSidebar reopen with its live page and bounds intact', async () => {
  test.skip(process.platform === 'darwin', 'addressInSidebar reopen only applies on Linux and Windows')
  const tabId = await openTab('/reopen-blank')
  const wcBefore = await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.live.get(id).wc.id, tabId)

  await dispatch({ type: 'moveToBlankWindow', id: tabId })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(2)

  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.wins[1].main.win.setBounds({ x: 90, y: 80, width: 720, height: 520 })
  })
  const blankWinIdBefore = await app.evaluate(() => (globalThis as any).arcBrowser.blankWindows()[0].main.win.id)
  const boundsBefore = await app.evaluate(() => (globalThis as any).arcBrowser.wins[1].main.win.getNormalBounds())

  const prevAddressInSidebar = await app.evaluate(() => (globalThis as any).arcBrowser.state.settings.addressInSidebar)
  await dispatch({ type: 'settings', patch: { addressInSidebar: !prevAddressInSidebar } })

  await expect
    .poll(() =>
      app.evaluate((_electron, oldWinId) => {
        const browser = (globalThis as any).arcBrowser
        const blankWin = browser.blankWindows()[0]
        return {
          total: browser.wins.length,
          blankCount: browser.blankWindows().length,
          replacedCount: browser.wins.filter((win: any) => win.replaced).length,
          recreated: !!blankWin && blankWin.main.win.id !== oldWinId
        }
      }, blankWinIdBefore)
    )
    .toEqual({ total: 2, blankCount: 1, replacedCount: 0, recreated: true })

  const afterReopen = await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    const blankWin = browser.blankWindows()[0]
    const live = browser.live.get(id)
    return {
      wcId: live?.wc.id,
      shownInBlank: !!live && blankWin.main.isShown(live.view),
      bounds: blankWin.main.win.getNormalBounds()
    }
  }, tabId)

  expect(afterReopen.wcId).toBe(wcBefore)
  expect(afterReopen.shownInBlank).toBe(true)
  expect(afterReopen.bounds.width).toBe(boundsBefore.width)
  expect(afterReopen.bounds.height).toBe(boundsBefore.height)

  // Restore setting so later tests start from the default chrome.
  await dispatch({ type: 'settings', patch: { addressInSidebar: prevAddressInSidebar } })
  await expect
    .poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.filter((win: any) => win.replaced).length))
    .toBe(0)
})

test('openExternalUrl targets the focused main window rather than the newest main window', async () => {
  await openTab('/ext-first')
  await app.evaluate(() => (globalThis as any).arcBrowser.openNewWindow())
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.mainWindows().length)).toBe(2)
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins[1].main.win.isVisible())).toBe(true)

  // Focus the first main window and put it on Space 0, second main window on a second Space.
  const secondSpaceId = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.spaces.createSpace({ name: 'SecondMain', emoji: '🧭', color: '#4f46e5', profileId: browser.state.spaces[0].profileId })
    const created = browser.state.spaces.at(-1)
    browser.inWin(browser.wins[1], () => browser.spaces.switchSpace(created.id))
    browser.inWin(browser.wins[0], () => browser.spaces.switchSpace(browser.state.spaces[0].id))
    browser.wins[0].main.win.focus()
    browser.use(browser.wins[0])
    return created.id
  })

  await app.evaluate((_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    browser.state.settings.littleArcForExternalLinks = false
    browser.openExternalUrl(url)
  }, `${base}/from-external`)

  const openedInSpace = await app.evaluate((_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    const owner = browser.state.spaces.find((space: any) => space.today.some((item: any) => item.url === url))
    return owner?.id
  }, `${base}/from-external`)

  expect(openedInSpace).not.toBe(secondSpaceId)
  expect(openedInSpace).toBe(await app.evaluate(() => (globalThis as any).arcBrowser.state.spaces[0].id))
})

test('returning a tab from Blank Window when no main window is open reopens a main window live', async () => {
  const tabId = await openTab('/sole-return')
  const wcBefore = await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.live.get(id).wc.id, tabId)

  await dispatch({ type: 'moveToBlankWindow', id: tabId })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(2)

  // Close the only main window so only the Blank Window stays open.
  await app.evaluate(() => (globalThis as any).arcBrowser.mainWindows()[0].main.win.close())
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.mainWindows().length)).toBe(0)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.blankWindows().length)).toBe(1)

  // Explicit return must open a main window and hand over the live tab instead of exiting the app.
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.blankWindows()[0], () => void browser.dispatch({ type: 'returnFromBlank' }))
  })

  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.mainWindows().length)).toBe(1)
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows().length)).toBe(0)

  const afterReturn = await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    const mainWin = browser.mainWindows()[0]
    const live = browser.live.get(id)
    return {
      wcId: live?.wc.id,
      shownInMain: !!live && mainWin.main.isShown(live.view)
    }
  }, tabId)
  expect(afterReturn).toEqual({ wcId: wcBefore, shownInMain: true })
})

test('Blank Window resets navigated pinned tab on Ctrl+W, duplicates Space B tabs into Space B, and clears two main windows', async () => {
  const firstTab = await openTab('/two-main-shared')
  const pinnedTab = await openTab('/pin-origin')
  await dispatch({ type: 'togglePin', id: pinnedTab })

  // Navigate pinned tab away from its saved URL before moving to Blank Window.
  await app.evaluate(
    async (_electron, [id, nextUrl]) => {
      const browser = (globalThis as any).arcBrowser
      const live = browser.live.get(id)
      await live.wc.loadURL(nextUrl)
    },
    [pinnedTab, `${base}/pin-away`] as const
  )

  // Open a second main window showing firstTab, then move firstTab to Blank Window: both main windows must clear it.
  await app.evaluate(() => (globalThis as any).arcBrowser.openNewWindow())
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.mainWindows().length)).toBe(2)
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.mainWindows()[0], () => browser.activate(id))
    browser.inWin(browser.mainWindows()[1], () => browser.activate(id))
  }, firstTab)

  await dispatch({ type: 'moveToBlankWindow', id: firstTab })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows().length)).toBe(1)

  const mainMirrors = await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    return browser.mainWindows().map((win: any) => win.layout.views.some((pane: any) => pane.id === id))
  }, firstTab)
  expect(mainMirrors).toEqual([false, false])

  // Move the navigated pinned tab into the same Blank Window and close it with closeTab (Ctrl+W): must reset to savedUrl.
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    const blankWin = browser.blankWindows()[0]
    browser.inWin(blankWin, () => void browser.dispatch({ type: 'move', id, to: { section: 'today', index: 0 } }))
  }, pinnedTab)
  await expect.poll(() => app.evaluate((_electron, id) => !!(globalThis as any).arcBrowser.blankWindowHolding(id), pinnedTab)).toBe(true)

  // With Peek open in Blank Window, returnTabToSpace must yield with a toast instead of returning the underlying tab.
  const peekGuarded = await app.evaluate((_electron, [id, peekUrl]) => {
    const browser = (globalThis as any).arcBrowser
    const blankWin = browser.blankWindows()[0]
    browser.inWin(blankWin, () => {
      browser.peekLink(browser.live.get(id), peekUrl)
      browser.runCommand('returnTabToSpace')
    })
    const stillHeld = !!browser.blankWindowHolding(id)
    browser.inWin(blankWin, () => browser.closePeek())
    return stillHeld
  }, [pinnedTab, `${base}/peek-page`] as const)
  expect(peekGuarded).toBe(true)

  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.blankWindows()[0], () => void browser.dispatch({ type: 'close', id }))
  }, pinnedTab)

  const pinAfterClose = await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    const space = browser.state.spaces[0]
    const item = space.pinned.find((entry: any) => entry.kind === 'tab' && entry.id === id)
    return {
      url: item?.url,
      savedUrl: item?.savedUrl,
      liveExists: browser.live.has(id),
      stillHeld: !!browser.blankWindowHolding(id)
    }
  }, pinnedTab)
  expect(pinAfterClose).toEqual({
    url: `${base}/pin-origin`,
    savedUrl: `${base}/pin-origin`,
    liveExists: false,
    stillHeld: false
  })

  // Create Space B in the same profile with a tab, drag it into Blank Window, and duplicate it: copy must live in Space B.
  const { spaceBId, tabBId } = await app.evaluate((_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    const profileId = browser.state.spaces[0].profileId
    browser.spaces.createSpace({ name: 'SpaceB', emoji: '🧪', color: '#0ea5e9', profileId })
    const createdSpace = browser.state.spaces.at(-1)
    let createdTab = ''
    browser.inWin(browser.mainWindows()[0], () => {
      browser.spaces.switchSpace(createdSpace.id)
      createdTab = browser.tabs.newTab(url).id
    })
    browser.inWin(browser.blankWindows()[0], () => {
      void browser.dispatch({ type: 'move', id: createdTab, to: { section: 'today', index: 0 } })
    })
    return { spaceBId: createdSpace.id, tabBId: createdTab }
  }, `${base}/space-b-tab`)

  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.blankWindows()[0], () => void browser.dispatch({ type: 'duplicate', id }))
  }, tabBId)

  const duplicatedInSpaceB = await app.evaluate(
    (_electron, [spaceId, url]) => {
      const browser = (globalThis as any).arcBrowser
      const spaceB = browser.state.spaces.find((space: any) => space.id === spaceId)
      return spaceB.today.filter((item: any) => item.url === url).length
    },
    [spaceBId, `${base}/space-b-tab`] as const
  )
  expect(duplicatedInSpaceB).toBe(2)
})

test('reordering Today tabs works onto top edge, onto New Tab row, and while another tab is held in a Blank Window', async () => {
  const tabA = await openTab('/reorder-a')
  const tabB = await openTab('/reorder-b')
  const tabC = await openTab('/reorder-c')
  const tabD = await openTab('/reorder-d')
  const ui = await pageOfWindow('index.html', 'main', 0)
  await expect(ui.locator('.scroll > div:last-child .row')).toHaveCount(4)

  const todayIds = () => app.evaluate(() => (globalThis as any).arcBrowser.state.spaces[0].today.map((item: any) => item.id))
  expect(await todayIds()).toEqual([tabD, tabC, tabB, tabA])

  // Dragging last tab across middle of first row (split zone) and dropping on top edge (10%) reorders to index 0 with 0 splits.
  await ui.evaluate(() => {
    const rows = [...document.querySelectorAll('.scroll > div:last-child .row')]
    const src = rows[3]
    const dst = rows[0]
    const transfer = new DataTransfer()
    const srcRect = src.getBoundingClientRect()
    const dstRect = dst.getBoundingClientRect()
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, clientX: srcRect.left + 20, clientY: srcRect.top + 20, dataTransfer: transfer }))
    dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: dstRect.left + 20, clientY: dstRect.top + dstRect.height * 0.5, dataTransfer: transfer }))
    dst.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, clientX: dstRect.left + 20, clientY: dstRect.top + 3, dataTransfer: transfer }))
    dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: dstRect.left + 20, clientY: dstRect.top + 3, dataTransfer: transfer }))
    src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect.poll(todayIds).toEqual([tabA, tabD, tabC, tabB])
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.state.spaces[0].splits.length)).toBe(0)
  await expect(ui.locator('.scroll > div:last-child .row .title').first()).toHaveText('Page reorder-a')

  // Dropping last tab onto "+ New Tab" row places it at index 0.
  await ui.evaluate(() => {
    const rows = [...document.querySelectorAll('.scroll > div:last-child .row')]
    const src = rows[3]
    const newTab = document.querySelector('.row.newtab')!
    const transfer = new DataTransfer()
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    newTab.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    newTab.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect.poll(todayIds).toEqual([tabB, tabA, tabD, tabC])

  // With tabB held in a Blank Window, moving visible last (tabC) to visible index 1 lands right after tabA (not before tabA).
  await dispatch({ type: 'moveToBlankWindow', id: tabB })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows().length)).toBe(1)
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.mainWindows()[0], () => void browser.dispatch({ type: 'move', id, to: { section: 'today', index: 1 } }))
  }, tabC)
  await expect.poll(todayIds).toEqual([tabB, tabA, tabC, tabD])

  // Dragging tabB back from the Blank Window onto visible index 2 (between tabC and tabD) must land at [tabA, tabC, tabB, tabD], not [tabA, tabB, tabC, tabD].
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.mainWindows()[0], () => void browser.dispatch({ type: 'move', id, to: { section: 'today', index: 2 } }))
  }, tabB)
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows().length)).toBe(0)
  await expect.poll(todayIds).toEqual([tabA, tabC, tabB, tabD])

  // With two tabs (tabA and tabB) held in a Blank Window, dragging tabB back to visible index 0 (before tabC) must not double-offset across still-held tabA.
  await dispatch({ type: 'moveToBlankWindow', id: tabA })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows().length)).toBe(1)
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    const blankWin = browser.blankWindows()[0]
    browser.inWin(blankWin, () => void browser.dispatch({ type: 'move', id, to: { section: 'today', index: 1 } }))
  }, tabB)
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows()[0].blank.held.length)).toBe(2)

  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.mainWindows()[0], () => void browser.dispatch({ type: 'move', id, to: { section: 'today', index: 0 } }))
  }, tabB)
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows()[0].blank.held.length)).toBe(1)
  await expect.poll(todayIds).toEqual([tabB, tabA, tabC, tabD])

  // Returning tabB again from the Blank Window to visible index 1 (between tabC and tabD) while tabA remains held at full index 0.
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    const blankWin = browser.blankWindows()[0]
    browser.inWin(blankWin, () => void browser.dispatch({ type: 'move', id, to: { section: 'today', index: 1 } }))
  }, tabB)
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows()[0].blank.held.length)).toBe(2)
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.mainWindows()[0], () => void browser.dispatch({ type: 'move', id, to: { section: 'today', index: 1 } }))
  }, tabB)
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows()[0].blank.held.length)).toBe(1)
  await expect.poll(todayIds).toEqual([tabA, tabC, tabB, tabD])
})

test('Blank Window never steals main-window tabs on activate, isolates reopenClosed by profile, routes Settings to main, and closes main tabs cleanly', async () => {
  const mainTab = await openTab('/guard-main')
  const blankTab = await openTab('/guard-blank')
  await dispatch({ type: 'moveToBlankWindow', id: blankTab })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows().length)).toBe(1)

  // Activating a main-window tab while Blank Window is current must route to the main window without adding it to blank.held.
  const afterActivate = await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    const blankWin = browser.blankWindows()[0]
    browser.inWin(blankWin, () => browser.activate(id, false))
    return {
      heldCount: blankWin.blank.held.length,
      heldMain: blankWin.blank.held.includes(id),
      mainActive: browser.mainWindows()[0].view.activeItemId ?? browser.state.spaces[0].activeItemId
    }
  }, mainTab)
  expect(afterActivate).toEqual({ heldCount: 1, heldMain: false, mainActive: mainTab })

  // Settings opened from a Blank Window must redirect to the main window.
  const settingsHost = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const blankWin = browser.blankWindows()[0]
    browser.inWin(blankWin, () => browser.runCommand('settings'))
    const mainWin = browser.mainWindows()[0]
    const result = {
      blankOverlay: blankWin.main.overlayMode.kind,
      mainOverlay: mainWin.main.overlayMode.kind
    }
    browser.inWin(mainWin, () => browser.setOverlay({ kind: 'none' }, false))
    return result
  })
  expect(settingsHost).toEqual({ blankOverlay: 'none', mainOverlay: 'settings' })

  // Closing a main-window tab via closeTabById while Blank Window is current must update main window state cleanly without touching Blank Window.
  const otherMain = await app.evaluate((_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    const mainWin = browser.mainWindows()[0]
    let id = ''
    browser.inWin(mainWin, () => {
      id = browser.tabs.newTab(url).id
    })
    return id
  }, `${base}/guard-main-second`)
  const afterCloseMain = await app.evaluate(
    (_electron, [closingId, fallbackId]) => {
      const browser = (globalThis as any).arcBrowser
      const blankWin = browser.blankWindows()[0]
      const mainWin = browser.mainWindows()[0]
      browser.inWin(mainWin, () => browser.activate(closingId, false))
      browser.inWin(blankWin, () => browser.closeTabById(closingId))
      let mainActive: string | undefined
      browser.inWin(mainWin, () => {
        mainActive = browser.space.activeItemId
      })
      return {
        blankHeldCount: blankWin.blank.held.length,
        mainActive,
        fallbackId
      }
    },
    [otherMain, mainTab] as const
  )
  expect(afterCloseMain.blankHeldCount).toBe(1)
  expect(afterCloseMain.mainActive).toBe(mainTab)

  // reopenClosed in a Blank Window must only reopen closed tabs from the same profile, never another profile.
  const crossProfileLeak = await app.evaluate((_electron, otherUrl) => {
    const browser = (globalThis as any).arcBrowser
    const blankWin = browser.blankWindows()[0]
    browser.spaces.createSpace({ name: 'OtherProfileSpace', emoji: '🔒', color: '#22c55e', newProfile: true })
    const otherSpace = browser.state.spaces.at(-1)
    let otherTabId = ''
    browser.inWin(browser.mainWindows()[0], () => {
      browser.spaces.switchSpace(otherSpace.id)
      otherTabId = browser.tabs.newTab(otherUrl).id
      browser.tabs.close(otherTabId)
    })
    browser.inWin(blankWin, () => browser.tabs.reopenClosed())
    const urlsInBlank = blankWin.blank.held.map((id: string) => {
      const s0 = browser.state.spaces[0].today.find((t: any) => t.id === id)
      return s0?.url
    })
    return {
      openedOtherProfileUrlInBlank: urlsInBlank.includes(otherUrl),
      reopenedOwnProfileTab: urlsInBlank.some((u: string | undefined) => u?.includes('/guard-main-second'))
    }
  }, `${base}/other-profile-secret`)
  expect(crossProfileLeak).toEqual({ openedOtherProfileUrlInBlank: false, reopenedOwnProfileTab: true })
})

test('Blank Window isolates hidden and Little Window popups, preserves favorites on space profile change, blocks main splits on held tabs, and handles space-dot drops', async () => {
  const tabMain = await openTab('/iso-main')
  const tabBlank = await openTab('/iso-blank')
  const favTab = await openTab('/iso-fav')
  await dispatch({ type: 'addFavorite', id: favTab })

  // Create Space A2 in Profile A and Space B in Profile B.
  const { spaceA2Id, spaceBId, hiddenBId } = await app.evaluate((_electron, urlB) => {
    const browser = (globalThis as any).arcBrowser
    const profA = browser.state.spaces[0].profileId
    browser.spaces.createSpace({ name: 'SpaceA2', emoji: '🧭', color: '#0ea5e9', profileId: profA })
    const spaceA2 = browser.state.spaces.at(-1)
    browser.spaces.createSpace({ name: 'SpaceB', emoji: '🔐', color: '#f59e0b', newProfile: true })
    const spaceB = browser.state.spaces.at(-1)
    let hiddenB = ''
    browser.inWin(browser.mainWindows()[0], () => {
      browser.spaces.switchSpace(spaceB.id)
      hiddenB = browser.tabs.newTab(urlB).id
      // Switch back to Space A2 so hiddenB is loaded but hidden.
      browser.spaces.switchSpace(spaceA2.id)
    })
    return { spaceA2Id: spaceA2.id, spaceBId: spaceB.id, hiddenBId: hiddenB }
  }, `${base}/hidden-b-opener`)

  // Move tabBlank and favTab (from Space A2) into a Blank Window of Profile A.
  await dispatch({ type: 'moveToBlankWindow', id: tabBlank })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows().length)).toBe(1)
  await app.evaluate(
    (_electron, [favId, spaceA2]) => {
      const browser = (globalThis as any).arcBrowser
      const blankWin = browser.blankWindows()[0]
      const mainWin = browser.mainWindows()[0]
      browser.inWin(mainWin, () => {
        browser.spaces.switchSpace(spaceA2)
        browser.setTabDrag(favId)
      })
      browser.inWin(blankWin, () => void browser.dispatch({ type: 'move', id: favId, to: { section: 'today', index: 0 } }))
    },
    [favTab, spaceA2Id] as const
  )

  // 1. Hidden tab from Profile B opening a page while Blank Window A is current must stay in Profile B's space and main window.
  const hiddenAdopt = await app.evaluate(
    (_electron, [openerId, spaceB, popupUrl]) => {
      const browser = (globalThis as any).arcBrowser
      const blankWin = browser.blankWindows()[0]
      const opener = browser.live.get(openerId)
      browser.inWin(blankWin, () => browser.adoptOpenedPage(opener, undefined, 'background-tab', popupUrl))
      const inBlank = blankWin.blank.held.some((id: string) => browser.live.get(id)?.wc.getURL() === popupUrl)
      const inSpaceB = browser.store.space(spaceB).today.some((item: any) => item.url === popupUrl)
      const inSpaceA = browser.state.spaces[0].today.some((item: any) => item.url === popupUrl)
      return { inBlank, inSpaceB, inSpaceA }
    },
    [hiddenBId, spaceBId, `${base}/hidden-b-popup`] as const
  )
  expect(hiddenAdopt).toEqual({ inBlank: false, inSpaceB: true, inSpaceA: false })

  // 2. Little Window of Profile B opening a page while Blank Window A is current must stay in Profile B's space and main window.
  const littleAdopt = await app.evaluate(
    (_electron, [spaceB, littleUrl, popupUrl]) => {
      const browser = (globalThis as any).arcBrowser
      const blankWin = browser.blankWindows()[0]
      const profB = browser.store.space(spaceB).profileId
      const little = browser.openLittle(littleUrl, profB)
      browser.inWin(blankWin, () => little.adoptOpenedPage(little.tab, undefined, 'background-tab', popupUrl))
      little.discard()
      const inBlank = blankWin.blank.held.some((id: string) => browser.live.get(id)?.wc.getURL() === popupUrl)
      const inSpaceB = browser.store.space(spaceB).today.some((item: any) => item.url === popupUrl)
      return { inBlank, inSpaceB }
    },
    [spaceBId, `${base}/little-b`, `${base}/little-b-popup`] as const
  )
  expect(littleAdopt).toEqual({ inBlank: false, inSpaceB: true })

  // 3. Main window splitWith and placeInSplit must reject tabs held in a Blank Window.
  const splitRejected = await app.evaluate(
    (_electron, [mainId, heldId]) => {
      const browser = (globalThis as any).arcBrowser
      const mainWin = browser.mainWindows()[0]
      browser.inWin(mainWin, () => {
        browser.activate(mainId, false)
        browser.splits.splitWith(heldId)
        browser.splits.placeInSplit(mainId, heldId, 'right')
      })
      return browser.state.spaces[0].splits.length
    },
    [tabMain, favTab] as const
  )
  expect(splitRejected).toBe(0)

  // 4. Changing Space A2's profile to Profile B must keep Profile A's Favorite live view and prune stale favoriteOrigins.
  const favAfterSpaceProfileChange = await app.evaluate(
    (_electron, [favId, spaceA2, spaceB]) => {
      const browser = (globalThis as any).arcBrowser
      const blankWin = browser.blankWindows()[0]
      const originBefore = blankWin.blank.favoriteOrigins.get(favId)
      const profB = browser.store.space(spaceB).profileId
      browser.spaces.updateSpace({ type: 'updateSpace', id: spaceA2, profileId: profB })
      let resolvedSpaceId = ''
      browser.inWin(blankWin, () => {
        resolvedSpaceId = browser.spaceOfActiveTab().id
      })
      return {
        originBefore,
        favLiveExists: browser.live.has(favId),
        hasStaleOrigin: blankWin.blank.favoriteOrigins.has(favId),
        resolvedSpaceId,
        expectedHomeId: browser.state.spaces[0].id
      }
    },
    [favTab, spaceA2Id, spaceBId] as const
  )
  expect(favAfterSpaceProfileChange.originBefore).toBe(spaceA2Id)
  expect(favAfterSpaceProfileChange.favLiveExists).toBe(true)
  expect(favAfterSpaceProfileChange.hasStaleOrigin).toBe(false)
  expect(favAfterSpaceProfileChange.resolvedSpaceId).toBe(favAfterSpaceProfileChange.expectedHomeId)

  // 5. Fullscreen tab in Blank Window refuses both single returnTabToSpace and collective returnFromBlank(all) without clearing ownership.
  const fullscreenGuarded = await app.evaluate((_electron, heldId) => {
    const browser = (globalThis as any).arcBrowser
    const blankWin = browser.blankWindows()[0]
    browser.inWin(blankWin, () => {
      browser.activate(heldId, false)
      blankWin.fullscreenTab = browser.live.get(heldId)
      browser.runCommand('returnTabToSpace')
      void browser.dispatch({ type: 'returnFromBlank', all: true })
    })
    const stillHeld = !!browser.blankWindowHolding(heldId)
    const heldCount = blankWin.blank.held.length
    blankWin.fullscreenTab = undefined
    return { stillHeld, heldCount }
  }, tabBlank)
  expect(fullscreenGuarded).toEqual({ stillHeld: true, heldCount: 2 })

  // 6. Dropping a Blank Window tab onto a same-profile Space dot (moveToSpace) clears tabDrag and moves it to that Space; cross-profile Space dot is ignored safely.
  const spaceDotDrop = await app.evaluate(
    (_electron, [heldId, spaceB]) => {
      const browser = (globalThis as any).arcBrowser
      const blankWin = browser.blankWindows()[0]
      const mainWin = browser.mainWindows()[0]
      const profA = browser.state.spaces[0].profileId
      browser.spaces.createSpace({ name: 'SpaceA3', emoji: '✨', color: '#10b981', profileId: profA })
      const spaceA3 = browser.state.spaces.at(-1)

      // Cross-profile drop onto Space B must leave the tab alive in the Blank Window and clear tabDrag.
      browser.inWin(blankWin, () => browser.setTabDrag(heldId))
      browser.inWin(mainWin, () => void browser.dispatch({ type: 'moveToSpace', id: heldId, spaceId: spaceB }))
      const afterCrossProfile = {
        stillHeld: !!browser.blankWindowHolding(heldId),
        liveExists: browser.live.has(heldId),
        dragCleared: blankWin.tabDrag === undefined
      }

      // Same-profile drop onto Space A3 must return the tab to Space A3 and clear tabDrag.
      browser.inWin(blankWin, () => browser.setTabDrag(heldId))
      browser.inWin(mainWin, () => void browser.dispatch({ type: 'moveToSpace', id: heldId, spaceId: spaceA3.id }))
      return {
        afterCrossProfile,
        dragClearedAfterReturn: blankWin.tabDrag === undefined,
        stillHeldAfterReturn: !!browser.blankWindowHolding(heldId),
        inSpaceA3: spaceA3.today.some((item: any) => item.id === heldId)
      }
    },
    [tabBlank, spaceBId] as const
  )
  expect(spaceDotDrop).toEqual({
    afterCrossProfile: { stillHeld: true, liveExists: true, dragCleared: true },
    dragClearedAfterReturn: true,
    stillHeldAfterReturn: false,
    inSpaceA3: true
  })

  // 7. Library in Blank Window hides Spaces tab and space-editor overlay redirects to main window.
  const libraryCheck = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const blankWin = browser.blankWindows()[0]
    const mainWin = browser.mainWindows()[0]
    browser.inWin(blankWin, () => void browser.dispatch({ type: 'overlay', mode: { kind: 'space-editor' } }))
    const result = {
      blankOverlay: blankWin.main.overlayMode.kind,
      mainOverlay: mainWin.main.overlayMode.kind
    }
    browser.inWin(mainWin, () => browser.setOverlay({ kind: 'none' }, false))
    return result
  })
  expect(libraryCheck).toEqual({ blankOverlay: 'none', mainOverlay: 'space-editor' })

  // 8. Closed and archived tabs (including legacy entries without profileId) keep their original profileId even after their space switches profiles.
  const historyIsolation = await app.evaluate(
    (_electron, [spaceB, secretUrl, legacyUrl]) => {
      const browser = (globalThis as any).arcBrowser
      const mainWin = browser.mainWindows()[0]
      const profA = browser.state.spaces[0].profileId
      const profB = browser.store.space(spaceB).profileId
      browser.spaces.createSpace({ name: 'SpaceA4', emoji: '📦', color: '#8b5cf6', profileId: profA })
      const spaceA4 = browser.state.spaces.at(-1)
      let archivedId = ''
      browser.inWin(mainWin, () => {
        browser.spaces.switchSpace(spaceA4.id)
        const tabId = browser.tabs.newTab(secretUrl).id
        browser.tabs.close(tabId)
        archivedId = browser.state.archive[0]?.id ?? ''
      })
      const legacyId = 'legacy-archive-entry'
      browser.state.archive.unshift({ id: legacyId, url: legacyUrl, title: 'Legacy', spaceId: spaceA4.id, archivedAt: Date.now() })
      const archivedProfileId = browser.state.archive.find((entry: any) => entry.id === archivedId)?.profileId
      // Move SpaceA4 to Profile B; freezeSpaceProfile must stamp Profile A on the legacy entry too.
      browser.spaces.updateSpace({ type: 'updateSpace', id: spaceA4.id, profileId: profB })
      const legacyFrozenProfile = browser.state.archive.find((entry: any) => entry.id === legacyId)?.profileId
      // Restore both from archive: both must open in a Profile A space (never SpaceA4 which is now Profile B).
      browser.inWin(mainWin, () => {
        void browser.tabs.restoreArchived(archivedId)
        void browser.tabs.restoreArchived(legacyId)
      })
      const inSpaceA4Now = spaceA4.today.some((item: any) => item.url === secretUrl || item.url === legacyUrl)
      const inProfASpace = browser.state.spaces.some((space: any) => space.profileId === profA && space.today.some((item: any) => item.url === secretUrl))
      const legacyInProfASpace = browser.state.spaces.some((space: any) => space.profileId === profA && space.today.some((item: any) => item.url === legacyUrl))
      return { archivedProfileId, legacyFrozenProfile, expectedProfA: profA, inSpaceA4Now, inProfASpace, legacyInProfASpace }
    },
    [spaceBId, `${base}/profile-a-archived`, `${base}/profile-a-legacy`] as const
  )
  expect(historyIsolation).toEqual({
    archivedProfileId: historyIsolation.expectedProfA,
    legacyFrozenProfile: historyIsolation.expectedProfA,
    expectedProfA: historyIsolation.expectedProfA,
    inSpaceA4Now: false,
    inProfASpace: true,
    legacyInProfASpace: true
  })
})

test('unified invariants: main split stays contiguous after middle-pane detach, restoreArchived rejects mid-dialog profile change, and extensions stay active per window', async () => {
  // 1. Main-window 3-pane split [A, B, C] + D: detaching middle pane B to Blank Window and returning B keeps [A, C] contiguous so dragging D below [A+C] lands at [A, C, D, B].
  const tabD = await openTab('/split-d')
  const tabC = await openTab('/split-c')
  const tabB = await openTab('/split-b')
  const tabA = await openTab('/split-a')
  await app.evaluate(
    (_electron, [a, b, c]) => {
      const browser = (globalThis as any).arcBrowser
      browser.inWin(browser.mainWindows()[0], () => {
        browser.activate(a, false)
        browser.splits.splitWith(b)
        browser.splits.splitWith(c)
      })
    },
    [tabA, tabB, tabC] as const
  )
  await dispatch({ type: 'moveToBlankWindow', id: tabB })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows().length)).toBe(1)

  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.blankWindows()[0], () => void browser.dispatch({ type: 'returnFromBlank' }))
  })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows().length)).toBe(0)

  const orderAfterReturnAndDrag = await app.evaluate(
    (_electron, d) => {
      const browser = (globalThis as any).arcBrowser
      const mainWin = browser.mainWindows()[0]
      let beforeDrag: string[] = []
      let afterDrag: string[] = []
      browser.inWin(mainWin, () => {
        beforeDrag = browser.state.spaces[0].today.map((item: any) => item.id)
        // Dragging D directly below split [A, C] (after = 2) must place D at index 2 before B.
        browser.tabs.move(d, { section: 'today', index: 2 })
        afterDrag = browser.state.spaces[0].today.map((item: any) => item.id)
      })
      return { beforeDrag, afterDrag }
    },
    tabD
  )
  expect(orderAfterReturnAndDrag).toEqual({
    beforeDrag: [tabA, tabC, tabB, tabD],
    afterDrag: [tabA, tabC, tabD, tabB]
  })

  // 2. Closing a detached Today tab in Blank Window while origin Space still has an active split [A, C] removes it cleanly from originSpace.today and archives it once.
  await dispatch({ type: 'moveToBlankWindow', id: tabB })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows().length)).toBe(1)
  const afterCloseInBlank = await app.evaluate(
    (_electron, [a, b, c, d]) => {
      const browser = (globalThis as any).arcBrowser
      const blankWin = browser.blankWindows()[0]
      const archiveBefore = browser.state.archive.length
      browser.inWin(blankWin, () => void browser.dispatch({ type: 'close', id: b }))
      return {
        todayIds: browser.state.spaces[0].today.map((item: any) => item.id),
        expectedToday: [a, c, d],
        archivedDelta: browser.state.archive.length - archiveBefore
      }
    },
    [tabA, tabB, tabC, tabD] as const
  )
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows().length)).toBe(0)
  expect(afterCloseInBlank).toEqual({
    todayIds: afterCloseInBlank.expectedToday,
    expectedToday: afterCloseInBlank.expectedToday,
    archivedDelta: 1
  })

  // 3. Extensions per-window active reconciliation: background addTab emits 0 activations, tab switches emit real tabs.onActivated + active-tab-changed, currentWindow query returns 1 tab, and Little Window close never throws.
  const tabBlankExt = await openTab('/ext-blank')
  await dispatch({ type: 'moveToBlankWindow', id: tabBlankExt })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows().length)).toBe(1)

  const extState = await app.evaluate(
    (_electron, [mainActiveId, blankActiveId, bgUrl, littleUrl]) => {
      const browser = (globalThis as any).arcBrowser
      const mainWin = browser.mainWindows()[0]
      const blankWin = browser.blankWindows()[0]
      const profileId = browser.state.spaces[0].profileId
      const ext = browser.extensions.byProfile.get(profileId)?.library
      const store = ext?.ctx?.store
      const router = ext?.ctx?.router
      const broadcasted: { tabId: number; windowId: number }[] = []
      const activeChanged: number[] = []
      const origBroadcast = router.broadcastEvent.bind(router)
      router.broadcastEvent = (name: string, ...args: any[]) => {
        if (name === 'tabs.onActivated' && args[0]) broadcasted.push(args[0])
        return origBroadcast(name, ...args)
      }
      const onActiveChanged = (wc: any) => activeChanged.push(wc.id)
      store.on('active-tab-changed', onActiveChanged)

      let bgId = ''
      let afterBgAdd: any
      let afterSwitches: any
      let afterExtActivate: any
      let queryCounts: any
      try {
        browser.inWin(mainWin, () => {
          browser.activate(mainActiveId, false)
        })
        broadcasted.length = 0
        activeChanged.length = 0

        browser.inWin(mainWin, () => {
          const bgItem = browser.tabs.newTab(bgUrl, { activate: false })
          bgId = bgItem.id
          browser.liveFor(bgItem)
        })
        const mainWc = browser.live.get(mainActiveId)?.wc
        const blankWc = browser.live.get(blankActiveId)?.wc
        const bgWc = browser.live.get(bgId)?.wc
        const getDetails = (wc: any) => (ext && wc ? ext.api.tabs.getTabDetails(wc) : undefined)
        afterBgAdd = {
          mainActive: getDetails(mainWc)?.active,
          mainWinMatch: getDetails(mainWc)?.windowId === mainWin.main.win.id,
          blankActive: getDetails(blankWc)?.active,
          blankWinMatch: getDetails(blankWc)?.windowId === blankWin.main.win.id,
          bgActive: getDetails(bgWc)?.active,
          bgBroadcastCount: broadcasted.length
        }

        // Switching loaded tabs mainActive -> bg -> mainActive must emit real tabs.onActivated + active-tab-changed each time.
        browser.inWin(mainWin, () => browser.activate(bgId, false))
        browser.inWin(mainWin, () => browser.activate(mainActiveId, false))
        afterSwitches = {
          broadcastIds: broadcasted.map((ev) => ev.tabId),
          expectedBroadcastIds: [bgWc.id, mainWc.id],
          activeChangedIds: [...activeChanged],
          blankStillActive: getDetails(blankWc)?.active
        }

        // Simulate extension-initiated chrome.tabs.update(bgWc.id, { active: true }) calling api.tabs.onActivated directly.
        ext.api.tabs.onActivated(bgWc.id)
        afterExtActivate = {
          mainActive: getDetails(mainWc)?.active,
          blankActive: getDetails(blankWc)?.active,
          bgActive: getDetails(bgWc)?.active,
          bgWinMatch: getDetails(bgWc)?.windowId === mainWin.main.win.id
        }

        // Real router handler for chrome.tabs.query({ active: true, currentWindow: true }) must return exactly 1 tab for the queried window.
        store.lastFocusedWindowId = mainWin.main.win.id
        const queryHandler = router.getHandler('tabs.query').callback
        queryCounts = {
          allActive: queryHandler({ type: 'service-worker' }, { active: true }).length,
          currentMain: queryHandler({ type: 'service-worker' }, { active: true, currentWindow: true }).map((t: any) => t.id),
          expectedMain: [bgWc.id],
          currentBlankFrame: queryHandler({ type: 'frame', sender: blankWc }, { active: true, currentWindow: true }).map((t: any) => t.id),
          expectedBlank: [blankWc.id]
        }
      } finally {
        router.broadcastEvent = origBroadcast
        store.off('active-tab-changed', onActiveChanged)
      }

      // Opening and closing a Little Window + reconciling must never throw on destroyed BaseWindow.id.
      const little = browser.openLittle(littleUrl, profileId)
      little.discard()
      browser.extensions.reconcile(profileId)
      return { hasExt: !!ext && !!store, afterBgAdd, afterSwitches, afterExtActivate, queryCounts }
    },
    [tabD, tabBlankExt, `${base}/ext-bg`, `${base}/ext-little`] as const
  )
  expect(extState).toEqual({
    hasExt: true,
    afterBgAdd: { mainActive: true, mainWinMatch: true, blankActive: true, blankWinMatch: true, bgActive: false, bgBroadcastCount: 0 },
    afterSwitches: {
      broadcastIds: extState.afterSwitches.expectedBroadcastIds,
      expectedBroadcastIds: extState.afterSwitches.expectedBroadcastIds,
      activeChangedIds: extState.afterSwitches.expectedBroadcastIds,
      blankStillActive: true
    },
    afterExtActivate: { mainActive: false, blankActive: true, bgActive: true, bgWinMatch: true },
    queryCounts: {
      allActive: 2,
      currentMain: extState.queryCounts.expectedMain,
      expectedMain: extState.queryCounts.expectedMain,
      currentBlankFrame: extState.queryCounts.expectedBlank,
      expectedBlank: extState.queryCounts.expectedBlank
    }
  })

  // 4. restoreArchived: refuses mid-dialog profile change, freezes legacy entries on deleteSpace, and still asks when an archived entry's deleted profile differs from the sole remaining profile.
  const restoreRace = await app.evaluate(
    async (_electron, [orphanUrl, zeroSpaceUrl, singleRemainingUrl, deletedSpaceLegacyUrl]) => {
      const browser = (globalThis as any).arcBrowser
      const mainWin = browser.mainWindows()[0]
      const profA = browser.state.spaces[0].profileId
      browser.spaces.createSpace({ name: 'TargetSpace', emoji: '🎯', color: '#14b8a6', profileId: profA })
      const targetSpace = browser.state.spaces.at(-1)
      browser.spaces.createSpace({ name: 'SpaceToDelete', emoji: '🗑️', color: '#64748b', profileId: profA })
      const spaceToDelete = browser.state.spaces.at(-1)
      browser.spaces.createSpace({ name: 'OtherProfSpace', emoji: '🛡️', color: '#f97316', newProfile: true })
      const otherProfSpace = browser.state.spaces.at(-1)
      const profB = otherProfSpace.profileId

      // Legacy entry in SpaceToDelete (without profileId) must freeze profA before deleteSpace removes SpaceToDelete.
      const legacyDeletedSpaceId = 'archived-legacy-deleted-space'
      browser.state.archive.unshift({
        id: legacyDeletedSpaceId,
        url: deletedSpaceLegacyUrl,
        title: 'LegacyDeletedSpace',
        spaceId: spaceToDelete.id,
        archivedAt: Date.now()
      })
      browser.spaces.deleteSpace(spaceToDelete.id)
      const frozenProfileAfterDelete = browser.state.archive.find((entry: any) => entry.id === legacyDeletedSpaceId)?.profileId

      // Archive entry whose profile exists (profEmpty) but has 0 spaces: must stay archived without opening.
      const profEmptyId = 'prof-empty-zero-spaces'
      browser.state.profiles.push({ id: profEmptyId, name: 'EmptyProf', favorites: [] })
      const zeroEntryId = 'archived-zero-spaces'
      browser.state.archive.unshift({ id: zeroEntryId, url: zeroSpaceUrl, title: 'Zero', spaceId: 'missing-space-0', profileId: profEmptyId, archivedAt: Date.now() })
      browser.inWin(mainWin, () => void browser.tabs.restoreArchived(zeroEntryId))
      const zeroKept = browser.state.archive.some((entry: any) => entry.id === zeroEntryId)
      const zeroOpenedAnywhere = browser.state.spaces.some((space: any) => space.today.some((item: any) => item.url === zeroSpaceUrl))

      // Archive entry from a deleted profile: ask() pauses while targetSpace switches from Profile A to Profile B, then confirms.
      const orphanId = 'archived-deleted-profile'
      browser.state.archive.unshift({ id: orphanId, url: orphanUrl, title: 'Orphan', spaceId: 'deleted-space', profileId: 'deleted-profile', archivedAt: Date.now() })
      const originalAsk = browser.ask.bind(browser)
      let resolveAsk!: (value: boolean) => void
      let askCalls = 0
      browser.ask = () => {
        askCalls++
        return new Promise<boolean>((resolve) => {
          resolveAsk = resolve
        })
      }
      let restorePromise: Promise<void> | undefined
      let singleRemainingAskCalls = 0
      let singleRemainingKept = false
      try {
        browser.inWin(mainWin, () => {
          browser.spaces.switchSpace(targetSpace.id)
          restorePromise = browser.tabs.restoreArchived(orphanId)
        })
        // Mid-dialog: targetSpace changes profile from Profile A to Profile B!
        browser.spaces.updateSpace({ type: 'updateSpace', id: targetSpace.id, profileId: profB })
        resolveAsk(true)
        await restorePromise

        // Even when only 1 profile remains, an archived entry carrying an explicit deleted profileId must still prompt instead of silently opening.
        browser.state.profiles = browser.state.profiles.filter((profile: any) => profile.id === profB)
        browser.state.spaces = browser.state.spaces.filter((space: any) => space.profileId === profB)
        const singleId = 'archived-deleted-with-single-left'
        browser.state.archive.unshift({
          id: singleId,
          url: singleRemainingUrl,
          title: 'DeletedProfSingle',
          spaceId: 'gone-space',
          profileId: profA,
          archivedAt: Date.now()
        })
        askCalls = 0
        browser.inWin(mainWin, () => {
          browser.spaces.switchSpace(otherProfSpace.id)
          restorePromise = browser.tabs.restoreArchived(singleId)
        })
        singleRemainingAskCalls = askCalls
        resolveAsk(false)
        await restorePromise
        singleRemainingKept = browser.state.archive.some((entry: any) => entry.id === singleId)
      } finally {
        browser.ask = originalAsk
      }
      return {
        frozenProfileAfterDelete,
        expectedProfA: profA,
        zeroKept,
        zeroOpenedAnywhere,
        orphanKept: browser.state.archive.some((entry: any) => entry.id === orphanId),
        orphanOpenedInTarget: targetSpace.today.some((item: any) => item.url === orphanUrl),
        orphanOpenedAnywhere: browser.state.spaces.some((space: any) => space.today.some((item: any) => item.url === orphanUrl)),
        singleRemainingAskCalls,
        singleRemainingKept,
        singleRemainingOpened: otherProfSpace.today.some((item: any) => item.url === singleRemainingUrl)
      }
    },
    [`${base}/orphan-race`, `${base}/zero-space-prof`, `${base}/single-remaining-prof`, `${base}/deleted-space-legacy`] as const
  )
  expect(restoreRace).toEqual({
    frozenProfileAfterDelete: restoreRace.expectedProfA,
    expectedProfA: restoreRace.expectedProfA,
    zeroKept: true,
    zeroOpenedAnywhere: false,
    orphanKept: true,
    orphanOpenedInTarget: false,
    orphanOpenedAnywhere: false,
    singleRemainingAskCalls: 1,
    singleRemainingKept: true,
    singleRemainingOpened: false
  })
})

test('Blank Window edge fixes: replacement tab emits tabs.onActivated, cross-Space pinned Today drop lands in Space B, canvas survives profile change, and second main window split layout refreshes', async () => {
  const tabA = await openTab('/edge-a')
  const tabB = await openTab('/edge-b')
  const tabPin = await openTab('/edge-pin')

  // 1. Two main windows showing the same split with tabA selected: detaching tabB refreshes both main windows' layouts.
  await dispatch({ type: 'activate', id: tabA })
  await dispatch({ type: 'splitWith', id: tabB })
  await dispatch({ type: 'activate', id: tabA })
  await expect.poll(async () => (await state()).layout.views.length).toBe(2)
  await app.evaluate(() => (globalThis as any).arcBrowser.openNewWindow())
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.mainWindows().length)).toBe(2)
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.mainWindows()[1].main.win.isVisible())).toBe(true)

  const secondMainRefresh = await app.evaluate((_electron, [idA, idB]) => {
    const browser = (globalThis as any).arcBrowser
    const [win1, win2] = browser.mainWindows()
    browser.inWin(win1, () => browser.activate(idA, false))
    browser.inWin(win2, () => {
      browser.activate(idA, false)
      browser.splits.splitWith(idB)
      browser.activate(idA, false)
    })
    const hadBefore = win2.layout.views.some((pane: any) => pane.id === idB)
    browser.inWin(win1, () => void browser.dispatch({ type: 'moveToBlankWindow', id: idB }))
    const hasAfter = win2.layout.views.some((pane: any) => pane.id === idB)
    win2.main.win.close()
    return { hadBefore, hasAfter }
  }, [tabA, tabB] as const)
  expect(secondMainRefresh).toEqual({ hadBefore: true, hasAfter: false })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.mainWindows().length)).toBe(1)

  // 2. Transferring/returning active tab from a 2-tab Blank Window emits tabs.onActivated for the replacement tab in the source Blank Window.
  const tabC = await app.evaluate((_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    const mainWin = browser.mainWindows()[0]
    let id = ''
    browser.inWin(mainWin, () => {
      id = browser.tabs.newTab(url).id
    })
    return id
  }, `${base}/edge-c`)
  const blankActivation = await app.evaluate((_electron, [idB, idC]) => {
    const browser = (globalThis as any).arcBrowser
    const blankWin = browser.blankWindows()[0]
    browser.inWin(blankWin, () => void browser.dispatch({ type: 'move', id: idC, to: { section: 'today', index: 0 } }))
    const profileId = browser.state.spaces[0].profileId
    const ext = browser.extensions.byProfile.get(profileId)?.library
    const router = ext?.ctx?.router
    const broadcasted: { tabId: number; windowId: number }[] = []
    const origBroadcast = router.broadcastEvent.bind(router)
    router.broadcastEvent = (name: string, ...args: any[]) => {
      if (name === 'tabs.onActivated' && args[0]) broadcasted.push(args[0])
      return origBroadcast(name, ...args)
    }
    const wcB = browser.live.get(idB).wc.id
    const blankWinId = blankWin.main.win.id
    try {
      browser.inWin(blankWin, () => void browser.dispatch({ type: 'returnFromBlank', id: idC }))
    } finally {
      router.broadcastEvent = origBroadcast
    }
    return {
      emittedForReplacement: broadcasted.some((entry) => entry.tabId === wcB && entry.windowId === blankWinId),
      blankActive: blankWin.blank.activeItemId
    }
  }, [tabB, tabC] as const)
  expect(blankActivation).toEqual({ emittedForReplacement: true, blankActive: tabB })

  // 3. Dropping a held pinned tab from Space A onto same-profile Space B's Today section moves it to Space B Today.
  const pinnedDrop = await app.evaluate((_electron, idPin) => {
    const browser = (globalThis as any).arcBrowser
    const mainWin = browser.mainWindows()[0]
    const spaceA = browser.state.spaces[0]
    browser.inWin(mainWin, () => browser.tabs.togglePin(idPin))
    browser.inWin(mainWin, () => void browser.dispatch({ type: 'moveToBlankWindow', id: idPin }))
    browser.spaces.createSpace({ name: 'SameProfB', emoji: '🧪', color: '#0ea5e9', profileId: spaceA.profileId })
    const spaceB = browser.state.spaces.at(-1)
    browser.inWin(mainWin, () => {
      browser.spaces.switchSpace(spaceB.id)
      void browser.dispatch({ type: 'move', id: idPin, to: { section: 'today', index: 0 } })
    })
    return {
      inSpaceBToday: spaceB.today.some((item: any) => item.id === idPin),
      inSpaceAPinned: spaceA.pinned.some((node: any) => node.kind === 'tab' && node.id === idPin),
      activeSpaceId: browser.state.activeSpaceId,
      expectedSpaceB: spaceB.id
    }
  }, tabPin)
  expect(pinnedDrop).toEqual({
    inSpaceBToday: true,
    inSpaceAPinned: false,
    activeSpaceId: pinnedDrop.expectedSpaceB,
    expectedSpaceB: pinnedDrop.expectedSpaceB
  })

  // 4. Changing a Space's profile keeps an active Canvas selected.
  const canvasKept = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const mainWin = browser.mainWindows()[0]
    const spaceB = browser.state.spaces.at(-1)
    browser.spaces.createSpace({ name: 'OtherProfCanvas', emoji: '🎨', color: '#10b981', newProfile: true })
    const otherProfId = browser.state.spaces.at(-1).profileId
    let canvasId = ''
    browser.inWin(mainWin, () => {
      browser.spaces.switchSpace(spaceB.id)
      canvasId = browser.canvases.create(spaceB, 'KeepMe').id
      browser.activate(canvasId, false)
    })
    browser.spaces.updateSpace({ type: 'updateSpace', id: spaceB.id, profileId: otherProfId })
    return { activeItemId: spaceB.activeItemId, canvasId }
  })
  expect(canvasKept.activeItemId).toBe(canvasKept.canvasId)

  // 5. Configured shortcut bound to Ctrl/Cmd+O wins over Blank Window's default return shortcut.
  const customShortcut = await app.evaluate((_electron, idB) => {
    const browser = (globalThis as any).arcBrowser
    const blankWin = browser.blankWindows()[0]
    const mac = process.platform === 'darwin'
    browser.state.settings.shortcuts = { ...browser.state.settings.shortcuts, closeTab: [mac ? 'Cmd+O' : 'Ctrl+O'] }
    const archiveBefore = browser.state.archive.length
    browser.inWin(blankWin, () => {
      browser.handleInput(
        { preventDefault() {} },
        { type: 'keyDown', key: 'o', code: 'KeyO', control: !mac, meta: mac, alt: false, shift: false }
      )
    })
    return {
      archivedDelta: browser.state.archive.length - archiveBefore,
      stillInToday: browser.state.spaces[0].today.some((item: any) => item.id === idB)
    }
  }, tabB)
  expect(customShortcut).toEqual({ archivedDelta: 1, stillInToday: false })
})
