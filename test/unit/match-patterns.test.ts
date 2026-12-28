import assert from 'node:assert/strict'
import { test } from 'node:test'
import { patternCovers, patternInWords, patternMatches, patternsCoverPages } from '../../src/main/net/match-patterns.ts'

const matches = (pattern: string, address: string): boolean => patternMatches(pattern, new URL(address))

test('a pattern for one host matches every page of that host and no other host', () => {
  assert.ok(matches('https://bank.test/*', 'https://bank.test/account?page=2'))
  assert.ok(matches('https://bank.test/login', 'https://bank.test/account'), 'the path of a host permission doesn’t matter')
  assert.ok(matches('https://BANK.test/*', 'https://bank.test/'))
  assert.ok(matches('https://bank.test/*', 'https://bank.test./'))
  assert.ok(!matches('https://bank.test/*', 'https://www.bank.test/'))
  assert.ok(!matches('https://bank.test/*', 'https://bank.test.other.test/'))
})

test('*. matches a host and everything below it, but not a host that only ends the same', () => {
  assert.ok(matches('*://*.bank.test/*', 'https://bank.test/'))
  assert.ok(matches('*://*.bank.test/*', 'http://a.b.bank.test/'))
  assert.ok(!matches('*://*.bank.test/*', 'https://notbank.test/'))
  assert.ok(!matches('*://*.0.0.1/*', 'http://127.0.0.1/'), 'an IP address has no subdomains')
})

test('the scheme and the port are checked', () => {
  assert.ok(matches('*://bank.test/*', 'http://bank.test/'))
  assert.ok(!matches('https://bank.test/*', 'http://bank.test/'))
  assert.ok(matches('https://bank.test/*', 'https://bank.test:8443/'))
  assert.ok(matches('https://bank.test:443/*', 'https://bank.test/'))
  assert.ok(!matches('https://bank.test:443/*', 'https://bank.test:8443/'))
})

test('a pattern for every site matches web pages only', () => {
  for (const everySite of ['<all_urls>', '*://*/*']) {
    assert.ok(matches(everySite, 'https://bank.test/'))
    assert.ok(matches(everySite, 'http://127.0.0.1:8080/'))
    for (const address of ['file:///C:/notes.txt', 'yarc://ui/index.html', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/page.html', 'data:text/html,hi', 'about:blank']) {
      assert.ok(!matches(everySite, address), `${everySite} ${address}`)
    }
  }
})

test('something that isn’t a match pattern matches nothing', () => {
  for (const wrong of ['bank.test', 'https://bank.test', 'https://*.*/*', 'https://*bank.test/*', 'https://ba*nk.test/*', 'file:///*', 'chrome://favicon/*', '*', '']) {
    assert.ok(!matches(wrong, 'https://bank.test/'), wrong)
    assert.ok(!patternCovers('<all_urls>', wrong), wrong)
  }
})

test('one pattern covers another only when it matches everything the other does', () => {
  assert.ok(patternCovers('<all_urls>', 'https://bank.test/*'))
  assert.ok(patternCovers('*://*/*', '<all_urls>'))
  assert.ok(patternCovers('*://*.bank.test/*', 'https://www.bank.test/*'))
  assert.ok(patternCovers('*://*.bank.test/*', '*://*.shop.bank.test/*'))
  assert.ok(!patternCovers('https://bank.test/*', '*://bank.test/*'))
  assert.ok(!patternCovers('https://bank.test/*', 'https://*.bank.test/*'))
  assert.ok(!patternCovers('*://*.bank.test/*', '*://*/*'))
  assert.ok(!patternCovers('https://bank.test:8443/*', 'https://bank.test/*'))
})

test('several patterns cover every page of one together, websockets aside', () => {
  assert.ok(patternsCoverPages(['http://*/*', 'https://*/*'], '<all_urls>'))
  assert.ok(patternsCoverPages(['http://bank.test/*', 'https://*.bank.test/*'], '*://bank.test/*'))
  assert.ok(!patternsCoverPages(['https://*/*'], '<all_urls>'))
  assert.ok(!patternsCoverPages(['https://*/*'], 'wss://bank.test/*'))
  assert.ok(!patternsCoverPages([], 'https://bank.test/*'))
})

test('a pattern that can’t be read is covered by all sites or by itself, and covers nothing else', () => {
  assert.ok(patternsCoverPages(['<all_urls>'], 'file:///*'))
  assert.ok(patternsCoverPages(['file:///*'], 'file:///*'))
  assert.ok(!patternsCoverPages(['https://bank.test/*'], 'file:///*'))
  assert.ok(!patternsCoverPages(['file:///*'], 'https://bank.test/*'))
})

test('a pattern reads as the site it stands for', () => {
  assert.equal(patternInWords('https://bank.test/*'), 'bank.test')
  assert.equal(patternInWords('http://localhost:8080/*'), 'localhost:8080')
  assert.equal(patternInWords('*://*.bank.test/*'), 'all bank.test sites')
  assert.equal(patternInWords('*://*.com/*'), 'all .com sites')
  assert.equal(patternInWords('https://*/*'), 'all sites')
  assert.equal(patternInWords('<all_urls>'), 'all sites')
  assert.equal(patternInWords('https://xn--bnk-ula.test/*'), 'xn--bnk-ula.test', 'a look-alike letter stays visible')
  assert.equal(patternInWords('https://bänk.test/*'), 'xn--bnk-qla.test')
})
