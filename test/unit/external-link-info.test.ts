import assert from 'node:assert/strict'
import { test } from 'node:test'
import { externalLinkInfo, externalSchemeAllowed, isExternalGesture } from '../../src/main/core/external-link-info.ts'
import { externalPermissionKey, externalSchemeOf, permissionLabel } from '../../src/shared/permissions.ts'

test('names the app and the site asking', () => {
  const info = externalLinkInfo('msteams:/l/meetup-join/19%3ameeting', 'https://teams.microsoft.com/l/meetup-join/x')
  assert.equal(info.scheme, 'msteams')
  assert.equal(info.app, 'Microsoft Teams')
  assert.equal(info.site, 'teams.microsoft.com')
  assert.equal(info.origin, 'https://teams.microsoft.com')
  assert.equal(info.canAlwaysAllow, true)
  assert.equal(info.blocked, false)
})

test('unknown schemes are named by their scheme', () => {
  assert.equal(externalLinkInfo('obsidian://open?vault=x', 'https://example.com/').app, 'the obsidian: app')
})

test('only HTTPS pages may offer to always allow opening an external app', () => {
  const plainHttp = externalLinkInfo('zoommtg://zoom.us/join', 'http://zoom.example/meeting')
  assert.equal(plainHttp.origin, 'http://zoom.example')
  assert.equal(plainHttp.site, 'zoom.example')
  assert.equal(plainHttp.canAlwaysAllow, false)
  assert.equal(plainHttp.blocked, false)
})

test('Windows handlers that have been abused to run code are refused', () => {
  for (const url of ['ms-msdt:/id PCWDiagnostic', 'search-ms:query=x&crumb=location:\\\\evil\\share', 'SEARCH:query=x']) {
    assert.equal(externalLinkInfo(url, 'https://evil.example/').blocked, true, url)
  }
})

test('Chrome\'s refused schemes, network shares and YARC\'s own scheme are refused', () => {
  for (const url of ['shell:startup', 'vbscript:msgbox(1)', 'hcp://system/x', 'smb://evil.example/share', 'afp://evil.example/x', 'yarc://ui/index.html']) {
    assert.equal(externalLinkInfo(url, 'https://evil.example/').blocked, true, url)
  }
})

test('pages without a web origin (file:, about:) show no site and are never always-allowed', () => {
  const info = externalLinkInfo('mailto:a@b.c', 'file:///C:/page.html')
  assert.equal(info.site, '')
  assert.equal(info.origin, '')
  assert.equal(info.canAlwaysAllow, false)
  assert.equal(info.blocked, false)
})

test('long reverse-DNS schemes still open with a one-time dialog but cannot be saved as always-allowed', () => {
  const longScheme = 'com.googleusercontent.apps.123456789012-abcdefghijklmnopqrstuvwxyz'
  const info = externalLinkInfo(`${longScheme}:/oauth2redirect`, 'https://accounts.google.com/o/oauth2')
  assert.equal(info.scheme, longScheme)
  assert.equal(info.app, `the ${longScheme.slice(0, 48)}…: app`)
  assert.equal(info.blocked, false)
  assert.equal(info.canAlwaysAllow, false)
  assert.equal(externalSchemeAllowed(longScheme), false)
  assert.equal(externalSchemeOf(`external:${longScheme}`), undefined)
})

test('malformed links, blocked schemes, and absurdly long schemes are refused', () => {
  assert.equal(externalLinkInfo('not a url', 'https://example.com/').blocked, true)
  assert.equal(externalLinkInfo('not a url', 'https://example.com/').canAlwaysAllow, false)
  assert.equal(externalLinkInfo(`${'a'.repeat(257)}://x`, 'https://example.com/').blocked, true)
  assert.equal(externalSchemeAllowed('a'.repeat(33)), false)
  assert.equal(externalSchemeAllowed('zoommtg'), true)
  assert.equal(externalSchemeAllowed('ms-msdt'), false)
  assert.equal(externalSchemeAllowed('Zoom'), false)
})

test('only real clicks, taps, and non-repeating Enter or Space count as external link gestures', () => {
  assert.equal(isExternalGesture({ type: 'mouseDown' }), true)
  assert.equal(isExternalGesture({ type: 'mouseUp' }), false)
  assert.equal(isExternalGesture({ type: 'touchEnd' }), true)
  assert.equal(isExternalGesture({ type: 'rawKeyDown', key: 'Enter', isAutoRepeat: false }), true)
  assert.equal(isExternalGesture({ type: 'keyDown', key: ' ', isAutoRepeat: false }), true)
  assert.equal(isExternalGesture({ type: 'rawKeyDown', key: 'Enter', isAutoRepeat: true }), false)
  assert.equal(isExternalGesture({ type: 'rawKeyDown', key: ' ', isAutoRepeat: true }), false)
  assert.equal(isExternalGesture({ type: 'rawKeyDown', key: 'a', isAutoRepeat: false }), false)
})

test('external link permission keys parse cleanly and format human-readable labels', () => {
  assert.equal(externalPermissionKey('zoommtg'), 'external:zoommtg')
  assert.equal(externalSchemeOf('external:zoommtg'), 'zoommtg')
  assert.equal(externalSchemeOf('external:MS-MSDT'), undefined)
  assert.equal(externalSchemeOf('external:'), undefined)
  assert.equal(externalSchemeOf('notifications'), undefined)
  assert.equal(permissionLabel('external:zoommtg'), 'Links to Zoom')
  assert.equal(permissionLabel('external:mailto'), 'Links to your email app')
  assert.equal(permissionLabel('external:obsidian'), 'Links to the obsidian: app')
  assert.equal(permissionLabel('external:constructor'), 'Links to the constructor: app')
  assert.equal(permissionLabel('constructor'), 'constructor')
})
