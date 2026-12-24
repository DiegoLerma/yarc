import { expect, test, type Page } from '@playwright/test'
import type { Action } from '../../src/shared/actions'
import { app, base, dispatch, extensionDir, inActiveTab, mod, openCommandBar, openTab, overlay, overlayKind, pageWithUrl, pressInActiveTab, restart, space, toasts, useApp } from './app'

useApp()

const HOUR = 3600_000

const sheet = async () => (await overlay()).getByRole('dialog', { name: 'Clear Browsing Data' })
const openSheet = async () => {
  await dispatch({ type: 'command', id: 'clearData' })
  await expect(await sheet()).toBeVisible()
  return sheet()
}
const said = async (text: string) => expect((await toasts()).locator('.toast', { hasText: text })).toBeVisible()

/** Pages open in the space in front, each so many hours ago. */
const visited = (pages: Record<string, number>) =>
  app.evaluate((_electron, visits) => {
    const browser = (globalThis as any).arcBrowser
    for (const [url, time] of visits) browser.profiles.history(browser.space.profileId).visit(url, new URL(url).hostname, time)
  }, Object.entries(pages).map(([url, hoursAgo]) => [url, Date.now() - hoursAgo * HOUR] as const))
const historyHere = () => app.evaluate(() => (globalThis as any).arcBrowser.profiles.history((globalThis as any).arcBrowser.space.profileId).recent().map((visit: { url: string }) => visit.url) as string[])
const cookiesHere = () => app.evaluate(async () => (await (globalThis as any).arcBrowser.profiles.get((globalThis as any).arcBrowser.space.profileId).session.cookies.get({})).map((cookie: { name: string }) => cookie.name).sort() as string[])

test('the sheet opens with its shortcut, from the command bar, from History and from Settings', async () => {
  await openTab('/one')
  await pressInActiveTab(process.platform === 'darwin' ? 'Backspace' : 'Delete', [mod, 'shift'])
  await expect(await sheet()).toBeVisible()
  await (await sheet()).getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(overlayKind).toBe('none')

  for (const word of ['cookies', 'cache', 'history', 'delete']) {
    const bar = await openCommandBar()
    await bar.locator('.command input').fill(word)
    await expect(bar.locator('.result .t', { hasText: 'Clear Browsing Data…' })).toBeVisible()
  }
  await (await overlay()).locator('.result .t', { hasText: 'Clear Browsing Data…' }).click()
  await expect(await sheet()).toBeVisible()

  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'history' } })
  await (await overlay()).getByRole('button', { name: 'Clear…' }).click()
  await expect(await sheet()).toBeVisible()

  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'general' } })
  await (await overlay()).getByRole('button', { name: 'Clear…' }).click()
  await expect(await sheet()).toBeVisible()
})

test('clearing the last hour of history leaves older pages, and the command bar no longer offers the cleared ones', async () => {
  await visited({ 'https://recent.example/': 0.5, 'https://earlier.example/': 5 })
  const clearing = await openSheet()
  await expect(clearing.getByRole('radio', { name: 'Last hour' })).toBeChecked()
  await expect(clearing.getByRole('checkbox', { name: 'History' })).toBeChecked()
  await expect(clearing.getByRole('checkbox', { checked: true })).toHaveCount(1)
  await expect(clearing).toContainText('1 page')
  await clearing.getByRole('radio', { name: 'All time' }).click()
  await expect(clearing).toContainText('2 pages')
  await clearing.getByRole('radio', { name: 'Last hour' }).click()
  await expect(clearing).toContainText('1 page')
  await clearing.getByRole('checkbox', { name: 'History' }).uncheck()
  await expect(clearing.getByRole('button', { name: 'Clear Data' })).toBeDisabled()
  await clearing.getByRole('checkbox', { name: 'History' }).check()

  await clearing.getByRole('button', { name: 'Clear Data' }).click()

  await said('Cleared 1 page')
  await expect.poll(overlayKind).toBe('none')
  expect(await historyHere()).toEqual(['https://earlier.example/'])
  const bar = await openCommandBar()
  await bar.locator('.command input').fill('example')
  await expect(bar.locator('.result .t', { hasText: 'earlier.example' })).toBeVisible()
  await expect(bar.locator('.result .t', { hasText: 'recent.example' })).toHaveCount(0)
})

const EVERY_STORE = `
  const inDatabase = (mode, ask) => new Promise((done, failed) => {
    const opening = indexedDB.open('kept', 1)
    opening.onupgradeneeded = () => opening.result.createObjectStore('logins')
    opening.onerror = () => failed(opening.error)
    opening.onsuccess = () => {
      const request = ask(opening.result.transaction('logins', mode).objectStore('logins'))
      request.onsuccess = () => (opening.result.close(), done(request.result))
    }
  })
  const signIn = async () => {
    localStorage.setItem('login', 'yes')
    await inDatabase('readwrite', (store) => store.put('yes', 'login'))
    await (await navigator.storage.getDirectory()).getFileHandle('login', { create: true })
    await globalThis.chrome?.storage?.local.set({ login: 'yes' })
  }
  const kept = async () => ({
    localStorage: localStorage.getItem('login') ?? 'gone',
    database: (await inDatabase('readonly', (store) => store.get('login'))) ?? 'gone',
    files: await navigator.storage.getDirectory().then((root) => root.getFileHandle('login')).then(() => 'yes', () => 'gone'),
    ...(globalThis.chrome?.storage && { extension: (await chrome.storage.local.get('login')).login ?? 'gone' })
  })
`

test('clearing cookies signs sites out for good, while the open page keeps working and extensions stay signed in', async () => {
  await openTab('/shop')
  const { profileId } = await space()
  const dir = extensionDir({
    'manifest.json': { manifest_version: 3, name: 'keeper', version: '1.0', permissions: ['storage'] },
    'page.html': '<!doctype html><script src="page.js"></script>',
    'page.js': `${EVERY_STORE}; Object.assign(globalThis, { signIn, kept })`
  })
  const extension = await app.evaluate(
    async (_electron, { id, folder }) => (await (globalThis as any).arcBrowser.profiles.get(id).session.extensions.loadExtension(folder)).id as string,
    { id: profileId, folder: dir }
  )
  await openTab(`chrome-extension://${extension}/page.html`)
  const extensionPage = await pageWithUrl(`chrome-extension://${extension}/page.html`)
  await extensionPage.evaluate(() => (globalThis as any).signIn())
  await openTab('/shop')
  await inActiveTab(`(async () => { ${EVERY_STORE}; document.cookie = 'visit=1'; document.cookie = 'member=1; max-age=9999'; await signIn() })()`)
  await expect.poll(cookiesHere).toEqual(['member', 'visit'])

  const clearing = await openSheet()
  await clearing.getByRole('checkbox', { name: 'History' }).uncheck()
  await expect(clearing).not.toContainText('go completely')
  await clearing.getByRole('checkbox', { name: 'Cookies and site data' }).check()
  await expect(clearing).toContainText('go completely')
  await clearing.getByRole('button', { name: 'Clear Data' }).click()

  await said('Cleared browsing data')
  expect(await cookiesHere()).toEqual([])
  expect(await inActiveTab(`(async () => { ${EVERY_STORE}; return kept() })()`)).toEqual({ localStorage: 'gone', database: 'gone', files: 'gone' })
  expect(await inActiveTab(`fetch('/shop/basket').then((answer) => answer.status)`)).toBe(200)
  expect(await extensionPage.evaluate(() => (globalThis as any).kept())).toEqual({ localStorage: 'yes', database: 'yes', files: 'yes', extension: 'yes' })
  await inActiveTab(`document.cookie = 'after=1'`)
  await expect.poll(cookiesHere).toEqual(['after'])

  await restart()
  await expect.poll(cookiesHere, 'a visit’s cookies made after clearing are still kept, the cleared ones aren’t back').toEqual(['after'])
})

test('another profile keeps its history, archived tabs and cookies', async () => {
  const browseHere = async (name: string) => {
    await visited({ [`https://${name}.example/`]: 0.1 })
    await dispatch({ type: 'close', id: await openTab(`/${name}`) })
    await openTab('/shop')
    await inActiveTab(`document.cookie = '${name}=1; max-age=9999'`)
    await expect.poll(cookiesHere).toEqual([name])
  }
  const home = await space()
  await browseHere('home')
  await dispatch({ type: 'createSpace', name: 'Work', color: '#7c6cf2', profileId: 'new', profileName: 'Office' })
  await browseHere('work')

  const clearing = await openSheet()
  await expect(clearing).toContainText('From the profile “Office”. Your other profiles keep theirs.')
  await expect(clearing).toContainText('1 tab')
  await clearing.getByRole('radio', { name: 'All time' }).click()
  for (const kind of ['Archived tabs', 'Cookies and site data', 'Cached files']) await clearing.getByRole('checkbox', { name: kind }).check()
  await clearing.getByRole('button', { name: 'Clear Data' }).click()

  await said('Cleared browsing data')
  expect(await historyHere()).toEqual([])
  expect(await cookiesHere()).toEqual([])
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.state.archive.map((tab: { url: string }) => tab.url))).toEqual([`${base}/home`])
  await dispatch({ type: 'switchSpace', id: home.id })
  expect(await historyHere()).toContain('https://home.example/')
  expect(await cookiesHere()).toEqual(['home'])
})

test('an incognito window doesn’t offer to clear anything, and says why', async () => {
  await app.evaluate((_electron, url) => void ((globalThis as any).incognito = (globalThis as any).arcBrowser.openIncognito(url)), `${base}/private`)
  const inIncognito = (action: Action) => app.evaluate((_electron, sent) => (globalThis as any).incognito.dispatch(sent), action)
  const isIncognito = (page: Page) => page.evaluate(async () => (await (globalThis as any).arc.getState()).incognito as boolean)
  await inIncognito({ type: 'overlay', mode: { kind: 'library', tab: 'history' } })
  let panels: Page | undefined
  await expect.poll(async () => {
    for (const page of app.windows()) if (page.url().includes('overlay.html') && (await isIncognito(page))) panels = page
    return !!panels
  }).toBe(true)

  await expect(panels!.getByPlaceholder('Search history')).toBeVisible()
  await expect(panels!.getByRole('button', { name: 'Clear…' })).toHaveCount(0)
  await inIncognito({ type: 'overlay', mode: { kind: 'settings', section: 'general' } })
  await expect(panels!.getByText('Archive unpinned tabs')).toBeVisible()
  await expect(panels!.getByRole('button', { name: 'Clear…' })).toHaveCount(0)
  await inIncognito({ type: 'overlay', mode: { kind: 'command', target: 'tab' } })
  await panels!.locator('.command input').fill('clear')
  await expect(panels!.locator('.result .t', { hasText: 'Clear Unpinned Tabs' })).toBeVisible()
  await expect(panels!.locator('.result .t', { hasText: 'Clear Browsing Data…' })).toHaveCount(0)

  await inIncognito({ type: 'command', id: 'clearData' })
  await said('An incognito window clears everything when it closes')
  await expect(panels!.getByRole('dialog', { name: 'Clear Browsing Data' })).toHaveCount(0)
})

test('the arrow keys choose how far back to clear, and Tab steps over the whole choice at once', async () => {
  const clearing = await openSheet()
  const range = (name: string) => clearing.getByRole('radio', { name })
  await expect(range('Last hour')).toBeFocused()

  await range('Last hour').press('End')
  await expect(range('All time')).toBeFocused()
  await expect(range('All time')).toBeChecked()

  await range('All time').press('Tab')
  await expect(clearing.getByRole('checkbox', { name: 'History' })).toBeFocused()
})
