// Which addresses a pasted text holds, and which texts are never sent to a search engine for suggestions.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addressesIn, mayAskForSuggestions } from '../../src/main/features/pasted-addresses.ts'
import { toUrl } from '../../src/main/features/typed-address.ts'

test('several addresses together are found, however they are written down', () => {
  const pages = ['https://ferry.test', 'https://hotel.test/rooms']
  for (const text of ['ferry.test hotel.test/rooms', 'https://ferry.test\nhttps://hotel.test/rooms', 'ferry.test, hotel.test/rooms.', '<https://ferry.test> <https://hotel.test/rooms>', '1. https://ferry.test/ 2. https://hotel.test/rooms', '- ferry.test\n- hotel.test/rooms', '“https://ferry.test”,“https://hotel.test/rooms”']) {
    assert.deepEqual(addressesIn(text).map((address) => toUrl(address)?.replace(/\/$/, '')), pages, text)
  }
  assert.deepEqual(addressesIn('ferry.test ferry.test'), ['ferry.test'])
})

test('the link in a message is found without the punctuation around it', () => {
  const link = 'https://docs.test/d/1abc/edit?usp=sharing#h1'
  for (const text of [`Here is the doc: ${link}, thanks!`, `<${link}>`, `(${link})`, `“${link}”`, `[the doc](${link})`, `See ${link}.`, `Doc:${link}`, `**${link}**`, `\`${link}\``, `[${link}](${link})`, `<a href="${link}">the doc</a>`]) assert.deepEqual(addressesIn(text), [link], text)
  assert.deepEqual(addressesIn('Read docs.test/d/1abc today'), ['docs.test/d/1abc'])
  assert.deepEqual(addressesIn('about it (https://wiki.test/Harbour_(film)).'), ['https://wiki.test/Harbour_(film)'])
  assert.deepEqual(addressesIn('kept at https://archive.test/2020/https://ferry.test/ since'), ['https://archive.test/2020/https://ferry.test/'])
})

test('the start of an address without a site after it is no link', () => {
  for (const text of ['the difference between http:// and https://', 'what does https:// mean', 'http://[ or https://%zz/']) assert.deepEqual(addressesIn(text), [], text)
})

test('a long row of dots is read at once', () => {
  const start = performance.now()
  assert.deepEqual(addressesIn(`see ${'.'.repeat(100_000)}x now`), [])
  assert.ok(performance.now() - start < 2000)
})

test('an address by itself and a search that names a site hold no addresses to offer', () => {
  for (const text of ['github.com', 'https://ferry.test/a', 'C:\\My Files\\page.html', 'github.com pricing', 'booking.com amsterdam', 'tcp/ip', 'node.js/express tutorial', 'cats and dogs', 'what is 1/2 of 3.5', '']) assert.deepEqual(addressesIn(text), [], text)
})

test('only the web’s own addresses are taken from a longer text', () => {
  assert.deepEqual(addressesIn('open file:///C:/secret/page.html or javascript:alert(1)/x or data:text/html,x/y now'), [])
})

test('what looks pasted from a message isn’t sent for suggestions, and what somebody types is', () => {
  for (const text of ['pricing', 'github.com pricing', 'how do I move a tab to another space']) assert.ok(mayAskForSuggestions(text), text)
  for (const text of ['', 'github.com', 'Here is the doc: https://docs.test/d/1abc', 'doc=https://docs.test/d/1abc', '_https://docs.test/d/1abc_ is the doc', 'Dear Sam,\nthe code is 4711', 'ferry.test hotel.test', '\\\\server\\share', 'word '.repeat(30)]) assert.ok(!mayAskForSuggestions(text), text)
})
