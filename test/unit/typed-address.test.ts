// What typed text is: an address, a file on this computer, or words to search for.
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { getDomain } from 'tldts-experimental'
import { addsHttps, isNetworkFolder, resolveInput, toUrl, unlikelyAddress } from '../../src/main/features/typed-address.ts'
import { SEARCH_ENGINES } from '../../src/shared/url.ts'

const opens = (addresses: Record<string, string>) => {
  for (const [typed, url] of Object.entries(addresses)) assert.equal(resolveInput(typed, 'google'), url, typed)
}
const isSearchedFor = (typed: string) => assert.equal(resolveInput(typed, 'google'), `https://www.google.com/search?q=${encodeURIComponent(typed)}`)

test('a typed address, site name or localhost opens', () => {
  opens({
    'github.com': 'https://github.com',
    'GitHub.com': 'https://GitHub.com',
    'news.ycombinator.com/item?id=1': 'https://news.ycombinator.com/item?id=1',
    'localhost:5173': 'http://localhost:5173',
    '192.168.1.10/admin': 'http://192.168.1.10/admin',
    'about:blank': 'about:blank'
  })
})

test('https:// is put in front of a site name, not of an address that says how to open it', () => {
  for (const typed of ['github.com', ' printer.lan/status ']) assert.equal(addsHttps(typed), true, typed)
  for (const typed of ['https://github.com', 'http://github.com', 'localhost:5173', '192.168.1.10', 'cats and dogs', 'about:blank']) assert.equal(addsHttps(typed), false, typed)
})

test('typed words that are not an address are searched with the chosen search engine', () => {
  assert.equal(resolveInput('cats and dogs', 'google'), 'https://www.google.com/search?q=cats%20and%20dogs')
  assert.equal(resolveInput('cats', 'duckduckgo'), 'https://duckduckgo.com/?q=cats')
  for (const words of ['arc', 'https://example.com/a b', 'github.com pricing']) isSearchedFor(words)
})

test('a name whose ending no site has is searched for, and its address is offered too', () => {
  for (const name of ['node.js', 'package.json', 'console.log', 'привет.как']) {
    isSearchedFor(name)
    assert.equal(unlikelyAddress(name), `https://${name}`)
  }
  for (const typed of ['github.com', 'node.js and npm', 'cats', '3.14']) assert.equal(unlikelyAddress(typed), undefined, typed)
})

test('a slash or a port after such a name opens it', () => {
  opens({ 'node.js/': 'https://node.js/', 'build.acme:8080/jobs': 'https://build.acme:8080/jobs' })
})

test('names on a home or company network open', () => {
  for (const name of ['printer.local', 'shop.test', 'nas.lan', 'router.home.arpa', 'wiki.internal', 'app.localhost', 'wiki.corp']) assert.equal(toUrl(name), `https://${name}`)
})

test('a site name in any alphabet opens', () => {
  for (const name of ['münchen.de', 'пример.рф', 'xn--e1afmkfd.xn--p1ai', 'उदाहरण.भारत', '例え.みんな']) assert.equal(toUrl(name), `https://${name}`)
})

test('a file’s path opens that file, with or without quotes around it', () => {
  opens({
    'C:\\Users\\me\\My Documents\\invoice #1.pdf': 'file:///C:/Users/me/My%20Documents/invoice%20%231.pdf',
    '"C:\\Users\\me\\page.html"': 'file:///C:/Users/me/page.html',
    'd:/site/index.html': 'file:///d:/site/index.html',
    '/Users/me/My Documents/page.html': 'file:///Users/me/My%20Documents/page.html',
    "'/Volumes/USB Stick/page.html'": 'file:///Volumes/USB%20Stick/page.html',
    '/home/me/page.html': 'file:///home/me/page.html',
    '~/Desktop/My Page.html': pathToFileURL(join(homedir(), 'Desktop', 'My Page.html')).href,
    'file:///C:/My Documents/page.html': 'file:///C:/My Documents/page.html'
  })
})

test('words that only start like a path are searched for', () => {
  for (const words of ['/r/programming', '/users', 'c: drive full', 'C:\\ drive full', '~', '\\\\n in python']) isSearchedFor(words)
})

test('a network folder is neither opened nor searched for', () => {
  for (const folder of ['\\\\server\\share', '\\\\server\\My Share\\page.html', '"\\\\server\\share"', '\\\\server']) {
    assert.ok(isNetworkFolder(folder), folder)
    assert.equal(resolveInput(folder, 'google'), undefined, folder)
  }
})

test('suggestions for what you type come from the chosen search engine itself', () => {
  const hosts = Object.entries(SEARCH_ENGINES).map(([engine, { suggestUrl }]) => [engine, getDomain(suggestUrl)])
  assert.deepEqual(Object.fromEntries(hosts), { google: 'google.com', duckduckgo: 'duckduckgo.com', bing: 'bing.com', kagi: 'kagisuggest.com', brave: 'brave.com' })
  for (const { suggestUrl } of Object.values(SEARCH_ENGINES)) assert.match(suggestUrl, /^https:\/\/.+=%s$/)
})
