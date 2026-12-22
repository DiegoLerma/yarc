import { expect, test } from '@playwright/test'
import { app, base, dispatch, openTab, sidebar, state, useApp } from './app'

useApp()

const onlyNewWindowLeft = () => app.evaluate(() => (globalThis as any).arcBrowser.wins.filter((win: { open: boolean }) => win.open).length === 1)

test('dragging a tab in an empty space keeps Today still at drag start, opens Pin under the divider, and opens Favorites above the space name without flipping targets', async () => {
  await openTab('/no-shift-a')
  await openTab('/no-shift-b')
  const ui = await sidebar()
  const todayRows = ui.locator('.scroll > div:last-child .row')
  await expect(todayRows).toHaveCount(2)
  const initial = await ui.evaluate(() => {
    const row = document.querySelector('.scroll > div:last-child .row')!.getBoundingClientRect()
    const name = document.querySelector('.space-name')!.getBoundingClientRect()
    const divider = document.querySelector('.divider')!.getBoundingClientRect()
    return {
      rowY: row.y,
      nameY: name.y,
      nameCenter: { x: name.left + name.width / 2, y: name.top + name.height / 2 },
      dividerCenter: { x: divider.left + divider.width / 2, y: divider.top + divider.height / 2 }
    }
  })

  await ui.evaluate(() => {
    const row = document.querySelectorAll('.scroll > div:last-child .row')[1]
    const transfer = new DataTransfer()
    ;(window as any).__dragTransfer = transfer
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  expect(await todayRows.first().evaluate((row) => row.getBoundingClientRect().y)).toBe(initial.rowY)
  await expect(ui.locator('.drop-slot.open')).toHaveCount(0)

  await ui.evaluate(() => {
    const pinZone = document.querySelector('.pin-drop-zone')!
    pinZone.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
  })
  const pinSlot = ui.locator('.pin-drop-slot.open.active')
  await expect(pinSlot.locator('.drop-slot-box')).toHaveText('Drop to pin')
  await expect(ui.locator('.favorites-drop-slot.open')).toHaveCount(0)
  await expect.poll(async () => pinSlot.evaluate((slot) => slot.getBoundingClientRect().height)).toBeGreaterThanOrEqual(41)
  const afterPinOpen = await ui.evaluate(({ dividerCenter }) => {
    const nameY = document.querySelector('.space-name')!.getBoundingClientRect().y
    const underDivider = document.elementFromPoint(dividerCenter.x, dividerCenter.y)
    return { nameY, inPinSlot: Boolean(underDivider?.closest('.pin-drop-slot')) }
  }, initial)
  expect(afterPinOpen).toEqual({ nameY: initial.nameY, inPinSlot: true })

  await ui.evaluate(() => {
    const name = document.querySelector('.space-name')!
    const pinZone = document.querySelector('.pin-drop-zone')!
    name.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    pinZone.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, relatedTarget: name }))
  })
  const favSlot = ui.locator('.favorites-drop-slot.open.active')
  await expect(favSlot.locator('.drop-slot-box')).toHaveText('Drop to add to Favorites')
  await expect(ui.locator('.pin-drop-slot.open:not(.active)')).toHaveCount(1)
  await expect.poll(async () => favSlot.evaluate((slot) => slot.getBoundingClientRect().height)).toBeGreaterThanOrEqual(65)
  const underSpaceName = await ui.evaluate(({ nameCenter }) => Boolean(document.elementFromPoint(nameCenter.x, nameCenter.y)?.closest('.favorites-drop-slot')), initial)
  expect(underSpaceName).toBe(true)

  // Moving back down from Favorites into Pin keeps Favorites open so the Pin slot stays stationary under the pointer.
  await ui.evaluate(() => {
    const favZone = document.querySelector('.favorites-drop-zone')!
    const pinZone = document.querySelector('.pin-drop-zone')!
    pinZone.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    favZone.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, relatedTarget: pinZone }))
  })
  await expect(ui.locator('.pin-drop-slot.open.active')).toHaveCount(1)
  await expect(ui.locator('.favorites-drop-slot.open:not(.active)')).toHaveCount(1)

  await ui.evaluate(() => {
    const pinZone = document.querySelector('.pin-drop-zone')!
    pinZone.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, relatedTarget: document.querySelector('.row.newtab') }))
  })
  await expect(ui.locator('.drop-slot.open')).toHaveCount(0)

  await ui.evaluate(() => {
    const pinZone = document.querySelector('.pin-drop-zone')!
    const row = document.querySelectorAll('.scroll > div:last-child .row')[1]
    pinZone.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    pinZone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
  })
  await expect.poll(async () => (await state()).spaces[0].pinned.length).toBe(1)
  await expect(ui.locator('.drop-slot.open')).toHaveCount(0)
})

test('dragging a tab over the space name in a space with pinned tabs opens Favorites under the pointer and accepts the drop', async () => {
  const firstId = await openTab('/pin-first')
  await openTab('/fav-candidate')
  await dispatch({ type: 'togglePin', id: firstId })
  const ui = await sidebar()
  await expect(ui.locator('.pin-band .row')).toHaveCount(1)
  const todayRow = ui.locator('.scroll > div:last-child .row').first()
  await expect(todayRow).toBeVisible()
  const initial = await ui.evaluate(() => {
    const row = document.querySelector('.scroll > div:last-child .row')!.getBoundingClientRect()
    const name = document.querySelector('.space-name')!.getBoundingClientRect()
    return { rowY: row.y, nameCenter: { x: name.left + name.width / 2, y: name.top + name.height / 2 } }
  })

  await ui.evaluate(() => {
    const row = document.querySelector('.scroll > div:last-child .row')!
    const transfer = new DataTransfer()
    ;(window as any).__dragTransfer = transfer
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  expect(await todayRow.evaluate((row) => row.getBoundingClientRect().y)).toBe(initial.rowY)
  await expect(ui.locator('.drop-slot.open')).toHaveCount(0)

  await ui.evaluate(() => {
    const name = document.querySelector('.space-name')!
    name.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
  })
  const favSlot = ui.locator('.favorites-drop-slot.open.active')
  await expect(favSlot.locator('.drop-slot-box')).toHaveText('Drop to add to Favorites')
  await expect.poll(async () => favSlot.evaluate((slot) => slot.getBoundingClientRect().height)).toBeGreaterThanOrEqual(65)
  const hitFav = await ui.evaluate(({ nameCenter }) => Boolean(document.elementFromPoint(nameCenter.x, nameCenter.y)?.closest('.favorites-drop-slot')), initial)
  expect(hitFav).toBe(true)

  await ui.evaluate(() => {
    const slot = document.querySelector('.favorites-drop-slot')!
    const name = document.querySelector('.space-name')!
    slot.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    name.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, relatedTarget: slot }))
  })
  await expect(favSlot).toHaveCount(1)

  await ui.evaluate(() => {
    const name = document.querySelector('.space-name')!
    name.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, relatedTarget: document.querySelector('.pin-band .row') }))
  })
  await expect(ui.locator('.drop-slot.open')).toHaveCount(0)

  await ui.evaluate(() => {
    const name = document.querySelector('.space-name')!
    const row = document.querySelector('.scroll > div:last-child .row')!
    name.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    name.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
  })
  await expect.poll(async () => (await state()).profiles[0].favorites.length).toBe(1)
})

test('dragging a tab in a space with favorites opens Pin over the space name without moving Today at drag start', async () => {
  const favId = await openTab('/existing-fav')
  await openTab('/pin-candidate')
  await dispatch({ type: 'addFavorite', id: favId })
  const ui = await sidebar()
  await expect(ui.locator('.favorite')).toHaveCount(1)
  const todayRow = ui.locator('.scroll > div:last-child .row').first()
  await expect(todayRow).toBeVisible()
  const initialY = await todayRow.evaluate((row) => row.getBoundingClientRect().y)

  await ui.evaluate(() => {
    const row = document.querySelector('.scroll > div:last-child .row')!
    const transfer = new DataTransfer()
    ;(window as any).__dragTransfer = transfer
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  expect(await todayRow.evaluate((row) => row.getBoundingClientRect().y)).toBe(initialY)
  await expect(ui.locator('.drop-slot.open')).toHaveCount(0)

  await ui.evaluate(() => {
    const name = document.querySelector('.space-name')!
    name.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
  })
  const pinSlot = ui.locator('.pin-drop-slot.open.active')
  await expect(pinSlot.locator('.drop-slot-box')).toHaveText('Drop to pin')

  await ui.evaluate(() => {
    const pinZone = document.querySelector('.pin-drop-zone')!
    const row = document.querySelector('.scroll > div:last-child .row')!
    pinZone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
  })
  await expect.poll(async () => (await state()).spaces[0].pinned.length).toBe(1)
})

test('incoming sidebar drags open empty drop slots while external links are ignored', async () => {
  await openTab('/cross-target')
  const ui = await sidebar()
  await expect(ui.locator('.scroll > div:last-child .row')).toHaveCount(1)

  const externalAccepted = await ui.evaluate((url) => {
    const transfer = new DataTransfer()
    transfer.setData('text/uri-list', url)
    const pinZone = document.querySelector('.pin-drop-zone')!
    const favZone = document.querySelector('.favorites-drop-zone')!
    const pinOver = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer })
    const favOver = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer })
    pinZone.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    pinZone.dispatchEvent(pinOver)
    favZone.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    favZone.dispatchEvent(favOver)
    return { pin: pinOver.defaultPrevented, fav: favOver.defaultPrevented }
  }, `${base}/external-link`)
  expect(externalAccepted).toEqual({ pin: false, fav: false })
  await expect(ui.locator('.drop-slot.open')).toHaveCount(0)

  await ui.evaluate(() => {
    const transfer = new DataTransfer()
    transfer.setData('application/x-arc-item', 'tab-from-other-window')
    const pinZone = document.querySelector('.pin-drop-zone')!
    pinZone.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(ui.locator('.pin-drop-slot.open.active')).toHaveCount(1)
  await expect(ui.locator('.favorites-drop-slot.open')).toHaveCount(0)

  await ui.evaluate(() => {
    const pinZone = document.querySelector('.pin-drop-zone')!
    pinZone.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, relatedTarget: document.querySelector('.row.newtab') }))
  })
  await expect(ui.locator('.drop-slot.open')).toHaveCount(0)
})

test('on Windows and Linux with the address bar in the sidebar, dragging a tab keeps Today still at drag start and leaves the top bar and address bar untouched', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: on macOS the address is always in the sidebar')
  await openTab('/sidebar-address-fav')
  const previous = await sidebar()
  await dispatch({ type: 'settings', patch: { addressInSidebar: true } })
  await expect.poll(() => previous.isClosed()).toBe(true)
  await expect.poll(onlyNewWindowLeft).toBe(true)
  const ui = await sidebar()
  await expect(ui.locator('.sidebar .urlbar')).toBeVisible()
  await expect(ui.locator('.sidebar .topbar')).toHaveCSS('-webkit-app-region', 'drag')
  const todayRow = ui.locator('.scroll > div:last-child .row').first()
  const initialY = await todayRow.evaluate((row) => row.getBoundingClientRect().y)

  await ui.evaluate(() => {
    const row = document.querySelector('.scroll > div:last-child .row')!
    const transfer = new DataTransfer()
    ;(window as any).__dragTransfer = transfer
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  expect(await todayRow.evaluate((row) => row.getBoundingClientRect().y)).toBe(initialY)
  await expect(ui.locator('.sidebar .topbar')).toHaveCSS('-webkit-app-region', 'drag')
  await expect(ui.locator('.drop-slot.open')).toHaveCount(0)

  const urlbarAccepted = await ui.evaluate(() => {
    const urlbar = document.querySelector('.sidebar .urlbar')!
    const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer })
    urlbar.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    urlbar.dispatchEvent(over)
    return over.defaultPrevented
  })
  expect(urlbarAccepted).toBe(false)
  await expect(ui.locator('.drop-slot.open')).toHaveCount(0)

  await ui.evaluate(() => {
    const name = document.querySelector('.space-name')!
    name.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
  })
  const favSlot = ui.locator('.favorites-drop-slot.open.active')
  await expect.poll(async () => favSlot.evaluate((slot) => slot.getBoundingClientRect().height)).toBeGreaterThanOrEqual(65)
  const geom = await ui.evaluate(() => {
    const urlbar = document.querySelector('.sidebar .urlbar')!.getBoundingClientRect()
    const box = document.querySelector('.favorites-drop-slot .drop-slot-box')!.getBoundingClientRect()
    const name = document.querySelector('.space-name')!.getBoundingClientRect()
    return { urlbarBottom: urlbar.bottom, boxTop: box.top, boxBottom: box.bottom, nameTop: name.top }
  })
  expect(geom.boxTop).toBeGreaterThanOrEqual(geom.urlbarBottom)
  expect(geom.boxBottom).toBeLessThanOrEqual(geom.nameTop)

  await ui.evaluate(() => {
    const favZone = document.querySelector('.favorites-drop-zone')!
    const row = document.querySelector('.scroll > div:last-child .row')!
    favZone.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    favZone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
  })
  await expect.poll(async () => (await state()).profiles[0].favorites.length).toBe(1)
})
