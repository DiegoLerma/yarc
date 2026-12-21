import { expect, test, type Locator, type Page } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  answerOpenDialogWith,
  answerQuestion,
  app,
  base,
  capturedMenuLabels,
  captureNextMenu,
  chooseFromCapturedMenu,
  dispatch,
  extensionDir,
  hits,
  inActiveTab,
  openTab,
  overlay,
  overlayKind,
  pageWithUrl,
  question,
  restart,
  sidebar,
  space,
  state,
  toasts,
  useApp,
  userData
} from './app'

useApp()

const adblockReady = () => app.evaluate(() => !!(globalThis as any).arcBrowser.adblock.engine)
const ADS = ['https://securepubads.g.doubleclick.net/tag/js/gpt.js', 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js']

/** The page in front asks for two ad scripts; this returns once both requests have ended, blocked or not. */
const pageLoadsAds = () =>
  inActiveTab(
    `Promise.all(${JSON.stringify(ADS)}.map((src) => new Promise((ended) => {
      const script = document.createElement('script'); script.src = src; script.onload = script.onerror = ended; document.head.append(script)
    })))`
  )

test('ad requests on a page are blocked, and blocking can be turned off for one site and back on', async () => {
  await expect.poll(adblockReady).toBe(true)
  const id = await openTab('/ads')

  await pageLoadsAds()
  expect((await state()).live[id]).toMatchObject({ blocked: 2, shielded: true })
  await inActiveTab('window.beforeReload = true')

  await dispatch({ type: 'adblockToggleSite' })

  expect((await state()).settings.adblockAllowlist).toContain('127.0.0.1')
  await expect.poll(async () => (await state()).live[id]?.shielded).toBe(false)
  await expect.poll(() => inActiveTab('window.beforeReload ?? false'), { message: 'the page reloaded' }).toBe(false)
  await pageLoadsAds()
  expect((await state()).live[id].blocked).toBe(0)

  await dispatch({ type: 'adblockToggleSite' })

  expect((await state()).settings.adblockAllowlist).not.toContain('127.0.0.1')
  await expect.poll(async () => (await state()).live[id]?.shielded).toBe(true)
})

test('the shield’s popover lists what was blocked and turns blocking off everywhere, and the toast’s Undo turns it back on', async () => {
  await expect.poll(adblockReady).toBe(true)
  const id = await openTab('/ads-popover')
  await pageLoadsAds()
  expect((await state()).live[id].blocked).toBe(2)

  await dispatch({ type: 'adblockPopover', anchor: { x: 10, y: 10, width: 28, height: 24 } })

  const popover = await overlay()
  await expect(popover.locator('.adblock-host', { hasText: 'doubleclick.net' })).toBeVisible()
  await expect(popover.locator('.adblock-host', { hasText: 'googlesyndication.com' })).toBeVisible()

  await popover.locator('.popover-row', { hasText: 'Turn off everywhere' }).click()

  await expect.poll(async () => (await state()).settings.adblock).toBe(false)
  expect(await overlayKind()).toBe('none')
  await expect((await sidebar()).locator('.urlbar .shield')).toHaveCount(0)
  await pageLoadsAds()
  expect((await state()).live[id].blocked).toBe(2)

  await (await toasts()).locator('.toast', { hasText: 'Ad blocking is off everywhere' }).getByRole('button', { name: 'Undo' }).click()

  await expect.poll(async () => (await state()).settings.adblock).toBe(true)
  await expect((await sidebar()).locator('.urlbar .shield')).toHaveCount(1)
  await pageLoadsAds()
  expect((await state()).live[id].blocked).toBe(4)
})

test('the shield in Peek allows ads on the Peek’s site with one click and leaves Peek open', async () => {
  await expect.poll(adblockReady).toBe(true)
  await openTab('/peek-owner')
  await app.evaluate((_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    browser.openPeek(browser.space.profileId, url)
  }, `${base}/peeked`)
  await expect.poll(async () => (await state()).peek?.loading).toBe(false)

  await dispatch({ type: 'adblockPopover', anchor: { x: 10, y: 10, width: 28, height: 24 } })

  await expect.poll(async () => (await state()).settings.adblockAllowlist).toContain('127.0.0.1')
  expect((await state()).peek?.url).toBe(`${base}/peeked`)
  expect(await overlayKind()).toBe('peek')
})

// Shaped like Ghostery's: helpers declared at top level, keeping state on the function, wrapping Function.prototype.toString.
const SCRIPTLET = `class Helper {}
function wrapToString() {
  if (wrapToString.native) return
  wrapToString.native = Function.prototype.toString
  Function.prototype.toString = new Proxy(wrapToString.native, { apply: (_, self) => wrapToString.native.call(self) })
}
wrapToString()
window.scriptlets = (window.scriptlets ?? 0) + 1`

/** Opens a page that never finishes loading, for which ad blocking has twelve copies of SCRIPTLET and then one that throws, as if its lists had them. */
async function openPageWithScriptlets(): Promise<void> {
  await expect.poll(adblockReady).toBe(true)
  await app.evaluate((_electron, scriptlet) => {
    const engine = (globalThis as any).arcBrowser.adblock.engine
    const original = engine.getCosmeticsFilters
    engine.getCosmeticsFilters = function (request: { url: string; getInjectionRules: boolean }) {
      const result = original.call(this, request)
      if (!request.url.includes('/still-loading') || !request.getInjectionRules) return result
      return { ...result, scripts: [...Array(12).fill(scriptlet), 'throw new Error("scriptlet")'] }
    }
  }, SCRIPTLET)
  await dispatch({ type: 'open', url: `${base}/still-loading`, where: 'tab' })
  await expect.poll(() => inActiveTab('typeof window.seenByPage'), { message: 'the page’s own script ran' }).toBe('number')
}

test('ad block scriptlets run before the page’s own scripts, each in its own scope, and one that throws is caught', async () => {
  await openPageWithScriptlets()

  expect(await inActiveTab('window.seenByPage')).toBe(12)
  expect(await inActiveTab('window.scriptlets')).toBe(12)
  expect(await inActiveTab('Function.prototype.toString.call(alert)')).toContain('[native code]')
  const log = readFileSync(join(userData, 'logs', 'main.log'), 'utf8')
  expect(log).not.toContain('Script failed to execute')
  expect(log).not.toContain('MaxListenersExceededWarning')
})

/** The id of the profile of the space in front, started, so an extension loaded now gets YARC's APIs. */
async function profileInFront(): Promise<string> {
  const { profileId } = await space()
  await app.evaluate((_electron, id) => void (globalThis as any).arcBrowser.profiles.get(id), profileId)
  return profileId
}

/** Loads an extension made of `files` into the profile in front and gives its id once YARC lists it. */
async function installExtension(files: Record<string, unknown>): Promise<string> {
  const profileId = await profileInFront()
  const id: string = await app.evaluate(
    async (_electron, [profile, dir]) => (await (globalThis as any).arcBrowser.profiles.get(profile).session.extensions.loadExtension(dir)).id,
    [profileId, extensionDir(files)]
  )
  await expect.poll(async () => (await state()).extensions[profileId]?.map((extension) => extension.id)).toContain(id)
  return id
}

/** Loads an extension made of `files` and gives the first line its service worker logs that starts with `prefix`. */
async function installAndHear(files: Record<string, unknown>, prefix: string): Promise<string> {
  const profileId = await profileInFront()
  return app.evaluate(
    async (_electron, { profile, dir, wanted }) => {
      const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
      const heard = new Promise<string>((resolve) =>
        profileSession.serviceWorkers.on('console-message', (_event: unknown, details: { message: string }) => details.message.startsWith(wanted) && resolve(details.message))
      )
      await profileSession.extensions.loadExtension(dir)
      return heard
    },
    { profile: profileId, dir: extensionDir(files), wanted: prefix }
  )
}

const popupExtension = (name: string, popup = 'popup') => ({ 'manifest.json': { manifest_version: 3, name, version: '1.0', action: { default_popup: 'popup.html' } }, 'popup.html': popup })
const pin = async (extensionId: string) => dispatch({ type: 'extensionPin', profileId: (await space()).profileId, extensionId, pinned: true })
const actionButton = (page: Page, extensionId: string) => page.locator(`button[is="browser-action"][id="${extensionId}"]`)
async function pinsInFront(): Promise<string[]> {
  const { profileId } = await space()
  return (await state()).profiles.find((profile) => profile.id === profileId)?.pinnedExtensions ?? []
}
const puzzleButton = (page: Page) => page.getByRole('button', { name: 'Extensions', exact: true })

// electron-chrome-extensions only fills `chrome`; extensions written against `browser.*` (1Password
// reads browser.windows when its background starts) need the same APIs there.
test('extensions get the chrome.* APIs on browser.* too', async () => {
  const logged = await installAndHear(
    {
      'manifest.json': { manifest_version: 3, name: 'browser namespace', version: '1.0', background: { service_worker: 'bg.js', type: 'module' } },
      'bg.js': 'console.log(`browser.windows: ${typeof browser.windows}, browser.tabs.query: ${typeof browser.tabs.query}`)'
    },
    'browser.'
  )

  expect(logged).toBe('browser.windows: object, browser.tabs.query: function')
})

// Electron has no declarativeNetRequest: YARC's own one makes MV3 blockers (uBlock Origin Lite) block.
test('an extension’s request rules block and redirect what a page loads', async () => {
  const blockScript = (id: number, urlFilter: string) => ({ id, action: { type: 'block' }, condition: { urlFilter, resourceTypes: ['script'] } })
  // Redirects need the site's permission, which this extension only asks for at runtime.
  const redirectScript = { id: 2, action: { type: 'redirect', redirect: { url: `${base}/dnr-redirected.js` } }, condition: { urlFilter: '/dnr-redirect.js', resourceTypes: ['script'] } }
  const ready = await installAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'dnr blocker',
        version: '1.0',
        permissions: ['declarativeNetRequest'],
        optional_host_permissions: ['<all_urls>'],
        background: { service_worker: 'bg.js' },
        declarative_net_request: { rule_resources: [{ id: 'on', enabled: true, path: 'on.json' }, { id: 'off', enabled: false, path: 'off.json' }] }
      },
      'on.json': [blockScript(1, '/dnr-static.js')],
      'off.json': [blockScript(1, '/dnr-kept.js')],
      'bg.js': `chrome.permissions.request({ origins: ['<all_urls>'] })
        .then(() => chrome.declarativeNetRequest.updateDynamicRules({ addRules: ${JSON.stringify([blockScript(1, '||127.0.0.1^*/dnr-dynamic.js'), redirectScript])} }))
        .then(() => chrome.declarativeNetRequest.getEnabledRulesets())
        .then((ids) => console.log('dnr ready: ' + ids.join(',')))`
    },
    'dnr ready'
  )
  expect(ready, 'only the rule set the manifest turns on').toBe('dnr ready: on')

  await openTab('/dnr-page')

  const scripts = ['/dnr-static.js', '/dnr-dynamic.js', '/dnr-redirect.js', '/dnr-redirected.js', '/dnr-kept.js']
  expect(scripts.filter((script) => hits.includes(script))).toEqual(['/dnr-redirected.js', '/dnr-kept.js'])
})

test('a header rule preserves the identity of a new Google sign-in tab and its cross-site requests', async () => {
  await openTab('/before-sign-in')
  const rule = {
    id: 1,
    action: { type: 'modifyHeaders', requestHeaders: [{ header: 'X-Dnr-Test', operation: 'set', value: 'active' }] },
    condition: { urlFilter: '||static.example^', resourceTypes: ['xmlhttprequest'] }
  }
  await installAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'request headers',
        version: '1.0',
        permissions: ['declarativeNetRequest'],
        host_permissions: ['<all_urls>'],
        background: { service_worker: 'bg.js' }
      },
      'bg.js': `chrome.declarativeNetRequest.updateDynamicRules({ addRules: [${JSON.stringify(rule)}] }).then(() => console.log('rule ready'))`
    },
    'rule ready'
  )
  await app.evaluate(() => {
    const { session } = (globalThis as any).arcBrowser.activeTab().wc as Electron.WebContents
    session.protocol.handle('https', () => new Response('Sign in'))
  })
  await openTab('https://accounts.google.com/signin')
  const agent = await inActiveTab('navigator.userAgent')
  expect(agent).toContain(' YARC ')
  const [asset, main] = await app.evaluate(async () => {
    const browser = (globalThis as any).arcBrowser
    const wc: Electron.WebContents = browser.activeTab().wc
    wc.session.protocol.unhandle('https')
    const sent = (url: string) => new Promise<Record<string, string>>((resolve) => {
      wc.session.webRequest.onSendHeaders({ urls: [url] }, (details) => resolve(details.requestHeaders))
    })
    const asset = sent('https://static.example/*')
    await wc.executeJavaScript("fetch('https://static.example/asset', { mode: 'no-cors' }).catch(() => undefined)")
    const headers = await asset
    const main = sent('https://accounts.google.com/*')
    browser.openExternalUrl('https://accounts.google.com/signin')
    return [headers, await main]
  })
  expect(asset['X-Dnr-Test']).toBe('active')
  expect(asset['User-Agent']).toBe(agent)
  expect(main['User-Agent']).toBe(agent)
})

test('AI Studio and its calls to Google APIs keep reduced Chrome while a header rule runs', async () => {
  await openTab('/before-ai-studio')
  const rule = {
    id: 1,
    action: { type: 'modifyHeaders', requestHeaders: [{ header: 'X-Dnr-Test', operation: 'set', value: 'active' }] },
    condition: { urlFilter: '||clients6.google.com^', resourceTypes: ['xmlhttprequest'] }
  }
  await installAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'ai studio headers',
        version: '1.0',
        permissions: ['declarativeNetRequest'],
        host_permissions: ['<all_urls>'],
        background: { service_worker: 'bg.js' }
      },
      'bg.js': `chrome.declarativeNetRequest.updateDynamicRules({ addRules: [${JSON.stringify(rule)}] }).then(() => console.log('ai rule ready'))`
    },
    'ai rule ready'
  )
  await app.evaluate(() => {
    const { session } = (globalThis as any).arcBrowser.activeTab().wc as Electron.WebContents
    session.protocol.handle('https', () => new Response('API keys'))
  })
  await openTab('https://aistudio.google.com/api-keys')
  const agent = await inActiveTab<string>('navigator.userAgent')
  expect(agent).toMatch(/Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/)
  expect(agent).not.toContain('Electron/')
  expect(agent).not.toContain(' YARC ')
  const createKey = await app.evaluate(async () => {
    const wc: Electron.WebContents = (globalThis as any).arcBrowser.activeTab().wc
    wc.session.protocol.unhandle('https')
    const sent = new Promise<Record<string, string>>((resolve) => {
      wc.session.webRequest.onSendHeaders({ urls: ['https://alkalimakersuite-pa.clients6.google.com/*'] }, (details) => resolve(details.requestHeaders))
    })
    await wc.executeJavaScript("fetch('https://alkalimakersuite-pa.clients6.google.com/CreateApiKey', { method: 'POST' }).catch(() => undefined)")
    return sent
  })
  expect(createKey['X-Dnr-Test']).toBe('active')
  expect(createKey['User-Agent']).toBe(agent)
})

test('ad-block CSP and an extension’s response header rule work together, and each stops when turned off or removed', async () => {
  await expect.poll(adblockReady).toBe(true)
  const tabId = await openTab('/adblock-csp')
  const evalResult = () => inActiveTab('(() => { try { return eval("1 + 1") } catch { return "blocked" } })()')
  const fetchedHeader = () => inActiveTab(`fetch(${JSON.stringify(`${base}/adblock-csp`)}).then((response) => response.headers.get('x-dnr-test'))`)
  expect(await evalResult()).toBe('blocked')
  expect(await fetchedHeader()).toBeNull()

  const addRule = {
    id: 1,
    action: { type: 'modifyHeaders', responseHeaders: [{ header: 'X-Dnr-Test', operation: 'set', value: 'active' }] },
    condition: { urlFilter: '/adblock-csp', resourceTypes: ['xmlhttprequest'] }
  }
  const ready = await installAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'dnr response headers',
        version: '1.0',
        permissions: ['declarativeNetRequest'],
        optional_host_permissions: ['<all_urls>'],
        background: { service_worker: 'bg.js' }
      },
      'bg.js': `chrome.permissions.request({ origins: ['<all_urls>'] })
        .then(() => chrome.declarativeNetRequest.updateDynamicRules({ addRules: [${JSON.stringify(addRule)}] }))
        .then(() => console.log('dnr-headers ready'))`,
      'remove.html': '<!doctype html><title>removing</title><script src="remove.js"></script>',
      'remove.js': `chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [1] }).then(() => { document.title = 'removed' })`
    },
    'dnr-headers ready'
  )
  expect(ready).toBe('dnr-headers ready')

  await dispatch({ type: 'open', url: `${base}/adblock-csp?ext=1`, where: 'current' })
  await expect.poll(async () => (await state()).live[tabId]?.url).toContain('/adblock-csp?ext=1')
  await expect.poll(async () => (await state()).live[tabId]?.loading).toBe(false)
  expect(await evalResult()).toBe('blocked')
  expect(await fetchedHeader()).toBe('active')

  await dispatch({ type: 'adblockOff' })
  await expect.poll(async () => (await state()).settings.adblock).toBe(false)
  expect(await fetchedHeader()).toBe('active')
  await dispatch({ type: 'open', url: `${base}/adblock-csp?off=1`, where: 'current' })
  await expect.poll(async () => (await state()).live[tabId]?.url).toContain('/adblock-csp?off=1')
  await expect.poll(async () => (await state()).live[tabId]?.loading).toBe(false)
  expect(await evalResult()).toBe(2)

  await dispatch({ type: 'adblockOn', turnedOff: 1 })
  await expect.poll(async () => (await state()).settings.adblock).toBe(true)

  const profileId = (await space()).profileId
  const extensionId = (await state()).extensions[profileId].find((extension) => extension.name === 'dnr response headers')!.id
  await dispatch({ type: 'open', url: `chrome-extension://${extensionId}/remove.html`, where: 'tab' })
  await expect.poll(() => inActiveTab('document.title')).toBe('removed')

  await dispatch({ type: 'activate', id: tabId })
  await dispatch({ type: 'open', url: `${base}/adblock-csp?frames=1`, where: 'current' })
  await expect.poll(async () => (await state()).live[tabId]?.url).toContain('/adblock-csp?frames=1')
  await expect.poll(async () => (await state()).live[tabId]?.loading).toBe(false)
  expect(await evalResult()).toBe('blocked')
  expect(await fetchedHeader()).toBeNull()
})

test('a profile from before pins starts with every extension it has pinned', async () => {
  const installed = 'abcdefghijklmnopabcdefghijklmnop'
  const profileId = await profileInFront()
  const profileFolder = await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.profiles.dir(id) as string, profileId)
  mkdirSync(join(profileFolder, 'Extensions', installed, '1.0'), { recursive: true })
  await app.evaluate((_electron, id) => {
    const store = (globalThis as any).arcBrowser.store
    delete store.profile(id).pinnedExtensions
    store.flush()
  }, profileId)

  await restart()
  await profileInFront()

  expect((await state()).profiles.find((profile) => profile.id === profileId)?.pinnedExtensions).toEqual([installed])
})

test('an extension pinned from the puzzle button’s list shows in the address field until it is unpinned, and the puzzle button stays', async () => {
  const pinned = await installExtension(popupExtension('pinned'))
  const unpinned = await installExtension(popupExtension('unpinned'))
  const ui = await sidebar()
  await puzzleButton(ui).click()
  const row = (await overlay()).locator(`.popover-row[data-id="${pinned}"]`)

  await row.getByRole('button', { name: 'Pin', exact: true }).click()
  await expect(actionButton(ui, pinned)).toBeVisible()
  await expect(actionButton(ui, unpinned)).toHaveCount(0)
  await expect(puzzleButton(ui)).toBeVisible()

  await row.getByRole('button', { name: 'Unpin' }).click()
  await expect(actionButton(ui, pinned)).toHaveCount(0)
  await expect(puzzleButton(ui)).toBeVisible()
})

test('pinned extensions that don’t fit in a narrow address field leave the address showing, are counted on the puzzle button and come first in its list', async () => {
  const ids = []
  for (const name of ['one', 'two', 'three', 'four', 'five', 'six']) ids.push(await installExtension(popupExtension(name)))
  for (const id of ids) await pin(id)
  await dispatch({ type: 'settings', patch: { sidebarWidth: 340 } })
  // Windows and Linux centre the address over the page, as wide as the page leaves room for.
  if (process.platform !== 'darwin') await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(1000, 700))
  const ui = await sidebar()
  await openTab('/narrow-sidebar')

  await expect(actionButton(ui, ids[0])).toBeInViewport({ ratio: 1 })
  await expect(actionButton(ui, ids[5])).not.toBeInViewport()
  expect((await ui.locator('.urlbar .host').boundingBox())?.width).toBeGreaterThanOrEqual(64)
  const hiddenCount = 6 - (await ui.locator('.extension-pins button').evaluateAll((pins) => pins.filter((pin) => pin.getBoundingClientRect().top < pin.parentElement!.getBoundingClientRect().bottom - 1).length))
  await expect(puzzleButton(ui)).toBeInViewport()
  await expect(puzzleButton(ui)).toHaveText(`+${hiddenCount}`)
  await puzzleButton(ui).click()
  const rows = (await overlay()).locator('.popover-row[data-id]')
  await expect(rows.first()).toHaveAttribute('data-id', ids[6 - hiddenCount])
  await expect(rows.nth(hiddenCount - 1)).toHaveAttribute('data-id', ids[5])
})

const badgeInMain = (extensionId: string): Promise<string | undefined> =>
  app.evaluate((_electron, id) => {
    const browser = (globalThis as any).arcBrowser
    return browser.extensions.byProfile.get(browser.store.activeSpace.profileId).library.api.browserAction.actionMap.get(id)?.text
  }, extensionId)

/** What the sidebar knows about an extension's button, for a failure message: main held the badge on the 1 in 15 Ubuntu runs where the button drew none. */
const sidebarReport = (ui: Page, extensionId: string) =>
  ui.evaluate((id) => {
    const cached = (globalThis as any).browserAction.getAction(id)
    const button = document.querySelector(`button[is="browser-action"][id="${id}"]`)
    return JSON.stringify({ button: button?.outerHTML ?? null, cachedText: cached ? (cached.text ?? null) : 'no action', visibility: document.visibilityState })
  }, extensionId)

test('a pinned extension’s button shows its badge', async () => {
  const id = await installExtension({
    'manifest.json': { manifest_version: 3, name: 'badged', version: '1.0', action: { default_popup: 'popup.html' }, background: { service_worker: 'bg.js' } },
    'bg.js': "chrome.action.setBadgeText({ text: '7' })",
    'popup.html': 'popup'
  })
  await expect.poll(() => badgeInMain(id), { message: 'the extension set its badge' }).toBe('7')

  await pin(id)

  const ui = await sidebar()
  await expect(actionButton(ui, id).locator('.badge'))
    .toHaveText('7')
    .catch(async (error: Error) => {
      throw new Error(`${error.message}\n${await sidebarReport(ui, id)}`)
    })
})

test('the puzzle button of a profile without extensions offers to get some', async () => {
  await puzzleButton(await sidebar()).click()

  await expect.poll(overlayKind).toBe('extensions')
  await expect((await overlay()).getByRole('button', { name: 'Get extensions' })).toBeVisible()
})

test('a pinned extension shows in a space whose profile started after the sidebar', async () => {
  await sidebar()
  await dispatch({ type: 'createSpace', name: 'Late', emoji: '🐢', color: '#3fa7d6', profileId: 'new' })
  await openTab('/late-profile')
  const id = await installExtension(popupExtension('late profile'))

  await pin(id)

  await expect(actionButton(await sidebar(), id)).toBeVisible()
})

test('an incognito window has no puzzle button', async () => {
  const main = await sidebar()
  await expect(puzzleButton(main)).toBeVisible()

  await app.evaluate((_electron, url) => void (globalThis as any).arcBrowser.openIncognito(url), `${base}/incognito-page`)

  const sidebars = () => app.windows().filter((page) => page.url().endsWith('index.html'))
  await expect.poll(() => sidebars().length).toBe(2)
  const incognito = sidebars().find((page) => page !== main)!
  await expect(incognito.locator('.urlbar')).toBeVisible()
  await expect(puzzleButton(incognito)).toHaveCount(0)
})

/** Closes the popup kept before, and keeps the next extension popup that opens in main, for `placedPopup`. */
const keepNextPopup = () =>
  app.evaluate(() => {
    const globals = globalThis as any
    globals.popup?.destroy()
    globals.popup = undefined
    const browser = globals.arcBrowser
    browser.extensions.byProfile.get(browser.store.activeSpace.profileId).library.once('browser-action-popup-created', (popup: unknown) => (globals.popup = popup))
  })

type Bounds = { x: number; y: number; width: number; height: number }

/** Where the popup `keepNextPopup` kept is, and the window and the button it opened from, in screen coordinates. */
async function placedPopup(fromOverlay: boolean): Promise<{ popup: Bounds; window: Bounds; button: Bounds }> {
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).popup), { message: 'the popup opened' }).toBe(true)
  return app.evaluate((_electron, inOverlay) => {
    const globals = globalThis as any
    const popup = globals.popup
    // Under Playwright Electron never emits preferred-size-changed, which the popup waits for: size and place it as the library then would.
    popup.setSize({ width: 300, height: 200 })
    popup.updatePosition()
    const window = globals.arcBrowser.window
    const view = inOverlay ? window.overlay.getBounds() : { x: 0, y: 0 }
    const content = window.win.getContentBounds()
    const anchor = popup.anchorRect
    return { popup: popup.browserWindow.getBounds(), window: window.win.getBounds(), button: { ...anchor, x: content.x + view.x + anchor.x, y: content.y + view.y + anchor.y } }
  }, fromOverlay)
}

const insideWindow = ({ popup, window }: { popup: Bounds; window: Bounds }) => popup.x >= window.x && popup.x + popup.width <= window.x + window.width

/** Hides the sidebar on `side` and slides it out, as the pointer at the window's edge does. */
async function revealHiddenSidebar(side: 'left' | 'right'): Promise<Page> {
  // The revealed sidebar slides away once the real pointer, which a test can't move, is elsewhere: keep it out.
  await app.evaluate(() => ((globalThis as any).arcBrowser.watchSidebarReveal = () => {}))
  await dispatch({ type: 'settings', patch: { sidebarVisible: false, sidebarRight: side === 'right' } })
  await dispatch({ type: 'sidebarReveal', show: true })
  return overlay()
}

test('an extension opened from the puzzle button’s list opens inside the window, with the sidebar on the left, on the right, and hidden on the right, where the list keeps the sidebar out', async () => {
  const id = await installExtension(popupExtension('popover open'))
  await openTab('/popover-open')
  const ui = await sidebar()
  const width = await ui.evaluate(() => window.innerWidth)
  const openFromList = async (list: Page) => {
    await keepNextPopup()
    await list.locator(`.popover-row[data-id="${id}"] button[is="browser-action"]`).click()
    expect(insideWindow(await placedPopup(false))).toBe(true)
  }

  for (const side of ['left', 'right'] as const) {
    await dispatch({ type: 'settings', patch: { sidebarRight: side === 'right' } })
    // Windows and Linux keep the address in the toolbar, centred over the page whichever side the sidebar is on.
    if (process.platform === 'darwin') await expect.poll(async () => (await puzzleButton(ui).boundingBox())!.x > width / 2).toBe(side === 'right')
    else await expect.poll(() => addressOffCentre(ui)).toBeLessThanOrEqual(1)
    await puzzleButton(ui).click()
    await expect.poll(overlayKind).toBe('extensions')
    await openFromList(await overlay())
    await expect.poll(overlayKind, 'the list closed').toBe('none')
  }

  if (process.platform !== 'darwin') return
  await dispatch({ type: 'updateSpace', id: (await space()).id, background: '', appearance: 'dark' })
  const revealed = await revealHiddenSidebar('right')
  await puzzleButton(revealed).click()
  await expect.poll(overlayKind).toBe('extensions')
  const stripWidth = await revealed.evaluate(() => window.innerWidth)
  const strip = await app.evaluate(() => (globalThis as any).arcBrowser.window.overlay.getBounds())
  expect(strip.x, 'the list opens over the sidebar, on the right').toBeGreaterThan(width / 2)
  const card = (await revealed.locator('.popover').boundingBox())!
  expect(card.x >= 0 && card.x + card.width <= stripWidth, 'the list fits in the sidebar').toBe(true)
  const floatingSidebar = (await revealed.locator('.sidebar.floating').boundingBox())!
  expect(floatingSidebar.x + floatingSidebar.width, 'the sidebar stays out on the right under the list').toBeGreaterThan(stripWidth - 20)
  expect(await revealed.evaluate(() => document.documentElement.dataset.appearance), 'the sidebar keeps its space’s dark look').toBe('dark')
  await openFromList(revealed)
})

/** The next native menu YARC pops up is not shown; where it would have been is kept, for `poppedMenuPlace`. */
const keepNextMenuPlace = () =>
  app.evaluate(({ Menu }) => {
    ;(globalThis as any).menuPlace = undefined
    const popup = Menu.prototype.popup
    Menu.prototype.popup = function (options?: Electron.PopupOptions) {
      ;(globalThis as any).menuPlace = { x: options?.x, y: options?.y, windowId: options?.window?.id }
      Menu.prototype.popup = popup
    }
  })

async function poppedMenuPlace(): Promise<{ x: number; y: number; windowId: number }> {
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).menuPlace), { message: 'the menu popped up' }).toBe(true)
  return app.evaluate(() => (globalThis as any).menuPlace)
}

test('an extension’s right-click menu opens in the window it was clicked in, and can unpin it', async () => {
  const id = await installExtension(popupExtension('menu window'))
  await pin(id)
  const first = await sidebar()
  await expect(actionButton(first, id)).toBeVisible()
  const currentWindowId = () => app.evaluate(() => (globalThis as any).arcBrowser.window.win.id as number)
  const firstWindowId = await currentWindowId()
  await dispatch({ type: 'command', id: 'newWindow' })
  await expect.poll(currentWindowId, 'the new window is the current one').not.toBe(firstWindowId)
  await keepNextMenuPlace()

  await actionButton(first, id).click({ button: 'right' })
  expect((await poppedMenuPlace()).windowId).toBe(firstWindowId)

  await captureNextMenu('extensionMenu')
  await actionButton(first, id).click({ button: 'right' })
  expect(await capturedMenuLabels('extensionMenu')).toContain('Unpin')
  await chooseFromCapturedMenu('extensionMenu', 'Unpin')
  expect(await pinsInFront()).not.toContain(id)
})

/** The pinned extension's button in the sidebar on `side`, shown or hidden and slid out. */
async function pinnedButtonIn(extensionId: string, side: 'left' | 'right', shown: boolean): Promise<Locator> {
  if (shown) await dispatch({ type: 'settings', patch: { sidebarRight: side === 'right' } })
  const page = shown ? await sidebar() : await revealHiddenSidebar(side)
  const button = actionButton(page, extensionId)
  await expect(button).toHaveAttribute('alignment', side === 'right' || process.platform !== 'darwin' ? 'bottom left' : 'bottom right')
  // Windows and Linux: the address moves to stay centred over the page, which moves with the sidebar.
  if (process.platform !== 'darwin') await expect.poll(() => addressOffCentre(page)).toBeLessThanOrEqual(1)
  return button
}

async function addressOffCentre(ui: Page): Promise<number> {
  const { content } = (await state()).layout
  const address = await ui.locator('.toolbar .urlbar').boundingBox()
  return address ? Math.abs(address.x + address.width / 2 - (content.x + content.width / 2)) : Infinity
}

test('an extension’s right-click menu and popup open under its button, from the sidebar shown or hidden on either side', async () => {
  await openTab('/popup-anchor')
  const id = await installExtension(popupExtension('placed'))
  await pin(id)
  const layouts: { side: 'left' | 'right'; shown: boolean }[] = [
    { side: 'left', shown: true },
    { side: 'right', shown: true },
    // Windows and Linux keep the buttons in the toolbar, not in the revealed sidebar.
    ...(process.platform === 'darwin'
      ? [
          { side: 'right', shown: false } as const,
          { side: 'left', shown: false } as const
        ]
      : [])
  ]

  for (const { side, shown } of layouts) {
    const button = await pinnedButtonIn(id, side, shown)
    await button.evaluate((node) => Promise.all(node.closest('.sidebar, .toolbar')!.getAnimations().map((animation) => animation.finished)))
    await keepNextMenuPlace()

    await button.click({ button: 'right' })
    const menu = await poppedMenuPlace()
    const box = (await button.boundingBox())!
    const view = shown ? { x: 0, y: 0 } : await app.evaluate(() => (globalThis as any).arcBrowser.window.overlay.getBounds())
    expect(menu.x, `menu, sidebar ${shown ? 'shown' : 'hidden'} on the ${side}`).toBeGreaterThanOrEqual(Math.floor(view.x + box.x))
    expect(menu.x).toBeLessThanOrEqual(view.x + box.x + box.width)
    expect(Math.abs(menu.y - (view.y + box.y + box.height))).toBeLessThanOrEqual(8)

    await keepNextPopup()
    await button.click()
    const placed = await placedPopup(!shown)
    const buttonCenter = placed.button.x + placed.button.width / 2
    expect(placed.popup.x, `popup, sidebar ${shown ? 'shown' : 'hidden'} on the ${side}`).toBeLessThanOrEqual(buttonCenter)
    expect(placed.popup.x + placed.popup.width).toBeGreaterThanOrEqual(buttonCenter)
    expect(Math.abs(placed.popup.y - (placed.button.y + placed.button.height))).toBeLessThan(40)
  }
})

/** A pinned extension whose popup page is `popup`, on an open page, with main counting the clicks on its button that it has handled. */
async function pinnedExtensionCountingClicks(popup: string): Promise<string> {
  const id = await installExtension(popupExtension('clicked', popup))
  await pin(id)
  await openTab('/popup-clicks')
  await app.evaluate(() => {
    const globals = globalThis as any
    const library = globals.arcBrowser.extensions.byProfile.get(globals.arcBrowser.store.activeSpace.profileId).library
    globals.browserActions = library.api.browserAction
    globals.clicksHandled = 0
    globals.popupsCreated = 0
    library.on('browser-action-popup-created', () => globals.popupsCreated++)
    const activateClick = globals.browserActions.activateClick
    globals.browserActions.activateClick = function (details: unknown) {
      activateClick.call(this, details)
      globals.clicksHandled++
    }
  })
  return id
}

/** Clicks the extension's button and, once main has handled the click, says whether its popup is open and how many popups opened so far. */
async function clickAndSeePopup(extensionId: string): Promise<{ open: boolean; finishedLoading: boolean; created: number }> {
  const handled = await app.evaluate(() => (globalThis as any).clicksHandled)
  await actionButton(await sidebar(), extensionId).click()
  await expect.poll(() => app.evaluate(() => (globalThis as any).clicksHandled)).toBe(handled + 1)
  return app.evaluate(() => {
    const globals = globalThis as any
    const popup = globals.browserActions.popup
    return { open: !!popup && !popup.isDestroyed(), finishedLoading: !!popup?.finishedLoading, created: globals.popupsCreated }
  })
}

const popupStillLoading = () => `<img src="${base}/never-loads">`

test('an extension popup still loading stays open on a second click, closes on the third, and opens again on the fourth', async () => {
  const id = await pinnedExtensionCountingClicks(popupStillLoading())

  expect(await clickAndSeePopup(id)).toEqual({ open: true, finishedLoading: false, created: 1 })
  expect(await clickAndSeePopup(id)).toEqual({ open: true, finishedLoading: false, created: 1 })
  expect((await clickAndSeePopup(id)).open).toBe(false)
  expect(await clickAndSeePopup(id)).toEqual({ open: true, finishedLoading: false, created: 2 })
})

test('an extension popup that has loaded closes on the next click', async () => {
  const id = await pinnedExtensionCountingClicks('popup')
  expect((await clickAndSeePopup(id)).open).toBe(true)
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).browserActions.popup?.finishedLoading)).toBe(true)

  expect((await clickAndSeePopup(id)).open).toBe(false)
})

/** Shows the open popup and drops focus from every YARC window (as switching to another app, or X11 FocusOut before FocusIn, does), returning whether the popup stayed open. */
const showAndBlurOutsideApp = (): Promise<boolean> =>
  app.evaluate(({ BrowserWindow }) => {
    const popup = (globalThis as any).browserActions.popup
    popup.setSize({ width: 300, height: 200 })
    popup.show()
    const saved = BrowserWindow.getAllWindows().map((win) => [win, win.isFocused] as const)
    for (const [win] of saved) win.isFocused = () => false
    popup.browserWindow?.emit('blur')
    for (const [win, original] of saved) win.isFocused = original
    return !popup.isDestroyed()
  })

/** Closes the open popup through blur with its parent focused, matching macOS and Windows where blur arrives before mouseDown. */
const blurPopupIntoParent = (): Promise<void> =>
  app.evaluate(({ BrowserWindow }) => {
    const popup = (globalThis as any).browserActions.popup
    const parent = popup.parent
    const saved = BrowserWindow.getAllWindows().map((win) => [win, win.isFocused] as const)
    for (const [win] of saved) win.isFocused = () => win === parent
    popup.browserWindow?.emit('blur')
    for (const [win, original] of saved) win.isFocused = original
  })

/** Presses `button`, waits until the press has dismissed and latched the popup, then releases (or drags off to cancel). */
async function pressAndReleaseButton(
  ui: Page,
  button: Locator,
  options: { blurFirst?: boolean; cancelDrag?: boolean } = {}
): Promise<{ open: boolean; created: number }> {
  const { blurFirst = false, cancelDrag = false } = options
  const handled = await app.evaluate(() => (globalThis as any).clicksHandled as number)
  const box = (await button.boundingBox())!
  await ui.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  if (blurFirst) await blurPopupIntoParent()
  await ui.mouse.down()
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).browserActions.dismissed?.latched)).toBe(true)
  if (cancelDrag) await ui.mouse.move(box.x + box.width + 80, box.y + box.height + 80)
  await ui.mouse.up()
  if (cancelDrag) {
    await expect.poll(() => app.evaluate(() => !(globalThis as any).browserActions.dismissed)).toBe(true)
  } else {
    await expect.poll(() => app.evaluate(() => (globalThis as any).clicksHandled)).toBe(handled + 1)
  }
  return app.evaluate(() => {
    const globals = globalThis as any
    const popup = globals.browserActions.popup
    return { open: !!popup && !popup.isDestroyed(), created: globals.popupsCreated as number }
  })
}

const popupOpen = (): Promise<boolean> =>
  app.evaluate(() => {
    const popup = (globalThis as any).browserActions.popup
    return !!popup && !popup.isDestroyed()
  })

test('an extension popup stays open when focus leaves the app, closes on a page or sidebar click, and opens again right away', async () => {
  const id = await pinnedExtensionCountingClicks('popup')
  const ui = await sidebar()
  expect((await clickAndSeePopup(id)).open).toBe(true)
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).browserActions.popup?.finishedLoading)).toBe(true)

  expect(await showAndBlurOutsideApp()).toBe(true)
  const tab = await pageWithUrl('/popup-clicks')
  await tab.mouse.click(40, 40)
  await expect.poll(popupOpen).toBe(false)
  expect(await clickAndSeePopup(id)).toMatchObject({ open: true, created: 2 })
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).browserActions.popup?.finishedLoading)).toBe(true)

  expect(await showAndBlurOutsideApp()).toBe(true)
  await ui.getByText('Page popup-clicks').click()
  await expect.poll(popupOpen).toBe(false)
  expect(await clickAndSeePopup(id)).toMatchObject({ open: true, created: 3 })
})

test('clicking an open extension’s button closes it without reopening, including when dragged off', async () => {
  const id = await pinnedExtensionCountingClicks('popup')
  const ui = await sidebar()
  const button = actionButton(ui, id)
  expect((await clickAndSeePopup(id)).open).toBe(true)
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).browserActions.popup?.finishedLoading)).toBe(true)

  expect(await showAndBlurOutsideApp()).toBe(true)
  expect(await pressAndReleaseButton(ui, button)).toEqual({ open: false, created: 1 })
  expect(await clickAndSeePopup(id)).toMatchObject({ open: true, created: 2 })
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).browserActions.popup?.finishedLoading)).toBe(true)

  expect(await showAndBlurOutsideApp()).toBe(true)
  expect(await pressAndReleaseButton(ui, button, { blurFirst: true })).toEqual({ open: false, created: 2 })
  expect(await clickAndSeePopup(id)).toMatchObject({ open: true, created: 3 })
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).browserActions.popup?.finishedLoading)).toBe(true)

  expect(await showAndBlurOutsideApp()).toBe(true)
  expect(await pressAndReleaseButton(ui, button, { cancelDrag: true })).toEqual({ open: false, created: 3 })
  expect(await clickAndSeePopup(id)).toMatchObject({ open: true, created: 4 })
})

test('a shown extension popup that is still loading closes when its button is clicked and opens again on the next click', async () => {
  const id = await pinnedExtensionCountingClicks(popupStillLoading())
  const ui = await sidebar()
  const button = actionButton(ui, id)
  expect(await clickAndSeePopup(id)).toEqual({ open: true, finishedLoading: false, created: 1 })

  expect(await showAndBlurOutsideApp()).toBe(true)
  expect(await pressAndReleaseButton(ui, button)).toEqual({ open: false, created: 1 })
  expect(await clickAndSeePopup(id)).toEqual({ open: true, finishedLoading: false, created: 2 })

  expect(await showAndBlurOutsideApp()).toBe(true)
  expect(await pressAndReleaseButton(ui, button, { blurFirst: true })).toEqual({ open: false, created: 2 })
  expect(await clickAndSeePopup(id)).toEqual({ open: true, finishedLoading: false, created: 3 })
})

test('clicking another window closes an open extension popup, and clicking its button there opens it in that window', async () => {
  const id = await pinnedExtensionCountingClicks('popup')
  const firstUi = await sidebar()
  const firstWindowId = await app.evaluate(() => (globalThis as any).arcBrowser.window.win.id as number)

  await dispatch({ type: 'command', id: 'newWindow' })
  const sidebars = () => app.windows().filter((page) => page.url().endsWith('index.html'))
  await expect.poll(() => sidebars().length).toBe(2)
  const secondUi = sidebars().find((page) => page !== firstUi)!
  await openTab('/second-window')
  const secondPage = await pageWithUrl('/second-window')
  const firstButton = actionButton(firstUi, id)
  const secondButton = actionButton(secondUi, id)
  await expect(firstButton).toBeVisible()
  await expect(secondButton).toBeVisible()

  await firstButton.click()
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).browserActions.popup?.finishedLoading)).toBe(true)
  expect(await showAndBlurOutsideApp()).toBe(true)
  await secondPage.mouse.click(40, 40)
  await expect.poll(popupOpen).toBe(false)

  await firstButton.click()
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).browserActions.popup?.finishedLoading)).toBe(true)
  expect(await showAndBlurOutsideApp()).toBe(true)
  await secondButton.click()
  await expect.poll(() => app.evaluate(() => (globalThis as any).popupsCreated as number)).toBe(3)
  expect(await popupOpen()).toBe(true)
  const popupParentId = await app.evaluate(() => (globalThis as any).browserActions.popup.parent.id as number)
  expect(popupParentId).not.toBe(firstWindowId)
})

test('Remove in Settings uninstalls an extension once the question is confirmed, and drops its pin', async () => {
  const id = await installExtension({ 'manifest.json': { manifest_version: 3, name: 'removable', version: '1.0', action: {} } })
  await pin(id)
  const ui = await sidebar()
  await expect(actionButton(ui, id)).toBeVisible()
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'extensions' } })
  const settings = await overlay()
  const row = settings.locator('.set-ext', { hasText: 'removable' })
  await row.getByRole('button', { name: 'Remove' }).click()
  await expect(await question()).toContainText('Remove “removable”?')
  await answerQuestion('Remove')

  await expect(row).toHaveCount(0)
  expect(Object.values((await state()).extensions).flat().map((extension) => extension.id)).not.toContain(id)
  await expect.poll(pinsInFront).not.toContain(id)
  await expect(actionButton(ui, id)).toHaveCount(0)
})

test('Load unpacked in Settings loads a folder’s extension, Reload picks up its edits, it loads again after a restart, and Remove leaves the folder', async () => {
  const folder = extensionDir({ 'manifest.json': { manifest_version: 3, name: 'my own extension', version: '1.0' } })
  const openSettings = async () => {
    await profileInFront()
    await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'extensions' } })
    return (await overlay()).locator('.set-ext', { hasText: 'my own extension' })
  }
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'extensions' } })
  await answerOpenDialogWith(folder)
  await (await overlay()).getByRole('button', { name: 'Load unpacked…' }).click()
  await expect((await toasts()).locator('.toast', { hasText: 'Loaded my own extension' })).toBeVisible()
  await expect((await openSettings()).locator('.set-tag')).toHaveText('Unpacked')

  writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'my own extension, edited', version: '1.1' }))
  await (await openSettings()).getByRole('button', { name: 'Reload' }).click()
  await expect((await toasts()).locator('.toast', { hasText: 'Reloaded my own extension, edited' })).toBeVisible()
  await expect((await openSettings()).locator('.set-row-title')).toHaveText('my own extension, edited')

  await restart()
  const row = await openSettings()
  await expect(row).toHaveCount(1)
  await row.getByRole('button', { name: 'Remove' }).click()
  await expect(await question()).toContainText('Its folder stays where it is.')
  await answerQuestion('Remove')
  await expect(row).toHaveCount(0)
  expect(existsSync(join(folder, 'manifest.json'))).toBe(true)
  const savedFolders = readFileSync(join(userData, 'Profiles', (await space()).profileId, 'unpacked-extensions.json'), 'utf8')
  expect(JSON.parse(savedFolders)).toEqual([])
})

test('Load unpacked says why a folder without a manifest can’t be loaded', async () => {
  await answerOpenDialogWith(extensionDir({ 'readme.txt': 'not an extension' }))
  await dispatch({ type: 'loadUnpackedExtension', profileId: (await space()).profileId })
  await expect((await toasts()).locator('.toast', { hasText: 'Couldn’t load it: the folder has no manifest.json' })).toBeVisible()
})

test('Options in Settings opens an extension’s options page in a tab, beside its whole name with the id in its tooltip, and an extension without one has no such button', async () => {
  const id = await installExtension({ 'manifest.json': { manifest_version: 3, name: 'configurable download manager', version: '1.0', options_ui: { page: 'options.html' } }, 'options.html': 'its options' })
  await installExtension({ 'manifest.json': { manifest_version: 3, name: 'plain', version: '1.0' } })
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'extensions' } })
  const settings = await overlay()
  await expect(settings.locator('.set-ext', { hasText: 'plain' }).getByRole('button', { name: 'Remove' })).toBeVisible()
  await expect(settings.locator('.set-ext', { hasText: 'plain' }).getByRole('button', { name: 'Options' })).toHaveCount(0)
  await expect(settings.locator('.set-ext', { hasText: 'plain' }).getByRole('button', { name: 'Reload' })).toHaveCount(0)

  const configurable = settings.locator('.set-ext', { hasText: 'configurable' })
  expect(await configurable.locator('.set-row-title').evaluate((title) => title.scrollWidth <= title.clientWidth)).toBe(true)
  await expect(configurable.locator('.set-ext-id')).toHaveAttribute('title', `configurable download manager\n${id}`)

  await configurable.getByRole('button', { name: 'Options' }).click()

  await expect((await pageWithUrl(`chrome-extension://${id}/options.html`)).locator('body')).toHaveText('its options')
  await expect.poll(overlayKind).toBe('none')
})

test('an Undo left from an earlier Turn Off Everywhere doesn’t undo a later one', async () => {
  await dispatch({ type: 'adblockOff' })
  await dispatch({ type: 'adblockOff' })

  await dispatch({ type: 'adblockOn', turnedOff: 1 })
  expect((await state()).settings.adblock).toBe(false)

  await dispatch({ type: 'adblockOn', turnedOff: 2 })
  await expect.poll(async () => (await state()).settings.adblock).toBe(true)
})

const MOCK_WEB_STORE_HTML = `<!doctype html>
  <header>
    <span id="brand">Chrome Web Store</span>
    <div id="promo" aria-labelledby="promo-header">Switch to Chrome promo</div>
    <div id="callout-wrap"><iframe name="callout" src="about:blank"></iframe></div>
  </header>
  <main>
    <section>
      <div id="switch-nag" jscontroller="o2G9me">
        <div>Cambia a Chrome para instalar extensiones y temas</div>
        <button id="install-chrome" jslog="276336; track:click"><span>Install Chrome</span></button>
      </div>
      <div id="real-warning" jscontroller="o2G9me">
        <div>This item appears to be corrupted.</div>
        <button id="repair-btn"><span>Learn how</span></button>
      </div>
      <section>
        <h1>Claude</h1>
        <button id="add-btn" jslog="177592"><span>Add to Chrome</span></button>
      </section>
    </section>
  </main>`

async function mockChromeWebStore(html = MOCK_WEB_STORE_HTML): Promise<string> {
  return app.evaluate(({ app: electronApp }, pageHtml: string) => {
    const browser = (globalThis as any).arcBrowser
    const profileId = browser.store.state.spaces[0].profileId
    const profileSession = browser.profiles.get(profileId).session
    profileSession.protocol.handle('https', (request: Request) => {
      const host = new URL(request.url).hostname
      if (host === 'chromewebstore.google.com') {
        return new Response(pageHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } })
      }
      if (host === 'search.example') {
        return Response.redirect('https://chromewebstore-google-com.translate.goog/detail/claude/redir?_x_tr_sl=en&_x_tr_tl=es', 302)
      }
      return new Response('not mocked', { status: 404 })
    })
    return electronApp.getName()
  }, html)
}

test('translated Chrome Web Store links unwrap to the direct store on open, click, new tab and redirect', async () => {
  await mockChromeWebStore()

  await openTab('https://chromewebstore-google-com.translate.goog/detail/claude/abc?_x_tr_sl=en&_x_tr_tl=es&hl=es')
  await pageWithUrl('https://chromewebstore.google.com/detail/claude/abc?hl=es')

  await openTab(`${base}/opener-blank`)
  const openerBlank = await pageWithUrl(`${base}/opener-blank`)
  await openerBlank.evaluate(() => {
    const blank = document.createElement('a')
    blank.target = '_blank'
    blank.href = 'https://translate.google.com/translate?u=https%3A%2F%2Fchromewebstore.google.com%2Fdetail%2Fclaude%2Fxyz&hl=es'
    blank.textContent = 'open translated store in new tab'
    document.body.append(blank)
  })
  await openerBlank.getByRole('link', { name: 'open translated store in new tab' }).click()
  await pageWithUrl('https://chromewebstore.google.com/detail/claude/xyz')

  await openTab(`${base}/opener-same`)
  const openerSame = await pageWithUrl(`${base}/opener-same`)
  await openerSame.evaluate(() => {
    const same = document.createElement('a')
    same.href = 'https://chromewebstore-google-com.translate.goog/detail/claude/same?_x_tr_sl=en'
    same.textContent = 'open translated store here'
    document.body.append(same)
  })
  await openerSame.getByRole('link', { name: 'open translated store here' }).click()
  await pageWithUrl('https://chromewebstore.google.com/detail/claude/same')

  await openTab('https://search.example/go')
  await pageWithUrl('https://chromewebstore.google.com/detail/claude/redir')
})

test('Chrome Web Store hides the Switch to Chrome nag without hiding general callouts or real warnings', async () => {
  await mockChromeWebStore()

  await openTab('https://chromewebstore.google.com/detail/claude/abc')
  const storePage = await pageWithUrl('https://chromewebstore.google.com/detail/claude/abc')

  await expect(storePage.getByText('Cambia a Chrome para instalar extensiones y temas')).toBeHidden()
  await expect(storePage.getByText('Switch to Chrome promo')).toBeHidden()
  await expect(storePage.locator('#callout-wrap')).toBeVisible()
  await expect(storePage.getByText('This item appears to be corrupted.')).toBeVisible()
})

test('Chrome Web Store renames only the item action button and leaves Install Chrome and page branding alone', async () => {
  const appName = await mockChromeWebStore()

  await openTab('https://chromewebstore.google.com/detail/claude/abc')
  const storePage = await pageWithUrl('https://chromewebstore.google.com/detail/claude/abc')

  await expect(storePage.getByRole('button', { name: `Add to ${appName}` })).toBeVisible()
  await expect(storePage.getByText('Chrome Web Store')).toBeVisible()
  await expect(storePage.locator('#install-chrome')).toHaveText('Install Chrome')
})
