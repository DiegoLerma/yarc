import { expect, test } from '@playwright/test'
import { answerQuestion, app, base, dispatch, openTab, pageWithUrl, useApp } from './app'

useApp()

const accounts = 'https://accounts.google.com'

test('Google sees the usual browser on a website’s request and YARC on a sign-in link from another app', async () => {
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
  await expect.poll(async () => (await sent()).xhr).toBe(await page.evaluate(() => navigator.userAgent))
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

test('the account chooser sees YARC after the OAuth redirect and the next site gets the usual user agent', async () => {
  await openTab('/before-sign-in')
  const source = await pageWithUrl('/before-sign-in')
  const normal = await source.evaluate(() => navigator.userAgent)
  await mockGoogle()
  await openTab(accounts + '/o/oauth2/v2/auth')
  const page = await pageWithUrl(accounts + '/v3/signin/accountchooser')
  expect(normal).toContain(' Electron/')
  expect(await page.evaluate(() => navigator.userAgent)).toBe(normal.replace(/ Electron\/\S+/, ' YARC'))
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
  await answerQuestion('Stay')
  await expect(page).toHaveURL(accounts + '/signin')
  expect(await page.evaluate(() => navigator.userAgent)).toBe(before)
})

test('a website opening Google sign-in without window features keeps the opener', async () => {
  await openTab('/sign-in-opener')
  const page = await pageWithUrl('/sign-in-opener')
  await mockGoogle()
  expect(await page.evaluate((url) => !!window.open(url), accounts + '/signin')).toBe(true)
  const child = await pageWithUrl(accounts + '/signin')
  expect(await child.evaluate(() => !!window.opener)).toBe(true)
  expect(await child.evaluate(() => navigator.userAgent)).toBe(await page.evaluate(() => navigator.userAgent))
})
