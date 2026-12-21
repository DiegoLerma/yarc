import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browserUserAgent, chromeBrands, clientHintsFor, googleSignInAgent, requestAgentFor, userAgentFor, yarcAgent } from '../../src/main/core/useragent.ts'

const electron = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) YARC/0.1.17 Chrome/156.0.8078.75 Electron/45.2.1 Safari/537.36'
const chrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'
const yarc = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 YARC Safari/537.36'

test('the default browser UA is reduced Chrome without the app name or Electron', () => {
  assert.equal(browserUserAgent(electron), chrome)
  assert.equal(yarcAgent(chrome), yarc)
  assert.equal(yarcAgent(yarc), yarc)
})

test('every regular site — AI Studio, Teams, eBay and others — gets the reduced Chrome UA', () => {
  for (const url of [
    'https://aistudio.google.com/api-keys',
    'https://teams.microsoft.com/meet/283207184529638?p=abc',
    'https://teams.live.com/meet/9876',
    'https://teams.cloud.microsoft/v2/',
    'https://www.ebay.com/sch/i.html?_nkw=lenovo+laptop',
    'https://login.microsoftonline.com/common/oauth2',
    'not a url'
  ]) {
    assert.equal(userAgentFor(url, chrome), chrome)
  }
})

test('Google Accounts and YouTube sign-in get YARC without synthetic client hints', () => {
  for (const url of [
    'https://accounts.google.com/v3/signin/accountchooser?access_type=offline',
    'https://accounts.youtube.com/accounts/SetSID'
  ]) {
    assert.equal(googleSignInAgent(url, chrome), yarc)
    assert.equal(userAgentFor(url, chrome), yarc)
    assert.deepEqual(clientHintsFor(url, '156.0.8078.109', 'linux'), {})
  }
})

test('the Google sign-in identity is limited to the exact HTTPS origins', () => {
  for (const origin of [
    'blob:https://accounts.google.com',
    'http://accounts.google.com',
    'https://accounts.google.com:8443',
    'https://accounts.google.com.example.org',
    'https://sub.accounts.google.com',
    'https://www.google.com',
    'https://aistudio.google.com'
  ]) {
    assert.equal(googleSignInAgent(origin + '/signin', chrome), undefined)
    assert.equal(userAgentFor(origin + '/signin', chrome), chrome)
  }
})

test('a page’s own requests keep its identity while an extension rewrites headers; a page load takes its URL’s', () => {
  assert.equal(requestAgentFor('https://static.example/script.js', chrome, yarc, false), yarc)
  assert.equal(requestAgentFor('https://accounts.google.com/embedded', chrome, chrome, false), chrome)
  assert.equal(requestAgentFor('https://alkalimakersuite-pa.clients6.google.com/$rpc/CreateApiKey', chrome, chrome, false), chrome)
  assert.equal(requestAgentFor('https://accounts.google.com/signin', chrome, chrome, true), yarc)
  assert.equal(requestAgentFor('https://aistudio.google.com/api-keys', chrome, yarc, true), chrome)
})

test('the brand list matches what Chrome 156, 157 and 158 send', () => {
  assert.equal(chromeBrands(156), '"Not:A-Brand";v="8", "Chromium";v="156"')
  assert.equal(chromeBrands(157), '"Chromium";v="157", "Not-A.Brand";v="99"')
  assert.equal(chromeBrands(158), '"Not.A/Brand";v="24", "Chromium";v="158"')
})

test('only eBay domains get synthetic client hints, and lookalikes do not', () => {
  assert.deepEqual(clientHintsFor('https://www.ebay.com/', '156.0.8078.109', 'darwin'), {
    'sec-ch-ua': '"Not:A-Brand";v="8", "Chromium";v="156"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"macOS"'
  })
  assert.equal(clientHintsFor('https://www.ebay.co.uk/', '156.0.8078.109', 'win32')['sec-ch-ua-platform'], '"Windows"')
  assert.deepEqual(clientHintsFor('https://www.ebay.com.evil.example/', '156.0.8078.109', 'darwin'), {})
  assert.deepEqual(clientHintsFor('https://notebay.com/', '156.0.8078.109', 'darwin'), {})
  assert.deepEqual(clientHintsFor('https://teams.microsoft.com/', '156.0.8078.109', 'win32'), {})
  assert.deepEqual(clientHintsFor('https://accounts.google.com/signin', '156.0.8078.109', 'darwin'), {})
})
