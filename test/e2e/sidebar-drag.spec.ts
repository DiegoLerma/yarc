import { expect, test } from '@playwright/test'
import { app, base, dispatch, openTab, sidebar, state, useApp } from './app'

useApp()

const onlyNewWindowLeft = () => app.evaluate(() => (globalThis as any).arcBrowser.wins.filter((win: { open: boolean }) => win.open).length === 1)

test('dragging a tab in an empty space keeps Today rows still and opens Favorites above Pin in place', async () => {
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
  await expect(ui.locator('.upper-drop-band.open')).toHaveCount(1)
  expect(await todayRows.first().evaluate((row) => row.getBoundingClientRect().y)).toBe(initial.rowY)

  const hitCheck = await ui.evaluate(({ nameCenter, dividerCenter }) => {
    const targets = Array.from(document.querySelectorAll('.upper-drop-target'))
    const topTarget = targets[0]
    const bottomTarget = targets[1]
    const topRect = topTarget.getBoundingClientRect()
    const bottomRect = bottomTarget.getBoundingClientRect()
    return {
      labels: targets.map((el) => el.textContent?.trim()),
      topAboveBottom: topRect.bottom <= bottomRect.top,
      atSpaceName: document.elementFromPoint(nameCenter.x, nameCenter.y)?.textContent?.trim(),
      atDivider: document.elementFromPoint(dividerCenter.x, dividerCenter.y)?.textContent?.trim()
    }
  }, initial)
  expect(hitCheck).toEqual({
    labels: ['Drop to add to Favorites', 'Drop to pin'],
    topAboveBottom: true,
    atSpaceName: 'Drop to add to Favorites',
    atDivider: 'Drop to pin'
  })

  await ui.evaluate(() => {
    const pinTarget = document.querySelectorAll('.upper-drop-target')[1]
    const row = document.querySelectorAll('.scroll > div:last-child .row')[1]
    pinTarget.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    pinTarget.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
  })
  await expect.poll(async () => (await state()).spaces[0].pinned.length).toBe(1)
  await expect(ui.locator('.upper-drop-band.open')).toHaveCount(0)
})

test('dragging a tab in a space with pinned tabs shows Favorites over the space name without moving pinned rows', async () => {
  const pinnedId = await openTab('/pinned-one')
  await openTab('/fav-candidate')
  await dispatch({ type: 'togglePin', id: pinnedId })
  const ui = await sidebar()
  await expect(ui.locator('.scroll .row')).toHaveCount(3)
  const initial = await ui.evaluate(() => {
    const pinnedRow = document.querySelector('.scroll .row')!.getBoundingClientRect()
    const name = document.querySelector('.space-name')!.getBoundingClientRect()
    return {
      pinnedY: pinnedRow.y,
      nameCenter: { x: name.left + name.width / 2, y: name.top + name.height / 2 }
    }
  })

  await ui.evaluate(() => {
    const row = document.querySelector('.scroll > div:last-child .row')!
    const transfer = new DataTransfer()
    ;(window as any).__dragTransfer = transfer
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(ui.locator('.upper-drop-band.compact.open')).toHaveCount(1)
  expect(await ui.locator('.scroll .row').first().evaluate((row) => row.getBoundingClientRect().y)).toBe(initial.pinnedY)

  const hitLabel = await ui.evaluate(({ nameCenter }) => document.elementFromPoint(nameCenter.x, nameCenter.y)?.textContent?.trim(), initial)
  expect(hitLabel).toBe('Drop to add to Favorites')

  await ui.evaluate(() => {
    const target = document.querySelector('.upper-drop-target')!
    const row = document.querySelector('.scroll > div:last-child .row')!
    target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
  })
  await expect.poll(async () => (await state()).profiles[0].favorites.length).toBe(1)
})

test('dragging a tab in a space with favorites shows only Pin in place without moving Today rows', async () => {
  const favId = await openTab('/existing-fav')
  await openTab('/pin-candidate')
  await dispatch({ type: 'addFavorite', id: favId })
  const ui = await sidebar()
  const todayRow = ui.locator('.scroll > div:last-child .row').first()
  await expect(todayRow).toBeVisible()
  const initialY = await todayRow.evaluate((row) => row.getBoundingClientRect().y)

  await ui.evaluate(() => {
    const row = document.querySelector('.scroll > div:last-child .row')!
    const transfer = new DataTransfer()
    ;(window as any).__dragTransfer = transfer
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(ui.locator('.upper-drop-band.open')).toHaveCount(1)
  await expect(ui.locator('.upper-drop-target')).toHaveText(['Drop to pin'])
  expect(await todayRow.evaluate((row) => row.getBoundingClientRect().y)).toBe(initialY)

  await ui.evaluate(() => {
    const target = document.querySelector('.upper-drop-target')!
    const row = document.querySelector('.scroll > div:last-child .row')!
    target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
  })
  await expect.poll(async () => (await state()).spaces[0].pinned.length).toBe(1)
})

test('an incoming sidebar drag into an empty space reveals targets in place while external links are ignored', async () => {
  await openTab('/cross-target')
  const ui = await sidebar()
  const todayRow = ui.locator('.scroll > div:last-child .row').first()
  await expect(todayRow).toBeVisible()
  const initialY = await todayRow.evaluate((row) => row.getBoundingClientRect().y)

  const externalAccepted = await ui.evaluate((url) => {
    const transfer = new DataTransfer()
    transfer.setData('text/uri-list', url)
    const band = document.querySelector('.upper-drop-band')!
    const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer })
    band.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    band.dispatchEvent(over)
    return over.defaultPrevented
  }, `${base}/external-link`)
  expect(externalAccepted).toBe(false)
  await expect(ui.locator('.upper-drop-band.open')).toHaveCount(0)

  await ui.evaluate(() => {
    const transfer = new DataTransfer()
    transfer.setData('application/x-arc-item', 'tab-from-other-window')
    const band = document.querySelector('.upper-drop-band')!
    band.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await expect(ui.locator('.upper-drop-band.open')).toHaveCount(1)
  expect(await todayRow.evaluate((row) => row.getBoundingClientRect().y)).toBe(initialY)

  await ui.evaluate(() => {
    const band = document.querySelector('.upper-drop-band')!
    band.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, relatedTarget: document.querySelector('.row.newtab') }))
  })
  await expect(ui.locator('.upper-drop-band.open')).toHaveCount(0)
})

test('on Windows and Linux with the address bar in the sidebar, dragging a tab keeps Today rows still and leaves the top bar and address bar untouched', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: on macOS the address is always in the sidebar')
  await openTab('/sidebar-address-fav')
  await dispatch({ type: 'settings', patch: { addressInSidebar: true } })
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
  await expect(ui.locator('.upper-drop-band.open')).toHaveCount(1)
  expect(await todayRow.evaluate((row) => row.getBoundingClientRect().y)).toBe(initialY)
  await expect(ui.locator('.sidebar .topbar')).toHaveCSS('-webkit-app-region', 'drag')

  const urlbarAccepted = await ui.evaluate(() => {
    const urlbar = document.querySelector('.sidebar .urlbar')!
    const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer })
    urlbar.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    urlbar.dispatchEvent(over)
    return over.defaultPrevented
  })
  expect(urlbarAccepted).toBe(false)

  await ui.evaluate(() => {
    const favTarget = document.querySelectorAll('.upper-drop-target')[0]
    const row = document.querySelector('.scroll > div:last-child .row')!
    favTarget.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    favTarget.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: (window as any).__dragTransfer }))
  })
  await expect.poll(async () => (await state()).profiles[0].favorites.length).toBe(1)
})
