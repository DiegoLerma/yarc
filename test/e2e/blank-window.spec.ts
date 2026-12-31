import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import {
  app,
  base,
  capturedMenuLabels,
  captureNextMenu,
  chooseFromCapturedMenu,
  dispatch,
  extensionDir,
  mod,
  openTab,
  pageWithUrl,
  pressInActiveTab,
  space,
  state,
  useApp
} from './app'

useApp()

const openWindowCount = () => app.evaluate(() => (globalThis as any).arcBrowser.wins.filter((win: { open: boolean }) => win.open).length)
const openBlankCount = () => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows().length)
const sidebars = () => app.windows().filter((page) => !page.isClosed() && page.url().startsWith('yarc://ui/index.html'))

async function blankSidebar(): Promise<Page> {
  let found: Page | undefined
  await expect
    .poll(async () => {
      for (const ui of sidebars()) {
        if ((await ui.locator('.blank-return').count()) > 0) {
          found = ui
          return true
        }
      }
      return false
    })
    .toBe(true)
  return found!
}

async function mainSidebar(): Promise<Page> {
  let found: Page | undefined
  await expect
    .poll(async () => {
      for (const ui of sidebars()) {
        if ((await ui.locator('.space-name').count()) > 0) {
          found = ui
          return true
        }
      }
      return false
    })
    .toBe(true)
  return found!
}

async function loadExtension(files: Record<string, unknown>, prefix?: string): Promise<{ id: string; message?: string }> {
  const { profileId } = await space()
  await app.evaluate((_electron, id) => void (globalThis as any).arcBrowser.profiles.get(id), profileId)
  return app.evaluate(
    async (_electron, { profile, dir, wanted }) => {
      const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
      const heard = wanted
        ? new Promise<string>((resolve) => {
            const onMessage = (_event: unknown, details: { message: string }) => {
              if (!details.message.startsWith(wanted)) return
              profileSession.serviceWorkers.off('console-message', onMessage)
              resolve(details.message)
            }
            profileSession.serviceWorkers.on('console-message', onMessage)
          })
        : undefined
      const { id } = await profileSession.extensions.loadExtension(dir)
      return { id: id as string, message: heard ? (await heard).slice(wanted!.length) : undefined }
    },
    { profile: profileId, dir: extensionDir(files), wanted: prefix }
  )
}

test('moving a tab to a Blank Window keeps it live, hides it from the main sidebar, keeps it out of saved state, and closing returns it quietly', async () => {
  const firstId = await openTab('/main-stay')
  const secondId = await openTab('/blank-live')
  const secondPage = await pageWithUrl('/blank-live')
  await secondPage.evaluate(() => {
    ;(window as any).__keptAlive = 'still-here'
  })

  await captureNextMenu('blankMenu')
  await dispatch({ type: 'itemMenu', id: secondId, x: 0, y: 0 })
  expect(await capturedMenuLabels('blankMenu')).toContain('Move to Blank Window')
  await chooseFromCapturedMenu('blankMenu', 'Move to Blank Window')

  await expect.poll(openBlankCount).toBe(1)
  await expect.poll(openWindowCount).toBe(2)

  const blankUi = await blankSidebar()
  const mainUi = await mainSidebar()
  await expect(blankUi.locator('.blank-return-main')).toContainText('Return to')
  await expect(blankUi.locator('.scroll > div:last-child .row')).toHaveCount(1)
  await expect(blankUi.locator('.bottombar')).toHaveCount(0)
  await expect(mainUi.locator('.scroll > div:last-child .row')).toHaveCount(1)

  // Page stayed alive without reloading, and hiding the Blank Window sidebar stays local and never writes to state.json.
  expect(await secondPage.evaluate(() => (window as any).__keptAlive)).toBe('still-here')
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const blankWin = browser.blankWindows()[0]
    browser.inWin(blankWin, () => {
      browser.state.settings.sidebarVisible = false
      browser.store.flush()
    })
  })
  const saved = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const file = browser.store.file as string
    return { file, mainActive: browser.mainWindows()[0].view.selected[browser.state.spaces[0].id] }
  })
  const persisted = JSON.parse(readFileSync(saved.file, 'utf8'))
  expect(persisted.windows).toHaveLength(1)
  expect(persisted.settings.sidebarVisible).toBe(true)
  expect(persisted.spaces[0].activeItemId).toBe(firstId)

  // Closing the Blank Window puts the tab back without switching the main window's active tab.
  await app.evaluate(() => (globalThis as any).arcBrowser.blankWindows()[0].main.win.close())
  await expect.poll(openBlankCount).toBe(0)
  await expect(mainUi.locator('.scroll > div:last-child .row')).toHaveCount(2)
  expect((await space()).activeItemId).toBe(firstId)
  expect(await secondPage.evaluate(() => (window as any).__keptAlive)).toBe('still-here')
})

test('pinned tabs and favorites stay marked in the main window and return with the shortcut or Return All', async () => {
  const stayId = await openTab('/keep-main')
  const secondMainId = await openTab('/keep-main-2')
  const pinId = await openTab('/pin-blank')
  const favId = await openTab('/fav-blank')
  await dispatch({ type: 'togglePin', id: pinId })
  await dispatch({ type: 'addFavorite', id: favId })

  // Mod+O still reaches normal web pages in a main window instead of being swallowed by Return Tab to Space.
  await dispatch({ type: 'activate', id: stayId })
  const stayPage = await pageWithUrl('/keep-main')
  await stayPage.evaluate(() => {
    ;(window as any).__keys = []
    window.addEventListener('keydown', (event) => (window as any).__keys.push(event.key.toLowerCase()))
  })
  await pressInActiveTab('o', [mod])
  await expect.poll(() => stayPage.evaluate(() => (window as any).__keys as string[])).toContain('o')

  await dispatch({ type: 'moveToBlankWindow', id: pinId })
  await expect.poll(openBlankCount).toBe(1)

  const mainUi = await mainSidebar()
  await expect(mainUi.locator('.row.detached')).toHaveCount(1)

  // Cycling tabs in the main window from the favorite skips the detached pinned tab right after it instead of jumping to the Blank Window.
  await app.evaluate((_electron, fav) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.mainWindows()[0], () => {
      browser.activate(fav, false)
      browser.runCommand('nextTab')
    })
  }, favId)
  const mainActiveAfterNext = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    return browser.mainWindows()[0].view.selected[browser.state.spaces[0].id]
  })
  expect(mainActiveAfterNext).toBe(secondMainId)

  // Pressing the return shortcut inside the Blank Window returns the pinned tab and closes the empty Blank Window.
  const blankWin = await blankSidebar()
  await expect(blankWin.locator('.blank-return-main')).toHaveAttribute('title', process.platform === 'darwin' ? /⌘O/ : /Ctrl\+O/)
  await app.evaluate(() => (globalThis as any).arcBrowser.use((globalThis as any).arcBrowser.blankWindows()[0]))
  await pageWithUrl('/pin-blank')
  await pressInActiveTab('o', [mod])
  await expect.poll(openBlankCount).toBe(0)
  await expect(mainUi.locator('.row.detached')).toHaveCount(0)

  // Moving the favorite, opening a second tab inside the Blank Window, splitting them, and returning all brings both back.
  await dispatch({ type: 'activate', id: stayId })
  await dispatch({ type: 'moveToBlankWindow', id: favId })
  await expect.poll(openBlankCount).toBe(1)
  await expect(mainUi.locator('.favorite.detached')).toHaveCount(1)

  const blankUi = await blankSidebar()
  const extraId = await app.evaluate((_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    const bw = browser.blankWindows()[0]
    let created = ''
    browser.inWin(bw, () => {
      created = browser.tabs.newTab(url).id
    })
    return created
  }, `${base}/blank-second`)
  await expect(blankUi.locator('.blank-return-all')).toBeVisible()
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.blankWindows()[0], () => browser.splits.splitWith(id))
  }, favId)
  await expect(blankUi.locator('.row.split-row')).toHaveCount(1)

  await blankUi.locator('.blank-return-all').click()
  await expect.poll(openBlankCount).toBe(0)
  await expect(mainUi.locator('.favorite.detached')).toHaveCount(0)
  await expect.poll(async () => (await space()).today.some((tab) => tab.id === extraId)).toBe(true)
})

test('closing tabs in a Blank Window archives Today tabs, resets pinned URLs, and Clear in the main window leaves Blank Window tabs alone', async () => {
  const homeSpaceId = (await state()).spaces[0].id
  await dispatch({ type: 'createSpace', name: 'Side', color: '#2f6f5e', profileId: (await state()).spaces[0].profileId })
  await dispatch({ type: 'switchSpace', id: homeSpaceId })
  await openTab('/main-clearable')
  const heldTodayId = await openTab('/held-today')
  const heldPinId = await openTab('/held-pin')
  await dispatch({ type: 'togglePin', id: heldPinId })

  await dispatch({ type: 'moveToBlankWindow', id: heldTodayId })
  await expect.poll(openBlankCount).toBe(1)
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    const bw = browser.blankWindows()[0]
    browser.inWin(bw, () => browser.dispatch({ type: 'move', id, to: { section: 'today', index: 0 } }))
  }, heldPinId)

  // Clear in the main window (including armed Clear All) never removes the Today tab held in the Blank Window,
  // and reports "Today cleared" instead of claiming the hidden Blank Window tab is still in use.
  const mainUi = await mainSidebar()
  await app.evaluate(async () => {
    const browser = (globalThis as any).arcBrowser
    browser.use(browser.mainWindows()[0])
    await browser.dispatch({ type: 'clearToday' })
    await browser.dispatch({ type: 'clearToday' })
  })
  await expect(mainUi.locator('.scroll > div:last-child .row')).toHaveCount(0)
  await expect.poll(openBlankCount).toBe(1)
  expect(
    await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.store.state.spaces[0].today.some((tab: { id: string }) => tab.id === id), heldTodayId)
  ).toBe(true)
  await expect
    .poll(async () => {
      for (const page of app.windows()) {
        if (!page.isClosed() && page.url().includes('toast.html') && (await page.locator('.toast', { hasText: 'Today cleared' }).count()) > 0) return true
      }
      return false
    })
    .toBe(true)

  // Opening Library inside the Blank Window hides the Spaces tab and keeps real Space labels on archived tabs.
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.blankWindows()[0], () => browser.runCommand('library'))
  })
  let libraryPage: Page | undefined
  await expect
    .poll(async () => {
      for (const page of app.windows()) {
        if (!page.isClosed() && page.url().includes('overlay.html') && (await page.locator('.library').count()) > 0) {
          libraryPage = page
          return true
        }
      }
      return false
    })
    .toBe(true)
  await expect(libraryPage!.getByRole('tab', { name: 'Spaces' })).toHaveCount(0)
  await expect(libraryPage!.locator('.lib-row').first()).toContainText('Personal')
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.blankWindows()[0], () => browser.setOverlay({ kind: 'none' }, false))
  })

  // Detached pinned tab indicator is a keyboard-operable button in the main sidebar.
  await expect(mainUi.locator('.row.detached button.detached-mark')).toHaveAttribute('aria-label', /Focus .* in Blank Window/)

  // Navigating the pinned tab away and closing it in the background inside the Blank Window resets its saved URL
  // without archiving it and without dismissing an open Peek on the active Blank Window tab.
  const pinPage = await pageWithUrl('/held-pin')
  await pinPage.goto(`${base}/held-pin-away`)
  const peekUrl = `${base}/peek-preserved`
  await app.evaluate((_electron, { activeId, url }) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.blankWindows()[0], () => {
      browser.activate(activeId)
      browser.openPeek(browser.space.profileId, url)
    })
  }, { activeId: heldTodayId, url: peekUrl })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows()[0].peek?.tab.info().url)).toBe(peekUrl)
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.blankWindows()[0], () => browser.tabs.close(id))
  }, heldPinId)
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.blankWindows()[0].peek?.tab.info().url)).toBe(peekUrl)
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.blankWindows()[0], () => browser.closePeek())
  })
  await expect(mainUi.locator('.row.detached')).toHaveCount(0)
  await expect
    .poll(() =>
      app.evaluate(() => {
        const browser = (globalThis as any).arcBrowser
        let pinned: unknown
        browser.inWin(browser.mainWindows()[0], () => {
          pinned = browser.snapshot().spaces[0].pinned[0]
        })
        return pinned
      })
    )
    .toMatchObject({ id: heldPinId, url: `${base}/held-pin` })

  // Closing the last Today tab archives it and closes the Blank Window.
  await app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.blankWindows()[0], () => browser.tabs.close(id))
  }, heldTodayId)
  await expect.poll(openBlankCount).toBe(0)
  await expect
    .poll(() => app.evaluate(() => (globalThis as any).arcBrowser.store.state.archive.some((entry: { url: string }) => entry.url.endsWith('/held-today'))))
    .toBe(true)
})

test('dragging tabs between a Blank Window and a main window moves them live and keeps profiles separate', async () => {
  const firstId = await openTab('/p1-one')
  const secondId = await openTab('/p1-two')
  await dispatch({ type: 'createSpace', name: 'Work', color: '#335588' })
  const workTabId = await openTab('/p2-work')
  const firstSpaceId = (await state()).spaces[0].id
  await dispatch({ type: 'switchSpace', id: firstSpaceId })

  await dispatch({ type: 'moveToBlankWindow', id: firstId })
  await expect.poll(openBlankCount).toBe(1)

  const blankUi = await blankSidebar()
  const mainUi = await mainSidebar()

  // Drag secondId from the same profile onto the Blank Window's sidebar -> both live in the same Blank Window.
  await blankUi.evaluate((tabId) => {
    const list = document.querySelector('.scroll > div:last-child')!
    const transfer = new DataTransfer()
    transfer.setData('application/x-arc-item', tabId)
    list.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    list.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  }, secondId)
  await expect(blankUi.locator('.scroll > div:last-child .row')).toHaveCount(2)
  await expect.poll(openBlankCount).toBe(1)

  // Dragging a tab from a second profile onto Profile 1's Blank Window spawns its own Blank Window instead of mixing profiles.
  await blankUi.evaluate((tabId) => {
    const list = document.querySelector('.scroll > div:last-child')!
    const transfer = new DataTransfer()
    transfer.setData('application/x-arc-item', tabId)
    list.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    list.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  }, workTabId)
  await expect.poll(openBlankCount).toBe(2)

  // Dragging secondId back onto the main window's sidebar returns it live to the main window.
  await mainUi.evaluate((tabId) => {
    const list = document.querySelector('.scroll > div:last-child')!
    const transfer = new DataTransfer()
    transfer.setData('application/x-arc-item', tabId)
    list.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    list.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  }, secondId)
  await expect(mainUi.locator('.scroll > div:last-child .row')).toHaveCount(1)
  await expect(blankUi.locator('.scroll > div:last-child .row')).toHaveCount(1)
})

test('blocked Space shortcuts show a notice in a Blank Window while page capture stays available without Canvas targets', async () => {
  await openTab('/main-one')
  const movedId = await openTab('/blank-keys')
  await dispatch({ type: 'moveToBlankWindow', id: movedId })
  await expect.poll(openBlankCount).toBe(1)
  await pageWithUrl('/blank-keys')

  await pressInActiveTab('d', [mod])
  await expect
    .poll(async () => {
      for (const page of app.windows()) {
        if (!page.isClosed() && page.url().includes('toast.html') && (await page.locator('.toast', { hasText: 'Not in a Blank Window' }).count()) > 0) return true
      }
      return false
    })
    .toBe(true)
  expect((await state()).spaces[0].pinned).toHaveLength(0)

  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.blankWindows()[0], () => browser.runCommand('capture'))
  })
  const blankOverlay = await app.evaluate(() => (globalThis as any).arcBrowser.blankWindows()[0].main.overlayMode.kind)
  expect(blankOverlay).toBe('capture')
  let capturePage: Page | undefined
  await expect
    .poll(async () => {
      for (const page of app.windows()) {
        if (!page.isClosed() && page.url().includes('overlay.html') && (await page.locator('.capture').count()) > 0) {
          capturePage = page
          return true
        }
      }
      return false
    })
    .toBe(true)
  await capturePage!.locator('.capture-whole').click()
  await expect(capturePage!.getByRole('button', { name: 'Copy' })).toBeVisible()
  await expect(capturePage!.getByRole('button', { name: 'New Canvas' })).toHaveCount(0)
  await expect(capturePage!.locator('.capture-target input')).toHaveCount(0)
  // Pressing ArrowDown from a focused button moves focus with the highlight so Enter runs the highlighted button (Retake).
  await capturePage!.getByRole('button', { name: 'Save…' }).focus()
  await capturePage!.keyboard.press('ArrowDown')
  await capturePage!.keyboard.press('Enter')
  await expect(capturePage!.locator('.capture-whole')).toBeVisible()
})

test('extensions see moved tabs in their Blank Window and keep active tabs per window, including after opening a new empty window', async () => {
  const mainTabA = await openTab('/ext-main-a')
  await pageWithUrl('/ext-main-a')
  const mainTabB = await openTab('/ext-main-b')
  await pageWithUrl('/ext-main-b')
  const moveId = await openTab('/ext-move')
  await pageWithUrl('/ext-move')

  const { id: extId } = await loadExtension(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'Blank Window Tab Probe',
        version: '1.0',
        permissions: ['tabs'],
        action: { default_popup: 'popup.html' },
        background: { service_worker: 'bg.js' }
      },
      'bg.js': `const activated = []
      chrome.tabs.onActivated.addListener((info) => {
        activated.push({ tabId: info.tabId, windowId: info.windowId })
      })
      chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
        if (msg.op === 'snapshot') {
          Promise.all([
            chrome.tabs.query({}),
            chrome.tabs.query({ active: true }),
            chrome.tabs.query({ currentWindow: true }),
            chrome.tabs.query({ lastFocusedWindow: true })
          ]).then(([all, active, current, lastFocused]) => {
            const pick = (list) => list.map((t) => ({ id: t.id, windowId: t.windowId, active: t.active, url: t.url }))
            reply({ all: pick(all), active: pick(active), current: pick(current), lastFocused: pick(lastFocused), activated: [...activated] })
          })
          return true
        }
      })
      console.log('PROBE_READY')`,
      'popup.html': '<!doctype html><body style="width:120px;height:60px"><script src="popup.js"></script></body>',
      'popup.js': `window.__popupAsk = async () => {
        const [cur, last] = await Promise.all([
          chrome.tabs.query({ active: true, currentWindow: true }),
          chrome.tabs.query({ active: true, lastFocusedWindow: true })
        ])
        return {
          current: cur.map((t) => ({ windowId: t.windowId, url: t.url })),
          lastFocused: last.map((t) => ({ windowId: t.windowId, url: t.url }))
        }
      }`,
      'probe.html': '<!doctype html><title>Probe</title><script src="probe.js"></script>',
      'probe.js': `window.__ask = () => chrome.runtime.sendMessage({ op: 'snapshot' })`
    },
    'PROBE_READY'
  )

  // Open an extension page in the main window so Playwright can call chrome.runtime.sendMessage cleanly.
  const probeUrl = `chrome-extension://${extId}/probe.html`
  await openTab(probeUrl)
  const probePage = await pageWithUrl(probeUrl)
  const ask = () =>
    probePage.evaluate(() => (window as any).__ask()) as Promise<{
      all: { id: number; windowId: number; active: boolean; url: string }[]
      active: { id: number; windowId: number; active: boolean; url: string }[]
      current: { id: number; windowId: number; active: boolean; url: string }[]
      lastFocused: { id: number; windowId: number; active: boolean; url: string }[]
      activated: { tabId: number; windowId: number }[]
    }>

  // Move /ext-move into a Blank Window.
  await dispatch({ type: 'moveToBlankWindow', id: moveId })
  await expect.poll(openBlankCount).toBe(1)

  const ids = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    return {
      mainWinId: browser.mainWindows()[0].main.win.id as number,
      blankWinId: browser.blankWindows()[0].main.win.id as number
    }
  })

  // Both windows have their own active tab, and /ext-move belongs to the Blank Window's Electron windowId.
  await expect
    .poll(async () => {
      const snap = await ask()
      const moved = snap.all.find((t) => t.url?.includes('/ext-move'))
      return {
        movedWindowId: moved?.windowId,
        movedActive: moved?.active,
        activeWindowIds: snap.active.map((t) => t.windowId).sort((a, b) => a - b)
      }
    })
    .toEqual({
      movedWindowId: ids.blankWinId,
      movedActive: true,
      activeWindowIds: [ids.mainWinId, ids.blankWinId].sort((a, b) => a - b)
    })

  // Switching tabs inside the Main Window broadcasts onActivated and keeps /ext-move active in the Blank Window.
  await app.evaluate(
    (_electron, { tabA, tabB }) => {
      const browser = (globalThis as any).arcBrowser
      const mainWin = browser.mainWindows()[0]
      browser.inWin(mainWin, () => {
        browser.activate(tabA, false)
        browser.activate(tabB, false)
      })
    },
    { tabA: mainTabA, tabB: mainTabB }
  )
  await expect
    .poll(async () => {
      const snap = await ask()
      const moved = snap.all.find((t) => t.url?.includes('/ext-move'))
      const mainB = snap.all.find((t) => t.url?.includes('/ext-main-b'))
      return {
        movedActive: moved?.active,
        mainBActive: mainB?.active,
        sawMainBActivation: snap.activated.some((e) => e.tabId === mainB?.id && e.windowId === ids.mainWinId)
      }
    })
    .toEqual({ movedActive: true, mainBActive: true, sawMainBActivation: true })

  // Focusing the Blank Window makes lastFocusedWindow queries return only the Blank Window's tab,
  // and opening + focusing the extension's popup still sees /ext-move for both currentWindow and lastFocusedWindow.
  await app.evaluate(() => (globalThis as any).arcBrowser.blankWindows()[0].main.win.focus())
  await expect
    .poll(async () => (await ask()).lastFocused.map((t) => ({ windowId: t.windowId, isMoved: t.url?.includes('/ext-move') })))
    .toEqual([{ windowId: ids.blankWinId, isMoved: true }])

  const { profileId } = await space()
  await dispatch({ type: 'extensionPin', profileId, extensionId: extId, pinned: true })
  const blankUi = await blankSidebar()
  const actionBtn = blankUi.locator(`button[is="browser-action"][id="${extId}"]`)
  await expect(actionBtn).toBeVisible()
  await actionBtn.click()
  const popupPage = await pageWithUrl(`chrome-extension://${extId}/popup.html`)
  await app.evaluate(({ BrowserWindow }) => {
    const popupWin = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes('/popup.html'))
    popupWin?.show()
    popupWin?.focus()
  })
  const popupResult = await popupPage.evaluate(() => (window as any).__popupAsk())
  expect(popupResult.current.map((t: { windowId: number; url: string }) => ({ windowId: t.windowId, isMoved: t.url.includes('/ext-move') }))).toEqual([
    { windowId: ids.blankWinId, isMoved: true }
  ])
  expect(popupResult.lastFocused.map((t: { windowId: number; url: string }) => ({ windowId: t.windowId, isMoved: t.url.includes('/ext-move') }))).toEqual([
    { windowId: ids.blankWinId, isMoved: true }
  ])
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()
      .find((win) => win.webContents.getURL().includes('/popup.html'))
      ?.destroy()
  })

  // Opening a new empty main window (Ctrl+N) and focusing it makes lastFocusedWindow return [] instead of stale tabs.
  await app.evaluate(() => (globalThis as any).arcBrowser.openNewWindow())
  await expect.poll(openWindowCount).toBe(3)
  const newestWinId = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const newest = browser.mainWindows()[browser.mainWindows().length - 1]
    newest.main.win.focus()
    return newest.main.win.id as number
  })
  await expect.poll(async () => (await ask()).lastFocused).toEqual([])

  // Selecting a shared tab in the second main window and releasing it back (via Start Page -> waitsForPage)
  // transfers extension ownership and active state back to the first main window cleanly.
  await app.evaluate((_electron, tabB) => {
    const browser = (globalThis as any).arcBrowser
    const newest = browser.mainWindows()[browser.mainWindows().length - 1]
    browser.inWin(newest, () => browser.activate(tabB, false))
  }, mainTabB)
  await expect.poll(async () => (await ask()).all.find((t) => t.url?.includes('/ext-main-b'))?.windowId).toBe(newestWinId)
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const newest = browser.mainWindows()[browser.mainWindows().length - 1]
    browser.inWin(newest, () => browser.tabs.showStart())
  })
  await expect
    .poll(async () => {
      const tab = (await ask()).all.find((t) => t.url?.includes('/ext-main-b'))
      return { windowId: tab?.windowId, active: tab?.active }
    })
    .toEqual({ windowId: ids.mainWinId, active: true })

  // Closing a second main window that holds the survivor's selected tab broadcasts tabs.onActivated for the survivor.
  await app.evaluate((_electron, tabB) => {
    const browser = (globalThis as any).arcBrowser
    const newest = browser.mainWindows()[browser.mainWindows().length - 1]
    browser.inWin(newest, () => browser.activate(tabB, false))
  }, mainTabB)
  await expect.poll(async () => (await ask()).all.find((t) => t.url?.includes('/ext-main-b'))?.windowId).toBe(newestWinId)
  const beforeCloseSnap = await ask()
  const tabBExtId = beforeCloseSnap.all.find((t) => t.url?.includes('/ext-main-b'))?.id
  const activatedBeforeClose = beforeCloseSnap.activated.length
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.mainWindows()[browser.mainWindows().length - 1].main.win.close()
  })
  await expect.poll(openWindowCount).toBe(2)
  await expect
    .poll(async () => (await ask()).activated.slice(activatedBeforeClose))
    .toContainEqual({ tabId: tabBExtId, windowId: ids.mainWinId })

  // Showing the Start Page in the first main window clears its active tab in extension queries.
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.mainWindows()[0], () => browser.tabs.showStart())
  })
  await expect.poll(async () => (await ask()).active.some((t) => t.windowId === ids.mainWinId)).toBe(false)

  // Closing the Blank Window rehomes /ext-move cleanly into the remaining main window.
  await app.evaluate(() => (globalThis as any).arcBrowser.blankWindows()[0].main.win.close())
  await expect.poll(openBlankCount).toBe(0)
  await expect
    .poll(async () => (await ask()).all.find((t) => t.url?.includes('/ext-move'))?.windowId)
    .toBe(ids.mainWinId)
})
