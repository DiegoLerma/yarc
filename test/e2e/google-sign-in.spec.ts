import { expect, test } from '@playwright/test'
import { app, base, dispatch, openTab, pageWithUrl, useApp } from './app'

useApp()

const accounts = 'https://accounts.google.com'

test('Google sees the page’s reduced Chrome UA on an embedded fetch and YARC on a sign-in link from another app', async () => {
  await openTab('/before-sign-in')
  const page = await pageWithUrl('/before-sign-in')
  await app.evaluate(() => {
    const { session } = (globalThis as any).arcBrowser.activeTab().wc as Electron.WebContents
    const sent: Record<string, string> = {}
    ;(globalThis as any).sentAgents = sent
    session.webRequest.onSendHeaders({ urls: ['https://accounts.google.com/*'] }, (details) => {
      sent[details.resourceType] = details.requestHeaders['User-Agent']
    })
  })
  // The offline profile refuses DNS after Electron chooses the headers.
  await page.evaluate((url) => fetch(url).catch(() => undefined), accounts + '/embedded')
  const sent = () => app.evaluate(() => (globalThis as any).sentAgents)
  const normal = await page.evaluate(() => navigator.userAgent)
  expect(normal).toMatch(/Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/)
  expect(normal).not.toContain('Electron/')
  expect(normal).not.toContain(' YARC ')
  await expect.poll(async () => (await sent()).xhr).toBe(normal)
  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.openExternalUrl(url), accounts + '/o/oauth2/v2/auth')
  await expect.poll(async () => (await sent()).mainFrame).toContain(' YARC ')
})

const mockGoogle = () =>
  app.evaluate(() => {
    const { session } = (globalThis as any).arcBrowser.activeTab().wc as Electron.WebContents
    session.protocol.handle('https', (request) => {
      if (request.url.endsWith('/auth')) return Response.redirect('https://accounts.google.com/v3/signin/accountchooser')
      return new Response('<h1>Account chooser</h1>', { headers: { 'content-type': 'text/html' } })
    })
  })

test('the account chooser sees YARC after the OAuth redirect and the next site gets reduced Chrome', async () => {
  await openTab('/before-sign-in')
  const source = await pageWithUrl('/before-sign-in')
  const normal = await source.evaluate(() => navigator.userAgent)
  await mockGoogle()
  await openTab(accounts + '/o/oauth2/v2/auth')
  const page = await pageWithUrl(accounts + '/v3/signin/accountchooser')
  expect(await page.evaluate(() => navigator.userAgent)).toBe(normal.replace(/(Chrome\/\S+)/, '$1 YARC'))
  const next = base + '/after-sign-in'
  const sent = await app.evaluate((_electron, url) => {
    const tab = (globalThis as any).arcBrowser.activeTab()
    const wc: Electron.WebContents = tab.wc
    return new Promise<string>((resolve) => {
      wc.session.webRequest.onSendHeaders({ urls: [url] }, (details) => resolve(details.requestHeaders['User-Agent']))
      void tab.load(url)
    })
  }, next)
  expect(sent).toBe(normal)
  await expect(page).toHaveURL(next)
  expect(await page.evaluate(() => navigator.userAgent)).toBe(normal)
})

test('a page cannot see the Google sign-in identity when its tab is reused', async () => {
  await openTab('/before-sign-in')
  const page = await pageWithUrl('/before-sign-in')
  const normal = await page.evaluate(() => {
    window.addEventListener('beforeunload', () => localStorage.setItem('leaving', navigator.userAgent))
    return navigator.userAgent
  })
  await mockGoogle()
  await dispatch({ type: 'open', url: accounts + '/signin', where: 'current' })
  await expect(page).toHaveURL(accounts + '/signin')
  await openTab('/after-sign-in')
  const after = await pageWithUrl('/after-sign-in')
  expect(await after.evaluate(() => localStorage.getItem('leaving'))).toBe(normal)
})

test('cancelling a navigation leaves the sign-in page’s identity unchanged', async () => {
  await openTab('/before-sign-in')
  await mockGoogle()
  await openTab(accounts + '/signin')
  const page = await pageWithUrl(accounts + '/signin')
  const before = await page.evaluate(() => {
    window.addEventListener('beforeunload', (event) => event.preventDefault())
    return navigator.userAgent
  })
  expect(before).toContain(' YARC ')
  // Chromium only honors a page's request to stay after a user gesture.
  await page.getByRole('heading').click()
  await app.evaluate((_electron, url) => {
    const tab = (globalThis as any).arcBrowser.activeTab()
    return new Promise<void>((resolve) => {
      tab.wc.once('will-prevent-unload', () => resolve())
      void tab.load(url)
    })
  }, base + '/cancelled')
  await expect(page).toHaveURL(accounts + '/signin')
  expect(await page.evaluate(() => navigator.userAgent)).toBe(before)
})

test('a website opening Google sign-in without window features keeps the opener and gets YARC after the OAuth redirect', async () => {
  await openTab('/sign-in-opener')
  const page = await pageWithUrl('/sign-in-opener')
  const normal = await page.evaluate(() => navigator.userAgent)
  await mockGoogle()
  expect(await page.evaluate((url) => !!window.open(url), accounts + '/o/oauth2/v2/auth')).toBe(true)
  const child = await pageWithUrl(accounts + '/v3/signin/accountchooser')
  expect(await child.evaluate(() => !!window.opener)).toBe(true)
  expect(await child.evaluate(() => navigator.userAgent)).toBe(normal.replace(/(Chrome\/\S+)/, '$1 YARC'))
})

test('a website opening Google sign-in directly (no redirect) in an adopted tab or sized popup keeps the opener and gets YARC', async () => {
  await openTab('/sign-in-direct-opener')
  const page = await pageWithUrl('/sign-in-direct-opener')
  const normal = await page.evaluate(() => navigator.userAgent)
  const expected = normal.replace(/(Chrome\/\S+)/, '$1 YARC')
  await mockGoogle()

  expect(await page.evaluate((url) => !!window.open(url), accounts + '/v3/signin/identifier')).toBe(true)
  const adopted = await pageWithUrl(accounts + '/v3/signin/identifier')
  await expect.poll(() => adopted.evaluate(() => navigator.userAgent)).toBe(expected)
  expect(await adopted.evaluate(() => !!window.opener)).toBe(true)

  await openTab('/sign-in-popup-opener')
  const popupOpener = await pageWithUrl('/sign-in-popup-opener')
  const popupPromise = app.waitForEvent('window', (win) => win.url().startsWith(accounts))
  expect(await popupOpener.evaluate((url) => !!window.open(url, '_blank', 'width=500,height=600'), accounts + '/gsi/select')).toBe(true)
  const popup = await popupPromise
  await expect.poll(() => popup.evaluate(() => navigator.userAgent)).toBe(expected)
  expect(await popup.evaluate(() => !!window.opener)).toBe(true)
})

test('a redirect into Google sign-in gives it YARC, and a redirect back to AI Studio restores reduced Chrome', async () => {
  await openTab('/before-ai-studio')
  const normal = await (await pageWithUrl('/before-ai-studio')).evaluate(() => navigator.userAgent)
  await app.evaluate(() => {
    const { session } = (globalThis as any).arcBrowser.activeTab().wc as Electron.WebContents
    session.protocol.handle('https', (request) => {
      const { pathname } = new URL(request.url)
      if (pathname === '/to-sign-in') return Response.redirect('https://accounts.google.com/signin')
      if (pathname === '/to-ai-studio') return Response.redirect('https://aistudio.google.com/api-keys')
      return new Response('<h1>Google</h1>', { headers: { 'content-type': 'text/html' } })
    })
  })
  await openTab('https://aistudio.google.com/to-sign-in')
  const signIn = await pageWithUrl('https://accounts.google.com/signin')
  expect(await signIn.evaluate(() => navigator.userAgent)).toBe(normal.replace(/(Chrome\/\S+)/, '$1 YARC'))
  await signIn.evaluate(() => location.assign('/to-ai-studio'))
  const studio = await pageWithUrl('https://aistudio.google.com/api-keys')
  expect(await studio.evaluate(() => navigator.userAgent)).toBe(normal)
})

test('the cookie a redirect into Google sign-in sets is kept', async () => {
  await openTab('/before-cookie-redirect')
  await app.evaluate(() => {
    const { session } = (globalThis as any).arcBrowser.activeTab().wc as Electron.WebContents
    session.protocol.handle('https', () => new Response('<h1>Google</h1>', { headers: { 'content-type': 'text/html' } }))
  })
  await openTab(`${base}/oauth-redirect?cookie&to=${encodeURIComponent('https://accounts.google.com/signin')}`)
  await pageWithUrl('https://accounts.google.com/signin')
  const cookies = await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.activeTab().wc.session.cookies.get({ url }), base)
  expect(cookies.map((cookie: Electron.Cookie) => cookie.name)).toContain('redirected')
})

test('a link from AI Studio to Google sign-in sends YARC on the first request', async () => {
  await openTab('/before-link')
  const normal = await (await pageWithUrl('/before-link')).evaluate(() => navigator.userAgent)
  await app.evaluate(() => {
    const { session } = (globalThis as any).arcBrowser.activeTab().wc as Electron.WebContents
    session.protocol.handle('https', () => new Response('<a id="sign-in" href="https://accounts.google.com/signin">Sign in</a>', { headers: { 'content-type': 'text/html' } }))
  })
  await openTab('https://aistudio.google.com/api-keys')
  const studio = await pageWithUrl('https://aistudio.google.com/api-keys')
  await app.evaluate(() => {
    const { session } = (globalThis as any).arcBrowser.activeTab().wc as Electron.WebContents
    session.protocol.unhandle('https')
    session.webRequest.onSendHeaders({ urls: ['https://accounts.google.com/*'] }, (details) => {
      ;(globalThis as any).signInAgent = details.requestHeaders['User-Agent']
    })
  })
  await studio.click('#sign-in')
  await expect.poll(() => app.evaluate(() => (globalThis as any).signInAgent)).toBe(normal.replace(/(Chrome\/\S+)/, '$1 YARC'))
})

test('a page and its dedicated, shared and service workers all see reduced Chrome, never Electron or YARC', async () => {
  await openTab('/before-workers')
  await app.evaluate(() => {
    const { session } = (globalThis as any).arcBrowser.activeTab().wc as Electron.WebContents
    const scripts: Record<string, string> = {
      '/dedicated.js': 'postMessage(navigator.userAgent)',
      '/shared.js': 'onconnect = (event) => event.ports[0].postMessage(navigator.userAgent)',
      '/service.js': "addEventListener('message', (event) => event.source.postMessage(navigator.userAgent))"
    }
    session.protocol.handle('https', (request) => {
      const script = scripts[new URL(request.url).pathname]
      if (script) return new Response(script, { headers: { 'content-type': 'text/javascript' } })
      return new Response('<h1>Site</h1>', { headers: { 'content-type': 'text/html' } })
    })
  })
  await openTab('https://site.example/')
  const page = await pageWithUrl('https://site.example/')
  const agents = await page.evaluate(async () => {
    const dedicated = new Promise((resolve) => (new Worker('/dedicated.js').onmessage = (event) => resolve(event.data)))
    const shared = new Promise((resolve) => (new SharedWorker('/shared.js').port.onmessage = (event) => resolve(event.data)))
    const service = navigator.serviceWorker.register('/service.js').then((registration) => new Promise((resolve) => {
      navigator.serviceWorker.onmessage = (event) => resolve(event.data)
      ;(registration.installing ?? registration.waiting ?? registration.active)!.postMessage('agent')
    }))
    return [navigator.userAgent, ...(await Promise.all([dedicated, shared, service]))]
  })
  expect(agents[0]).toMatch(/Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/)
  expect(agents[0]).not.toContain('Electron/')
  expect(agents[0]).not.toContain(' YARC ')
  expect(new Set(agents).size).toBe(1)
})
