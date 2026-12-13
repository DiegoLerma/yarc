import { expect, test } from '@playwright/test'
import { app, base, openTab, pageWithUrl, useApp } from './app'

useApp()

const accounts = 'https://accounts.google.com'

test('a sign-in link from another app sends the YARC name on the first request', async () => {
  await openTab('/before-sign-in')
  const sent = await app.evaluate((_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    const { session } = browser.activeTab().wc as Electron.WebContents
    // The offline test profile refuses DNS after Electron has chosen the request headers.
    return new Promise<string>((resolve) => {
      session.webRequest.onSendHeaders({ urls: ['https://accounts.google.com/*'] }, (details) => resolve(details.requestHeaders['User-Agent']))
      browser.openExternalUrl(url)
    })
  }, accounts + '/o/oauth2/v2/auth')
  expect(sent).toContain(' YARC ')
  expect(sent).not.toContain('Electron/')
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
  const page = await pageWithUrl('/before-sign-in')
  const normal = await page.evaluate(() => navigator.userAgent)
  await mockGoogle()
  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.activeTab().wc.loadURL(url), accounts + '/o/oauth2/v2/auth')
  await expect(page).toHaveURL(accounts + '/v3/signin/accountchooser')
  expect(normal).toContain(' Electron/')
  expect(await page.evaluate(() => navigator.userAgent)).toBe(normal.replace(/ Electron\/\S+/, ' YARC'))
  await page.goto(base + '/after-sign-in')
  expect(await page.evaluate(() => navigator.userAgent)).toBe(normal)
})

test('a website opening Google sign-in without window features keeps the opener', async () => {
  await openTab('/sign-in-opener')
  const page = await pageWithUrl('/sign-in-opener')
  await mockGoogle()
  expect(await page.evaluate((url) => !!window.open(url), accounts + '/signin')).toBe(true)
  const child = await pageWithUrl(accounts + '/signin')
  expect(await child.evaluate(() => !!window.opener)).toBe(true)
})
