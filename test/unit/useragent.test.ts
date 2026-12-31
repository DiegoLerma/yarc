import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browserUserAgent, chromeBrands, clientHintsFor, electronAgent, googleSignInAgent, userAgentFor, yarcAgent } from '../../src/main/core/useragent.ts'

const chromeVersion = '156.0.8078.75'
const electronVersion = '45.2.1'
const raw = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) YARC/0.1.17 Chrome/${chromeVersion} Electron/${electronVersion} Safari/537.36`
const chrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'
const electron = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Electron/${electronVersion} Safari/537.36`
const yarc = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} YARC Safari/537.36`

test('the default browser UA is reduced Chrome without the app name or Electron', () => {
  assert.equal(browserUserAgent(raw), chrome)
  assert.equal(electronAgent(chrome, chromeVersion, electronVersion), electron)
  assert.equal(yarcAgent(chrome, chromeVersion), yarc)
})

test('Google sign-in hosts get Electron by default and keep YARC on fresh direct tabs', () => {
  const accounts = 'https://accounts.google.com/v3/signin/accountchooser?access_type=offline'
  const youtube = 'https://accounts.youtube.com/accounts/SetSID'
  assert.equal(googleSignInAgent(accounts, chrome, chromeVersion), yarc)
  assert.equal(googleSignInAgent(youtube, chrome, chromeVersion), undefined)

  // Popups, redirects, iframes and fetches to Google sign-in get Electron.
  assert.equal(userAgentFor(accounts, chrome, chromeVersion, electronVersion), electron)
  assert.equal(userAgentFor(accounts, chrome, chromeVersion, electronVersion, chrome, true), electron)
  assert.equal(userAgentFor(accounts, chrome, chromeVersion, electronVersion, chrome, false), electron)
  assert.equal(userAgentFor(youtube, chrome, chromeVersion, electronVersion, chrome, true), electron)
  assert.equal(userAgentFor(youtube, chrome, chromeVersion, electronVersion, chrome, false), electron)

  // A fresh direct Google Accounts tab keeps YARC on Google and its own subresources, never when navigating elsewhere.
  assert.equal(userAgentFor(accounts, chrome, chromeVersion, electronVersion, yarc, true), yarc)
  assert.equal(userAgentFor(youtube, chrome, chromeVersion, electronVersion, yarc, false), yarc)
  assert.equal(userAgentFor('https://static.example/script.js', chrome, chromeVersion, electronVersion, yarc, false), yarc)
  assert.equal(userAgentFor('https://aistudio.google.com/api-keys', chrome, chromeVersion, electronVersion, yarc, true), chrome)
  assert.deepEqual(clientHintsFor(accounts, '156.0.8078.109', 'linux'), {})
})

test('the Google sign-in exception is limited to the exact HTTPS origins', () => {
  for (const origin of [
    'blob:https://accounts.google.com',
    'http://accounts.google.com',
    'https://accounts.google.com:8443',
    'https://accounts.google.com.example.org',
    'https://sub.accounts.google.com',
    'https://www.google.com',
    'http://accounts.youtube.com'
  ]) {
    assert.equal(googleSignInAgent(origin + '/signin', chrome, chromeVersion), undefined)
    assert.equal(userAgentFor(origin + '/signin', chrome, chromeVersion, electronVersion), chrome)
  }
})

test('every other site gets reduced Chrome', () => {
  assert.equal(userAgentFor('https://aistudio.google.com/api-keys', chrome, chromeVersion, electronVersion), chrome)
  assert.equal(userAgentFor('https://teams.microsoft.com/meet/283207184529638?p=abc', chrome, chromeVersion, electronVersion), chrome)
  assert.equal(userAgentFor('https://www.ebay.com/sch/i.html?_nkw=lenovo+laptop', chrome, chromeVersion, electronVersion), chrome)
  assert.equal(userAgentFor('https://login.microsoftonline.com/common/oauth2', chrome, chromeVersion, electronVersion), chrome)
  assert.equal(userAgentFor('not a url', chrome, chromeVersion, electronVersion), chrome)
})

test('the brand list matches what Chrome 156, 157 and 158 send', () => {
  assert.equal(chromeBrands(156), '"Not:A-Brand";v="8", "Chromium";v="156"')
  assert.equal(chromeBrands(157), '"Chromium";v="157", "Not-A.Brand";v="99"')
  assert.equal(chromeBrands(158), '"Not.A/Brand";v="24", "Chromium";v="158"')
})

test('only HTTPS eBay domains get synthetic client hints', () => {
  assert.deepEqual(clientHintsFor('https://www.ebay.com/', '156.0.8078.109', 'darwin'), {
    'sec-ch-ua': '"Not:A-Brand";v="8", "Chromium";v="156"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"macOS"'
  })
  assert.equal(clientHintsFor('https://ebay.co.uk/', '156.0.8078.109', 'win32')['sec-ch-ua-platform'], '"Windows"')
  assert.deepEqual(clientHintsFor('http://www.ebay.com/', '156.0.8078.109', 'darwin'), {})
  assert.deepEqual(clientHintsFor('https://www.ebay.com.evil.example/', '156.0.8078.109', 'darwin'), {})
  assert.deepEqual(clientHintsFor('https://teams.microsoft.com/', '156.0.8078.109', 'win32'), {})
  assert.deepEqual(clientHintsFor('https://accounts.google.com/signin', '156.0.8078.109', 'darwin'), {})
})
