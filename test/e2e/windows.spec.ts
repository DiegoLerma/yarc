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
  await chooseFromCapturedMenu('detachMenu', 'Open in New Window')

  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(2)
  await expect.poll(() => whereShown(detachedTab)).toEqual(['none', 'live'])
  await expect.poll(() => whereShown(firstTab)).toEqual(['live', 'none'])

  const preserved = await app.evaluate(
    async (_electron, id) => {
      const tab = (globalThis as any).arcBrowser.live.get(id)
      const [draft, scrollY] = await tab.wc.mainFrame.executeJavaScript(`[document.getElementById('draft')?.value, window.scrollY]`)
      return { wcId: tab.wc.id, draft, scrollY, overlay: (globalThis as any).arcBrowser.wins[1].main.overlayMode.kind }
    },
    detachedTab
  )
  expect(preserved.wcId).toBe(wcIdBefore)
  expect(preserved.draft).toBe('unsaved-note')
  expect(preserved.scrollY).toBeGreaterThan(500)
  expect(preserved.overlay).toBe('none')

  // Refocusing the origin window must not steal the detached tab back.
  await app.evaluate(() => (globalThis as any).arcBrowser.wins[0].main.win.focus())
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow() === (globalThis as any).arcBrowser.wins[0].main.win)).toBe(true)
  expect(await whereShown(detachedTab)).toEqual(['none', 'live'])
  expect(await whereShown(firstTab)).toEqual(['live', 'none'])

  await restart()

  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(2)
  await expect.poll(() => whereShown(detachedTab)).toEqual(['none', 'live'])
  await expect.poll(() => whereShown(firstTab)).toEqual(['live', 'none'])
})

test('Open Tab in New Window detaches a split pane (active or hidden) while keeping its partner live, and detaching a background tab leaves the origin active tab untouched', async () => {
  const left = await openTab('/split-left')
  const right = await openTab('/split-right')
  await dispatch({ type: 'splitWith', id: left })
  await expect.poll(() => whereShown(left)).toEqual(['live'])
  await expect.poll(() => whereShown(right)).toEqual(['live'])

  await captureNextMenu('splitDetachMenu')
  await dispatch({ type: 'splitMenu', id: right, x: 100, y: 100 })
  await chooseFromCapturedMenu('splitDetachMenu', 'Open Tab in New Window')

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
  await chooseFromCapturedMenu('hiddenSplitMenu', 'Open in New Window')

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
  await bar.locator('.command input').fill('Open Tab in New Window')
  await bar.getByText('Open Tab in New Window').first().click()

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
  const enabledInFs = await app.evaluate(() => (globalThis as any).fsMenu.items.find((item: Electron.MenuItem) => item.label === 'Open in New Window').enabled)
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
  await chooseFromCapturedMenu('canvasBgMenu', 'Open in New Window')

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

  // Position window 0 over the current pointer: tabDragOut must clear drag state without opening a window.
  await app.evaluate(({ screen }) => {
    const browser = (globalThis as any).arcBrowser
    const cursor = screen.getCursorScreenPoint()
    const area = screen.getDisplayNearestPoint(cursor).workArea
    const width = Math.min(620, area.width)
    const height = Math.min(460, area.height)
    const x = Math.round(Math.min(Math.max(cursor.x - width / 2, area.x), area.x + area.width - width))
    const y = Math.round(Math.min(Math.max(cursor.y - height / 2, area.y), area.y + area.height - height))
    browser.wins[0].main.win.setBounds({ x, y, width, height })
  })
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[0], () => {
      void browser.dispatch({ type: 'tabDrag', id })
      void browser.dispatch({ type: 'tabDragOut', id })
    })
  }, dragged)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(1)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.wins[0].tabDrag)).toBeUndefined()

  // Move window 0 away from the pointer so cursor is outside the 28px margin.
  const movedAway = await app.evaluate(({ screen }) => {
    const browser = (globalThis as any).arcBrowser
    const cursor = screen.getCursorScreenPoint()
    const area = screen.getDisplayNearestPoint(cursor).workArea
    const width = 540
    const height = 400
    const candidates = [
      { x: area.x + area.width - width - 10, y: area.y + area.height - height - 10 },
      { x: area.x + 10, y: area.y + 10 },
      { x: area.x + area.width - width - 10, y: area.y + 10 },
      { x: area.x + 10, y: area.y + area.height - height - 10 }
    ]
    const spot = candidates.find(
      (point) => cursor.x < point.x - 40 || cursor.x > point.x + width + 40 || cursor.y < point.y - 40 || cursor.y > point.y + height + 40
    )
    if (!spot) return false
    browser.wins[0].main.win.setBounds({ x: spot.x, y: spot.y, width, height })
    return true
  })
  expect(movedAway).toBe(true)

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
})
