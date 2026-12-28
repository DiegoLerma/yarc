import { expect, test, type Locator } from '@playwright/test'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  answerQuestion,
  app,
  base,
  captureNextMenu,
  capturedMenuLabels,
  chooseFromCapturedMenu,
  closeOverlay,
  dispatch,
  downloadsGoToNewFolder,
  hits,
  inActiveTab,
  openTab,
  otherSite,
  overlay,
  pageWithUrl,
  question,
  restart,
  scratchFolder,
  serveDownload,
  serveDownloadInHalves,
  sidebar,
  startAgain,
  state,
  toasts,
  useApp,
  userData
} from './app'

useApp()

const TWO_MEGABYTES = 'yarc'.repeat(2 ** 19)

/** Starts the download from a page, and gives its row in the Library once half of it is there. */
async function halfDownloaded(name: string, path = `/${name}`): Promise<Locator> {
  await openTab('/download-from-here')
  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.activeTab().wc.downloadURL(url), base + path)
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'downloads' } })
  const row = (await overlay()).locator('.lib-row', { hasText: name })
  await expect(row).toContainText(/1\.0.* of 2\.0 MB/)
  return row
}

const quit = () => app.evaluate(({ app }) => app.quit())

async function quitWith(button: string): Promise<void> {
  await quit()
  const closed = app.waitForEvent('close')
  await (await question()).getByRole('button', { name: button, exact: true }).click()
  await closed
}

const savedLists = () => {
  const profiles = join(userData, 'Profiles')
  if (!existsSync(profiles)) return []
  return readdirSync(profiles).map((id) => join(profiles, id, 'downloads.json')).filter((file) => existsSync(file))
}
const savedDownloads = () => savedLists().map((file) => readFileSync(file, 'utf8')).join()

test('a download can be paused and goes on where it was, and the file is whole', async () => {
  const folder = await downloadsGoToNewFolder()
  const { sendTheRest } = serveDownloadInHalves('film.bin', TWO_MEGABYTES)
  const row = await halfDownloaded('film.bin')

  await row.getByRole('button', { name: 'Pause film.bin' }).click()
  await expect(row).toContainText('Paused, 1.0 of 2.0 MB')

  sendTheRest()
  await row.getByRole('button', { name: 'Resume film.bin' }).click()
  await expect(row.getByRole('button', { name: 'Open film.bin' })).toBeVisible()
  expect(readFileSync(join(folder, 'film.bin'), 'utf8') === TWO_MEGABYTES, 'the file is what the server sent').toBe(true)
  expect(hits.filter((hit) => hit === '/film.bin')).toHaveLength(1)
})

test('cancelling a download removes what was there of it, and Try Again downloads it in the same row', async () => {
  const folder = await downloadsGoToNewFolder()
  const { sendTheRest } = serveDownloadInHalves('film.bin', TWO_MEGABYTES)
  const row = await halfDownloaded('film.bin')
  expect(readdirSync(folder), 'half a file never has the name of the whole one').toEqual(['film.bin.yarcdownload'])

  await row.getByRole('button', { name: 'Cancel film.bin' }).click()
  await expect(row).toContainText('Cancelled')
  await expect.poll(() => readdirSync(folder)).toEqual([])
  await expect((await toasts()).getByText('Couldn’t download')).toHaveCount(0)

  sendTheRest()
  await row.getByRole('button', { name: 'Try Again' }).click()
  await expect(row.getByRole('button', { name: 'Open film.bin' })).toBeVisible()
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
  await expect(row.getByRole('button', { name: 'Open film.bin' })).toBeVisible()
  await expect(row).toHaveCount(1)
  expect(readFileSync(join(folder, 'film.bin'), 'utf8') === TWO_MEGABYTES, 'the file is what the server sent').toBe(true)
})

test('quitting while a file downloads asks first: Cancel keeps it coming, Quit Anyway leaves nothing half done', async () => {
  const folder = await downloadsGoToNewFolder()
  serveDownloadInHalves('film.bin', TWO_MEGABYTES)
  const row = await halfDownloaded('film.bin')

  await quit()
  await expect(await question()).toContainText('film.bin is still downloading')
  await expect(await question()).toContainText('This site can’t continue a download, so it would have to start again.')
  await answerQuestion('Cancel')
  await expect(row).toContainText('1.0 of 2.0 MB')

  await quitWith('Quit Anyway')
  expect(readdirSync(folder)).toEqual([])

  await startAgain()
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'downloads' } })
  const failed = (await overlay()).locator('.lib-row', { hasText: 'film.bin' })
  await expect(failed).toContainText('Failed · YARC was closed')
  await expect(failed.getByRole('button', { name: 'Try Again' })).toBeVisible()
})

test('YARC also quits when the list of downloads can’t be saved, as on a full disk', async () => {
  await downloadsGoToNewFolder()
  serveDownloadInHalves('film.bin', TWO_MEGABYTES)
  await halfDownloaded('film.bin')
  await expect.poll(savedDownloads).toContain('film.bin')
  for (const list of savedLists()) mkdirSync(`${list}.tmp`)

  await quitWith('Quit Anyway')
})

test('a file that comes in when YARC quits goes on from there at the next start, and is whole', async () => {
  const folder = await downloadsGoToNewFolder()
  const { resumedFrom } = serveDownloadInHalves('film.bin', TWO_MEGABYTES, '"first cut"')
  await halfDownloaded('film.bin')
  await quit()
  await expect(await question()).toContainText('film.bin is still downloading')
  await expect(await question()).toContainText('It goes on when you open YARC again.')
  await quitWith('Quit')
  expect(readdirSync(folder)).toEqual(['film.bin.1.yarcdownload'])

  await startAgain()

  await expect.poll(() => readdirSync(folder)).toEqual(['film.bin'])
  expect(readFileSync(join(folder, 'film.bin'), 'utf8') === TWO_MEGABYTES, 'the file is what the server sent').toBe(true)
  expect(resumedFrom).toEqual([TWO_MEGABYTES.length / 2])
})

test('a file goes on after a restart where the site gives a new address each time', async () => {
  const folder = await downloadsGoToNewFolder()
  const { resumedFrom } = serveDownloadInHalves('film.bin', TWO_MEGABYTES, '"first cut"')
  await halfDownloaded('film.bin', '/latest/film.bin')
  await quitWith('Quit')
  await fetch(`${base}/latest/film.bin`, { redirect: 'manual' })

  await startAgain()

  await expect.poll(() => readdirSync(folder)).toEqual(['film.bin'])
  expect(readFileSync(join(folder, 'film.bin'), 'utf8') === TWO_MEGABYTES, 'the file is what the server sent').toBe(true)
  expect(resumedFrom).toEqual([TWO_MEGABYTES.length / 2])
})

test('a paused file is still paused after a restart, without a question, and Resume goes on from there', async () => {
  const folder = await downloadsGoToNewFolder()
  const { resumedFrom } = serveDownloadInHalves('film.bin', TWO_MEGABYTES, '"first cut"')
  const paused = await halfDownloaded('film.bin')
  await paused.getByRole('button', { name: 'Pause film.bin' }).click()
  await expect(paused).toContainText('Paused, 1.0 of 2.0 MB')
  const closed = app.waitForEvent('close')
  await quit()
  await closed

  await startAgain()
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'downloads' } })
  const row = (await overlay()).locator('.lib-row', { hasText: 'film.bin' })
  await expect(row).toContainText('Paused, 1.0 of 2.0 MB')
  await row.getByRole('button', { name: 'Resume film.bin' }).click()

  await expect(row.getByRole('button', { name: 'Open film.bin' })).toBeVisible()
  expect(readFileSync(join(folder, 'film.bin'), 'utf8') === TWO_MEGABYTES, 'the file is what the server sent').toBe(true)
  expect(resumedFrom).toEqual([TWO_MEGABYTES.length / 2])
})

test('a file that comes in when YARC is killed doesn’t look whole, and goes on at the next start', async () => {
  const folder = await downloadsGoToNewFolder()
  const { resumedFrom } = serveDownloadInHalves('film.bin', TWO_MEGABYTES, '"first cut"')
  await halfDownloaded('film.bin')
  await expect.poll(savedDownloads, 'the list is on disk').toContain('film.bin')
  await expect.poll(() => existsSync(join(userData, 'state.json')), 'the profile is on disk').toBe(true)
  const ended = new Promise((resolve) => app.process().once('exit', resolve))
  process.kill(await app.evaluate(() => process.pid), 'SIGKILL')
  await ended
  await expect.poll(() => existsSync(join(userData, 'lockfile')), 'Windows has let go of the profile').toBe(false)
  expect(readdirSync(folder)).toEqual(['film.bin.yarcdownload'])

  await startAgain()

  await expect.poll(() => readdirSync(folder)).toEqual(['film.bin'])
  expect(readFileSync(join(folder, 'film.bin'), 'utf8') === TWO_MEGABYTES, 'the file is what the server sent').toBe(true)
  expect(resumedFrom).toHaveLength(1)
})

test('a file that has changed on its site isn’t glued to the half of the old one', async () => {
  const folder = await downloadsGoToNewFolder()
  serveDownloadInHalves('film.bin', TWO_MEGABYTES, '"first cut"')
  await halfDownloaded('film.bin')
  await quitWith('Quit')
  const longerCut = `${TWO_MEGABYTES}the end`
  const { sendTheRest, resumedFrom } = serveDownloadInHalves('film.bin', longerCut, '"longer cut"')
  sendTheRest()

  await startAgain()
  const toast = (await toasts()).locator('.toast', { hasText: 'Couldn’t download film.bin' })
  await expect(toast).toBeVisible()
  expect(readdirSync(folder)).toEqual([])
  await toast.getByRole('button', { name: 'Try Again' }).click()

  await expect.poll(() => readdirSync(folder)).toEqual(['film.bin'])
  expect(readFileSync(join(folder, 'film.bin'), 'utf8') === longerCut, 'the file is the new one, whole').toBe(true)
  expect(resumedFrom).toEqual([])
})

test('a file goes on after a restart as soon as the computer is on the internet', async () => {
  const folder = await downloadsGoToNewFolder()
  const { resumedFrom } = serveDownloadInHalves('film.bin', TWO_MEGABYTES, '"first cut"')
  const paused = await halfDownloaded('film.bin')
  await paused.getByRole('button', { name: 'Pause film.bin' }).click()
  await expect(paused).toContainText('Paused')
  await restart()
  await app.evaluate(async ({ net }) => {
    const { downloads } = (globalThis as any).arcBrowser
    await downloads.load()
    downloads.all()[0].paused = false
    net.isOnline = () => {
      ;(globalThis as any).wasOffline = true
      return false
    }
    void downloads.goOn()
  })
  await expect.poll(() => app.evaluate(() => (globalThis as any).wasOffline)).toBe(true)
  expect(resumedFrom).toEqual([])
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.downloads.all()[0].state)).toBe('progressing')

  await app.evaluate(({ net }) => void (net.isOnline = () => true))

  await expect.poll(() => readdirSync(folder)).toEqual(['film.bin'])
  expect(resumedFrom).toEqual([TWO_MEGABYTES.length / 2])
})

test('a file that was all there when YARC stopped only gets its name at the next start', async () => {
  const folder = await downloadsGoToNewFolder()
  serveDownloadInHalves('film.bin', TWO_MEGABYTES, '"first cut"')
  await halfDownloaded('film.bin')
  await quitWith('Quit')
  writeFileSync(join(folder, 'film.bin.1.yarcdownload'), TWO_MEGABYTES)
  writeFileSync(join(folder, 'film.bin'), 'another film')

  await startAgain()

  await expect.poll(() => readdirSync(folder)).toEqual(['film (1).bin', 'film.bin'])
  expect(readFileSync(join(folder, 'film (1).bin'), 'utf8') === TWO_MEGABYTES, 'the file is what the server sent').toBe(true)
  expect(readFileSync(join(folder, 'film.bin'), 'utf8')).toBe('another film')
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'downloads' } })
  await expect((await overlay()).getByRole('button', { name: 'Open film (1).bin' })).toBeVisible()
  expect(hits.filter((hit) => hit === '/film.bin')).toHaveLength(1)
})

test('a paused file whose half was thrown away starts again with Resume', async () => {
  const folder = await downloadsGoToNewFolder()
  const { sendTheRest } = serveDownloadInHalves('film.bin', TWO_MEGABYTES, '"first cut"')
  const paused = await halfDownloaded('film.bin')
  await paused.getByRole('button', { name: 'Pause film.bin' }).click()
  await expect(paused).toContainText('Paused')
  await restart()
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'downloads' } })
  const row = (await overlay()).locator('.lib-row', { hasText: 'film.bin' })
  await expect(row).toContainText('Paused')
  rmSync(join(folder, 'film.bin.1.yarcdownload'))
  sendTheRest()

  await row.getByRole('button', { name: 'Resume film.bin' }).click()

  await expect(row.getByRole('button', { name: 'Open film.bin' })).toBeVisible()
  expect(readFileSync(join(folder, 'film.bin'), 'utf8') === TWO_MEGABYTES, 'the file is what the server sent').toBe(true)
})

test('a site that wants you to sign in again doesn’t cost you the half you have', async () => {
  const folder = await downloadsGoToNewFolder()
  serveDownloadInHalves('film.bin', TWO_MEGABYTES, '"first cut"')
  await halfDownloaded('film.bin')
  await quitWith('Quit')
  serveDownloadInHalves('film.bin', '<!doctype html><title>Sign in</title><h1>Sign in</h1>', '"sign in"').sendTheRest()

  await startAgain()
  const toast = (await toasts()).locator('.toast', { hasText: 'Couldn’t download film.bin' })
  await expect(toast).toBeVisible()
  expect(readdirSync(folder)).toEqual(['film.bin.1.yarcdownload'])
  const { resumedFrom } = serveDownloadInHalves('film.bin', TWO_MEGABYTES, '"first cut"')
  await toast.getByRole('button', { name: 'Try Again' }).click()

  await expect.poll(() => readdirSync(folder)).toEqual(['film.bin'])
  expect(readFileSync(join(folder, 'film.bin'), 'utf8') === TWO_MEGABYTES, 'the file is what the server sent').toBe(true)
  expect(resumedFrom).toEqual([TWO_MEGABYTES.length / 2])
})

test('Windows shutting down keeps the half of a file for the next start', async () => {
  test.skip(process.platform !== 'win32', 'Windows only: the message it sends before it shuts down')
  const folder = await downloadsGoToNewFolder()
  serveDownloadInHalves('film.bin', TWO_MEGABYTES, '"first cut"')
  await halfDownloaded('film.bin')

  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.emit('session-end'))

  expect(readdirSync(folder)).toEqual(['film.bin.1.yarcdownload'])
  expect(savedDownloads()).toContain('film.bin.1.yarcdownload')
})

test('deleting a profile takes its downloads off the list and off the disk, and leaves no half file behind', async () => {
  const folder = await downloadsGoToNewFolder()
  serveDownload('ticket.pdf', 'to the island')
  serveDownloadInHalves('film.bin', TWO_MEGABYTES, '"first cut"')
  await dispatch({ type: 'createSpace', name: 'Work', color: '#7c6cf2', profileId: 'new', profileName: 'Office' })
  await openTab('/tickets')
  await app.evaluate((_electron, address) => (globalThis as any).arcBrowser.activeTab().wc.downloadURL(address), `${base}/ticket.pdf`)
  await expect.poll(() => readdirSync(folder)).toEqual(['ticket.pdf'])
  await halfDownloaded('film.bin')
  await expect.poll(savedDownloads).toContain('film.bin')

  await app.evaluate(() => (globalThis as any).arcBrowser.spaces.deleteSpace((globalThis as any).arcBrowser.state.activeSpaceId))

  await expect.poll(async () => (await state()).downloads.map((download) => download.filename)).toEqual(['film.bin'])
  await quitWith('Quit Anyway')
  expect(savedDownloads()).toBe('')
  expect(readdirSync(folder)).toEqual(['ticket.pdf'])
})

test('a file with a name as long as a disk allows is saved, and keeps what kind of file it is', async () => {
  const folder = await downloadsGoToNewFolder()
  const longest = `${'minutes of the harbour meeting '.repeat(8)}.pdf`.padStart(255, 'x')
  serveDownload(encodeURIComponent(longest), 'all agreed')
  await openTab('/meetings')

  await app.evaluate((_electron, address) => (globalThis as any).arcBrowser.activeTab().wc.downloadURL(address), `${base}/${encodeURIComponent(longest)}`)

  await expect.poll(async () => (await state()).downloads.map((download) => download.state)).toEqual(['completed'])
  const [name] = readdirSync(folder)
  expect(name).toMatch(/^x*minutes of the harbour.*\.pdf$/)
  expect(readFileSync(join(folder, name), 'utf8')).toBe('all agreed')
})

test('the list of downloads is still there after a restart, and says which files are gone', async () => {
  const folder = await downloadsGoToNewFolder()
  serveDownload('ticket.pdf', 'to the island')
  serveDownload('offer.pdf', 'until friday')
  await openTab('/tickets')
  const signedIn = base.replace('http://', 'http://ferry:secret@')
  await app.evaluate((_electron, addresses) => addresses.forEach((address) => (globalThis as any).arcBrowser.activeTab().wc.session.downloadURL(address)), [`${signedIn}/ticket.pdf`, `${base}/offer.pdf`])
  await expect.poll(() => readdirSync(folder)).toEqual(['offer.pdf', 'ticket.pdf'])
  await restart()
  expect(savedDownloads()).toContain('ticket.pdf')
  expect(savedDownloads()).not.toContain('secret')
  rmSync(join(folder, 'offer.pdf'))

  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'downloads' } })
  const list = await overlay()
  await expect(list.locator('.lib-row', { hasText: 'offer.pdf' })).toContainText('Moved or deleted · 127.0.0.1')
  await expect(list.getByRole('button', { name: 'Open offer.pdf' })).toHaveCount(0)
  await expect(list.getByRole('button', { name: 'Open ticket.pdf' })).toBeVisible()
  await expect(list.getByText('Today', { exact: true })).toBeVisible()

  await list.getByRole('button', { name: 'Clear List' }).click()
  await expect(list.locator('.lib-row')).toHaveCount(0)
  await expect.poll(savedDownloads).toBe('[]')
  expect(readdirSync(folder)).toEqual(['ticket.pdf'])
})

test('clearing the last hour of history takes its downloads off the list and leaves older ones', async () => {
  await downloadsGoToNewFolder()
  serveDownload('ticket.pdf', 'to the island')
  serveDownload('offer.pdf', 'until friday')
  await openTab('/downloads')
  for (const name of ['ticket.pdf', 'offer.pdf']) await app.evaluate((_electron, address) => (globalThis as any).arcBrowser.activeTab().wc.downloadURL(address), `${base}/${name}`)
  await expect.poll(async () => (await state()).downloads.map((download) => download.state)).toEqual(['completed', 'completed'])
  await app.evaluate(() => ((globalThis as any).arcBrowser.downloads.items.find((download: any) => download.filename === 'offer.pdf').startedAt -= 2 * 3600_000))

  await (await overlay()).evaluate(() => (window as any).arc.clearData('hour', ['history']))

  expect((await state()).downloads.map((download) => download.filename)).toEqual(['offer.pdf'])
})

test('closing the last window while files download asks first, and the window stays', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: on macOS YARC goes on without a window')
  await downloadsGoToNewFolder()
  serveDownloadInHalves('film.bin', TWO_MEGABYTES)
  serveDownloadInHalves('song.bin', TWO_MEGABYTES)
  await halfDownloaded('film.bin')
  await halfDownloaded('song.bin')

  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.close())

  await expect(await question()).toContainText('2 files are still downloading')
  await expect(await question()).toContainText('They can’t be continued later, and would have to start again.')
  await answerQuestion('Cancel')
  await expect((await sidebar()).locator('.sidebar')).toBeVisible()
})

test('closing an incognito window asks while it downloads: Cancel keeps both, Close Anyway stops the file', async () => {
  const folder = await downloadsGoToNewFolder()
  serveDownloadInHalves('film.bin', TWO_MEGABYTES, '"first cut"')
  await app.evaluate((_electron, url) => {
    const incognito = (globalThis as any).arcBrowser.openIncognito(url)
    ;(globalThis as any).incognito = incognito
    incognito.activeTab().wc.downloadURL(`${new URL(url).origin}/film.bin`)
  }, `${base}/private`)
  await expect.poll(() => readdirSync(folder)).toEqual(['film.bin.yarcdownload'])
  const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  const close = () => app.evaluate(() => (globalThis as any).incognito.window.win.close())

  await close()
  await expect(await question()).toContainText('film.bin is still downloading')
  await expect(await question()).toContainText('It stops if you close this window.')
  await answerQuestion('Cancel')
  expect(await windows()).toBe(2)
  expect(readdirSync(folder)).toEqual(['film.bin.yarcdownload'])

  await close()
  await (await question()).getByRole('button', { name: 'Close Anyway' }).click()
  await expect.poll(windows).toBe(1)
  await expect.poll(() => readdirSync(folder)).toEqual([])
  expect(savedDownloads()).toBe('')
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

  await expect(await question()).toContainText('film.bin is still downloading')
  await answerQuestion('Cancel')
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(1)
})

test('restarting for an update asks first while a file downloads', async () => {
  await downloadsGoToNewFolder()
  serveDownloadInHalves('film.bin', TWO_MEGABYTES)
  const row = await halfDownloaded('film.bin')
  await app.evaluate(() => (globalThis as any).arcBrowser.updater.set({ state: 'ready', version: '9.0.2', notes: [] }))

  await dispatch({ type: 'relaunchUpdate' })

  await expect(await question()).toContainText('film.bin is still downloading')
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

test('the computer shutting down is not held up by a download that finishes at that moment, and its file is kept', async () => {
  const folder = await downloadsGoToNewFolder()
  serveDownload('song.txt', 'the whole song')
  await openTab('/download-from-here')
  const closed = app.waitForEvent('close')

  await app.evaluate(({ app, powerMonitor }, url) => {
    const page = (globalThis as any).arcBrowser.activeTab().wc
    page.session.once('will-download', (_event: unknown, item: Electron.DownloadItem) =>
      item.once('done', () => {
        powerMonitor.emit('shutdown')
        app.quit()
      })
    )
    page.downloadURL(url)
  }, `${base}/song.txt`)

  await closed
  expect(readFileSync(join(folder, 'song.txt'), 'utf8')).toBe('the whole song')
})

const photos = [1, 2, 3, 4, 5, 6].map((photo) => `photo-${photo}.jpg`)
const servePhotos = () => photos.forEach((photo) => serveDownload(photo, `picture of ${photo}`))
const wantsToSaveSeveral = async (site = base) => (await pageWithUrl('prompt.html')).getByRole('alertdialog', { name: `${new URL(site).host} wants to download several files` })
/** Run in a page, saves these files without a click. */
const save = (files: string[]) => `for (const file of ${JSON.stringify(files)}) { const link = document.createElement('a'); link.href = '/' + file; link.download = ''; link.click() }`
/** The same with files the page made itself, the only ones a sandboxed frame may save: Chromium would open the address of a file, one at a time. */
const saveMadeInPage = `for (const photo of ${JSON.stringify(photos)}) { const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([photo])); link.download = photo; link.click() }`
const showSandboxedFrame = () =>
  inActiveTab(`new Promise((loaded) => {
    const frame = document.createElement('iframe')
    Object.assign(frame, { id: 'sandboxed', sandbox: 'allow-scripts allow-downloads', src: '${otherSite()}/framed', onload: () => loaded() })
    document.body.append(frame)
  })`)
const inFrame = (address: string, code: string, byPerson = false) =>
  app.evaluate(
    (_electron, [wanted, source, userGesture]) =>
      (globalThis as any).arcBrowser.activeTab().wc.mainFrame.frames.find((frame: Electron.WebFrameMain) => frame.url === wanted).executeJavaScript(source, userGesture),
    [address, code, byPerson] as const
  )
// Playwright's click can land on the page around a frame of another site, and on macOS always does.
const clickInFrame = (address: string, name: string) => inFrame(address, `[...document.links].find((link) => link.textContent === '${name}').click()`, true)
const savedPhotos = (folder: string) => readdirSync(folder).filter((name) => name.endsWith('.jpg'))
/** Which of the photos the site sends first isn't always the same. */
const threeSavedAndThreeWaiting = (folder: string) => expect.poll(() => [savedPhotos(folder).length, readdirSync(folder).filter((name) => name.endsWith('.jpg.yarcdownload')).length]).toEqual([3, 3])

for (const [what, list] of [
  ['six invoices clicked one after another', '/invoices'],
  ['six invoices that each open a page that starts the file', '/invoices-that-start-by-themselves']
]) {
  test(`${what} are all saved without a question, each under a name of its own`, async () => {
    const folder = await downloadsGoToNewFolder()
    const months = ['january', 'february', 'march', 'april', 'may', 'june']
    months.forEach((month) => serveDownload(`${month}/invoice.pdf`, `invoice of ${month}`))
    const invoices = await openTab(list)
    const page = await pageWithUrl(list)

    for (const month of months) {
      await dispatch({ type: 'activate', id: invoices })
      await page.getByRole('link', { name: month, exact: true }).click()
      await expect.poll(async () => (await state()).downloads.length).toBe(months.indexOf(month) + 1)
    }

    await expect.poll(async () => (await state()).downloads.map((download) => download.state)).toEqual(months.map(() => 'completed'))
    expect(readdirSync(folder).map((name) => readFileSync(join(folder, name), 'utf8')).sort()).toEqual(months.map((month) => `invoice of ${month}`).sort())
  })
}

test('two files of the same name that come at the same moment are both kept', async () => {
  const folder = await downloadsGoToNewFolder()
  serveDownload('may/invoice.pdf', 'invoice of may')
  serveDownload('june/invoice.pdf', 'invoice of june')
  await openTab('/invoices')

  await app.evaluate((_electron, site) => {
    const { session } = (globalThis as any).arcBrowser.activeTab().wc
    for (const month of ['may', 'june']) session.downloadURL(`${site}/${month}/invoice.pdf`)
  }, base)

  await expect.poll(async () => (await state()).downloads.map((download) => download.state)).toEqual(['completed', 'completed'])
  expect(readdirSync(folder).map((name) => readFileSync(join(folder, name), 'utf8')).sort()).toEqual(['invoice of june', 'invoice of may'])
})

test('a site that saves many files by itself has to ask, and Allow saves those that waited and is remembered', async () => {
  const folder = await downloadsGoToNewFolder()
  servePhotos()
  await openTab('/album')
  const asked = await wantsToSaveSeveral()
  await threeSavedAndThreeWaiting(folder)
  await expect(asked).toBeVisible()

  await asked.getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => readdirSync(folder)).toEqual(photos)
  expect(photos.map((photo) => readFileSync(join(folder, photo), 'utf8'))).toEqual(photos.map((photo) => `picture of ${photo}`))
  await expect((await toasts()).getByText(/^Downloading \d more files? from/)).toBeVisible()

  await dispatch({ type: 'reload' })
  await expect.poll(async () => (await state()).downloads.filter((download) => download.state === 'completed').length).toBe(12)

  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'sites' } })
  const allowed = (await overlay()).locator('.set-row', { hasText: 'Several downloads' })
  await allowed.getByRole('button', { name: 'Forget' }).click()
  await expect(allowed).toHaveCount(0)
  await closeOverlay()
  await dispatch({ type: 'reload' })
  await expect(await wantsToSaveSeveral()).toBeVisible()
})

test('a site in a Little Window has to ask before it saves many files too', async () => {
  const folder = await downloadsGoToNewFolder()
  servePhotos()

  await dispatch({ type: 'littleArc', url: `${base}/album` })

  await expect(await wantsToSaveSeveral()).toBeVisible()
  await threeSavedAndThreeWaiting(folder)
})

test('a page has to ask before it saves many files while you leave it for another address', async () => {
  const folder = await downloadsGoToNewFolder()
  servePhotos()
  await openTab('/one')
  await inActiveTab(`onbeforeunload = () => void setTimeout(() => { ${save(photos)} })`)

  await dispatch({ type: 'open', url: `${base}/never-loads`, where: 'current' })

  await expect(await wantsToSaveSeveral()).toBeVisible()
  await threeSavedAndThreeWaiting(folder)
})

test('a page you leave for another address also has to ask before the tab that opened it saves many files', async () => {
  const folder = await downloadsGoToNewFolder()
  servePhotos()
  const opener = await openTab('/one')
  await inActiveTab(`void open('/two')`)
  await expect.poll(() => inActiveTab('location.pathname')).toBe('/two')
  await inActiveTab(`onbeforeunload = () => void setTimeout(() => {
    for (const photo of ${JSON.stringify(photos)}) {
      const frame = opener.document.createElement('iframe')
      opener.document.body.append(frame)
      frame.contentWindow.location.href = '/' + photo
    }
  })`)

  await dispatch({ type: 'open', url: `${base}/never-loads`, where: 'current' })
  await threeSavedAndThreeWaiting(folder)
  await dispatch({ type: 'activate', id: opener })

  await expect(await wantsToSaveSeveral()).toBeVisible()
})

test('files clicked in a sandboxed frame are all saved without a question, also while another tab opens its first page', async () => {
  const folder = await downloadsGoToNewFolder()
  const framed = `${otherSite()}/framed`
  await dispatch({ type: 'open', url: `${base}/never-loads`, where: 'tab' })
  await openTab('/one')
  await showSandboxedFrame()
  await inFrame(framed, `for (const photo of ${JSON.stringify(photos)}) { const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([photo])); link.download = link.textContent = photo; document.body.append(link) }`)

  for (const photo of photos) {
    await clickInFrame(framed, photo)
    await expect.poll(() => readdirSync(folder)).toContain(photo)
  }

  expect(readdirSync(folder)).toEqual(photos)
})

test('files clicked in a frame of another site are all saved without a question, also while you leave the page', async () => {
  const folder = await downloadsGoToNewFolder()
  servePhotos()
  const framed = `${otherSite()}/framed`
  await openTab('/with-frames')
  await inFrame(framed, `document.body.innerHTML = '${photos.map((photo) => `<a download href="/${photo}">${photo}</a>`).join('')}'`)

  await dispatch({ type: 'open', url: `${base}/never-loads`, where: 'current' })
  for (const photo of photos) {
    await clickInFrame(framed, photo)
    await expect.poll(() => readdirSync(folder)).toContain(photo)
  }

  expect(readdirSync(folder)).toEqual(photos)
})

test('a frame of another site has to ask in its own name before it saves many files, and Allow is for that site alone', async () => {
  const folder = await downloadsGoToNewFolder()
  servePhotos()
  await openTab('/with-frames')

  await inFrame(`${otherSite()}/framed`, save(photos))
  await threeSavedAndThreeWaiting(folder)
  await (await wantsToSaveSeveral(otherSite())).getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => readdirSync(folder)).toEqual(photos)
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'sites' } })
  await expect((await overlay()).locator('.set-row', { hasText: 'Several downloads' })).toContainText([new URL(otherSite()).host])
  await closeOverlay()

  await inActiveTab(save(photos))
  await expect(await wantsToSaveSeveral()).toBeVisible()
})

test('a sandboxed frame has to ask in the name of the site it is from', async () => {
  const folder = await downloadsGoToNewFolder()
  servePhotos()
  await openTab('/one')
  await showSandboxedFrame()

  await inFrame(`${otherSite()}/framed`, saveMadeInPage)

  await expect(await wantsToSaveSeveral(otherSite())).toBeVisible()
  await threeSavedAndThreeWaiting(folder)
})

test('a frame that goes to an address that names no site saves three files, and doesn’t ask for more in the name of the page around it', async () => {
  const folder = await downloadsGoToNewFolder()
  await openTab('/with-frames')

  await inFrame(`${otherSite()}/framed`, `void (location.href = ${JSON.stringify(`data:text/html,${encodeURIComponent(`<script>${saveMadeInPage}</script>`)}`)})`)

  await expect((await toasts()).getByText(/^Didn’t download \d more files? from this page$/).first()).toBeVisible()
  await expect.poll(() => readdirSync(folder)).toHaveLength(3)
  expect(savedPhotos(folder)).toHaveLength(3)
})

test('Allow in an incognito window also puts the file its site refused on the list', async () => {
  const folder = await downloadsGoToNewFolder()
  servePhotos()
  await app.evaluate((_electron, url) => void ((globalThis as any).incognito = (globalThis as any).arcBrowser.openIncognito(url)), `${base}/private`)
  await pageWithUrl('/private')
  const saveInIncognito = (files: string[]) => app.evaluate((_electron, code) => (globalThis as any).incognito.activeTab().wc.mainFrame.executeJavaScript(code), save(files))
  await saveInIncognito(photos.slice(0, 3))
  await expect.poll(() => savedPhotos(folder)).toHaveLength(3)
  await saveInIncognito(['empty-403'])

  await (await wantsToSaveSeveral()).getByRole('button', { name: 'Allow' }).click()

  const newest = () => app.evaluate(() => (globalThis as any).incognito.downloads.all()[0])
  await expect.poll(newest).toMatchObject({ url: `${base}/empty-403`, state: 'interrupted', failure: 'the site refused it' })
})

test('Not Now throws away the files that waited and says how many', async () => {
  const folder = await downloadsGoToNewFolder()
  servePhotos()
  serveDownloadInHalves('photo-6.jpg', TWO_MEGABYTES)
  await openTab('/album')
  const asked = await wantsToSaveSeveral()
  await threeSavedAndThreeWaiting(folder)

  await asked.getByRole('button', { name: 'Not Now' }).click()

  await expect((await toasts()).getByText(`Didn’t download 3 more files from ${new URL(base).host}`)).toBeVisible()
  await expect.poll(() => readdirSync(folder)).toHaveLength(3)
  expect((await state()).downloads.map((download) => download.filename).sort()).toEqual(savedPhotos(folder))
})

test('quitting while a site waits for an answer leaves nothing of its files behind', async () => {
  const folder = await downloadsGoToNewFolder()
  servePhotos()
  await openTab('/album')
  await expect(await wantsToSaveSeveral()).toBeVisible()
  await threeSavedAndThreeWaiting(folder)
  const saved = savedPhotos(folder)
  const closed = app.waitForEvent('close')

  await quit()

  await closed
  expect(readdirSync(folder)).toEqual(saved)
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

test('a file you choose to replace is still there when the download fails before it starts', async () => {
  const folder = scratchFolder()
  const mine = join(folder, 'thesis.pdf')
  writeFileSync(mine, 'years of work')
  await openTab('/with-links')

  // A test can't answer the system's own dialog, so it does what choosing there does.
  const saveOver = (address: string) =>
    app.evaluate(
      (_electron, [url, chosen]) => {
        const browser = (globalThis as any).arcBrowser
        const { wc } = browser.activeTab()
        wc.session.once('will-download', (_event: Electron.Event, item: Electron.DownloadItem) => item.setSavePath(chosen))
        browser.downloads.saveAs(wc, url)
      },
      [address, mine] as const
    )
  await saveOver(`${base}/empty-404`)
  await expect.poll(async () => (await state()).downloads.map((download) => download.failure)).toEqual(['the site refused it'])
  await saveOver('http://nobody-is-here.test/thesis.pdf')
  await expect.poll(async () => (await state()).downloads.map((download) => download.failure)).toEqual(['the connection was lost', 'the site refused it'])
  await dispatch({ type: 'downloadsClear' })
  await expect.poll(async () => (await state()).downloads).toEqual([])

  expect(readFileSync(mine, 'utf8')).toBe('years of work')
})
