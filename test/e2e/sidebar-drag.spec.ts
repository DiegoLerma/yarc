import { expect, test } from '@playwright/test'
import { app, base, dispatch, openTab, sidebar, state, useApp } from './app'

useApp()

const createCanvas = (name: string): Promise<string> =>
  app.evaluate((_electron, canvasName) => {
    const browser = (globalThis as any).arcBrowser
    const id = browser.canvases.create(browser.space, canvasName).id
    browser.changed()
    return id
  }, name)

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
