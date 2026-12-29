import { expect, test, type Page } from '@playwright/test'
import { app, base, dispatch, openTab, sidebar, state, useApp } from './app'

useApp()

const createCanvas = (name: string): Promise<string> =>
  app.evaluate((_electron, canvasName) => {
    const browser = (globalThis as any).arcBrowser
    const id = browser.canvases.create(browser.space, canvasName).id
    browser.changed()
    return id
  }, name)

const rowPositions = (ui: Page) =>
  ui.evaluate(() => {
    const tops = (selector: string) =>
      [...document.querySelectorAll(`${selector} .row`)].map((row) => Math.round(row.getBoundingClientRect().top * 10) / 10)
    return { today: tops('[aria-label="Today"]'), pinned: tops('[aria-label="Pinned Tabs"]') }
  })

const settleOverlay = (ui: Page) =>
  ui.evaluate(() =>
    Promise.all(
      [...document.querySelectorAll('.empty-drop')]
        .flatMap((el) => el.getAnimations())
        .map((anim) => anim.finished.catch(() => undefined))
    )
  )

const waitRowMotion = (ui: Page) =>
  ui.evaluate(() =>
    Promise.all(
      [...document.querySelectorAll('.scroll .row, .scroll .divider')]
        .flatMap((el) => el.getAnimations().filter((anim) => !(anim instanceof CSSAnimation)))
        .map((anim) => anim.finished.catch(() => undefined))
    )
  )

test('Favorites rejects folders, canvases, and external links while accepting tabs', async () => {
  const firstTab = await openTab('/fav-one')
  await openTab('/fav-two')
  await dispatch({ type: 'newFolder', name: 'Work' })
  await createCanvas('Notes')
  const ui = await sidebar()
  await expect(ui.locator('.row.folder')).toHaveCount(1)
  await expect(ui.locator('.row.canvas')).toHaveCount(1)

  for (const selector of ['.row.folder', '.row.canvas']) {
    await ui.evaluate((sel) => {
      const row = document.querySelector(sel)!
      const transfer = new DataTransfer()
      row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    }, selector)
    await expect(ui.locator('.favorites-drop')).toHaveCount(0)
    await ui.evaluate((sel) => {
      document.querySelector(sel)!.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true }))
    }, selector)
  }

  await dispatch({ type: 'addFavorite', id: firstTab })
  const tile = ui.locator('.favorite')
  await expect(tile).toHaveCount(1)

  for (const selector of ['.row.folder', '.row.canvas']) {
    const accepted = await ui.evaluate((sel) => {
      const row = document.querySelector(sel)!
      const transfer = new DataTransfer()
      row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
      const tileOver = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer })
      const stripOver = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer })
      document.querySelector('.favorite')!.dispatchEvent(tileOver)
      document.querySelector('.favorites')!.dispatchEvent(stripOver)
      return { tile: tileOver.defaultPrevented, strip: stripOver.defaultPrevented }
    }, selector)
    expect(accepted).toEqual({ tile: false, strip: false })
    await expect(tile).not.toHaveClass(/drop-into/)
    await ui.evaluate((sel) => {
      document.querySelector(sel)!.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true }))
    }, selector)
  }

  const externalAccepted = await ui.evaluate((url) => {
    const transfer = new DataTransfer()
    transfer.setData('text/uri-list', url)
    const tileOver = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer })
    const stripOver = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer })
    document.querySelector('.favorite')!.dispatchEvent(tileOver)
    document.querySelector('.favorites')!.dispatchEvent(stripOver)
    return { tile: tileOver.defaultPrevented, strip: stripOver.defaultPrevented }
  }, `${base}/external-link`)
  expect(externalAccepted).toEqual({ tile: false, strip: false })
  await expect(tile).not.toHaveClass(/drop-into/)

  await ui.evaluate(() => {
    const row = document.querySelector('.scroll > div:last-child .row')!
    const transfer = new DataTransfer()
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    const target = document.querySelector('.favorite')!
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect.poll(async () => (await state()).profiles[0].favorites.length).toBe(2)
})

test('empty Favorites and Pin drop targets overlay without moving Today or Pinned rows across every drag phase', async () => {
  await openTab('/shift-one')
  await openTab('/shift-two')
  await openTab('/shift-three')
  const ui = await sidebar()
  await expect(ui.locator('[aria-label="Today"] .row')).toHaveCount(3)
  await waitRowMotion(ui)

  const state1Before = await rowPositions(ui)
  await ui.evaluate(() => {
    const row = document.querySelector('[aria-label="Today"] .row')!
    const transfer = new DataTransfer()
    ;(window as any).__dragTransfer = transfer
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(ui.locator('.favorites-drop')).toBeVisible()
  await expect(ui.locator('.pin-drop')).toBeVisible()
  expect(await rowPositions(ui)).toEqual(state1Before)
  await settleOverlay(ui)
  expect(await rowPositions(ui)).toEqual(state1Before)

  const state1Geometry = await ui.evaluate(() => {
    const transfer = (window as any).__dragTransfer as DataTransfer
    const fav = document.querySelector('.favorites-drop')!
    const pin = document.querySelector('.pin-drop')!
    const todayFirst = document.querySelector('[aria-label="Today"] .row')!
    pin.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    pin.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    const pinRect = pin.getBoundingClientRect()
    const favRect = fav.getBoundingClientRect()
    const todayRect = todayFirst.getBoundingClientRect()
    pin.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, relatedTarget: fav }))
    fav.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    fav.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    return {
      favHeight: Math.round(favRect.height),
      pinHeight: Math.round(pinRect.height),
      gapAboveToday: Math.round(todayRect.top - pinRect.bottom),
      favAbovePin: favRect.bottom <= pinRect.top
    }
  })
  expect(state1Geometry.favAbovePin).toBe(true)
  expect(state1Geometry.favHeight).toBe(46)
  expect(state1Geometry.pinHeight).toBe(40)
  expect(state1Geometry.gapAboveToday).toBeGreaterThanOrEqual(6)
  expect(await rowPositions(ui)).toEqual(state1Before)
  await expect(ui.locator('.favorites-drop')).toHaveClass(/drop-into/)

  await ui.evaluate(() => {
    const transfer = (window as any).__dragTransfer as DataTransfer
    const fav = document.querySelector('.favorites-drop')!
    const pin = document.querySelector('.pin-drop')!
    const todayFirst = document.querySelector('[aria-label="Today"] .row')!
    fav.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, relatedTarget: todayFirst }))
    pin.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    todayFirst.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect.poll(async () => (await state()).spaces[0].pinned.length).toBe(1)
  await expect(ui.locator('[aria-label="Pinned Tabs"] .row')).toHaveCount(1)
  await waitRowMotion(ui)

  const state2Before = await rowPositions(ui)
  await ui.evaluate(() => {
    const row = document.querySelector('[aria-label="Today"] .row')!
    const transfer = new DataTransfer()
    ;(window as any).__dragTransfer = transfer
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(ui.locator('.favorites-drop')).toBeVisible()
  await expect(ui.locator('.pin-drop')).toHaveCount(0)
  await settleOverlay(ui)
  expect(await rowPositions(ui)).toEqual(state2Before)

  const state2Geometry = await ui.evaluate(() => {
    const fav = document.querySelector('.favorites-drop')!.getBoundingClientRect()
    const spaceName = document.querySelector('.space-name')!.getBoundingClientRect()
    const pinnedFirst = document.querySelector('[aria-label="Pinned Tabs"] .row')!.getBoundingClientRect()
    return {
      matchesHeader: Math.abs(fav.bottom - spaceName.bottom) <= 1 && fav.height >= spaceName.height,
      clearsPinned: fav.bottom <= pinnedFirst.top
    }
  })
  expect(state2Geometry).toEqual({ matchesHeader: true, clearsPinned: true })

  await ui.evaluate(() => {
    const transfer = (window as any).__dragTransfer as DataTransfer
    const fav = document.querySelector('.favorites-drop')!
    const sidebarEl = document.querySelector('.sidebar')!
    const favRect = fav.getBoundingClientRect()
    const overshootY = favRect.top - 2
    fav.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    fav.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, clientX: favRect.left + 20, clientY: overshootY, relatedTarget: sidebarEl }))
    sidebarEl.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, clientX: favRect.left + 20, clientY: overshootY, dataTransfer: transfer }))
    sidebarEl.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: favRect.left + 20, clientY: overshootY, dataTransfer: transfer }))
  })
  await expect(ui.locator('.favorites-drop')).toHaveClass(/drop-into/)

  await ui.evaluate(() => {
    const transfer = (window as any).__dragTransfer as DataTransfer
    const fav = document.querySelector('.favorites-drop')!
    const sidebarEl = document.querySelector('.sidebar')!
    const favRect = fav.getBoundingClientRect()
    const row = document.querySelector('[aria-label="Today"] .row')!
    sidebarEl.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: favRect.left + 20, clientY: favRect.top - 2, dataTransfer: transfer }))
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect.poll(async () => (await state()).profiles[0].favorites.length).toBe(1)

  const pinnedId = (await state()).spaces[0].pinned[0].id
  await dispatch({ type: 'togglePin', id: pinnedId })
  await expect.poll(async () => (await state()).spaces[0].pinned.length).toBe(0)
  await expect(ui.locator('.favorite')).toHaveCount(1)
  await expect(ui.locator('[aria-label="Pinned Tabs"] .row')).toHaveCount(0)
  await waitRowMotion(ui)

  const state3Before = await rowPositions(ui)
  await ui.evaluate(() => {
    const row = document.querySelector('[aria-label="Today"] .row')!
    const transfer = new DataTransfer()
    ;(window as any).__dragTransfer = transfer
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(ui.locator('.pin-drop')).toBeVisible()
  await expect(ui.locator('.favorites-drop')).toHaveCount(0)
  await expect(ui.locator('.space-name')).toBeVisible()
  await expect(ui.locator('.row.newtab')).toBeVisible()
  await settleOverlay(ui)
  expect(await rowPositions(ui)).toEqual(state3Before)

  await ui.evaluate(() => {
    const transfer = (window as any).__dragTransfer as DataTransfer
    const pin = document.querySelector('.pin-drop')!
    const row = document.querySelector('[aria-label="Today"] .row')!
    pin.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    pin.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect.poll(async () => (await state()).spaces[0].pinned.length).toBe(1)
})

test('cross-window drags open empty drop slots only for tabs, reject folders and external links, and clear on leave', async () => {
  const tabId = await openTab('/cross-tab')
  await openTab('/cross-stay')
  const ui = await sidebar()
  await expect(ui.locator('[aria-label="Today"] .row')).toHaveCount(2)
  await waitRowMotion(ui)
  const before = await rowPositions(ui)

  for (const payload of [
    { type: 'application/x-arc-item', value: 'folder-from-other-window' },
    { type: 'application/x-arc-space', value: 'space-from-other-window' },
    { type: 'text/uri-list', value: `${base}/outside` }
  ]) {
    await ui.evaluate(({ type, value }) => {
      const transfer = new DataTransfer()
      transfer.setData(type, value)
      document.querySelector('.sidebar')!.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    }, payload)
    await expect(ui.locator('.empty-drop')).toHaveCount(0)
  }

  await ui.evaluate((id) => {
    const transfer = new DataTransfer()
    transfer.setData('application/x-arc-item', id)
    transfer.setData('application/x-arc-tab', '1')
    ;(window as any).__crossTransfer = transfer
    document.querySelector('.sidebar')!.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  }, tabId)
  await expect(ui.locator('.favorites-drop')).toBeVisible()
  await expect(ui.locator('.pin-drop')).toBeVisible()
  await settleOverlay(ui)
  expect(await rowPositions(ui)).toEqual(before)

  await ui.evaluate(() => {
    const transfer = (window as any).__crossTransfer as DataTransfer
    const fav = document.querySelector('.favorites-drop')!
    const sidebarEl = document.querySelector('.sidebar')!
    const favRect = fav.getBoundingClientRect()
    const overshootY = favRect.top - 2
    fav.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    fav.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, clientX: favRect.left + 20, clientY: overshootY, relatedTarget: sidebarEl }))
    sidebarEl.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, clientX: favRect.left + 20, clientY: overshootY, dataTransfer: transfer }))
  })
  await expect(ui.locator('.favorites-drop')).toHaveClass(/drop-into/)
  await expect(ui.locator('.pin-drop')).toBeVisible()

  await ui.evaluate(() => {
    const sidebarEl = document.querySelector('.sidebar')!
    const rect = sidebarEl.getBoundingClientRect()
    sidebarEl.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top - 4, relatedTarget: null }))
  })
  await expect(ui.locator('.empty-drop')).toHaveCount(0)

  await ui.evaluate(() => {
    const transfer = (window as any).__crossTransfer as DataTransfer
    document.querySelector('.sidebar')!.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(ui.locator('.favorites-drop')).toBeVisible()
  await ui.evaluate(() => {
    const transfer = (window as any).__crossTransfer as DataTransfer
    const fav = document.querySelector('.favorites-drop')!
    fav.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    fav.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect.poll(async () => (await state()).profiles[0].favorites.length).toBe(1)
  await expect(ui.locator('.empty-drop')).toHaveCount(0)
})

test('dragging a tab with address in the sidebar keeps rows stationary below the address bar', async () => {
  test.skip(process.platform === 'darwin', 'macOS always places the address bar in the sidebar')
  await openTab('/addr-one')
  await openTab('/addr-two')
  const oldUi = await sidebar()
  const closed = oldUi.waitForEvent('close')
  await dispatch({ type: 'settings', patch: { addressInSidebar: true } })
  await closed
  const ui = await sidebar()
  await expect(ui.locator('.urlbar')).toBeVisible()
  await waitRowMotion(ui)

  const before = await rowPositions(ui)
  await ui.evaluate(() => {
    const row = document.querySelector('[aria-label="Today"] .row')!
    const transfer = new DataTransfer()
    ;(window as any).__addrTransfer = transfer
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(ui.locator('.favorites-drop')).toBeVisible()
  await expect(ui.locator('.pin-drop')).toBeVisible()
  await settleOverlay(ui)
  expect(await rowPositions(ui)).toEqual(before)

  const clearance = await ui.evaluate(() => {
    const url = document.querySelector('.urlbar')!.getBoundingClientRect()
    const fav = document.querySelector('.favorites-drop')!.getBoundingClientRect()
    return Math.round(fav.top - url.bottom)
  })
  expect(clearance).toBeGreaterThanOrEqual(0)

  await ui.evaluate(() => {
    const row = document.querySelector('[aria-label="Today"] .row')!
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: (window as any).__addrTransfer }))
  })
  await expect(ui.locator('.empty-drop')).toHaveCount(0)
})

test('dragging a tab from the bottom of a scrolled list keeps the Favorites target visible at the top without moving rows', async () => {
  await app.evaluate((_electron, origin) => {
    const browser = (globalThis as any).arcBrowser
    for (let index = 1; index <= 35; index++) {
      browser.space.today.push({ id: `scrolled-${index}`, url: `${origin}/scrolled-${index}`, title: `Scrolled ${index}` })
    }
    browser.changed()
  }, base)
  const ui = await sidebar()
  await expect(ui.locator('[aria-label="Today"] .row')).toHaveCount(35)
  await waitRowMotion(ui)

  const scrollBefore = await ui.evaluate(() => {
    const list = document.querySelector('.scroll')!
    list.scrollTop = list.scrollHeight
    return list.scrollTop
  })
  expect(scrollBefore).toBeGreaterThan(200)
  const before = await rowPositions(ui)

  await ui.evaluate(() => {
    const rows = document.querySelectorAll('[aria-label="Today"] .row')
    const lastRow = rows[rows.length - 1]!
    const transfer = new DataTransfer()
    ;(window as any).__scrolledTransfer = transfer
    lastRow.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(ui.locator('.favorites-drop')).toBeVisible()
  await settleOverlay(ui)
  expect(await rowPositions(ui)).toEqual(before)

  const geometry = await ui.evaluate(() => {
    const list = document.querySelector('.scroll')!.getBoundingClientRect()
    const fav = document.querySelector('.favorites-drop')!.getBoundingClientRect()
    const hit = document.elementFromPoint(fav.left + fav.width / 2, fav.top + fav.height / 2)
    return {
      alignedAtTop: Math.abs(fav.top - list.top) <= 1,
      inViewport: fav.top >= 0 && fav.bottom <= list.bottom,
      height: Math.round(fav.height),
      hittable: hit === document.querySelector('.favorites-drop')
    }
  })
  expect(geometry).toEqual({ alignedAtTop: true, inViewport: true, height: 46, hittable: true })

  await ui.evaluate(() => {
    const transfer = (window as any).__scrolledTransfer as DataTransfer
    const fav = document.querySelector('.favorites-drop')!
    const rows = document.querySelectorAll('[aria-label="Today"] .row')
    const lastRow = rows[rows.length - 1]!
    fav.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    fav.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    fav.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    lastRow.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect.poll(async () => (await state()).profiles[0].favorites.length).toBe(1)
  await expect(ui.locator('.empty-drop')).toHaveCount(0)
})

test('holding a mouse drag near the top of a scrolled list scrolls back up to reach the Pin target', async () => {
  await app.evaluate((_electron, origin) => {
    const browser = (globalThis as any).arcBrowser
    for (let index = 1; index <= 35; index++) {
      browser.space.today.push({ id: `autoscroll-${index}`, url: `${origin}/autoscroll-${index}`, title: `Autoscroll ${index}` })
    }
    browser.changed()
  }, base)
  const ui = await sidebar()
  await expect(ui.locator('[aria-label="Today"] .row')).toHaveCount(35)
  await waitRowMotion(ui)

  const scrollBefore = await ui.evaluate(() => {
    const list = document.querySelector('.scroll')!
    list.scrollTop = list.scrollHeight
    return list.scrollTop
  })
  expect(scrollBefore).toBeGreaterThan(200)

  const lastRow = ui.locator('[aria-label="Today"] .row').last()
  const lastBox = (await lastRow.boundingBox())!
  const listBox = (await ui.locator('.scroll').boundingBox())!

  await ui.mouse.move(lastBox.x + 40, lastBox.y + lastBox.height / 2)
  await ui.mouse.down()
  await ui.mouse.move(listBox.x + 60, listBox.y + 15, { steps: 6 })
  await expect(ui.locator('.favorites-drop')).toBeVisible()
  await expect.poll(async () => ui.evaluate(() => document.querySelector('.scroll')!.scrollTop), { timeout: 5000 }).toBe(0)

  const pinBox = (await ui.locator('.pin-drop').boundingBox())!
  expect(pinBox.y).toBeGreaterThanOrEqual(listBox.y)
  await ui.mouse.move(pinBox.x + pinBox.width / 2, pinBox.y + pinBox.height / 2, { steps: 3 })
  await ui.mouse.up()

  await expect.poll(async () => (await state()).spaces[0].pinned.map((node) => node.id)).toEqual(['autoscroll-35'])
})
