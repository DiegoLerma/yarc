import assert from 'node:assert/strict'
import { test } from 'node:test'
import { remoteHost, withoutNetwork } from '../../src/shared/bend-network.ts'

const cleaned = (css: string, hosts: string[] = []) => withoutNetwork(css, hosts).css

test('what loads from another site is pointed at nothing, and its host is named', () => {
  assert.deepEqual(withoutNetwork('a { background: url(https://spy.test/p.gif) } @font-face { src: url("//fonts.cdn.test/a.woff2") }', []), {
    css: 'a { background: url(data:,) } @font-face { src: url("data:,") }',
    removed: ['fonts.cdn.test', 'spy.test']
  })
})

test('the page’s own site, data: URLs and fragments stay', () => {
  const css = 'a { background: url(/img/a.png), url("data:image/png;base64,AAAA"); filter: url(#blur); mask: url(icons/x.svg) }'
  assert.equal(cleaned(css), css)
})

test('an allowed host and its subdomains load', () => {
  const css = '@import url(https://fonts.cdn.test/a.css); a { cursor: url(https://static.fonts.cdn.test/c.cur), auto }'
  assert.equal(cleaned(css, ['fonts.cdn.test']), css)
  assert.equal(cleaned(css, ['cdn.test']), css)
  assert.equal(cleaned(css, ['other.test']), '@import url(data:,); a { cursor: url(data:,), auto }')
})

test('an @import of a plain string is caught', () => {
  assert.equal(cleaned('@import "https://spy.test/a.css" screen;'), '@import "data:," screen;')
})

test('a string that names another site is taken out wherever it stands: kept in a custom property it becomes an address when image-set() uses it', () => {
  assert.deepEqual(withoutNetwork(':root { --x: "https://spy.test/a.png" } a { background: image-set(var(--x) 1x) }', []), { css: ':root { --x: "data:," } a { background: image-set(var(--x) 1x) }', removed: ['spy.test'] })
  assert.equal(cleaned('a::after { content: "//spy.test/a" }'), 'a::after { content: "data:," }')
  assert.equal(cleaned('a::after { content: "read more at /stories" }'), 'a::after { content: "read more at /stories" }')
  assert.equal(cleaned(':root { --x: "https://fonts.cdn.test/a.png" }', ['cdn.test']), ':root { --x: "https://fonts.cdn.test/a.png" }')
})

test('strings inside functions that take addresses are caught', () => {
  assert.equal(cleaned('a { background: image-set("https://spy.test/a.png" 1x, "/b.png" 2x) }'), 'a { background: image-set("data:," 1x, "/b.png" 2x) }')
})

test('escapes, capitals, backslashes and line breaks don’t hide an address', () => {
  for (const hidden of ['u\\72l(https://spy.test/a)', 'URL( "https://spy.test/a" )', 'url(\\68ttps://spy.test/a)', 'url("/\\\\spy.test/a")', 'url("ht\\\ntps://spy.test/a")', 'url(ftp://spy.test/a)'])
    assert.deepEqual([withoutNetwork(`a { background: ${hidden} }`, []).removed, cleaned(`a { background: ${hidden} }`).includes('spy')], [['spy.test'], false], hidden)
  assert.equal(cleaned('@\\69mport "//spy.test/a.css";'), '@\\69mport "data:,";')
})

test('a line break of any kind ends an unclosed string, as it does in a browser, so what follows it is still checked', () => {
  for (const lineBreak of ['\n', '\r', '\r\n', '\f'])
    assert.equal(cleaned(`a { color: "${lineBreak}; background: url(https://spy.test/p) }`).includes('spy.test'), false, JSON.stringify(lineBreak))
  assert.equal(cleaned('a { content: "one\\\r\ntwo"; background: url(https://spy.test/p) }'), 'a { content: "one\\\ntwo"; background: url(data:,) }')
})

test('control characters and spaces before an address don’t make it look like a path on the page’s own site', () => {
  for (const hidden of ['url("\\1 https://spy.test/p")', 'url("\u0001https://spy.test/p")', 'url(\\20 //spy.test/p)', 'url("  https://spy.test/p\u0002")'])
    assert.equal(cleaned(`a { background: ${hidden} }`).replaceAll('"', ''), 'a { background: url(data:,) }', hidden)
  assert.equal(remoteHost('\u0001\u0002 https://spy.test/p'), 'spy.test')
  assert.equal(remoteHost(' img/a.png '), undefined)
})

test('a comment between a quoted address and its closing bracket hides nothing that follows', () => {
  const commentWithABracket = 'a { background-image: url("data:," /* ) " */), url(https://spy.test/hit) }'
  assert.deepEqual(withoutNetwork(commentWithABracket, []), { css: 'a { background-image: url("data:," /* ) " */), url(data:,) }', removed: ['spy.test'] })
  assert.equal(cleaned('a { background: url( "https://spy.test/a" /* ) */ ) }'), 'a { background: url( "data:," /* ) */ ) }')
})

test('a comment hides nothing and is kept as written', () => {
  assert.equal(cleaned('/* url(https://spy.test/a) */ a { color: red } /* unclosed'), '/* url(https://spy.test/a) */ a { color: red } /* unclosed')
  const pathOnThePagesOwnSite = 'a { background: url(/**/https://spy.test/a) }'
  assert.equal(cleaned(pathOnThePagesOwnSite), pathOnThePagesOwnSite)
})

test('an address is another site’s when it names a host', () => {
  assert.equal(remoteHost('https://Spy.test:8080/a'), 'spy.test')
  assert.equal(remoteHost('  //spy.test/a'), 'spy.test')
  assert.equal(remoteHost('img/a.png'), undefined)
  assert.equal(remoteHost('data:text/css,a{}'), undefined)
  assert.equal(remoteHost('blob:whatever'), '')
})
