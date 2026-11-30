import { expect, test } from '@playwright/test'
import { app, base, dispatch, mod, overlayKind, pageWithUrl, space, state, useApp } from './app'

useApp()

const dockedLayout = async () => (await state()).layout.devtools?.[0]
const dockedDevtoolsUrl = () =>
  app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    return browser.devtools.viewOf(browser.activeTab())?.webContents.getURL() ?? ''
  })
const detachedOpen = () => app.evaluate(() => (globalThis as any).arcBrowser.activeTab().wc.isDevToolsOpened())

async function openTab(name: string): Promise<string> {
  await dispatch({ type: 'open', url: `${base}/${name}`, where: 'tab' })
  return (await space()).activeItemId!
}

test('Developer Tools dock beside the page, follow their tab, and close again', async () => {
  const first = await openTab('devtools-first')
  const second = await openTab('devtools-second')
  const ui = await pageWithUrl('index.html')
  try {
    await dispatch({ type: 'activate', id: first })
    await dispatch({ type: 'devtools' })
    await expect.poll(async () => (await dockedDevtoolsUrl()).startsWith('devtools:')).toBe(true)
    await expect(ui.locator('.devtools-bar')).toBeVisible()
    const docked = (await dockedLayout())!
    const page = (await state()).layout.content
    expect(page.x + page.width).toBeLessThan(docked.bar.x)
    expect(await detachedOpen()).toBe(false)

    await dispatch({ type: 'activate', id: second })
    await expect(ui.locator('.devtools-bar')).toHaveCount(0)
    expect(await dockedLayout()).toBeUndefined()
    await dispatch({ type: 'activate', id: first })
    await expect(ui.locator('.devtools-bar')).toBeVisible()

    await dispatch({ type: 'devtools' })
    await expect(ui.locator('.devtools-bar')).toHaveCount(0)
    expect(await dockedDevtoolsUrl()).toBe('')
  } finally {
    for (const id of [first, second]) await dispatch({ type: 'close', id })
  }
})

test('Pop Out moves docked Developer Tools to their own window, and the shortcut then closes that', async () => {
  const tabId = await openTab('devtools-pop-out')
  const ui = await pageWithUrl('index.html')
  try {
    await dispatch({ type: 'devtools' })
    await expect(ui.locator('.devtools-bar')).toBeVisible()
    await ui.locator('.devtools-bar').getByTitle('Open in a separate window').click()
    await expect(ui.locator('.devtools-bar')).toHaveCount(0)
    await expect.poll(detachedOpen).toBe(true)
    await dispatch({ type: 'devtools' })
    await expect.poll(detachedOpen).toBe(false)
  } finally {
    await dispatch({ type: 'close', id: tabId })
  }
})

test('closing a tab closes its docked Developer Tools', async () => {
  const tabId = await openTab('devtools-closed-tab')
  await dispatch({ type: 'devtools' })
  await expect.poll(async () => (await dockedDevtoolsUrl()).startsWith('devtools:')).toBe(true)
  const devtoolsId: number = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    return browser.devtools.viewOf(browser.activeTab()).webContents.id
  })
  await dispatch({ type: 'close', id: tabId })
  await expect.poll(() => app.evaluate(({ webContents }, id) => !webContents.fromId(id) || webContents.fromId(id)!.isDestroyed(), devtoolsId)).toBe(true)
})

const pressInDockedDevtools = (keyCode: string, modifiers: string[]) =>
  app.evaluate((_electron, [key, held]) => {
    const browser = (globalThis as any).arcBrowser
    browser.devtools.viewOf(browser.activeTab()).webContents.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: held })
  }, [keyCode, modifiers] as const)

test('YARC shortcuts work while the docked Developer Tools have the keyboard, except the keys DevTools uses itself', async () => {
  const tabId = await openTab('devtools-shortcuts')
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const opened: string[] = ((globalThis as any).overlaysOpened = [])
    const setOverlay = browser.setOverlay
    browser.setOverlay = function (mode: { kind: string }, ...rest: unknown[]) {
      opened.push(mode.kind)
      return setOverlay.call(this, mode, ...rest)
    }
  })
  try {
    await dispatch({ type: 'devtools' })
    await expect.poll(async () => (await dockedDevtoolsUrl()).startsWith('devtools:')).toBe(true)
    await pressInDockedDevtools('F', [mod])
    await pressInDockedDevtools('T', [mod])
    await expect.poll(overlayKind).toBe('command')
    expect(await app.evaluate(() => (globalThis as any).overlaysOpened), 'Mod+F is DevTools’ own search').not.toContain('find')
    await dispatch({ type: 'overlay', mode: { kind: 'none' } })
    await pressInDockedDevtools('F12', [])
    await expect.poll(dockedLayout).toBeUndefined()
  } finally {
    await app.evaluate(() => delete (globalThis as any).arcBrowser.setOverlay)
    await dispatch({ type: 'close', id: tabId })
  }
})

test('Inspect docks Developer Tools, and dragging their edge resizes them', async () => {
  const tabId = await openTab('devtools-inspect')
  const ui = await pageWithUrl('index.html')
  try {
    await app.evaluate(() => {
      const browser = (globalThis as any).arcBrowser
      browser.inspect(browser.activeTab(), 20, 20)
    })
    await expect(ui.locator('.devtools-bar')).toBeVisible()
    await dispatch({ type: 'settings', patch: { devtoolsWidth: 300 } })
    await expect.poll(async () => (await dockedLayout())?.bar.width).toBe(300)
    await expect.poll(async () => (await ui.locator('.devtools-bar').boundingBox())?.width).toBe(300)
    const edge = (await ui.locator('.devtools-resize').boundingBox())!
    await ui.mouse.move(edge.x + edge.width / 2, edge.y + 200)
    await ui.mouse.down()
    await ui.mouse.move(edge.x + edge.width / 2 - 40, edge.y + 200, { steps: 5 })
    await ui.mouse.up()
    await expect.poll(async () => (await dockedLayout())?.bar.width).toBe(340)
  } finally {
    await dispatch({ type: 'settings', patch: { devtoolsWidth: 480 } })
    await dispatch({ type: 'close', id: tabId })
  }
})

const selectedInElementsPanel = () =>
  app.evaluate(async () => {
    const browser = (globalThis as any).arcBrowser
    const devtools = browser.devtools.viewOf(browser.activeTab())?.webContents
    if (!devtools?.getURL().startsWith('devtools:')) return ''
    return devtools.executeJavaScript(`(() => {
      const roots = [document]
      for (const root of roots) {
        const selected = root.querySelector('.elements-tree-outline li.selected')
        if (selected) return selected.textContent
        for (const element of root.querySelectorAll('*')) if (element.shadowRoot) roots.push(element.shadowRoot)
      }
      return ''
    })()`)
  })

test('Inspect selects the element under the pointer even when it has to dock Developer Tools first', async () => {
  const tabId = await openTab('devtools-inspect-right-edge')
  try {
    const point = await app.evaluate(async () => {
      const tab = (globalThis as any).arcBrowser.activeTab()
      return tab.wc.executeJavaScript(`(() => {
        const edge = document.createElement('div')
        edge.id = 'right-edge'
        edge.style.cssText = 'position:fixed;top:0;right:0;width:80px;height:80px'
        document.body.append(edge)
        return { x: innerWidth - 40, y: 40 }
      })()`)
    })
    await app.evaluate((_electron, { x, y }) => {
      const browser = (globalThis as any).arcBrowser
      browser.inspect(browser.activeTab(), x, y)
    }, point)
    await expect.poll(selectedInElementsPanel, { timeout: 15_000 }).toContain('right-edge')
  } finally {
    await dispatch({ type: 'devtools' })
    await dispatch({ type: 'close', id: tabId })
  }
})

test('in split view, each pane docks its own Developer Tools, and focusing the other pane leaves them where they are', async () => {
  await dispatch({ type: 'open', url: `${base}/devtools-split-left`, where: 'tab' })
  await dispatch({ type: 'open', url: `${base}/devtools-split-right`, where: 'split' })
  await expect.poll(async () => (await state()).layout.views.length).toBe(2)
  const idOf = async (side: string) => (await space()).today.find((tab) => tab.url.endsWith(`/devtools-split-${side}`))!.id
  const leftId = await idOf('left')
  const rightId = await idOf('right')
  try {
    for (const id of [leftId, rightId]) await dispatch({ type: 'devtools', id })
    await expect.poll(async () => (await state()).layout.devtools?.length).toBe(2)
    const before = (await state()).layout
    const paneOf = (id: string) => before.views.find((view) => view.id === id)!
    const devtoolsOf = (id: string) => before.devtools!.find((docked) => docked.id === id)!
    expect(paneOf(leftId).rect.x + paneOf(leftId).rect.width).toBeLessThan(devtoolsOf(leftId).bar.x)
    expect(devtoolsOf(leftId).bar.x + devtoolsOf(leftId).bar.width).toBeLessThan(paneOf(rightId).rect.x)
    expect(paneOf(rightId).rect.x + paneOf(rightId).rect.width).toBeLessThan(devtoolsOf(rightId).bar.x)
    const devtoolsPerPane = () =>
      app.evaluate((_electron, ids) => {
        const browser = (globalThis as any).arcBrowser
        return ids.map((id) => {
          const devtools = browser.devtools.viewOf(browser.live.get(id)).webContents
          return { loaded: devtools.getURL().startsWith('devtools:'), view: devtools.id }
        })
      }, [leftId, rightId])
    await expect.poll(async () => (await devtoolsPerPane()).map((pane) => pane.loaded)).toEqual([true, true])
    const [leftDevtools, rightDevtools] = await devtoolsPerPane()
    expect(leftDevtools.view).not.toBe(rightDevtools.view)

    await dispatch({ type: 'activate', id: leftId })
    await expect.poll(async () => (await space()).activeItemId).toBe(leftId)
    expect((await state()).layout.devtools).toEqual(before.devtools)
    expect((await state()).layout.views).toEqual(before.views)

    await dispatch({ type: 'devtools', id: rightId })
    await expect.poll(async () => (await state()).layout.devtools?.map((docked) => docked.id)).toEqual([leftId])
  } finally {
    await dispatch({ type: 'unsplit' })
    for (const tab of (await space()).today.filter((today) => today.url.includes('devtools-split'))) await dispatch({ type: 'close', id: tab.id })
  }
})

test('Peek covers docked Developer Tools instead of squeezing beside them', async () => {
  const tabId = await openTab('devtools-peek')
  try {
    await dispatch({ type: 'devtools' })
    await expect.poll(dockedLayout).toBeDefined()
    const { content, devtools } = (await state()).layout
    const docked = devtools![0]
    const right = docked.bar.x + docked.bar.width
    await app.evaluate(
      (_electron, [profileId, url]) => (globalThis as any).arcBrowser.openPeek(profileId, url),
      [(await space()).profileId, `${base}/devtools-peeked`] as const
    )
    await expect.poll(async () => (await state()).peek?.url).toBe(`${base}/devtools-peeked`)
    const shown = await app.evaluate(() => {
      const browser = (globalThis as any).arcBrowser
      return { overlay: browser.window.overlay.getBounds(), card: browser.cur.peek.tab.view.getBounds() }
    })
    expect(shown.overlay.x).toBe(content.x)
    expect(shown.overlay.x + shown.overlay.width).toBe(right)
    expect(shown.card.x + shown.card.width).toBeGreaterThan(docked.bar.x)
  } finally {
    await dispatch({ type: 'overlay', mode: { kind: 'none' } })
    await dispatch({ type: 'devtools' })
    await dispatch({ type: 'close', id: tabId })
  }
})

test('a second window that selects the tab takes its Developer Tools, and the first keeps no empty bar', async () => {
  const tabId = await openTab('devtools-two-windows')
  try {
    await dispatch({ type: 'devtools' })
    await expect.poll(dockedLayout).toBeDefined()
    await app.evaluate((_electron, id) => {
      const browser = (globalThis as any).arcBrowser
      browser.openNewWindow()
      browser.inWin(browser.wins[1], () => browser.activate(id))
    }, tabId)
    const barsPerWindow = () => app.evaluate(() => (globalThis as any).arcBrowser.wins.map((appWindow: any) => (appWindow.layout.devtools ?? []).length))
    await expect.poll(barsPerWindow).toEqual([0, 1])
  } finally {
    await app.evaluate(() => (globalThis as any).arcBrowser.wins[1]?.main.win.close())
    await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(1)
    await dispatch({ type: 'close', id: tabId })
  }
})
