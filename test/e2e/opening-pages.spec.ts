import { expect, test } from '@playwright/test'
import { readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  activeTabId,
  app,
  base,
  captureNextMenu,
  capturedMenuLabels,
  chooseFromCapturedMenu,
  dispatch,
  downloadsGoToNewFolder,
  hits,
  inActiveTab,
  moveAddressTo,
  openTab,
  otherSite,
  pageWithUrl,
  publicSite,
  restart,
  scratchFolder,
  serveDownload,
  sidebar,
  space,
  state,
  toasts,
  useApp,
  userData
} from './app'

useApp()

const requestsFor = (path: string) => hits.filter((hit) => hit === path).length
const addressField = async () => (await sidebar()).locator('.urlbar .host')
const today = async () => (await space()).today.map((tab) => tab.url)
const historyHere = () => app.evaluate(() => (globalThis as any).arcBrowser.profiles.history((globalThis as any).arcBrowser.space.profileId).recent().map((visit: { url: string }) => visit.url) as string[])
const downloaded = async (name: string) => expect((await toasts()).getByRole('button', { name: `Downloaded ${name}` })).toBeVisible()

test('the address keeps the part that says whose site it is in sight, in a wide window, a narrow one and the sidebar', async () => {
  // On macOS the address is always in the sidebar, which at its first width has no room for every port number.
  if (process.platform === 'darwin') await dispatch({ type: 'settings', patch: { sidebarWidth: 300 } })
  const lookalike = publicSite('www.paypal.com.secure-account-verification.customer-support.help-centre.shop.test')
  await openTab(`${lookalike}/sign-in`)
  const field = await addressField()
  const owner = field.locator('b')
  await expect(owner).toHaveText(new URL(publicSite()).host)
  await expect(owner).toBeInViewport({ ratio: 1 })
  await expect(field).toHaveAccessibleName(`Address: ${new URL(lookalike).host}, not secure`)

  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setSize(640, 600))
  await expect.poll(() => field.evaluate(() => innerWidth)).toBeLessThan(660)
  await expect(owner).toBeInViewport({ ratio: 1 })

  await moveAddressTo('sidebar')
  await dispatch({ type: 'settings', patch: { sidebarWidth: 300 } })
  await expect((await sidebar()).locator('.sidebar .urlbar .host b')).toBeInViewport({ ratio: 1 })
})

test('a page says it isn’t secure when others on the network can read along, one on this computer doesn’t', async () => {
  await openTab(`${publicSite()}/forum`)
  const field = await addressField()
  await expect(field).toHaveAccessibleName(`Address: ${new URL(publicSite()).host}, not secure`)

  await openTab('/one')

  await expect(field).toHaveAccessibleName(`Address: ${new URL(base).host}`)
})

test('typing the address of a file downloads it once and goes back to the tab before it', async () => {
  const folder = await downloadsGoToNewFolder()
  serveDownload('figures.csv', '1,2,3')
  const before = await openTab('/one')

  await dispatch({ type: 'open', url: `${base}/figures.csv`, where: 'tab' })

  await downloaded('figures.csv')
  await expect.poll(today).toEqual([`${base}/one`])
  expect(await activeTabId()).toBe(before)
  expect((await state()).archive).toEqual([])
  expect(requestsFor('/figures.csv')).toBe(1)
  expect(readdirSync(folder)).toEqual(['figures.csv'])
})

test('a link that opens a file in a new tab leaves no tab behind and goes back to the page it is on', async () => {
  await downloadsGoToNewFolder()
  serveDownload('child-of-one', 'a file')
  const opener = await openTab('/one')

  await (await pageWithUrl('/one')).locator('#blank').click()

  await downloaded('child-of-one')
  await expect.poll(today).toEqual([`${base}/one`])
  expect(await activeTabId()).toBe(opener)
  expect(requestsFor('/child-of-one')).toBe(1)
})

test('a link to a file from another app closes its Little Window and says so in the main window', async () => {
  await downloadsGoToNewFolder()
  serveDownload('invoice.pdf', 'a file')
  await openTab('/one')

  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.openExternalUrl(url), `${base}/invoice.pdf`)

  await downloaded('invoice.pdf')
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.openLittles().length)).toBe(0)
  expect(await today()).toEqual([`${base}/one`])
  expect((await state()).archive).toEqual([])
  expect(requestsFor('/invoice.pdf')).toBe(1)
})

test('a link to a file that would open in Peek closes Peek', async () => {
  await downloadsGoToNewFolder()
  serveDownload('photos.zip', 'a file')
  await openTab('/one')

  await app.evaluate((_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    browser.openPeek(browser.space.profileId, url)
  }, `${base}/photos.zip`)

  await downloaded('photos.zip')
  await expect.poll(async () => (await state()).peek).toBeUndefined()
  expect(requestsFor('/photos.zip')).toBe(1)
})

test('a pinned tab whose address became a file stays, and selecting it again does not download the file again', async () => {
  await downloadsGoToNewFolder()
  const pinned = await openTab('/report')
  await dispatch({ type: 'togglePin', id: pinned })
  await dispatch({ type: 'unload', id: pinned })
  serveDownload('report', 'a file')

  await dispatch({ type: 'activate', id: pinned })
  await downloaded('report')
  await openTab('/one')
  await dispatch({ type: 'activate', id: pinned })
  await openTab('/two')

  expect((await space()).pinned.map((node) => node.id)).toEqual([pinned])
  expect(requestsFor('/report'), 'the page once, and the file once').toBe(2)
})

test('a page that is stopped before it comes stays stopped until it is reloaded', async () => {
  await dispatch({ type: 'open', url: `${base}/hangs-once`, where: 'tab' })
  const stopped = await activeTabId()
  await expect.poll(() => requestsFor('/hangs-once')).toBe(1)
  const toolbar = await sidebar()

  await toolbar.getByTitle(/^Stop/).click()
  await expect(toolbar.getByTitle(/^Reload/)).toBeVisible()
  // This page takes 3 s, longer than YARC waits before it tries a page again.
  await openTab('/agent-slow-page')
  await dispatch({ type: 'activate', id: stopped })
  await expect(await addressField()).toHaveText(new URL(base).host)
  expect(requestsFor('/hangs-once')).toBe(1)

  await toolbar.getByTitle(/^Reload/).click()

  await expect((await pageWithUrl('/hangs-once')).locator('h1')).toHaveText('hangs-once')
})

test('a sleeping tab that is stopped as it wakes stays stopped until it is reloaded', async () => {
  const sleeping = await openTab('/hangs-on-wake')
  await openTab('/one')
  await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.sleepLive(id), sleeping)
  const toolbar = await sidebar()

  await dispatch({ type: 'activate', id: sleeping })
  await expect.poll(() => requestsFor('/hangs-on-wake')).toBe(2)
  await toolbar.getByTitle(/^Stop/).click()
  await expect(toolbar.getByTitle(/^Reload/)).toBeVisible()
  await openTab('/two')
  await dispatch({ type: 'activate', id: sleeping })
  expect(requestsFor('/hangs-on-wake'), 'once before it slept and once as it woke').toBe(2)

  await toolbar.getByTitle(/^Reload/).click()

  await expect((await pageWithUrl('/hangs-on-wake')).locator('h1')).toHaveText('hangs-on-wake')
})

test('Open Link in New Tab loads the page behind the one in front, at the size it will have', async () => {
  const opener = await openTab('/one')
  await captureNextMenu('linkMenu')
  await (await pageWithUrl('/one')).locator('#blank').click({ button: 'right' })
  await capturedMenuLabels('linkMenu')

  await chooseFromCapturedMenu('linkMenu', 'Open Link in New Tab')

  await expect((await sidebar()).locator('.row', { hasText: 'Page child-of-one' })).toBeVisible()
  expect(await activeTabId()).toBe(opener)
  const width = async (path: string) => (await pageWithUrl(path)).evaluate(() => innerWidth)
  expect(await width('/child-of-one')).toBe(await width('/one'))
})

test('while a new tab waits for its page, the address field shows the address and clicking it offers that address', async () => {
  await openTab('/one')

  await dispatch({ type: 'open', url: `${otherSite()}/never-loads`, where: 'tab' })

  await expect(await addressField()).toHaveText(new URL(otherSite()).host)
  await (await addressField()).click()
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.overlayMode)).toMatchObject({ kind: 'command', initial: `${otherSite()}/never-loads` })
})

test('a page that writes in a tab it opened can’t make it pose as the site it was opened for', async () => {
  await openTab('/one')

  await app.evaluate(
    (_electron, bank) =>
      (globalThis as any).arcBrowser.activeTab().wc.mainFrame.executeJavaScript(`window.open('${bank}').document.write('<title>My bank</title><h1>Sign in</h1>')`, true),
    `${otherSite()}/never-loads`
  )

  const toolbar = await sidebar()
  await expect(toolbar.locator('.row.active .title')).toHaveText('My bank')
  await expect(await addressField()).toHaveText('Search or Enter URL…')
  await expect(toolbar.locator('.row.active')).not.toHaveAttribute('title', /localhost/)
})

test('a tab keeps its icon on the same site, drops it on a site that has none, and a pinned tab has it back once it goes home', async () => {
  const id = await openTab('/with-favicon')
  const icon = (await sidebar()).locator('.row .favicon-wrap img')
  await expect(icon).toHaveCount(1)

  await dispatch({ type: 'open', url: `${base}/without-favicon`, where: 'current' })
  await expect.poll(() => requestsFor('/no-icon')).toBe(1)
  await inActiveTab(`fetch('/after-the-icon').then(() => 0)`)
  await expect(icon).toHaveCount(1)

  await dispatch({ type: 'togglePin', id })
  await dispatch({ type: 'open', url: `${otherSite()}/without-favicon`, where: 'current' })
  await expect(icon).toHaveCount(0)

  await dispatch({ type: 'close', id })
  await expect(icon).toHaveCount(1)
})

test('a site that can’t be reached does not wear the icon of the page before it', async () => {
  await openTab('/with-favicon')
  const icon = (await sidebar()).locator('.row .favicon-wrap img')
  await expect(icon).toHaveCount(1)

  await dispatch({ type: 'open', url: 'http://nowhere.test/', where: 'current' })
  await expect(icon).toHaveCount(0)

  await dispatch({ type: 'back' })
  await expect(icon).toHaveCount(1)
})

test('clearing out old icons spares the one of a site a tab can still go back to', async () => {
  await openTab('/with-favicon')
  const icon = (await sidebar()).locator('.row .favicon-wrap img')
  await expect(icon).toHaveCount(1)
  await dispatch({ type: 'open', url: `${otherSite()}/without-favicon`, where: 'current' })
  await expect(icon).toHaveCount(0)

  const folder = join(userData, 'Favicons')
  const [saved] = readdirSync(folder)
  utimesSync(join(folder, saved), new Date(0), new Date(0))
  await app.evaluate(() => (globalThis as any).arcBrowser.pruneFavicons())

  expect(readdirSync(folder)).toEqual([saved])
})

const withSignIn = (path: string, password = 'se%20cret', site = base) => `${site.replace('//', `//bob:${password}@`)}${path}`
const siteAnswers401 = () => expect.poll(async () => (await state()).live[await activeTabId()].problem?.code).toBe('HTTP 401')

test('a name and password typed inside an address open the page, and are not shown or kept anywhere', async () => {
  await dispatch({ type: 'open', url: withSignIn('/for-bob'), where: 'tab' })

  await expect((await pageWithUrl('/for-bob')).locator('h1')).toHaveText('for-bob')
  const id = await activeTabId()
  expect((await state()).live[id]).toMatchObject({ url: `${base}/for-bob`, address: `${base}/for-bob` })
  expect(await today()).toEqual([`${base}/for-bob`])
  expect(await historyHere()).toEqual([`${base}/for-bob`])
})

test('a pinned tab and a favorite saved with a name and password in their address open at every start', async () => {
  const bookmarks = join(scratchFolder(), 'bookmarks.html')
  const [pinnedSite, favoriteSite] = [base, otherSite()]
  writeFileSync(bookmarks, [pinnedSite, favoriteSite].map((site) => `<DT><A HREF="${withSignIn('/for-bob', undefined, site)}">For Bob</A>`).join(''))
  await dispatch({ type: 'import', source: 'bookmarks', path: bookmarks })
  const [pinned, favorite] = (await space()).pinned.flatMap((node) => (node.kind === 'folder' ? node.children : [node]))
  await dispatch({ type: 'addFavorite', id: favorite.id })
  const bothOpen = async () => {
    for (const { id, site } of [{ id: pinned.id, site: pinnedSite }, { id: favorite.id, site: favoriteSite }]) {
      await dispatch({ type: 'activate', id })
      await expect((await pageWithUrl(`${new URL(site).host}/for-bob`)).locator('h1')).toHaveText('for-bob')
    }
  }
  await bothOpen()

  await restart()
  await bothOpen()

  await restart()
  await bothOpen()
})

test('a name and password a site refuses are tried once, and the site’s answer shows', async () => {
  await dispatch({ type: 'open', url: withSignIn('/for-bob', 'wrong'), where: 'tab' })

  await siteAnswers401()
  expect(await today()).toEqual([`${base}/for-bob`])
  expect(requestsFor('/for-bob')).toBe(2)
})

test('a name and password the page never asked for are not given to the site when another tab opens it', async () => {
  await dispatch({ type: 'open', url: withSignIn('/open-to-all'), where: 'tab' })
  await expect((await pageWithUrl('/open-to-all')).locator('h1')).toHaveText('open-to-all')

  await dispatch({ type: 'open', url: `${base}/for-bob`, where: 'tab' })

  await siteAnswers401()
})

test('a link that holds a name and password is shown and kept without them, also while it is loading in a new tab', async () => {
  await openTab('/one')
  await inActiveTab(`location.href = '${withSignIn('/two')}'`)
  await expect.poll(today).toEqual([`${base}/two`])

  await inActiveTab(`Object.assign(document.createElement('a'), { href: '${withSignIn('/never-loads')}', target: '_blank' }).click()`)

  await expect.poll(today).toEqual([`${base}/never-loads`, `${base}/two`])
  await expect.poll(() => requestsFor('/never-loads')).toBe(1)
  expect(JSON.stringify([await state(), await historyHere()])).not.toContain('cret')
})
