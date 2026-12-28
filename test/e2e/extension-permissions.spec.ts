// What an extension sees of tabs, sites and cookies: what its manifest asks for, what clicking it adds, and what the user allows later.
import { expect, test, type Page } from '@playwright/test'
import { generateKeyPairSync } from 'node:crypto'
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { activeTabId, app, base, captureNextMenu, capturedMenuLabels, chooseFromCapturedMenu, dispatch, downloadsGoToNewFolder, extensionDir, openTab, otherSite, pageWithUrl, restart, serveDownload, sidebar, space, state, useApp, userData } from './app'

useApp()

declare const chrome: any

/** Loads it as Settings › Load unpacked does, so it is there again after a restart. */
async function install(manifest: Record<string, unknown>, files: Record<string, string> = {}): Promise<string> {
  const { profileId } = await space()
  const folder = extensionDir({ 'manifest.json': { manifest_version: 3, name: 'Tab Tidy', version: '1.0', ...manifest }, 'page.html': '<!doctype html><title>Tab Tidy</title><button>Ask</button><script src="page.js"></script>', 'page.js': '', ...files })
  return app.evaluate(
    async (_electron, { profile, dir }) => {
      const { extensions, profiles } = (globalThis as any).arcBrowser
      await extensions.loadUnpacked(profile, dir)
      return profiles.get(profile).session.extensions.getAllExtensions().find((extension: Electron.Extension) => extension.path === dir).id as string
    },
    { profile: profileId, dir: folder }
  )
}

async function openExtensionPage(id: string): Promise<Page> {
  await openTab(`chrome-extension://${id}/page.html`)
  return pageWithUrl(`${id}/page.html`)
}

async function saveCookie(site: string, name: string): Promise<void> {
  const { profileId } = await space()
  await app.evaluate((_electron, { profile, url, cookie }) => (globalThis as any).arcBrowser.profiles.get(profile).session.cookies.set({ url, name: cookie, value: 'secret', httpOnly: true }), { profile: profileId, url: site, cookie: name })
}

const addresses = (page: Page): Promise<(string | undefined)[]> => page.evaluate(async () => (await chrome.tabs.query({})).map((tab: { url?: string }) => tab.url))

/** From now on, `heard()` gives the pages the extension was told of. */
async function listenForPages(page: Page): Promise<() => Promise<{ finished: number; pages: string[] }>> {
  await page.evaluate(() => {
    const heard = { finished: 0, pages: [] as string[] }
    Object.assign(globalThis, { heard })
    chrome.tabs.onUpdated.addListener((_tabId: number, changes: { status?: string }, tab: { url?: string; title?: string }) => {
      if (changes.status === 'complete') heard.finished++
      heard.pages.push(...[changes, tab].flatMap(({ url, title, favIconUrl }: any) => [url, title, favIconUrl]).filter(Boolean))
    })
  })
  return () => page.evaluate(() => (globalThis as any).heard)
}

const failure = (page: Page, api: string, details: unknown): Promise<string> =>
  page.evaluate(({ path, argument }) => {
    const [namespace, method] = path.split('.')
    return chrome[namespace][method](argument).then(() => 'no error', (error: Error) => error.message)
  }, { path: api, argument: details })

const prompt = async () => (await pageWithUrl('prompt.html')).getByRole('alertdialog')
const press = async (button: string) => (await prompt()).getByRole('button', { name: button }).click()
/** A page.js that asks for this with the page's button. */
const asksFor = (wanted: unknown) =>
  `document.querySelector('button').onclick = () => chrome.permissions.request(${JSON.stringify(wanted)}).then((answer) => (document.title = 'Allowed: ' + answer), (error) => (document.title = error.message))`
const clickExtension = async (id: string) => (await sidebar()).locator(`button[is="browser-action"][id="${id}"]`).click()

/** An extension whose popup asks for this with its button, pinned to the sidebar. */
async function installWithPopup(wanted: { permissions: string[] }): Promise<string> {
  const id = await install(
    { optional_permissions: wanted.permissions, action: { default_popup: 'popup.html' } },
    { 'popup.html': '<!doctype html><title>Tab Tidy</title><button>Ask</button><script src="page.js"></script>', 'page.js': asksFor(wanted) }
  )
  await dispatch({ type: 'extensionPin', profileId: (await space()).profileId, extensionId: id, pinned: true })
  return id
}

/** Under Playwright Electron never says how big a popup's page is, which the popup waits for before it shows itself. */
const popupHasLoaded = () =>
  app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const { popup } = browser.extensions.byProfile.get(browser.store.activeSpace.profileId).library.api.browserAction
    popup.browserWindow?.webContents.emit('preferred-size-changed', {}, { width: 300, height: 400 })
  })

const popupOnScreen = () =>
  app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const popup = browser.extensions.byProfile.get(browser.store.activeSpace.profileId).library.api.browserAction.popup
    return !!popup && !popup.isDestroyed() && popup.browserWindow.isVisible()
  })

async function openPopup(id: string): Promise<Page> {
  const openBefore = app.windows()
  const opened = () => app.windows().find((window) => !openBefore.includes(window) && window.url().includes(`${id}/popup.html`))
  await clickExtension(id)
  await expect.poll(() => !!opened(), { message: 'the popup opened' }).toBe(true)
  const page = opened()!
  await page.getByRole('button', { name: 'Ask' }).waitFor()
  await popupHasLoaded()
  return page
}

test('an extension that asks for nothing gets the tabs without their address, title and icon, and no cookies', async () => {
  await openTab('/bank')
  await saveCookie(base, 'session')
  const id = await install({})
  const page = await openExtensionPage(id)

  const tabs = (await page.evaluate(() => chrome.tabs.query({}))) as Record<string, unknown>[]
  const others = tabs.filter((tab) => tab.url !== `chrome-extension://${id}/page.html`)
  expect(others.length).toBe(tabs.length - 1)
  for (const tab of others) {
    expect(tab.id).toEqual(expect.any(Number))
    for (const hidden of ['url', 'title', 'favIconUrl', 'pendingUrl']) expect(tab).not.toHaveProperty(hidden)
  }
  expect(await page.evaluate((url) => chrome.tabs.query({ url }), `${base}/*`), 'asking for an address doesn’t say which tab has it').toEqual([])
  expect(await page.evaluate(() => [typeof chrome.cookies, typeof chrome.webNavigation, typeof chrome.notifications, typeof chrome.contextMenus])).toEqual(Array(4).fill('undefined'))
  for (const url of ['file:///C:/notes.txt', 'C:\\notes.txt', 'view-source: file:///C:/notes.txt']) expect(await failure(page, 'tabs.create', { url })).toContain("can't open")

  const heard = await listenForPages(page)
  await openTab('/bank?later')
  await expect.poll(async () => (await heard()).finished).toBeGreaterThan(0)
  expect((await heard()).pages).toEqual([])
})

test('an extension with “cookies” and one site gets that site’s cookies and tabs, and no other site’s', async () => {
  await openTab('/bank')
  await openTab(`${otherSite()}/news`)
  await saveCookie(base, 'bank-session')
  await saveCookie(otherSite(), 'news-session')
  const page = await openExtensionPage(await install({ permissions: ['cookies'], host_permissions: ['http://127.0.0.1/*'] }))

  expect(await page.evaluate(async () => (await chrome.cookies.getAll({})).map((cookie: { name: string }) => cookie.name))).toEqual(['bank-session'])
  expect(await page.evaluate(async (url) => (await chrome.cookies.get({ url, name: 'bank-session' })).value, base)).toBe('secret')
  expect(await page.evaluate((url) => chrome.cookies.getAll({ url }), otherSite())).toEqual([])
  for (const api of ['cookies.get', 'cookies.set', 'cookies.remove']) {
    expect(await failure(page, api, { url: otherSite(), name: 'news-session' }), api).toContain('No host permissions')
  }
  expect(await failure(page, 'cookies.get', { name: 'news-session' })).toContain('Invalid url')
  const lastError = page.evaluate((url) => new Promise((told) => chrome.cookies.get({ url, name: 'news-session' }, () => told(chrome.runtime.lastError?.message))), otherSite())
  expect(await lastError).toContain('No host permissions')

  const visible = (await addresses(page)).filter((url) => url?.startsWith('http'))
  expect(visible).toEqual([`${base}/bank`])

  await page.evaluate(() => {
    Object.assign(globalThis, { changed: [] })
    chrome.cookies.onChanged.addListener(({ cookie }: { cookie: { name: string } }) => (globalThis as any).changed.push(cookie.name))
  })
  await saveCookie(otherSite(), 'news-later')
  await saveCookie(base, 'bank-later')
  await expect.poll(() => page.evaluate(() => (globalThis as any).changed)).toEqual(['bank-later'])
})

test('an extension’s page gets only its own extension’s answers and events', async () => {
  const everything = { permissions: ['tabs', 'cookies'], host_permissions: ['<all_urls>'] }
  const trusted = await install({ name: 'Tab Keeper', ...everything }, { 'page.js': 'chrome.tabs.onUpdated.addListener(() => {})' })
  const id = await install({})
  const page = await openExtensionPage(trusted)
  await page.goto(`chrome-extension://${id}/page.html`)

  const heard = await listenForPages(page)
  await openTab('/bank')
  await expect.poll(async () => (await heard()).finished).toBeGreaterThan(0)
  expect((await heard()).pages.filter((seen) => seen.includes('bank'))).toEqual([])

  const callAs = (caller: string, api: string) => page.evaluate(({ as, method }) => (globalThis as any).electron.invokeExtension(as, method, {}, {}), { as: caller, method: api })
  expect(await callAs(id, 'tabs.query')).toHaveLength(2)
  expect(await callAs(trusted, 'tabs.query')).toBeUndefined()
  expect(await callAs(trusted, 'cookies.getAll')).toBeUndefined()
  expect(await callAs(id, 'browserAction.getState'), 'only the sidebar’s').toBeUndefined()
})

test('an extension with “tabs” sees the address and title of every tab, as they change', async () => {
  await openTab('/bank')
  const page = await openExtensionPage(await install({ permissions: ['tabs'] }))
  expect(await addresses(page)).toContain(`${base}/bank`)
  expect(await page.evaluate((url) => chrome.tabs.query({ url }).then((tabs: unknown[]) => tabs.length), `${base}/bank`)).toBe(1)

  const heard = await listenForPages(page)
  await openTab('/later')
  await expect.poll(async () => (await heard()).pages).toContain(`${base}/later`)
})

test('an extension learns nothing of the pages in an incognito window', async () => {
  const page = await openExtensionPage(await install({ host_permissions: ['http://127.0.0.1/*'] }))
  await app.evaluate((_electron, url) => void (globalThis as any).arcBrowser.openIncognito(url), `${base}/private`)
  const incognito = await pageWithUrl('/private')
  const pageIds = await app.evaluate(({ webContents }) => webContents.getAllWebContents().map(({ id }) => id))
  const tabIds = await page.evaluate(() => chrome.tabs.query({}).then((tabs: { id: number }[]) => tabs.map(({ id }) => id)))
  const answers = () =>
    page.evaluate((ids) => Promise.all(ids.map((id) => chrome.tabs.insertCSS(id, { code: '' }).then(() => 'done', (error: Error) => error.message.replace(String(id), 'this')))), pageIds.filter((id) => !tabIds.includes(id)))

  expect(new Set(await answers())).toEqual(new Set(['No tab with id: this.']))
  await incognito.goto(`${otherSite()}/private`)
  expect(new Set(await answers())).toEqual(new Set(['No tab with id: this.']))
})

test('clicking an extension, or its item in the page’s menu, shows it that tab until the tab goes elsewhere', async () => {
  const id = await install(
    { permissions: ['activeTab', 'contextMenus'], action: {}, background: { service_worker: 'worker.js' } },
    {
      'worker.js': `const clicked = []
        chrome.contextMenus.create({ id: 'tidy', title: 'Tidy This Tab', contexts: ['page'] })
        chrome.action.onClicked.addListener((tab) => clicked.push(tab.url))
        chrome.contextMenus.onClicked.addListener((_info, tab) => clicked.push(tab.url))
        chrome.runtime.onMessage.addListener((_message, _sender, reply) => reply(clicked))`
    }
  )
  const extensionPage = await openExtensionPage(id)
  const clicked = (): Promise<string[]> => extensionPage.evaluate(() => chrome.runtime.sendMessage('clicked'))
  const visible = async () => (await addresses(extensionPage)).filter((url) => url?.startsWith('http'))
  await dispatch({ type: 'extensionPin', profileId: (await space()).profileId, extensionId: id, pinned: true })

  await openTab('/bank')
  expect(await visible()).toEqual([])
  await clickExtension(id)
  await expect.poll(clicked).toEqual([`${base}/bank`])
  expect(await visible()).toEqual([`${base}/bank`])

  const bank = await pageWithUrl('/bank')
  await bank.goto(`${base}/news`)
  expect(await visible()).toEqual([])

  await captureNextMenu('pageMenu')
  await (await pageWithUrl('/news')).locator('body').click({ button: 'right' })
  expect(await capturedMenuLabels('pageMenu')).toContain('Tidy This Tab')
  await chooseFromCapturedMenu('pageMenu', 'Tidy This Tab')
  await expect.poll(clicked).toEqual([`${base}/bank`, `${base}/news`])
  expect(await visible()).toEqual([`${base}/news`])
})

test('an extension that wants more asks: Not Now refuses, Allow gives it that, and it still has it after a restart', async () => {
  await openTab('/bank')
  await saveCookie(base, 'session')
  const wanted = { permissions: ['cookies', 'tabs'], origins: ['http://127.0.0.1/*'] }
  const id = await install(
    { optional_permissions: wanted.permissions, optional_host_permissions: ['*://*/*'] },
    { 'page.js': asksFor(wanted) }
  )
  let page = await openExtensionPage(id)
  const ask = () => page.getByRole('button', { name: 'Ask' }).click()
  const names = () => page.evaluate(() => chrome.cookies.getAll({}).then((cookies: { name: string }[]) => cookies.map(({ name }) => name), (error: Error) => error.message))

  expect(await failure(page, 'permissions.request', wanted), 'without a click').toContain('user gesture')
  expect(await failure(page, 'permissions.request', { permissions: ['history'] })).toContain('specified in the manifest')
  expect(await names()).toContain('"cookies" permission')

  await ask()
  await expect(await prompt()).toHaveAccessibleName(/^Tab Tidy This extension wants to:/)
  await expect((await prompt()).getByRole('listitem')).toHaveText(['read and change what you see on 127.0.0.1', 'see and change cookies on the sites it can use', 'see your open tabs'])
  await press('Not Now')
  await expect(page).toHaveTitle('Allowed: false')
  await expect(await prompt()).toHaveCount(0)
  expect(await failure(page, 'permissions.request', wanted), 'one click is one question').toContain('user gesture')
  expect(await names()).toContain('"cookies" permission')

  await ask()
  await expect(await prompt()).toBeVisible()
  await (await pageWithUrl('prompt.html')).keyboard.press('Escape')
  await expect(await prompt()).toHaveCount(0)
  expect(await names()).toContain('"cookies" permission')

  await ask()
  await press('Allow')
  await expect(page).toHaveTitle('Allowed: true')
  expect(await names()).toEqual(['session'])
  expect(await addresses(page)).toContain(`${base}/bank`)

  await restart()
  await openTab('/bank?tomorrow')
  page = await openExtensionPage(id)
  expect(await page.evaluate((all) => chrome.permissions.contains(all), wanted)).toBe(true)
  await ask()
  await expect(page).toHaveTitle('Allowed: true')
  expect(await addresses(page)).toContain(`${base}/bank?tomorrow`)

  expect(await page.evaluate((all) => chrome.permissions.remove(all), wanted)).toBe(true)
  expect(await names()).toContain('"cookies" permission')
})

test('an extension that wants a lot can be allowed only once all of it has been on screen', async () => {
  const wanted = { permissions: ['bookmarks', 'clipboardRead', 'cookies', 'downloads', 'history', 'notifications', 'tabs', 'webNavigation'], origins: ['*://*/*'] }
  const page = await openExtensionPage(await install({ optional_permissions: wanted.permissions, optional_host_permissions: wanted.origins }, { 'page.js': asksFor(wanted) }))
  await page.getByRole('button', { name: 'Ask' }).click()

  const wishes = (await prompt()).getByRole('listitem')
  await expect(wishes.first()).toHaveText('read and change what you see on all sites')
  await expect(wishes.first()).toBeInViewport({ ratio: 1 })
  await expect(wishes.last()).not.toBeInViewport({ ratio: 1 })
  await expect((await prompt()).getByRole('button')).toHaveText(['Not Now', 'Show More'])

  await press('Show More')
  await expect(wishes.last()).toBeInViewport({ ratio: 1 })
  await press('Allow')
  await expect(page).toHaveTitle('Allowed: true')
})

test('one press in an extension is one question, however long it is held', async () => {
  const wanted = { permissions: ['history'] }
  const page = await openExtensionPage(await install({ optional_permissions: wanted.permissions }, { 'page.js': `onmousedown = onkeydown = ({ repeat }) => repeat || chrome.permissions.request(${JSON.stringify(wanted)})` }))

  await page.mouse.move(50, 50)
  await page.mouse.down()
  await press('Not Now')
  await page.mouse.up()
  expect(await failure(page, 'permissions.request', wanted)).toContain('user gesture')

  await page.keyboard.down('a')
  await press('Not Now')
  await page.keyboard.down('a')
  expect(await failure(page, 'permissions.request', wanted)).toContain('user gesture')
})

test('an extension’s popup makes way for its question, and goes on with the answer', async () => {
  await openTab('/bank')
  const popup = await openPopup(await installWithPopup({ permissions: ['tabs'] }))
  const ask = () => popup.getByRole('button', { name: 'Ask' }).click()

  for (const [button, allowed] of [['Not Now', false], ['Allow', true]] as const) {
    expect(await popupOnScreen()).toBe(true)
    await ask()
    await expect(await prompt()).toBeVisible()
    expect(await popupOnScreen(), 'nothing over the question').toBe(false)
    await press(button)
    await expect(popup).toHaveTitle(`Allowed: ${allowed}`)
    await expect(await prompt()).toHaveCount(0)
  }
  expect(await popupOnScreen()).toBe(true)
})

test('opening an extension again instead of answering it takes its question away', async () => {
  await openTab('/bank')
  const id = await installWithPopup({ permissions: ['tabs'] })
  await (await openPopup(id)).getByRole('button', { name: 'Ask' }).click()
  await expect(await prompt()).toBeVisible()

  const popup = await openPopup(id)
  await expect(await prompt()).toHaveCount(0)
  expect(await popupOnScreen()).toBe(true)
  await popup.getByRole('button', { name: 'Ask' }).click()
  await press('Allow')
  await expect(popup).toHaveTitle('Allowed: true')
})

test('opening another extension instead of answering a question takes it away too', async () => {
  const wanted = { permissions: ['tabs'] }
  const asking = await openExtensionPage(await install({ optional_permissions: wanted.permissions }, { 'page.js': asksFor(wanted) }))
  const other = await installWithPopup({ permissions: ['history'] })
  await asking.getByRole('button', { name: 'Ask' }).click()
  await expect(await prompt()).toBeVisible()

  await openPopup(other)
  await expect(await prompt()).toHaveCount(0)
  await expect(asking).toHaveTitle('Allowed: false')
  expect(await popupOnScreen()).toBe(true)
})

test('an extension can’t open its popup by itself over a question', async () => {
  const other = await installWithPopup({ permissions: ['history'] })
  const otherPage = await openExtensionPage(other)
  await openTab('/bank')
  const popup = await openPopup(await installWithPopup({ permissions: ['tabs'] }))
  await popup.getByRole('button', { name: 'Ask' }).click()
  await expect(await prompt()).toBeVisible()

  expect(await failure(otherPage, 'action.openPopup', {})).toContain('while the user is asked a question')
  await expect(await prompt()).toBeVisible()
  await press('Allow')
  await expect(popup).toHaveTitle('Allowed: true')
  expect(await failure(otherPage, 'action.openPopup', {}), 'nothing is asked any more').toBe('no error')
  await pageWithUrl(`${other}/popup.html`)
})

test('another extension’s popup that is still loading doesn’t come up over a question', async () => {
  const wanted = { permissions: ['tabs'] }
  const otherPage = await openExtensionPage(await installWithPopup({ permissions: ['history'] }))
  const otherTab = await activeTabId()
  const asking = await openExtensionPage(await install({ optional_permissions: wanted.permissions }, { 'page.js': asksFor(wanted) }))
  const askingTab = await activeTabId()

  expect(await failure(otherPage, 'action.openPopup', {})).toBe('no error')
  await asking.getByRole('button', { name: 'Ask' }).click()
  await expect(await prompt()).toBeVisible()
  await popupHasLoaded()
  expect(await popupOnScreen()).toBe(false)

  await dispatch({ type: 'activate', id: otherTab })
  await expect(await prompt()).toHaveCount(0)
  expect(await failure(otherPage, 'action.openPopup', {})).toBe('no error')
  await dispatch({ type: 'activate', id: askingTab })
  await expect(await prompt()).toBeVisible()
  await popupHasLoaded()
  expect(await popupOnScreen(), 'nor when you come back to it').toBe(false)
  await press('Allow')
  await expect(asking).toHaveTitle('Allowed: true')
})

test('an extension can ask while the page in front could not be loaded', async () => {
  await openTab('http://nowhere.test/')
  const popup = await openPopup(await installWithPopup({ permissions: ['tabs'] }))
  await popup.getByRole('button', { name: 'Ask' }).click()
  await expect(await prompt()).toBeVisible()
  await press('Allow')
  await expect(popup).toHaveTitle('Allowed: true')
})

test('an extension whose question waits on another tab can ask again where the user is, and the old one is gone', async () => {
  const wanted = { permissions: ['tabs'] }
  const id = await install({ optional_permissions: wanted.permissions }, { 'page.js': asksFor(wanted) })
  const first = await openExtensionPage(id)
  const firstTab = await activeTabId()
  await first.getByRole('button', { name: 'Ask' }).click()
  await expect(await prompt()).toBeVisible()

  await openTab(`chrome-extension://${id}/page.html?second`)
  await expect(await prompt()).toHaveCount(0)
  const second = await pageWithUrl('?second')
  await second.getByRole('button', { name: 'Ask' }).click()
  await expect(await prompt()).toBeVisible()
  await expect(first).toHaveTitle('Allowed: false')

  await press('Not Now')
  await expect(second).toHaveTitle('Allowed: false')
  await dispatch({ type: 'activate', id: firstTab })
  await expect.poll(activeTabId).toBe(firstTab)
  await expect(await prompt()).toHaveCount(0)
})

test('a file the page starts to download leaves an extension’s question where it is', async () => {
  const folder = await downloadsGoToNewFolder()
  serveDownload('statement.txt', 'one line')
  await openTab('/bank')
  const popup = await openPopup(await installWithPopup({ permissions: ['tabs'] }))
  await popup.getByRole('button', { name: 'Ask' }).click()
  await expect(await prompt()).toBeVisible()

  await (await pageWithUrl(`${base}/bank`)).evaluate(() => location.assign('/statement.txt'))
  await expect.poll(() => readdirSync(folder)).toEqual(['statement.txt'])
  await press('Allow')
  await expect(popup).toHaveTitle('Allowed: true')
})

test('an extension removed on the Chrome Web Store’s page takes its question and what it was allowed with it', async () => {
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const wanted = { permissions: ['tabs'], origins: ['http://127.0.0.1/*'] }
  const installIt = () => install({ key, optional_permissions: ['history', ...wanted.permissions], optional_host_permissions: wanted.origins }, { 'page.js': `${asksFor(wanted)}; onkeydown = () => chrome.permissions.request({ permissions: ['history'] })` })
  const id = await installIt()
  let page = await openExtensionPage(id)
  await page.getByRole('button', { name: 'Ask' }).click()
  await press('Allow')
  await expect(page).toHaveTitle('Allowed: true')
  const { profileId } = await space()
  await app.evaluate((_electron, profile) => (globalThis as any).arcBrowser.profiles.get(profile).session.protocol.handle('https', () => new Response('<title>Store</title>', { headers: { 'content-type': 'text/html' } })), profileId)
  await openTab('https://chromewebstore.google.com/category/extensions')
  const store = await pageWithUrl('https://chromewebstore.google.com/')
  await page.keyboard.press('a')
  await expect(await prompt()).toBeVisible()

  await store.evaluate((extensionId) => chrome.management.uninstall(extensionId), id)
  await expect(await prompt()).toHaveCount(0)
  await expect.poll(async () => (await state()).extensions[profileId]).toEqual([])

  expect(await installIt()).toBe(id)
  page = await openExtensionPage(id)
  expect(await page.evaluate(() => chrome.permissions.getAll())).toEqual({ permissions: [], origins: [] })
})

test('only what the user allowed counts; an older list is asked about again', async () => {
  const wanted = { permissions: ['tabs'], origins: ['http://127.0.0.1/*'] }
  const id = await install({ optional_permissions: wanted.permissions, optional_host_permissions: ['*://*/*'] })
  writeFileSync(join(userData, 'Profiles', (await space()).profileId, 'extension-permissions.json'), JSON.stringify({ [id]: wanted }))

  await restart()
  await openTab('/bank')
  const page = await openExtensionPage(id)
  expect(await page.evaluate((all) => chrome.permissions.contains(all), wanted)).toBe(false)
  expect((await addresses(page)).filter((url) => url?.startsWith('http'))).toEqual([])
})

test('permissions that need no question are kept from an older profile until the extension gives them back', async () => {
  const id = await install({ optional_permissions: ['contextMenus', 'tabs'] })
  writeFileSync(join(userData, 'Profiles', (await space()).profileId, 'extension-permissions.json'), JSON.stringify({ [id]: { permissions: ['contextMenus', 'tabs'], origins: [] } }))
  const given = async () => {
    await restart()
    await openTab('/bank')
    await expect.poll(async () => Object.values((await state()).extensions).flat().map((extension) => extension.id)).toContain(id)
    return (await openExtensionPage(id)).evaluate(() => chrome.permissions.getAll().then(({ permissions }: { permissions: string[] }) => permissions))
  }

  expect(await given()).toEqual(['contextMenus'])
  await (await pageWithUrl(`${id}/page.html`)).evaluate(() => chrome.permissions.remove({ permissions: ['contextMenus'] }))
  expect(await given()).toEqual([])
})
