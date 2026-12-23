import { expect, test, type Locator } from '@playwright/test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  answerQuestion,
  app,
  base,
  captureNextMenu,
  capturedMenuLabels,
  chooseFromCapturedMenu,
  dispatch,
  downloadsGoToNewFolder,
  hits,
  openTab,
  overlay,
  question,
  scratchFolder,
  serveDownload,
  serveDownloadInHalves,
  sidebar,
  state,
  toasts,
  useApp
} from './app'

useApp()

const TWO_MEGABYTES = 'yarc'.repeat(2 ** 19)

/** Starts the download from a page, and gives its row in the Library once half of it is there. */
async function halfDownloaded(name: string): Promise<Locator> {
  await openTab('/download-from-here')
  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.activeTab().wc.downloadURL(url), `${base}/${name}`)
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'downloads' } })
  const row = (await overlay()).locator('.lib-row', { hasText: name })
  await expect(row).toContainText(/1\.0.* of 2\.0 MB/)
  return row
}

const quit = () => app.evaluate(({ app }) => app.quit())

test('a download can be paused and goes on where it was, and the file is whole', async () => {
  const folder = await downloadsGoToNewFolder()
  const { sendTheRest } = serveDownloadInHalves('film.bin', TWO_MEGABYTES)
  const row = await halfDownloaded('film.bin')

  await row.getByRole('button', { name: 'Pause film.bin' }).click()
  await expect(row).toContainText('Paused · 1.0 of 2.0 MB')

  sendTheRest()
  await row.getByRole('button', { name: 'Resume film.bin' }).click()
  await expect(row.getByRole('button', { name: 'Show in Folder' })).toBeVisible()
  expect(readFileSync(join(folder, 'film.bin'), 'utf8') === TWO_MEGABYTES, 'the file is what the server sent').toBe(true)
  expect(hits.filter((hit) => hit === '/film.bin')).toHaveLength(1)
})

test('cancelling a download removes what was there of it, and Try Again downloads it in the same row', async () => {
  const folder = await downloadsGoToNewFolder()
  const { sendTheRest } = serveDownloadInHalves('film.bin', TWO_MEGABYTES)
  const row = await halfDownloaded('film.bin')
  expect(readdirSync(folder)).toEqual(['film.bin'])

  await row.getByRole('button', { name: 'Cancel film.bin' }).click()
  await expect(row).toContainText('Cancelled')
  await expect.poll(() => readdirSync(folder)).toEqual([])
  await expect((await toasts()).getByText('Couldn’t download')).toHaveCount(0)

  sendTheRest()
  await row.getByRole('button', { name: 'Try Again' }).click()
  await expect(row.getByRole('button', { name: 'Show in Folder' })).toBeVisible()
  await expect(row).toHaveCount(1)
  expect(readFileSync(join(folder, 'film.bin'), 'utf8') === TWO_MEGABYTES, 'the file is what the server sent').toBe(true)
})

test('a download whose connection breaks says so, and Try Again on the toast gets the whole file', async () => {
  const folder = await downloadsGoToNewFolder()
  const { cutTheConnection, sendTheRest } = serveDownloadInHalves('film.bin', TWO_MEGABYTES)
  const row = await halfDownloaded('film.bin')

  cutTheConnection()
  const toast = (await toasts()).locator('.toast', { hasText: 'Couldn’t download film.bin' })
  await expect(toast).toBeVisible()
  await toast.hover()
  await expect(row).toContainText('Failed · the connection was lost')

  sendTheRest()
  await toast.getByRole('button', { name: 'Try Again' }).click()
  await expect(row.getByRole('button', { name: 'Show in Folder' })).toBeVisible()
  await expect(row).toHaveCount(1)
  expect(readFileSync(join(folder, 'film.bin'), 'utf8') === TWO_MEGABYTES, 'the file is what the server sent').toBe(true)
})

test('quitting while a file downloads asks first: Cancel keeps it coming, Quit Anyway leaves nothing half done', async () => {
  const folder = await downloadsGoToNewFolder()
  serveDownloadInHalves('film.bin', TWO_MEGABYTES)
  const row = await halfDownloaded('film.bin')

  await quit()
  await expect(await question()).toContainText('A download is still running')
  await expect(await question()).toContainText('film.bin stops if you quit now.')
  await answerQuestion('Cancel')
  await expect(row).toContainText('1.0 of 2.0 MB')

  await quit()
  await expect(await question()).toContainText('A download is still running')
  const closed = app.waitForEvent('close')
  await (await question()).getByRole('button', { name: 'Quit Anyway' }).click()
  await closed
  expect(readdirSync(folder)).toEqual([])
})

test('closing the last window while files download asks first, and the window stays', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: on macOS YARC goes on without a window')
  await downloadsGoToNewFolder()
  serveDownloadInHalves('film.bin', TWO_MEGABYTES)
  serveDownloadInHalves('song.bin', TWO_MEGABYTES)
  await halfDownloaded('film.bin')
  await halfDownloaded('song.bin')

  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.close())

  await expect(await question()).toContainText('2 downloads are still running')
  await answerQuestion('Cancel')
  await expect((await sidebar()).locator('.sidebar')).toBeVisible()
})

test('quitting asks about a download from an incognito window that is closed by now', async () => {
  const folder = await downloadsGoToNewFolder()
  const { sendTheRest } = serveDownloadInHalves('film.bin', TWO_MEGABYTES)
  await app.evaluate(async (_electron, url) => {
    const incognito = (globalThis as any).arcBrowser.openIncognito(url)
    ;(globalThis as any).incognito = incognito
    incognito.activeTab().wc.downloadURL(`${new URL(url).origin}/film.bin`)
  }, `${base}/private`)
  await expect.poll(() => existsSync(join(folder, 'film.bin'))).toBe(true)
  await app.evaluate(() => (globalThis as any).incognito.window.win.close())
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)

  await quit()

  await expect(await question()).toContainText('film.bin stops if you quit now.')
  await answerQuestion('Cancel')
  sendTheRest()
  await expect.poll(() => readFileSync(join(folder, 'film.bin')).length).toBe(TWO_MEGABYTES.length)
})

test('quitting with only a Little Window open brings a window back to ask in', async () => {
  await downloadsGoToNewFolder()
  serveDownloadInHalves('film.bin', TWO_MEGABYTES)
  await halfDownloaded('film.bin')
  await app.evaluate((_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    browser.openLittle(url)
    browser.window.win.close()
  }, `${base}/looked-up`)
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(0)

  await quit()

  await expect(await question()).toContainText('film.bin stops if you quit now.')
  await answerQuestion('Cancel')
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(1)
})

test('restarting for an update asks first while a file downloads', async () => {
  await downloadsGoToNewFolder()
  serveDownloadInHalves('film.bin', TWO_MEGABYTES)
  const row = await halfDownloaded('film.bin')
  await app.evaluate(() => (globalThis as any).arcBrowser.updater.set({ state: 'ready', version: '9.0.2', notes: [] }))

  await dispatch({ type: 'relaunchUpdate' })

  await expect(await question()).toContainText('A download is still running')
  await answerQuestion('Cancel')
  await expect(row).toContainText('1.0 of 2.0 MB')
})

test('the computer shutting down is not held up by a download', async () => {
  await downloadsGoToNewFolder()
  serveDownloadInHalves('film.bin', TWO_MEGABYTES)
  await halfDownloaded('film.bin')
  const closed = app.waitForEvent('close')

  await app.evaluate(({ app, powerMonitor }) => {
    powerMonitor.emit('shutdown')
    app.quit()
  })

  await closed
})

test('Save Link As and Save Image As ask where to put the file, and cancelling leaves no trace', async () => {
  const downloads = await downloadsGoToNewFolder()
  const elsewhere = scratchFolder()
  serveDownload('report.pdf', 'quarterly numbers')
  const tab = await openTab('/with-links')
  // A test can't answer the system's own dialog, so it does what choosing or cancelling there does, once YARC has asked for one.
  const answerNextPlace = (path?: string) =>
    app.evaluate(
      (_electron, [id, chosen]) => {
        const session = (globalThis as any).arcBrowser.live.get(id).wc.session as Electron.Session
        ;(globalThis as any).asked = undefined
        session.once('will-download', (_event, item) => {
          ;(globalThis as any).asked = item.getSavePath() === ''
          if (chosen) item.setSavePath(chosen)
          else item.cancel()
        })
      },
      [tab, path] as const
    )
  const wasAsked = () => app.evaluate(() => (globalThis as any).asked)
  const chooseOn = async (target: Partial<Electron.ContextMenuParams>, label: string) => {
    await captureNextMenu('pageMenu')
    await app.evaluate(
      (_electron, params) => (globalThis as any).arcBrowser.activeTab().wc.emit('context-menu', {}, { x: 0, y: 0, selectionText: '', mediaType: 'none', dictionarySuggestions: [], editFlags: {}, ...params }),
      target
    )
    expect(await capturedMenuLabels('pageMenu')).toContain(label)
    await chooseFromCapturedMenu('pageMenu', label)
  }

  await answerNextPlace()
  await chooseOn({ linkURL: `${base}/report.pdf` }, 'Save Link As…')
  await expect.poll(wasAsked).toBe(true)
  expect((await state()).downloads).toEqual([])

  await answerNextPlace(join(elsewhere, 'numbers.pdf'))
  await chooseOn({ linkURL: `${base}/report.pdf` }, 'Save Link As…')
  await expect.poll(async () => (await state()).downloads.map((download) => [download.filename, download.state])).toEqual([['numbers.pdf', 'completed']])
  expect(readFileSync(join(elsewhere, 'numbers.pdf'), 'utf8')).toBe('quarterly numbers')

  await answerNextPlace(join(elsewhere, 'icon.png'))
  await chooseOn({ mediaType: 'image', srcURL: `${base}/favicon.png` }, 'Save Image As…')
  await expect.poll(async () => (await state()).downloads[0]).toMatchObject({ filename: 'icon.png', state: 'completed' })
  expect(readdirSync(downloads)).toEqual([])
})
