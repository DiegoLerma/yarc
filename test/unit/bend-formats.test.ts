import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bendFromFile, bendToFile, fileKind, fromHidingRules, fromUserCss, fromUserJs, toHidingRules, toUserCss, toUserJs } from '../../src/shared/bend-formats.ts'
import { newBend, validBend, type Bend } from '../../src/shared/bends.ts'

const calm: Bend = validBend({
  ...newBend('calm', 'trailhead.test', 7),
  name: 'Calm Trailhead',
  by: 'mossy',
  sites: ['trailhead.test', 'trailhead.blog/stories'],
  when: { spaces: ['personal'], appearance: 'dark', frames: true, incognito: true },
  look: { zoom: 110, font: { family: 'Charter', fallbacks: ['Georgia', 'serif'] }, case: 'lowercase' },
  zaps: [{ selector: 'aside.trending', mode: 'hide', label: 'Trending' }, { selector: '.count', mode: 'blur' }],
  css: 'article { max-width: 62ch }',
  script: { code: 'console.log("next story")', runAt: 'idle', on: true },
  from: { arc: 'boost-1' },
  network: ['*']
})!

let made = 0
const newId = () => `new-${++made}`

test('a shared .bend file holds the Bend, and not what belongs to its maker’s computer', () => {
  const file = JSON.parse(bendToFile(calm))
  assert.deepEqual(Object.keys(file), ['bend', 'id', 'name', 'by', 'sites', 'when', 'look', 'zaps', 'css', 'script'])
  assert.deepEqual(file.when, { appearance: 'dark', frames: true })
  assert.equal('from' in file || 'network' in file || 'order' in file || 'on' in file, false)
})

test('a Bend added from a file is a new one: its own id, every Space, not in Incognito, loading nothing from other sites', () => {
  const added = bendFromFile(bendToFile(calm), 'fresh-id')!
  assert.deepEqual({ ...added, id: calm.id }, { ...calm, on: true, when: { spaces: [], appearance: 'dark', frames: true, incognito: false }, from: undefined, network: [], order: 0 })
  assert.equal(added.id, 'fresh-id')
})

test('a file can’t smuggle in what a shared file never carries', () => {
  const hostile = JSON.stringify({ ...JSON.parse(bendToFile(calm)), network: ['*'], when: { spaces: ['work'], incognito: true }, from: { arc: 'x' }, scriptRunsHere: true })
  const added = bendFromFile(hostile, 'fresh-id')!
  assert.deepEqual([added.network, added.when.spaces, added.when.incognito, added.from], [[], [], false, undefined])
  assert.equal('scriptRunsHere' in added, false)
})

test('what isn’t a Bend file is no Bend', () => {
  assert.equal(bendFromFile('not json', 'id'), undefined)
  assert.equal(bendFromFile('{"bend": 3}', 'id'), undefined)
  assert.equal(bendFromFile('[]', 'id'), undefined)
})

test('a user style carries the zaps, font, case and styles for the Bend’s sites, and comes back as one Bend', () => {
  const style = toUserCss(calm)
  assert.match(style, /@name {8}Calm Trailhead/)
  assert.match(style, /@-moz-document domain\("trailhead\.test"\), url-prefix\("https:\/\/trailhead\.blog\/stories"\) \{/)
  for (const part of ['aside.trending { display: none !important; }', 'font-family: "Charter"', 'text-transform: lowercase', 'article { max-width: 62ch }']) assert.ok(style.includes(part), part)
  const [back, ...more] = fromUserCss(style, newId, 'file name')
  assert.deepEqual(more, [])
  assert.deepEqual([back.name, back.by, back.sites, back.network], ['Calm Trailhead', 'mossy', ['trailhead.test', 'trailhead.blog/stories'], []])
  assert.ok(back.css.includes('article { max-width: 62ch }') && back.css.includes('aside.trending'))
  assert.equal(back.css.includes('@-moz-document'), false)
})

test('a user style without sites is for every site, and one without a name takes its file’s', () => {
  const [plain] = fromUserCss('body { margin: 0 }', newId, 'tidy')
  assert.deepEqual([plain.name, plain.sites, plain.css], ['tidy', ['*'], 'body { margin: 0 }'])
  assert.equal(toUserCss({ ...calm, sites: ['*'] }).includes('@-moz-document'), false)
})

test('each block of a user style stays on its own sites, in the style’s order, and what is outside every block is for every site', () => {
  const style = '/* ==UserStyle==\n@name Tidy\n==/UserStyle== */\n:root { --gap: 4px }\n@-moz-document domain("one.test") { .promo { display: none } }\n@-moz-document domain("two.test") { main { display: none } }\n@-moz-document domain("one.test") { h1 { color: teal } }'
  const bends = fromUserCss(style, newId, 'tidy')
  assert.deepEqual(bends.map((bend) => [bend.name, bend.sites, bend.css]), [
    ['Tidy (Every site)', ['*'], ':root { --gap: 4px }'],
    ['Tidy (one.test)', ['one.test'], '.promo { display: none }'],
    ['Tidy (two.test)', ['two.test'], 'main { display: none }'],
    ['Tidy (one.test)', ['one.test'], 'h1 { color: teal }']
  ])
})

test('a site’s block after a rule for every site stays after it, so the later rule still wins', () => {
  const bends = fromUserCss('main { display: none }\n@-moz-document domain("one.test") { main { display: block } }', newId, 'tidy')
  assert.deepEqual(bends.map((bend) => bend.sites), [['*'], ['one.test']])
})

test('a block for sites a Bend can’t name, such as a pattern, is left out and never widened to every site', () => {
  assert.deepEqual(fromUserCss('@-moz-document regexp("https://example[.]test/.*") { main { display: none } }', newId, 'tidy'), [])
  const mixed = fromUserCss('@-moz-document domain("one.test"), regexp(".*") { main { display: none } }\n@-moz-document domain("two.test") { p { margin: 0 } }', newId, 'tidy')
  assert.deepEqual(mixed.map((bend) => bend.sites), [['two.test']])
})

test('a header is read in the time its length takes, however many empty lines stand before it', () => {
  const started = performance.now()
  const [bend] = fromUserCss(`${'\n'.repeat(60_000)}/* ==UserStyle==\n@name Late header\n==/UserStyle== */\nbody { margin: 0 }`, newId, 'tidy')
  assert.equal(bend.name, 'Late header')
  assert.ok(performance.now() - started < 1000)
})

test('a userscript says where and when it runs, and comes back as a Bend with that script', () => {
  const script = toUserJs(calm)
  for (const line of ['// @name        Calm Trailhead', '// @match       *://trailhead.test/*', '// @match       *://*.trailhead.test/*', '// @match       *://trailhead.blog/stories/*', '// @run-at      document-idle']) assert.ok(script.includes(line), line)
  const back = fromUserJs(script, 'back', 'file name')!
  assert.deepEqual([back.name, back.sites, back.script?.runAt], ['Calm Trailhead', ['trailhead.test', 'trailhead.blog/stories'], 'idle'])
  assert.ok(back.script?.code.includes('console.log("next story")'))
})

test('a userscript for pages a Bend can’t name, or with pages it must stay off, is left out and never widened to every site', () => {
  const script = (lines: string[]) => `// ==UserScript==\n// @name Wide\n${lines.map((line) => `// ${line}`).join('\n')}\n// ==/UserScript==\nrun()`
  assert.equal(fromUserJs(script(['@match *://*.google.*/*']), 'wide', 'wide'), undefined)
  assert.equal(fromUserJs(script(['@match https://one.test/*', '@include /^https?://two\\.test/.*$/']), 'wide', 'wide'), undefined)
  assert.equal(fromUserJs(script(['@match https://one.test/*', '@exclude https://one.test/login*']), 'wide', 'wide'), undefined)
  assert.equal(fromUserJs(script(['@match https://one.test/*', '@exclude-match https://one.test/login*']), 'wide', 'wide'), undefined)
  assert.equal(fromUserJs(script(['@match https://one.test/*/edit']), 'wide', 'wide'), undefined)
  assert.deepEqual(fromUserJs(script(['@match https://one.test/*', '@match *://*.two.test/app/*']), 'kept', 'kept')?.sites, ['one.test', 'two.test/app'])
})

test('only a userscript that names no page, or all of them, is for every site', () => {
  const script = (lines: string[]) => `// ==UserScript==\n${lines.map((line) => `// ${line}`).join('\n')}\n// ==/UserScript==\nrun()`
  for (const everywhere of [[], ['@match *://*/*'], ['@include *'], ['@match <all_urls>'], ['@match https://*/*']]) assert.deepEqual(fromUserJs(script(everywhere), 'all', 'all')?.sites, ['*'], everywhere.join())
})

test('hiding rules give one line per zap and site, and come back as one Bend per site', () => {
  assert.equal(toHidingRules(calm), '! Calm Trailhead\ntrailhead.test##aside.trending\ntrailhead.blog##aside.trending\ntrailhead.test##.count\ntrailhead.blog##.count\n')
  const { bends, skipped } = fromHidingRules('! a comment\n[Adblock Plus 2.0]\ntrailhead.test,skyline.test##.promo\ntrailhead.test##aside.trending\n##.cookie-bar\nskyline.test#@#.kept\nexample.com##div:has-text(Sponsored)\n||ads.test^\n', newId)
  assert.deepEqual(bends.map((bend) => [bend.sites, bend.zaps.map((zap) => zap.selector)]), [[['trailhead.test'], ['.promo', 'aside.trending']], [['skyline.test'], ['.promo']], [['*'], ['.cookie-bar']]])
  assert.equal(skipped, 3)
})

test('a hiding rule that leaves a site out is skipped whole: a Bend can’t say "not there", and hiding it there too would be wrong', () => {
  const { bends, skipped } = fromHidingRules('example.test,~login.example.test##form\nexample.test##.ad', newId)
  assert.deepEqual(bends.map((bend) => bend.zaps.map((zap) => zap.selector)), [['.ad']])
  assert.equal(skipped, 1)
})

test('a very long list of rules is read quickly, and a site keeps no more zaps than a Bend holds', () => {
  const rules = Array.from({ length: 80_000 }, (_rule, index) => `busy.test##.ad-${index}`).join('\n')
  const started = performance.now()
  const { bends, skipped } = fromHidingRules(rules, newId)
  assert.ok(performance.now() - started < 2000)
  assert.deepEqual([bends.length, bends[0].zaps.length, skipped], [1, 500, 79_500])
})

test('a file’s name says which format it holds', () => {
  assert.deepEqual(['tally.bend', 'Reading.user.css', 'next.USER.JS', 'rules.txt', 'photo.png'].map(fileKind), ['bend', 'user.css', 'user.js', 'rules', undefined])
})
