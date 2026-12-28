import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { connect, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { app, base, dispatch, openTab, pageWithUrl, restart, useApp } from './app'

useApp()

const accounts = 'https://accounts.google.com'

const expectedElectronUa = () =>
  app.evaluate(() => {
    const fallback = (globalThis as any).arcBrowser.activeTab().wc.session.getUserAgent() as string
    return fallback.replace(/Chrome\/\S+/, `Chrome/${process.versions.chrome} Electron/${process.versions.electron}`)
  })

const expectedYarcUa = () =>
  app.evaluate(() => {
    const fallback = (globalThis as any).arcBrowser.activeTab().wc.session.getUserAgent() as string
    return fallback.replace(/Chrome\/\S+/, `Chrome/${process.versions.chrome} YARC`)
  })

test('embedded requests and iframes to Google sign-in send Electron while a fresh external sign-in link sends YARC', async () => {
  await openTab('/before-sign-in')
  const page = await pageWithUrl('/before-sign-in')
  const normal = await page.evaluate(() => navigator.userAgent)
  const electronUa = await expectedElectronUa()
  const yarcUa = await expectedYarcUa()
  expect(normal).toMatch(/Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/)
  expect(normal).not.toContain('Electron/')
  expect(normal).not.toContain(' YARC ')

  await app.evaluate(() => {
    const { session } = (globalThis as any).arcBrowser.activeTab().wc as Electron.WebContents
    const sent: Record<string, string> = {}
    ;(globalThis as any).sentAgents = sent
    session.webRequest.onSendHeaders({ urls: ['https://accounts.google.com/*'] }, (details) => {
      sent[details.resourceType] = details.requestHeaders['User-Agent']
    })
  })
  // The offline profile refuses DNS after Electron chooses the headers.
  await page.evaluate((url) => {
    void fetch(url + '/embedded').catch(() => undefined)
    const frame = document.createElement('iframe')
    frame.src = url + '/gsi/iframe/select'
    document.body.appendChild(frame)
  }, accounts)
  const sent = () => app.evaluate(() => (globalThis as any).sentAgents)
  await expect.poll(async () => (await sent()).xhr).toBe(electronUa)
  await expect.poll(async () => (await sent()).subFrame).toBe(electronUa)

  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.openExternalUrl(url), accounts + '/o/oauth2/v2/auth')
  await expect.poll(async () => (await sent()).mainFrame).toBe(yarcUa)
})

const mockGoogle = () =>
  app.evaluate(() => {
    const { session } = (globalThis as any).arcBrowser.activeTab().wc as Electron.WebContents
    session.protocol.handle('https', (request) => {
      if (request.url.endsWith('/auth')) return Response.redirect('https://accounts.google.com/v3/signin/accountchooser')
      return new Response('<h1>Account chooser</h1>', { headers: { 'content-type': 'text/html' } })
    })
  })

test('a fresh Google sign-in tab keeps YARC across its OAuth redirect and the next site gets reduced Chrome', async () => {
  await openTab('/before-sign-in')
  const source = await pageWithUrl('/before-sign-in')
  const normal = await source.evaluate(() => navigator.userAgent)
  const yarcUa = await expectedYarcUa()
  await mockGoogle()
  await openTab(accounts + '/o/oauth2/v2/auth')
  const page = await pageWithUrl(accounts + '/v3/signin/accountchooser')
  expect(await page.evaluate(() => navigator.userAgent)).toBe(yarcUa)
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

let proxyUrl = ''
let proxyServer: ReturnType<typeof createServer>
let tlsServer: ReturnType<typeof createSecureServer>
const proxyHits: Array<{ host: string; url: string; ua: string }> = []

test.beforeAll(async () => {
  const key = readFileSync(join('test', 'e2e', 'self-signed-site.key.pem'))
  const cert = readFileSync(join('test', 'e2e', 'self-signed-site.cert.pem'))
  tlsServer = createSecureServer({ key, cert }, (request, response) => {
    const host = request.headers.host ?? ''
    const url = request.url ?? '/'
    const ua = request.headers['user-agent'] ?? ''
    proxyHits.push({ host, url, ua })
    if (host === 'aistudio.google.com' && url === '/start-login') {
      response.writeHead(302, { Location: `${accounts}/roundtrip` })
      return response.end()
    }
    if (host === 'accounts.google.com' && url === '/roundtrip') {
      response.writeHead(302, { Location: 'https://aistudio.google.com/api-keys' })
      return response.end()
    }
    response.writeHead(200, { 'content-type': 'text/html', 'access-control-allow-origin': '*' })
    response.end(JSON.stringify({ host, url, ua }))
  })
  await new Promise<void>((resolve) => tlsServer.listen(0, '127.0.0.1', resolve))
  const tlsPort = (tlsServer.address() as AddressInfo).port
  proxyServer = createServer()
  proxyServer.on('connect', (_request, socket, head) => {
    const upstream = connect(tlsPort, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    upstream.on('error', () => socket.destroy())
    socket.on('error', () => upstream.destroy())
  })
  await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve))
  proxyUrl = `https=http://127.0.0.1:${(proxyServer.address() as AddressInfo).port}`
})

test.beforeEach(() => {
  proxyHits.length = 0
})

test.afterAll(() => {
  proxyServer?.close()
  tlsServer?.close()
})

async function startWithHttpsProxy(): Promise<{ normal: string; electronUa: string }> {
  await restart({}, ['--ignore-certificate-errors'])
  await openTab('/before-proxy')
  const normal = await (await pageWithUrl('/before-proxy')).evaluate(() => navigator.userAgent)
  const electronUa = await expectedElectronUa()
  await app.evaluate(async (_electron, rules) => {
    const { session } = (globalThis as any).arcBrowser.activeTab().wc as Electron.WebContents
    await session.setProxy({ proxyRules: rules })
  }, proxyUrl)
  return { normal, electronUa }
}

test('a website opening Google sign-in sends one Electron request and keeps window.opener', async () => {
  const { normal, electronUa } = await startWithHttpsProxy()
  await openTab('https://site.example/opener')
  const opener = await pageWithUrl('https://site.example/opener')
  const popupPromise = app.waitForEvent('window', (win) => win.url().startsWith(accounts))
  expect(await opener.evaluate((url) => !!window.open(url, '_blank', 'width=500,height=600'), accounts + '/v3/signin/identifier')).toBe(true)
  const popup = await popupPromise
  await expect(popup).toHaveURL(accounts + '/v3/signin/identifier')
  expect(await popup.evaluate(() => !!window.opener)).toBe(true)
  expect(await popup.evaluate(() => navigator.userAgent)).toBe(normal)
  const googleHits = proxyHits.filter((hit) => hit.host === 'accounts.google.com' && hit.url === '/v3/signin/identifier')
  expect(googleHits).toHaveLength(1)
  expect(googleHits[0].ua).toBe(electronUa)
})

test('returning from Google sign-in to AI Studio by redirect keeps reduced Chrome on the page and its API POSTs', async () => {
  const { normal, electronUa } = await startWithHttpsProxy()
  await openTab('https://aistudio.google.com/start-login')
  const studio = await pageWithUrl('https://aistudio.google.com/api-keys')
  expect(await studio.evaluate(() => navigator.userAgent)).toBe(normal)
  const apiResult = await studio.evaluate(async () => {
    const res = await fetch('https://alkalimakersuite-pa.clients6.google.com/v1/CreateApiKey', { method: 'POST', body: '{}' })
    return res.json()
  })
  expect(proxyHits.find((hit) => hit.host === 'accounts.google.com' && hit.url === '/roundtrip')?.ua).toBe(electronUa)
  expect(proxyHits.find((hit) => hit.host === 'aistudio.google.com' && hit.url === '/api-keys')?.ua).toBe(normal)
  expect(apiResult.ua).toBe(normal)
})
