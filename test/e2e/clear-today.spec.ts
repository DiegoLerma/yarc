import { expect, test } from '@playwright/test'
import { app, base, dispatch, mod, openTab, sidebar, space, state, toasts, useApp } from './app'

useApp()

const todayUrls = async () => (await space()).today.map((tab) => tab.url.replace(base, ''))
const inTab = <T>(id: string, code: string) =>
  app.evaluate((_electron, [tabId, source]) => (globalThis as any).arcBrowser.live.get(tabId).wc.executeJavaScript(source), [id, code] as const) as Promise<T>

// Until the new window has the focus, what the test does next still lands in the first one.
async function openSecondWindowInFront(): Promise<void> {
  await app.evaluate(() => (globalThis as any).arcBrowser.openNewWindow())
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow() === (globalThis as any).arcBrowser.wins[1]?.main.win)).toBe(true)
}

test('clicking Clear keeps the active tab and arms Clear all', async () => {
  await openTab('/one')
  const two = await openTab('/two')
  const clearButton = (await sidebar()).getByRole('button', { name: /Clear/ })

  await expect(clearButton).toHaveText('↓ Clear')
  await (await sidebar()).locator('.divider').hover()
  await expect(clearButton).toHaveCSS('opacity', '1')

  await clearButton.click()
  await expect.poll(todayUrls).toEqual(['/two'])
  expect((await space()).activeItemId).toBe(two)
  await expect(clearButton).toHaveText('↓ Clear all')
  await expect(clearButton).toHaveCSS('opacity', '1')
})

test('switching tabs or spaces disarms Clear all', async () => {
  const pinned = await openTab('/pinned')
  await dispatch({ type: 'togglePin', id: pinned })
  await openTab('/idle')
  const active = await openTab('/active')
  const firstSpaceId = (await space()).id
  await dispatch({ type: 'createSpace', name: 'Work', color: '#4f46e5' })
  const workSpaceId = (await space()).id
  await dispatch({ type: 'switchSpace', id: firstSpaceId })
  const clearButton = (await sidebar()).getByRole('button', { name: /Clear/ })

  await dispatch({ type: 'clearToday' })
  await expect(clearButton).toHaveText('↓ Clear all')

  await dispatch({ type: 'switchSpace', id: workSpaceId })
  await dispatch({ type: 'switchSpace', id: firstSpaceId })
  await expect(clearButton).toHaveText('↓ Clear')

  await dispatch({ type: 'clearToday' })
  await expect(clearButton).toHaveText('↓ Clear all')

  await dispatch({ type: 'activate', id: pinned })
  await dispatch({ type: 'activate', id: active })
  await expect(clearButton).toHaveText('↓ Clear')

  await dispatch({ type: 'activate', id: pinned })
  await dispatch({ type: 'clearToday' })
  expect(await todayUrls()).toEqual([])
  await expect((await toasts()).locator('.toast', { hasText: 'Today cleared' })).toBeVisible()
})

test('first Clear protects every pane of the active split and closes background Today tabs; second Clear empties them', async () => {
  await openTab('/bg')
  await openTab('/left')
  await dispatch({ type: 'open', url: `${base}/right`, where: 'split' })
  await expect.poll(async () => (await state()).layout.views.length).toBe(2)

  await dispatch({ type: 'clearToday' })
  expect(await todayUrls()).toEqual(['/right', '/left'])

  await dispatch({ type: 'clearToday' })
  expect(await todayUrls()).toEqual([])
})

test('second Clear on an active Pinned and Today split activates the surviving pinned tab', async () => {
  const pinned = await openTab('/pinned')
  await dispatch({ type: 'togglePin', id: pinned })
  await dispatch({ type: 'activate', id: pinned })
  await dispatch({ type: 'open', url: `${base}/temp`, where: 'split' })
  await expect.poll(async () => (await state()).layout.views.length).toBe(2)
  const tempId = (await space()).today[0].id
  await dispatch({ type: 'activate', id: tempId })

  await dispatch({ type: 'clearToday' })
  expect(await todayUrls()).toEqual(['/temp'])
  const inUseToast = (await toasts()).locator('.toast', { hasText: 'This tab is in use · Clear again to close it' })
  await expect(inUseToast).toBeVisible()
  await expect(inUseToast.getByRole('button', { name: 'Undo' })).toHaveCount(0)

  await dispatch({ type: 'clearToday' })
  expect(await todayUrls()).toEqual([])
  expect((await space()).activeItemId).toBe(pinned)
})

test('double-clicking Clear and holding the Clear shortcut do not bypass the first step, while a fresh second press clears all', async () => {
  await openTab('/idle')
  const active = await openTab('/active')
  const clearButton = (await sidebar()).getByRole('button', { name: /Clear/ })

  await (await sidebar()).locator('.divider').hover()
  await clearButton.dblclick()
  await expect((await toasts()).locator('.toast', { hasText: 'Kept 1 tab in use · Clear again to close it' })).toBeVisible()
  expect(await todayUrls()).toEqual(['/active'])
  expect((await space()).activeItemId).toBe(active)
  await expect(clearButton).toHaveText('↓ Clear all')

  const sendClearShortcut = (autoRepeat: boolean) =>
    app.evaluate(
      (_electron, [held, repeat]) => {
        const ui = (globalThis as any).arcBrowser.window.ui
        ui.focus()
        const modifiers = repeat ? [held, 'shift', 'isAutoRepeat'] : [held, 'shift']
        ui.sendInputEvent({ type: 'keyDown', keyCode: 'K', modifiers })
        ui.sendInputEvent({ type: 'keyUp', keyCode: 'K', modifiers: [held, 'shift'] })
      },
      [mod, autoRepeat] as const
    )

  await sendClearShortcut(true)
  await app.evaluate(
    (_electron, held) => {
      const ui = (globalThis as any).arcBrowser.window.ui
      ui.sendInputEvent({ type: 'keyDown', keyCode: 'C', modifiers: [held, 'shift'] })
      ui.sendInputEvent({ type: 'keyUp', keyCode: 'C', modifiers: [held, 'shift'] })
    },
    mod
  )
  await expect((await toasts()).locator('.toast', { hasText: 'Copied' })).toBeVisible()
  expect(await todayUrls()).toEqual(['/active'])

  await sendClearShortcut(false)
  await expect.poll(todayUrls).toEqual([])
})

test('first Clear keeps a tab with an active media card or floating video while clearing idle tabs; second Clear closes it', async () => {
  await openTab('/idle')
  const video = await openTab('/video-page')
  await expect.poll(() => inTab(video, '(video => video.readyState >= 2 && video.videoWidth > 0)(document.getElementById("v"))')).toBe(true)
  const current = await openTab('/reading')
  await expect
    .poll(async () => {
      const media = (await state()).media
      return media.floating === video || media.cards.includes(video)
    })
    .toBe(true)

  await dispatch({ type: 'clearToday' })
  expect(await todayUrls()).toEqual(['/reading', '/video-page'])
  expect((await space()).activeItemId).toBe(current)

  await dispatch({ type: 'clearToday' })
  expect(await todayUrls()).toEqual([])
})

test('first Clear protects a Today tab visible in a second window on the same space, and second Clear refreshes both windows', async () => {
  await openTab('/idle')
  const firstTab = await openTab('/first')
  const secondTab = await openTab('/second')
  await dispatch({ type: 'activate', id: firstTab })

  await openSecondWindowInFront()
  await dispatch({ type: 'activate', id: secondTab })

  await dispatch({ type: 'clearToday' })
  expect(await todayUrls()).toEqual(['/second', '/first'])

  await dispatch({ type: 'clearToday' })
  expect(await todayUrls()).toEqual([])
  await expect
    .poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.every((window: any) => !window.open || window.layout.views.length === 0)))
    .toBe(true)
})

test('first Clear still protects a pane displayed in another window after its split partner closes elsewhere', async () => {
  await openTab('/idle')
  const firstTab = await openTab('/first')
  await dispatch({ type: 'open', url: `${base}/second`, where: 'split' })
  await expect.poll(async () => (await state()).layout.views.length).toBe(2)
  await dispatch({ type: 'activate', id: firstTab })

  await openSecondWindowInFront()
  const thirdTab = await openTab('/third')
  await dispatch({ type: 'activate', id: thirdTab })

  await dispatch({ type: 'close', id: firstTab })
  await expect
    .poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins[0].layout.views.map((pane: { id: string }) => pane.id)))
    .toContain((await space()).today.find((tab) => tab.url.endsWith('/second'))!.id)
  await dispatch({ type: 'clearToday' })
  expect(await todayUrls()).toEqual(['/third', '/second'])

  await dispatch({ type: 'clearToday' })
  expect(await todayUrls()).toEqual([])
})
