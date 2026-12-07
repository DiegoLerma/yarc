import { expect, test } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PinnedFolder } from '../../src/shared/types'
import {
  answerSaveDialogWith,
  app,
  base,
  captureNextMenu,
  capturedMenuLabels,
  chooseFromCapturedMenu,
  dispatch,
  downloadsGoToNewFolder,
  openTab,
  overlay,
  pageWithUrl,
  restart,
  scratchFolder,
  serveFeed,
  sidebar,
  space,
  state,
  useApp
} from './app'

useApp()

test('a link that opens in a new window opens as a new tab at the top of Today', async () => {
  await openTab('/one')

  await (await pageWithUrl('/one')).locator('#blank').click()

  await expect.poll(async () => (await space()).today[0]?.url).toBe(`${base}/child-of-one`)
  await expect.poll(async () => (await space()).activeItemId).toBe((await space()).today[0].id)
})

test('a pinned tab remembers its address, and closing it goes back there', async () => {
  const id = await openTab('/one')
  await dispatch({ type: 'togglePin', id })
  await (await pageWithUrl('/one')).locator('#same').click()
  await expect.poll(async () => (await state()).live[id]?.url).toBe(`${base}/next-one`)
  await expect((await sidebar()).locator('.row .slash')).toHaveCount(1)

  await dispatch({ type: 'close', id })

  const pinned = (await space()).pinned.find((node) => node.id === id)
  expect(pinned?.kind === 'tab' && pinned.url).toBe(`${base}/one`)
  expect((await state()).live[id]).toBeUndefined()
})

test("a live folder fills itself from a site's feed, follows it on refresh, and takes its tabs with it when deleted", async () => {
  const folder = async () => (await space()).pinned.find((node): node is PinnedFolder => node.kind === 'folder' && !!node.live)
  const posts = async () => (await folder())?.children.map((child) => (child.kind === 'tab' ? child.savedTitle : child.kind))
  serveFeed(['a', 'b'])

  await dispatch({ type: 'saveLiveFolder', name: '', source: { kind: 'feed', url: `${base}/blog` } })

  await expect.poll(posts).toEqual(['Post a', 'Post b'])
  expect((await folder())?.name).toBe('127.0.0.1')
  await expect((await sidebar()).locator('.row', { hasText: 'Post b' })).toBeVisible()

  const firstPost = (await folder())!.children[0]
  serveFeed(['c', 'a'])
  await dispatch({ type: 'refreshLiveFolder', id: (await folder())!.id })

  await expect.poll(posts).toEqual(['Post c', 'Post a'])
  expect((await folder())!.children[1].id, 'a post still in the feed keeps its tab').toBe(firstPost.id)

  await dispatch({ type: 'deleteFolder', id: (await folder())!.id })

  expect(await folder()).toBeUndefined()
  expect((await space()).pinned.some((node) => node.id === firstPost.id)).toBe(false)
})

test('closing a Today tab archives it, and it can be reopened', async () => {
  const id = await openTab('/left')

  await dispatch({ type: 'close', id })

  expect((await space()).today.some((tab) => tab.id === id)).toBe(false)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.store.state.archive[0].url)).toBe(`${base}/left`)

  await dispatch({ type: 'reopenClosed' })

  await expect.poll(async () => (await space()).today[0]?.url).toBe(`${base}/left`)
})

test('find in page counts the matches', async () => {
  await openTab('/findpage')

  await dispatch({ type: 'overlay', mode: { kind: 'find' } })
  await (await overlay()).locator('.findbar input').fill('findme')

  await expect((await overlay()).locator('.findbar .count')).toHaveText(/\/3$/)
})

test('letting go of Ctrl after a few Ctrl+Tabs selects the tab the switcher shows', async () => {
  // Chromium drops a view's key-ups after a key-down the browser handled: once the overlay had
  // handled a Ctrl+Tab, releasing Ctrl never arrived and the switcher stayed open.
  // A page still loading takes the keyboard when it finishes, which would close the switcher: openTab waits for each.
  for (const path of ['/switch-a', '/switch-b', '/switch-c']) await openTab(path)
  const key = (view: 'page' | 'overlay', type: 'keyDown' | 'keyUp', keyCode: string, modifiers: string[]) =>
    app.evaluate(
      (_electron, [view, type, keyCode, modifiers]) => {
        const browser = (globalThis as any).arcBrowser
        const wc = view === 'page' ? browser.activeTab().wc : browser.window.overlay.webContents
        wc.sendInputEvent({ type, keyCode, modifiers })
      },
      [view, type, keyCode, modifiers] as const
    )
  const switcher = () => app.evaluate(() => (globalThis as any).arcBrowser.cur.switcher as { order: string[]; index: number } | undefined)

  await key('page', 'keyDown', 'Tab', ['control'])
  await expect.poll(async () => (await switcher())?.index).toBe(1)
  // The overlay has the keyboard now: the next Tab is the one it handles.
  await key('overlay', 'keyDown', 'Tab', ['control'])
  await expect.poll(async () => (await switcher())?.index).toBe(2)
  const { order, index } = (await switcher())!
  await key('overlay', 'keyUp', 'Control', [])

  await expect.poll(switcher).toBeUndefined()
  expect((await space()).activeItemId).toBe(order[index])
})

test('a finished download can be dragged out of the Downloads panel as its file', async () => {
  const folder = await downloadsGoToNewFolder()
  await openTab('/download-from-here')
  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.activeTab().wc.downloadURL(url), `${base}/report.txt`)
  await expect.poll(async () => (await state()).downloads[0]?.state).toBe('completed')
  const file = (await state()).downloads[0].path
  expect(file).toBe(join(folder, 'report.txt'))
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'downloads' } })
  const row = (await overlay()).locator('.lib-row', { hasText: 'report.txt' })
  await expect(row).toHaveAttribute('draggable', 'true')
  // A test can't make a real drag out of the window, so keep the one main starts.
  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.window.overlay.webContents.startDrag = (item: Electron.Item) => {
      ;(globalThis as any).dragged = { file: item.file, icon: typeof item.icon !== 'string' && !item.icon.isEmpty() }
    }
  })

  // Main ignores a drag until the file's icon, fetched when the download finished, is ready: so drag until it starts one.
  await expect
    .poll(async () => {
      await row.dispatchEvent('dragstart')
      return app.evaluate(() => (globalThis as any).dragged)
    })
    .toEqual({ file, icon: true })
})

test('a page cannot make itself an area that drags the window', async () => {
  // Like Linear's web app: a page-sized `-webkit-app-region: drag` would otherwise swallow
  // every click over the page, including on the overlay panels above it.
  const html = '<div id="d" style="-webkit-app-region: drag !important; position: fixed; inset: 0">drag me</div>'

  await dispatch({ type: 'open', url: `data:text/html,${encodeURIComponent(html)}`, where: 'tab' })

  const page = await pageWithUrl('data:text/html')
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.getElementById('d')!).getPropertyValue('-webkit-app-region'))).toBe('no-drag')
})

test('Whole Page captures the full length of a page, past what is on screen', async () => {
  await openTab(`data:text/html,${encodeURIComponent('<!doctype html><title>Long page</title><body style="margin:0"><div style="height:3000px;background:linear-gradient(red,blue)"></div>')}`)

  const size = await app.evaluate(async ({ clipboard, nativeImage }) => {
    const browser = (globalThis as any).arcBrowser
    const tab = browser.activeTab()
    clipboard.clear()
    await browser.canvases.capture(tab, { x: 0, y: 0, width: 10, height: 10 }, 'copy', true)
    const png = await (await clipboard.read())[0].getType('image/png')
    return { image: nativeImage.createFromBuffer(Buffer.from(await png.arrayBuffer())).getSize(), view: tab.view.getBounds(), attached: tab.wc.debugger.isAttached() }
  })

  expect(size.image.height).toBeGreaterThan(size.view.height)
  expect(size.image.height / size.image.width).toBeGreaterThan(2)
  expect(size.attached, 'the debugger it borrows is let go').toBe(false)
})

test('the menu of a page offers to print it, saves it to a file and shows its source in a new tab, which it still shows after a restart', async () => {
  await openTab('/page-menu')
  const page = await pageWithUrl('/page-menu')
  const savedTo = join(scratchFolder(), 'page.html')
  await answerSaveDialogWith(savedTo)
  await captureNextMenu('saveMenu')
  await page.mouse.click(600, 400, { button: 'right' })
  expect(await capturedMenuLabels('saveMenu')).toEqual(expect.arrayContaining(['Save Page As…', 'Print…', 'View Page Source']))

  await chooseFromCapturedMenu('saveMenu', 'Save Page As…')

  await expect.poll(() => existsSync(savedTo) && readFileSync(savedTo, 'utf8')).toContain('page-menu')

  await captureNextMenu('sourceMenu')
  await page.mouse.click(600, 400, { button: 'right' })
  await capturedMenuLabels('sourceMenu')

  await chooseFromCapturedMenu('sourceMenu', 'View Page Source')

  const sourceTab = async () => {
    const { live } = await state()
    return (await space()).today.find((tab) => live[tab.id]?.title === `view-source:${base.replace('http://', '')}/page-menu` && live[tab.id]?.loading === false)
  }
  await expect.poll(sourceTab, { message: 'a new tab has loaded the page’s source' }).toBeTruthy()
  expect((await sourceTab())!.url, 'the tab keeps the source’s address once Chromium reports the navigation').toBe(`view-source:${base}/page-menu`)

  await restart()

  expect((await space()).today.map((tab) => tab.url)).toContain(`view-source:${base}/page-menu`)
})

test('a page that can’t be reached says so where the page would be, and Try Again shows it once the site is back', async () => {
  await openTab('/down-once')
  const problem = (await sidebar()).getByRole('alert')
  await expect(problem.getByRole('heading')).toHaveText('Can’t reach 127.0.0.1')

  await problem.getByRole('button', { name: 'Try Again' }).click()

  await expect((await pageWithUrl('/down-once')).locator('h1')).toHaveText('down-once')
  await expect(problem).toHaveCount(0)
})

test('a site that can’t be found says so, and going to a page that works shows that page', async () => {
  await openTab('http://nowhere.test/')
  const problem = (await sidebar()).getByRole('alert')
  await expect(problem.getByRole('heading')).toHaveText('Can’t find nowhere.test')

  await dispatch({ type: 'open', url: `${base}/one`, where: 'current' })

  await expect((await pageWithUrl('/one')).locator('h1')).toHaveText('one')
  await expect(problem).toHaveCount(0)
})

test('a page that crashed says so where it was, and Reload brings it back', async () => {
  const id = await openTab('/one')
  // The page's process is ended from outside: on the Linux runner neither forcefullyCrashRenderer nor chrome://crash took the page down.
  await app.evaluate((_electron, tabId) => void process.kill((globalThis as any).arcBrowser.live.get(tabId).wc.getOSProcessId(), 'SIGKILL'), id)
  const seenByYarc = () =>
    app.evaluate((_electron, tabId) => {
      const tab = (globalThis as any).arcBrowser.live.get(tabId)
      return tab ? `page crashed: ${tab.wc.isCrashed()}, noticed: ${tab.crashed}, says: ${tab.problem?.kind}` : 'the tab is no longer loaded'
    }, id)
  await expect.poll(seenByYarc, 'YARC notices that the page crashed').toBe('page crashed: true, noticed: true, says: crashed')
  const problem = (await sidebar()).getByRole('alert')
  await expect(problem.getByRole('heading')).toHaveText('This page stopped working')

  await problem.getByRole('button', { name: 'Reload' }).click()

  await expect(problem).toHaveCount(0)
  await expect((await pageWithUrl('/one')).locator('h1')).toHaveText('one')
})

test('a tab whose address can’t be an address says the site can’t be found', async () => {
  await app.evaluate(() => void (globalThis as any).arcBrowser.tabs.newTab('https://['))

  await expect((await sidebar()).getByRole('alert').getByRole('heading')).toHaveText('Can’t find the site')
})

const typeInTab = (tabId: string, text: string) =>
  app.evaluate(
    (_electron, [id, value]) => {
      const wc = (globalThis as any).arcBrowser.live.get(id).wc
      for (const char of value) {
        wc.sendInputEvent({ type: 'keyDown', keyCode: char })
        wc.sendInputEvent({ type: 'char', keyCode: char })
        wc.sendInputEvent({ type: 'keyUp', keyCode: char })
      }
    },
    [tabId, text] as const
  )

const pressSpaceInTab = (tabId: string) =>
  app.evaluate((_electron, id) => {
    const wc = (globalThis as any).arcBrowser.live.get(id).wc
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Space' })
    wc.sendInputEvent({ type: 'char', keyCode: ' ' })
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Space' })
  }, tabId)

test('a tab put to sleep wakes with its back history, scroll position, and no duplicate history visit', async () => {
  const sleeper = await openTab('/tall-first')
  await (await pageWithUrl('/tall-first')).locator('#next').click()
  const second = await pageWithUrl('/tall-next')
  await expect(second.locator('h1')).toHaveText('tall-next')
  const beforeScrollState = await app.evaluate((_electron, tabId) => {
    const tab = (globalThis as any).arcBrowser.live.get(tabId)
    const entries = tab.wc.navigationHistory.getAllEntries()
    return entries[tab.wc.navigationHistory.getActiveIndex()]?.pageState ?? ''
  }, sleeper)
  await second.evaluate(() => window.scrollTo(0, 700))
  await expect.poll(() => second.evaluate(() => window.scrollY)).toBe(700)

  const visitsBefore = await app.evaluate((_electron, targetUrl) => {
    const browser = (globalThis as any).arcBrowser
    const history = browser.profiles.get(browser.space.profileId).history
    const row = history.search(targetUrl).find((entry: { url: string }) => entry.url === targetUrl)
    return row?.visitCount ?? 0
  }, `${base}/tall-next`)
  expect(visitsBefore).toBe(1)

  // Chromium commits scroll into NavigationEntry.pageState on an interval; wait until it commits before hiding.
  await expect
    .poll(
      () =>
        app.evaluate(
          (_electron, [tabId, prior]) => {
            const tab = (globalThis as any).arcBrowser.live.get(tabId)
            const entries = tab.wc.navigationHistory.getAllEntries()
            const current = entries[tab.wc.navigationHistory.getActiveIndex()]?.pageState ?? ''
            return current.length > 0 && current !== prior
          },
          [sleeper, beforeScrollState] as const
        ),
      { timeout: 6000 }
    )
    .toBe(true)

  await openTab('/stay-awake')

  const slept = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const start = Date.now()
    browser.tabs.unloadHiddenTabs({ now: start, underPressure: false })
    return browser.tabs.unloadHiddenTabs({ now: start + 3600_000, underPressure: false })
  })
  expect(slept).toEqual([sleeper])
  expect(await app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.live.has(tabId), sleeper)).toBe(false)

  await dispatch({ type: 'activate', id: sleeper })
  const woken = await pageWithUrl('/tall-next')
  await expect(woken.locator('h1')).toHaveText('tall-next')
  await expect.poll(() => woken.evaluate(() => window.scrollY)).toBe(700)
  expect(await app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.live.get(tabId).wc.navigationHistory.canGoBack(), sleeper)).toBe(true)

  const visitsAfter = await app.evaluate((_electron, targetUrl) => {
    const browser = (globalThis as any).arcBrowser
    const history = browser.profiles.get(browser.space.profileId).history
    const row = history.search(targetUrl).find((entry: { url: string }) => entry.url === targetUrl)
    return row?.visitCount ?? 0
  }, `${base}/tall-next`)
  expect(visitsAfter).toBe(visitsBefore)

  await dispatch({ type: 'back' })
  await expect((await pageWithUrl('/tall-first')).locator('h1')).toHaveText('tall-first')
})

test('a sleeping tab that redirects or briefly loses connection on wake records the new page and retries', async () => {
  const redirectingTab = await openTab('/redirect-on-wake')
  const flakyTab = await openTab('/down-on-wake')
  await openTab('/front-wake')

  const slept = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const start = Date.now()
    browser.tabs.unloadHiddenTabs({ now: start, underPressure: false })
    return browser.tabs.unloadHiddenTabs({ now: start + 3600_000, underPressure: false })
  })
  expect(slept.sort()).toEqual([redirectingTab, flakyTab].sort())

  await dispatch({ type: 'activate', id: redirectingTab })
  await expect((await pageWithUrl('/wake-redirected')).locator('h1')).toHaveText('wake-redirected')
  await expect
    .poll(() => app.evaluate((_electron, target) => (globalThis as any).arcBrowser.profiles.history((globalThis as any).arcBrowser.space.profileId).search('wake-redirected').find((row: any) => row.url === target)?.visitCount ?? 0, `${base}/wake-redirected`))
    .toBe(1)

  await dispatch({ type: 'activate', id: flakyTab })
  await expect((await pageWithUrl('/down-on-wake')).locator('h1')).toHaveText('down-on-wake')
  await expect
    .poll(() =>
      app.evaluate(
        (_electron, target) => (globalThis as any).arcBrowser.profiles.history((globalThis as any).arcBrowser.space.profileId).search('down-on-wake').find((row: any) => row.url === target)?.visitCount ?? 0,
        `${base}/down-on-wake`
      )
    )
    .toBe(1)
})

test('background sleep protects active work until it ends while still sleeping idle tabs', async () => {
  await downloadsGoToNewFolder()
  await app.evaluate((_electron, host) => {
    ;(globalThis as any).arcBrowser.bends.put({ bend: 1, id: 'dark-sleep', name: 'Dark', sites: [host], look: { appearance: 'dark' } })
  }, new URL(base).host)

  const formTab = await openTab('/form-draft')
  const formPage = await pageWithUrl('/form-draft')
  const field = formPage.locator('#field')
  await field.click()
  await expect(field).toBeFocused()
  await typeInTab(formTab, 'draft')
  await expect(field).toHaveValue('draft')
  await expect.poll(() => app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.live.get(tabId).hasRecentTyping(), formTab)).toBe(true)

  const mediaTab = await openTab('/call-page')
  await app.evaluate((_electron, origin) => {
    const browser = (globalThis as any).arcBrowser
    browser.profiles.decisions(browser.space.profileId).set(origin, 'media:audio', 'allow')
  }, base)
  const granted = await (await pageWithUrl('/call-page')).evaluate(() =>
    navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => stream.getTracks().length > 0)
  )
  expect(granted).toBe(true)
  await expect.poll(() => app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.profiles.hasActiveMediaGrant((globalThis as any).arcBrowser.live.get(tabId).wc.id), mediaTab)).toBe(true)

  const scrolledTab = await openTab('/tall-scroll')
  await expect.poll(() => pageWithUrl('/tall-scroll').then((page) => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches))).toBe(true)
  await pressSpaceInTab(scrolledTab)

  const downloadTab = await openTab('/download-source')
  await app.evaluate((_electron, [tabId, url]) => (globalThis as any).arcBrowser.live.get(tabId).wc.downloadURL(url), [downloadTab, `${base}/slow-download.bin`] as const)
  await expect.poll(() => app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.downloads.hasActiveDownload((globalThis as any).arcBrowser.live.get(tabId).wc.id), downloadTab)).toBe(true)

  const devtoolsTab = await openTab('/devtools-tab')
  await dispatch({ type: 'devtools' })
  await expect.poll(() => app.evaluate((_electron, tabId) => !!(globalThis as any).arcBrowser.devtools.viewOf((globalThis as any).arcBrowser.live.get(tabId)), devtoolsTab)).toBe(true)

  await openTab('/front')

  const slept = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const start = Date.now()
    browser.tabs.unloadHiddenTabs({ now: start, underPressure: false })
    return browser.tabs.unloadHiddenTabs({ now: start + 3500_000, underPressure: true, maxHidden: 0 })
  })
  expect(slept).toEqual([scrolledTab])
  expect(await app.evaluate((_electron, ids) => ids.map((id: string) => (globalThis as any).arcBrowser.live.has(id)), [formTab, mediaTab, downloadTab, devtoolsTab])).toEqual([true, true, true, true])

  const sleptAfterExpiry = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const afterExpiry = Date.now() + 2 * 3600_000
    browser.tabs.unloadHiddenTabs({ now: afterExpiry, underPressure: false })
    return browser.tabs.unloadHiddenTabs({ now: afterExpiry + 3600_000, underPressure: false })
  })
  expect(sleptAfterExpiry.sort()).toEqual([formTab, mediaTab].sort())
  expect(await app.evaluate((_electron, ids) => ids.map((id: string) => (globalThis as any).arcBrowser.live.has(id)), [downloadTab, devtoolsTab])).toEqual([true, true])
})

test('under memory pressure Today tabs sleep before Pinned and Favorite tabs, and manual Unload Tab still resets pinned tabs to their saved URL', async () => {
  const favorite = await openTab('/fav-home')
  await dispatch({ type: 'addFavorite', id: favorite })

  const pinned = await openTab('/pin-home')
  await dispatch({ type: 'togglePin', id: pinned })
  await (await pageWithUrl('/pin-home')).locator('#same').click()
  await expect((await pageWithUrl('/next-pin-home')).locator('h1')).toHaveText('next-pin-home')
  await expect.poll(async () => (await state()).live[pinned]?.loading).toBe(false)

  const todayOld = await openTab('/today-old')
  const todayNew = await openTab('/today-new')
  await openTab('/active')

  const slept = await app.evaluate(() => (globalThis as any).arcBrowser.tabs.unloadHiddenTabs({ underPressure: true, maxHidden: 3 }))
  expect(slept).toEqual([todayOld])
  expect(await app.evaluate((_electron, ids) => ids.map((id: string) => (globalThis as any).arcBrowser.live.has(id)), [favorite, pinned, todayNew])).toEqual([true, true, true])

  const sleptTighter = await app.evaluate(() => (globalThis as any).arcBrowser.tabs.unloadHiddenTabs({ underPressure: true, maxHidden: 1 }))
  expect(sleptTighter).toEqual([todayNew, pinned])
  await dispatch({ type: 'activate', id: pinned })
  await expect((await pageWithUrl('/next-pin-home')).locator('h1')).toHaveText('next-pin-home')

  await dispatch({ type: 'unload', id: pinned })
  const pinnedNode = (await space()).pinned.find((node) => node.id === pinned)
  expect(pinnedNode?.kind === 'tab' && pinnedNode.url).toBe(`${base}/pin-home`)
})
