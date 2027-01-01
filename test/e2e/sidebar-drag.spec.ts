import { expect, test, type Page } from '@playwright/test'
import { app, base, dispatch, openTab, overlay, sidebar, state, useApp } from './app'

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
      [...document.querySelectorAll('.empty-drop, .favorites-shelf')]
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

const waitFavoriteMotion = (ui: Page) =>
  ui.evaluate(() =>
    Promise.all(
      [...document.querySelectorAll('.favorites, .favorites > *')]
        .flatMap((el) => el.getAnimations())
        .map((anim) => anim.finished.catch(() => undefined))
    )
  )

const favoriteOrder = (ui: Page) =>
  ui.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.favorites > *')]
      .map((el) => ({
        id: el.dataset.favId ?? 'SLOT',
        order: Number(el.style.order),
        slot: el.classList.contains('favorite-slot') || el.classList.contains('slot')
      }))
      .sort((first, second) => first.order - second.order)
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
    await expect(ui.locator('.favorites-shelf')).toHaveCount(0)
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
      const favTile = document.querySelector('.favorite')!
      const rect = favTile.getBoundingClientRect()
      const coords = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }
      const tileOver = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, ...coords })
      const stripOver = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, ...coords })
      favTile.dispatchEvent(tileOver)
      document.querySelector('.favorites')!.dispatchEvent(stripOver)
      return { tile: tileOver.defaultPrevented, strip: stripOver.defaultPrevented }
    }, selector)
    expect(accepted).toEqual({ tile: false, strip: false })
    await expect(ui.locator('.favorite-slot')).toHaveCount(0)
    await ui.evaluate((sel) => {
      document.querySelector(sel)!.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true }))
    }, selector)
  }

  const externalAccepted = await ui.evaluate((url) => {
    const transfer = new DataTransfer()
    transfer.setData('text/uri-list', url)
    const favTile = document.querySelector('.favorite')!
    const rect = favTile.getBoundingClientRect()
    const coords = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }
    const tileOver = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, ...coords })
    const stripOver = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, ...coords })
    favTile.dispatchEvent(tileOver)
    document.querySelector('.favorites')!.dispatchEvent(stripOver)
    return { tile: tileOver.defaultPrevented, strip: stripOver.defaultPrevented }
  }, `${base}/external-link`)
  expect(externalAccepted).toEqual({ tile: false, strip: false })
  await expect(ui.locator('.favorite-slot')).toHaveCount(0)

  await ui.evaluate(() => {
    const row = document.querySelector('.scroll > div:last-child .row')!
    const transfer = new DataTransfer()
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    const target = document.querySelector('.favorite')!
    const rect = target.getBoundingClientRect()
    const coords = { clientX: rect.left + 12, clientY: rect.top + 12 }
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, ...coords }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer, ...coords }))
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect.poll(async () => (await state()).profiles[0].favorites.length).toBe(2)
})

test('empty Favorites and Pin drop targets overlay without moving Today or Pinned rows, and upward overshoot opens the Favorites shelf', async () => {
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
    const pinRect = pin.getBoundingClientRect()
    const favRect = fav.getBoundingClientRect()
    const todayRect = todayFirst.getBoundingClientRect()
    pin.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: pinRect.left + 20, clientY: pinRect.top + 20 }))
    pin.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: pinRect.left + 20, clientY: pinRect.top + 20 }))
    pin.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, relatedTarget: fav, clientX: favRect.left + 20, clientY: favRect.top + 20 }))
    fav.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: favRect.left + 20, clientY: favRect.top + 20 }))
    fav.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: favRect.left + 20, clientY: favRect.top + 20 }))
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
    const pinRect = pin.getBoundingClientRect()
    fav.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, relatedTarget: todayFirst }))
    pin.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: pinRect.left + 20, clientY: pinRect.top + 20 }))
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
    fav.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: favRect.left + 20, clientY: favRect.bottom - 2 }))
    fav.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, clientX: favRect.left + 20, clientY: overshootY, relatedTarget: sidebarEl }))
    sidebarEl.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: favRect.left + 20, clientY: overshootY, dataTransfer: transfer }))
  })
  await expect(ui.locator('.favorites-shelf')).toHaveClass(/open/)
  await expect(ui.locator('.favorites-shelf')).toHaveClass(/latched/)
  await expect(ui.locator('.favorites-drop')).toHaveCount(0)

  await ui.evaluate(() => {
    const transfer = (window as any).__dragTransfer as DataTransfer
    const sidebarEl = document.querySelector('.sidebar')!
    const sidebarRect = sidebarEl.getBoundingClientRect()
    const row = document.querySelector('[aria-label="Today"] .row')!
    sidebarEl.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: sidebarRect.left + 20, clientY: 8, dataTransfer: transfer }))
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
  await expect(ui.locator('.favorites-shelf')).toHaveCount(0)
  await expect(ui.locator('.space-name')).toBeVisible()
  await expect(ui.locator('.row.newtab')).toBeVisible()
  await settleOverlay(ui)
  expect(await rowPositions(ui)).toEqual(state3Before)

  await ui.evaluate(() => {
    const transfer = (window as any).__dragTransfer as DataTransfer
    const pin = document.querySelector('.pin-drop')!
    const pinRect = pin.getBoundingClientRect()
    const row = document.querySelector('[aria-label="Today"] .row')!
    pin.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: pinRect.left + 20, clientY: pinRect.top + 20 }))
    pin.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: pinRect.left + 20, clientY: pinRect.top + 20 }))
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
    await expect(ui.locator('.favorites-shelf')).toHaveCount(0)
  }

  await ui.evaluate((id) => {
    const transfer = new DataTransfer()
    transfer.setData('application/x-arc-item', id)
    transfer.setData('application/x-arc-tab', '1')
    ;(window as any).__crossTransfer = transfer
    const sidebarEl = document.querySelector('.sidebar')!
    const rect = sidebarEl.getBoundingClientRect()
    sidebarEl.dispatchEvent(
      new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: rect.left + 40, clientY: rect.top + 200 })
    )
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
    fav.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: favRect.left + 20, clientY: favRect.top + 20 }))
    fav.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, clientX: favRect.left + 20, clientY: overshootY, relatedTarget: sidebarEl }))
    sidebarEl.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: favRect.left + 20, clientY: overshootY, dataTransfer: transfer }))
  })
  await expect(ui.locator('.favorites-shelf')).toHaveClass(/open/)
  await expect(ui.locator('.favorites-shelf')).toHaveClass(/latched/)
  await expect(ui.locator('.pin-drop')).toBeVisible()

  await ui.evaluate(() => {
    const sidebarEl = document.querySelector('.sidebar')!
    const rect = sidebarEl.getBoundingClientRect()
    sidebarEl.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top - 4, relatedTarget: null }))
  })
  await expect(ui.locator('.empty-drop')).toHaveCount(0)
  await expect(ui.locator('.favorites-shelf.open')).toHaveCount(0)
  await settleOverlay(ui)
  await expect(ui.locator('.favorites-shelf')).toHaveCount(0)

  await ui.evaluate(() => {
    const transfer = (window as any).__crossTransfer as DataTransfer
    const sidebarEl = document.querySelector('.sidebar')!
    const rect = sidebarEl.getBoundingClientRect()
    sidebarEl.dispatchEvent(
      new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: rect.left + 40, clientY: rect.top + 200 })
    )
  })
  await expect(ui.locator('.favorites-drop')).toBeVisible()
  await ui.evaluate(() => {
    const transfer = (window as any).__crossTransfer as DataTransfer
    const fav = document.querySelector('.favorites-drop')!
    const rect = fav.getBoundingClientRect()
    const coords = { clientX: rect.left + 20, clientY: rect.top + 20 }
    fav.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, ...coords }))
    fav.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer, ...coords }))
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
    const rect = fav.getBoundingClientRect()
    const coords = { clientX: rect.left + 20, clientY: rect.top + 20 }
    const rows = document.querySelectorAll('[aria-label="Today"] .row')
    const lastRow = rows[rows.length - 1]!
    fav.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer, ...coords }))
    fav.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, ...coords }))
    fav.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer, ...coords }))
    lastRow.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect.poll(async () => (await state()).profiles[0].favorites.length).toBe(1)
  await expect(ui.locator('.empty-drop')).toHaveCount(0)
})

test('holding a mouse drag near the top of a scrolled list scrolls back up to reach the Pin target, while pushing above opens the Favorites shelf', async () => {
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
  await expect(ui.locator('.favorites-shelf.open')).toHaveCount(0)

  const pinBox = (await ui.locator('.pin-drop').boundingBox())!
  expect(pinBox.y).toBeGreaterThanOrEqual(listBox.y)
  await ui.mouse.move(pinBox.x + pinBox.width / 2, pinBox.y + pinBox.height / 2, { steps: 3 })
  await ui.mouse.up()

  await expect.poll(async () => (await state()).spaces[0].pinned.map((node) => node.id)).toEqual(['autoscroll-35'])
  await expect(ui.locator('[aria-label="Today"] .row')).toHaveCount(34)
  await waitRowMotion(ui)

  // Scroll back to the bottom and push above the list top -> stops autoscroll, opens the shelf, and drops into Favorites.
  await ui.evaluate(() => {
    const list = document.querySelector('.scroll')!
    list.scrollTop = list.scrollHeight
  })
  const nextLast = (await ui.locator('[aria-label="Today"] .row').last().boundingBox())!
  await ui.mouse.move(nextLast.x + 40, nextLast.y + nextLast.height / 2)
  await ui.mouse.down()
  await ui.mouse.move(listBox.x + 60, 12, { steps: 8 })
  await expect(ui.locator('.favorites-shelf')).toHaveClass(/open/)
  await expect(ui.locator('.favorites-shelf')).toHaveClass(/latched/)
  await ui.mouse.up()

  await expect.poll(async () => (await state()).profiles[0].favorites.map((item) => item.id)).toEqual(['autoscroll-34'])
})

test('overshooting into top chrome opens and latches the Favorites shelf, keeps the floor steady when moving back down, and closes cleanly on cancel', async () => {
  const pinnedTab = await openTab('/shelf-pinned')
  await dispatch({ type: 'togglePin', id: pinnedTab })
  const firstToday = await openTab('/shelf-one')
  await openTab('/shelf-two')
  const ui = await sidebar()
  await expect(ui.locator('[aria-label="Pinned Tabs"] .row')).toHaveCount(1)
  await expect(ui.locator('[aria-label="Today"] .row')).toHaveCount(2)
  await waitRowMotion(ui)

  const pinnedRow = ui.locator('[aria-label="Pinned Tabs"] .row').first()
  const todayRow = ui.locator('[aria-label="Today"] .row').first()
  const todayBox = (await todayRow.boundingBox())!

  // Open shelf by overshooting to the top edge, then move back down over Pinned -> shelf stays open (floor steady), then cancel cleanly.
  await ui.mouse.move(todayBox.x + 50, todayBox.y + 20)
  await ui.mouse.down()
  await ui.mouse.move(todayBox.x + 50, 10, { steps: 8 })
  await expect(ui.locator('.favorites-shelf')).toHaveClass(/open/)
  await expect(ui.locator('.favorites-shelf')).toHaveClass(/latched/)
  await settleOverlay(ui)
  const pinnedWithShelfOpen = (await pinnedRow.boundingBox())!.y

  await ui.mouse.move(todayBox.x + 50, pinnedWithShelfOpen + 20, { steps: 5 })
  await expect(ui.locator('.favorites-shelf')).toHaveClass(/open/)
  await expect(ui.locator('.favorites-shelf')).not.toHaveClass(/latched/)
  expect(Math.round((await pinnedRow.boundingBox())!.y)).toBe(Math.round(pinnedWithShelfOpen))

  // Drop outside any target (Escape or release over nothing -> today row stays in place) and shelf closes cleanly.
  await ui.keyboard.press('Escape')
  await ui.mouse.up()
  await settleOverlay(ui)
  await expect(ui.locator('.favorites-shelf')).toHaveCount(0)
  expect((await state()).profiles[0].favorites.length).toBe(0)

  // Now overshoot onto the top chrome and drop -> lands as the first Favorite.
  const retryBox = (await ui.locator('[aria-label="Today"] .row').last().boundingBox())!
  await ui.mouse.move(retryBox.x + 50, retryBox.y + 20)
  await ui.mouse.down()
  await ui.mouse.move(retryBox.x + 50, 10, { steps: 8 })
  await expect(ui.locator('.favorites-shelf')).toHaveClass(/open/)
  await expect(ui.locator('.favorites-shelf')).toHaveClass(/latched/)
  await ui.mouse.up()

  await expect.poll(async () => (await state()).profiles[0].favorites.map((item) => item.id)).toEqual([firstToday])
})

test('dragging over filled Favorites parts the tiles to open a clear landing gap, handles full rows and overshoot, and reorders existing Favorites', async () => {
  const favA = await openTab('/gap-a')
  const favB = await openTab('/gap-b')
  const tabC = await openTab('/gap-c')
  const tabD = await openTab('/gap-d')
  await dispatch({ type: 'addFavorite', id: favA })
  await dispatch({ type: 'addFavorite', id: favB })

  const ui = await sidebar()
  await expect(ui.locator('.favorite')).toHaveCount(2)
  await expect(ui.locator('[aria-label="Today"] .row')).toHaveCount(2)
  await waitRowMotion(ui)

  const favBox = (await ui.locator('.favorites').boundingBox())!
  const tabCRow = ui.locator('[aria-label="Today"] .row').last()
  const tabCBox = (await tabCRow.boundingBox())!

  // Drag C over col 0 -> [SLOT, A, B], then col 1 -> [A, SLOT, B], then overshoot above Favorites -> stays latched at col 1 and drops between A and B.
  await ui.mouse.move(tabCBox.x + 50, tabCBox.y + 20)
  await ui.mouse.down()
  await ui.mouse.move(favBox.x + 30, favBox.y + 24, { steps: 6 })
  await expect.poll(() => favoriteOrder(ui)).toEqual([
    { id: 'SLOT', order: 0, slot: true },
    { id: favA, order: 1, slot: false },
    { id: favB, order: 2, slot: false }
  ])

  await ui.mouse.move(favBox.x + 120, favBox.y + 24, { steps: 6 })
  await expect.poll(() => favoriteOrder(ui)).toEqual([
    { id: favA, order: 0, slot: false },
    { id: 'SLOT', order: 1, slot: true },
    { id: favB, order: 2, slot: false }
  ])

  await ui.mouse.move(favBox.x + 120, 10, { steps: 4 })
  await expect.poll(() => favoriteOrder(ui)).toEqual([
    { id: favA, order: 0, slot: false },
    { id: 'SLOT', order: 1, slot: true },
    { id: favB, order: 2, slot: false }
  ])
  await waitFavoriteMotion(ui)
  await ui.mouse.up()

  await expect.poll(async () => (await state()).profiles[0].favorites.map((item) => item.id)).toEqual([favA, tabC, favB])
  await expect(ui.locator('.favorite')).toHaveCount(3)
  // Drop must settle without a post-drop bounce animation on .favorites or its tiles (dragend must not wipe pending).
  const postInsertAnimations = await ui.evaluate(() => {
    const grid = document.querySelector('.favorites')!
    return grid.getAnimations().length + [...grid.querySelectorAll('[data-fav-id]')].reduce((sum, tile) => sum + tile.getAnimations().length, 0)
  })
  expect(postInsertAnimations).toBe(0)
  await waitFavoriteMotion(ui)

  // Full 3-column row [A, C, B]: drag D into col 1 -> opens row 2 without clamping min-height during growth, moving down into Today holds the opened height steady until drop, then return and drop in col 1.
  const tabDBox = (await ui.locator('[aria-label="Today"] .row').first().boundingBox())!
  const oneRowHeight = (await ui.locator('.favorites').boundingBox())!.height
  await ui.mouse.move(tabDBox.x + 50, tabDBox.y + 20)
  await ui.mouse.down()
  await ui.mouse.move(favBox.x + 120, favBox.y + 24, { steps: 6 })
  await expect.poll(() => favoriteOrder(ui)).toEqual([
    { id: favA, order: 0, slot: false },
    { id: 'SLOT', order: 1, slot: true },
    { id: tabC, order: 2, slot: false },
    { id: favB, order: 3, slot: false }
  ])
  expect(await ui.evaluate(() => document.querySelector<HTMLElement>('.favorites')!.style.getPropertyValue('--fav-held-height'))).toBe('')
  await waitFavoriteMotion(ui)
  const twoRowHeight = (await ui.locator('.favorites').boundingBox())!.height
  expect(twoRowHeight).toBeGreaterThan(oneRowHeight + 40)

  const todayTopWithTwoRows = (await ui.locator('[aria-label="Today"] .row').first().boundingBox())!.y
  await ui.mouse.move(tabDBox.x + 50, todayTopWithTwoRows + 20, { steps: 5 })
  await expect(ui.locator('.favorite-slot')).toHaveCount(0)
  expect(await ui.evaluate(() => document.querySelector<HTMLElement>('.favorites')!.style.getPropertyValue('--fav-held-height'))).not.toBe('')
  expect(Math.round((await ui.locator('[aria-label="Today"] .row').first().boundingBox())!.y)).toBe(Math.round(todayTopWithTwoRows))

  await ui.mouse.move(favBox.x + 120, favBox.y + 24, { steps: 5 })
  await expect(ui.locator('.favorite-slot')).toHaveCount(1)
  await waitFavoriteMotion(ui)
  await ui.mouse.up()
  await expect.poll(async () => (await state()).profiles[0].favorites.map((item) => item.id)).toEqual([favA, tabD, tabC, favB])
  await expect(ui.locator('.favorite')).toHaveCount(4)
  const postGrowthAnimations = await ui.evaluate(() => {
    const grid = document.querySelector('.favorites')!
    return grid.getAnimations().length + [...grid.querySelectorAll('[data-fav-id]')].reduce((sum, tile) => sum + tile.getAnimations().length, 0)
  })
  expect(postGrowthAnimations).toBe(0)
  await waitFavoriteMotion(ui)

  // Reorder existing Favorite D (index 1) to row 2 col 0 (index 3) without adding a phantom .favorite-slot.
  const tileDBox = (await ui.locator(`[data-fav-id="${tabD}"]`).boundingBox())!
  const tileBBox = (await ui.locator(`[data-fav-id="${favB}"]`).boundingBox())!
  await ui.mouse.move(tileDBox.x + 30, tileDBox.y + 24)
  await ui.mouse.down()
  await ui.mouse.move(tileBBox.x + 30, tileBBox.y + 24, { steps: 8 })
  await expect(ui.locator('.favorite-slot')).toHaveCount(0)
  await expect.poll(() => favoriteOrder(ui)).toEqual([
    { id: favA, order: 0, slot: false },
    { id: tabC, order: 1, slot: false },
    { id: favB, order: 2, slot: false },
    { id: tabD, order: 3, slot: true }
  ])
  await ui.mouse.up()
  await expect.poll(async () => (await state()).profiles[0].favorites.map((item) => item.id)).toEqual([favA, tabC, favB, tabD])

  // Dropping an existing Favorite back onto its own slot is a clean no-op with no stuck slot state.
  const tileABox = (await ui.locator(`[data-fav-id="${favA}"]`).boundingBox())!
  await ui.mouse.move(tileABox.x + 30, tileABox.y + 24)
  await ui.mouse.down()
  await ui.mouse.move(tileABox.x + 36, tileABox.y + 24, { steps: 4 })
  await ui.mouse.up()
  await expect(ui.locator('.favorite.slot')).toHaveCount(0)
  expect((await state()).profiles[0].favorites.map((item) => item.id)).toEqual([favA, tabC, favB, tabD])
})

test('Favorites drag works with Reduce Motion, right sidebar, floating sidebar, and scrolled Favorites overshoot', async () => {
  for (let index = 1; index <= 12; index++) {
    const id = await openTab(`/grid-${index}`)
    await dispatch({ type: 'addFavorite', id })
  }
  const extraTab = await openTab('/grid-extra')
  await dispatch({ type: 'settings', patch: { reduceMotion: true, sidebarRight: true } })
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(900, 320))

  const ui = await sidebar()
  await expect(ui.locator('.favorite')).toHaveCount(12)
  await expect.poll(() => ui.evaluate(() => {
    const el = document.querySelector('.favorites')!
    return el.scrollHeight - el.clientHeight
  })).toBeGreaterThanOrEqual(56)

  // Scroll Favorites down one full row and overshoot above the grid on the right sidebar -> must target the first visible row (index >= 3), not index 0.
  const actualScrollTop = await ui.evaluate(() => {
    const el = document.querySelector('.favorites')!
    el.scrollTop = 56
    return el.scrollTop
  })
  expect(actualScrollTop).toBeGreaterThanOrEqual(56)
  const favBox = (await ui.locator('.favorites').boundingBox())!
  const rowBox = (await ui.locator('[aria-label="Today"] .row').first().boundingBox())!
  await ui.mouse.move(rowBox.x + 40, rowBox.y + 20)
  await ui.mouse.down()
  // Moving left over the page (outside the right sidebar column) must NOT open a Favorites slot.
  await ui.mouse.move(100, 20, { steps: 4 })
  await expect(ui.locator('.favorite-slot')).toHaveCount(0)
  // Overshooting above Favorites inside the right sidebar column targets col 0 of the first visible row.
  await ui.mouse.move(favBox.x + 30, 12, { steps: 6 })
  await expect(ui.locator('.favorite-slot')).toHaveCount(1)
  const slotOrder = await ui.evaluate(() => Number(document.querySelector<HTMLElement>('.favorite-slot')!.style.order))
  expect(slotOrder).toBeGreaterThanOrEqual(3)
  await ui.mouse.up()
  await expect.poll(async () => (await state()).profiles[0].favorites.map((item) => item.id).indexOf(extraTab)).toBe(slotOrder)

  // Floating sidebar with 0 Favorites: dragging up to the top of the floating sidebar opens the shelf and adds the Favorite.
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.window.win.setContentSize(900, 680)
    browser.state.profiles[0].favorites = []
    browser.space.today = [{ id: 'float-tab', url: 'http://127.0.0.1/float-tab', title: 'Float Tab' }]
    browser.changed()
  })
  await dispatch({ type: 'settings', patch: { sidebarRight: false, sidebarVisible: false } })
  await dispatch({ type: 'sidebarReveal', show: true })
  const out = await overlay()
  await expect(out.locator('.sidebar.floating [aria-label="Today"] .row')).toHaveCount(1)
  const floatRow = (await out.locator('.sidebar.floating [aria-label="Today"] .row').first().boundingBox())!
  const floatSidebar = (await out.locator('.sidebar.floating').boundingBox())!
  await out.mouse.move(floatRow.x + 40, floatRow.y + 20)
  await out.mouse.down()
  await out.mouse.move(floatSidebar.x + 60, floatSidebar.y + 2, { steps: 6 })
  await expect(out.locator('.favorites-shelf')).toHaveClass(/open/)
  await expect(out.locator('.favorites-shelf')).toHaveClass(/latched/)
  await out.mouse.up()
  await expect.poll(async () => (await state()).profiles[0].favorites.map((item) => item.id)).toEqual(['float-tab'])
})

test('leaving to the page or grazing a window edge during a local drag keeps split preview and favorite reordering intact', async () => {
  const firstTab = await openTab('/leave-one')
  const secondTab = await openTab('/leave-two')
  const ui = await sidebar()
  await expect(ui.locator('[aria-label="Today"] .row')).toHaveCount(2)
  await waitRowMotion(ui)

  // Start a local drag on Today, hover the sibling center (split preview), move onto .favorites-drop (clears row hint),
  // then dispatch a window dragleave at (0,0) with relatedTarget: null (as Chromium emits when crossing onto the page),
  // and return to the sibling row -> split preview must still appear.
  await ui.evaluate(() => {
    const source = document.querySelectorAll('[aria-label="Today"] .row')[0]!
    const transfer = new DataTransfer()
    ;(window as any).__localTransfer = transfer
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(ui.locator('.favorites-drop')).toBeVisible()

  await ui.evaluate(() => {
    const transfer = (window as any).__localTransfer as DataTransfer
    const target = document.querySelectorAll('[aria-label="Today"] .row')[1]!
    const rect = target.getBoundingClientRect()
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: rect.left + rect.width * 0.3, clientY: rect.top + rect.height / 2 }))
  })
  await expect(ui.locator('.split-preview')).toHaveCount(1)

  await ui.evaluate(() => {
    const transfer = (window as any).__localTransfer as DataTransfer
    const fav = document.querySelector('.favorites-drop')!
    const rect = fav.getBoundingClientRect()
    fav.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: rect.left + 20, clientY: rect.top + 20 }))
  })
  await expect(ui.locator('.split-preview')).toHaveCount(0)

  await ui.evaluate(() => {
    const transfer = (window as any).__localTransfer as DataTransfer
    window.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, clientX: 0, clientY: 0, relatedTarget: null }))
    const target = document.querySelectorAll('[aria-label="Today"] .row')[1]!
    const rect = target.getBoundingClientRect()
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: rect.left + rect.width * 0.3, clientY: rect.top + rect.height / 2 }))
  })
  await expect(ui.locator('.split-preview')).toHaveCount(1)

  await ui.evaluate(() => {
    const source = document.querySelectorAll('[aria-label="Today"] .row')[0]!
    source.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: (window as any).__localTransfer }))
  })

  // With two Favorites, a local Favorite reorder that leaves at (0,0) clears the slot while away and still reorders without a phantom .favorite-slot on return.
  await dispatch({ type: 'addFavorite', id: firstTab })
  await dispatch({ type: 'addFavorite', id: secondTab })
  await expect(ui.locator('.favorite')).toHaveCount(2)

  await ui.evaluate(() => {
    const tiles = document.querySelectorAll('.favorite')
    const transfer = new DataTransfer()
    ;(window as any).__favTransfer = transfer
    tiles[0]!.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    const rect = tiles[1]!.getBoundingClientRect()
    tiles[1]!.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: rect.left + 20, clientY: rect.top + 20 }))
  })
  await expect(ui.locator('.favorite.slot')).toHaveCount(1)
  await expect(ui.locator('.favorite-slot')).toHaveCount(0)

  await ui.evaluate(() => {
    window.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, clientX: 0, clientY: 0, relatedTarget: null }))
  })
  await expect(ui.locator('.favorite.slot')).toHaveCount(0)

  await ui.evaluate(() => {
    const transfer = (window as any).__favTransfer as DataTransfer
    const secondTile = document.querySelectorAll('.favorite')[1]!
    const rect = secondTile.getBoundingClientRect()
    secondTile.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: rect.left + 20, clientY: rect.top + 20 }))
  })
  await expect(ui.locator('.favorite.slot')).toHaveCount(1)
  await expect(ui.locator('.favorite-slot')).toHaveCount(0)

  await ui.evaluate(() => {
    const firstTile = document.querySelectorAll('.favorite')[0]!
    firstTile.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: (window as any).__favTransfer }))
  })
})
