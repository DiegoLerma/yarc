import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ANY_HOST, appliesTo, bendParts, bendSites, fontWithFallbacks, hostChain, inOrder, lookCss, matchesSite, newBend, pageCss, validBend, validSelector, zapCss, type Bend } from '../../src/shared/bends.ts'

const calm: Bend = { ...newBend('calm', 'trailhead.test', 1), name: 'Calm Trailhead' }
const page = { url: 'https://trailhead.test/stories/tagus', spaceId: 'personal', dark: false, incognito: false, topFrame: true }

test('a Bend read from a file keeps what the format names and drops the rest', () => {
  const bend = validBend({ bend: 1, id: 'calm', name: ' Calm ', sites: ['https://www.Trailhead.test/', 'trailhead.test'], on: false, look: { zoom: 110, case: 'uppercase', evil: true }, runOnInstall: 'yes', creatorID: 'someone' })
  assert.deepEqual(bend, { bend: 1, id: 'calm', name: 'Calm', by: '', on: false, sites: ['trailhead.test'], when: { spaces: [], appearance: 'any', frames: false, incognito: false }, look: { zoom: 110, case: 'uppercase' }, zaps: [], css: '', network: [], order: 0 })
})

test('what is not a Bend is refused', () => {
  assert.equal(validBend(null), undefined)
  assert.equal(validBend({ bend: 2, id: 'calm' }), undefined)
  assert.equal(validBend({ bend: 1, id: '../../etc' }), undefined)
})

test('values out of range are brought back in, and nonsense is left out', () => {
  const look = validBend({ bend: 1, id: 'calm', look: { zoom: 5000, brightness: 9, contrast: 'high', appearance: 'sepia', font: { family: 'Charter"; } body { display: none', fallbacks: [] }, wash: { main: 'red', second: '#000000' } } })!.look
  assert.deepEqual(look, { zoom: 300, brightness: 1.5 })
})

test('a script without code is no script, and one with code runs when the page is ready unless it says otherwise', () => {
  assert.equal(validBend({ bend: 1, id: 'calm', script: { code: '  ', on: true } })!.script, undefined)
  assert.deepEqual(validBend({ bend: 1, id: 'calm', script: { code: 'next()', runAt: 'whenever' } })!.script, { code: 'next()', runAt: 'ready', on: true })
})

test('a zap selector can’t end its rule or start another', () => {
  assert.equal(validSelector(' aside.trending '), 'aside.trending')
  assert.equal(validSelector('a[href="/x;{}"] > .md\\:flex:not(.b, #c)'), 'a[href="/x;{}"] > .md\\:flex:not(.b, #c)')
  for (const hostile of ['a { } body', 'a } body { background: url(https://spy.test/)', 'a, @import "x"', ':is(a /* " */) { } :is(/* " */ b)', 'a\\" { } b \\"', 'a[b', 'a"b', 'a\nb', 'a\\'])
    assert.equal(validSelector(hostile), undefined, hostile)
  assert.deepEqual(validBend({ bend: 1, id: 'calm', zaps: [{ selector: '.ad' }, { selector: 'x{}' }, { selector: '.promo', mode: 'blur', label: 'Promo', anchors: { role: 'banner', text: 'Buy', size: 9 } }] })!.zaps, [
    { selector: '.ad', mode: 'hide' },
    { selector: '.promo', mode: 'blur', label: 'Promo', anchors: { role: 'banner', text: 'Buy' } }
  ])
})

test('a site covers its subdomains, a site with a path the pages under it, and * every web page', () => {
  assert.equal(matchesSite(['trailhead.test'], 'https://www.trailhead.test/a'), true)
  assert.equal(matchesSite(['trailhead.test'], 'https://shop.trailhead.test/'), true)
  assert.equal(matchesSite(['trailhead.test'], 'https://nottrailhead.test/'), false)
  assert.equal(matchesSite(['trailhead.blog/stories'], 'https://trailhead.blog/stories/tagus'), true)
  assert.equal(matchesSite(['trailhead.blog/stories'], 'https://trailhead.blog/photos'), false)
  assert.equal(matchesSite(['*'], 'http://anything.test/'), true)
  assert.equal(matchesSite(['*'], 'yarc://ui/index.html'), false)
  assert.equal(matchesSite(['*'], 'chrome-extension://abc/popup.html'), false)
})

test('a page’s host is looked up under itself and each parent domain', () => {
  assert.deepEqual(hostChain('www.Shop.Trailhead.test'), ['shop.trailhead.test', 'trailhead.test', 'test'])
  assert.deepEqual(hostChain('127.0.0.1:5173'), ['127.0.0.1:5173', '0.0.1:5173', '0.1:5173', '1:5173'])
})

test('a Bend applies when it is on and its site, Space, appearance, frame and Incognito conditions all hold', () => {
  const when = (changes: Partial<Bend['when']>): Bend => ({ ...calm, when: { ...calm.when, ...changes } })
  assert.equal(appliesTo(calm, page), true)
  assert.equal(appliesTo({ ...calm, on: false }, page), false)
  assert.equal(appliesTo(calm, { ...page, url: 'https://skyline.test/' }), false)
  assert.equal(appliesTo(when({ spaces: ['work'] }), page), false)
  assert.equal(appliesTo(when({ spaces: ['work', 'personal'] }), page), true)
  assert.equal(appliesTo(when({ spaces: ['personal'] }), { ...page, spaceId: undefined }), false)
  assert.equal(appliesTo(when({ appearance: 'dark' }), page), false)
  assert.equal(appliesTo(when({ appearance: 'dark' }), { ...page, dark: true }), true)
  assert.equal(appliesTo(calm, { ...page, topFrame: false }), false)
  assert.equal(appliesTo(when({ frames: true }), { ...page, topFrame: false }), true)
  assert.equal(appliesTo(calm, { ...page, incognito: true }), false)
  assert.equal(appliesTo(when({ incognito: true }), { ...page, incognito: true }), true)
  assert.equal(appliesTo(when({ incognito: true, spaces: ['work'] }), { ...page, spaceId: undefined, incognito: true }), true)
})

test('a zap hides, blurs until hovered, or dims', () => {
  assert.equal(zapCss([{ selector: 'aside.trending', mode: 'hide' }]), 'aside.trending { display: none !important; }')
  assert.match(zapCss([{ selector: '.count', mode: 'blur' }]), /^\.count \{ filter: blur\(8px\) !important; \} :is\(\.count\):hover \{ filter: none !important; \}$/)
  assert.match(zapCss([{ selector: '.promo', mode: 'dim' }]), /opacity: 0\.25 !important/)
})

test('the font and letter case go on everything but icons', () => {
  const css = lookCss({ font: { family: 'Charter', fallbacks: ['Cambria', 'serif'] }, case: 'lowercase' })
  assert.match(css, /:not\(i, svg, svg \*,.*\) \{ font-family: "Charter", "Cambria", serif !important; \}/)
  assert.match(css, /text-transform: lowercase !important/)
  assert.equal(lookCss({ zoom: 150, appearance: 'dark' }), '')
})

test('colours are one filter on the page, undone on pictures when they are left alone', () => {
  const wash = { main: '#2f6b52', second: '#d9a441', amount: 0.62, flip: false, sparePhotos: true }
  const spared = lookCss({ wash })
  assert.match(spared, /^:root \{ filter: url\("data:image\/svg\+xml,[^"]+#wash"\) !important; \}\n:is\(img, video, canvas\) \{ filter: url\(/)
  assert.equal(lookCss({ wash: { ...wash, sparePhotos: false } }).split('\n').length, 1)
  assert.match(lookCss({ contrast: 1.08 }), /^:root \{ filter: url\(/)
})

test('a page gets every zap, then the look, then each Bend’s own styles in order; a later Bend’s look wins', () => {
  const first: Bend = { ...newBend('a', '*', 1), look: { case: 'uppercase', font: { family: 'Georgia', fallbacks: [] } }, css: 'p { color: red }', zaps: [{ selector: '.ad', mode: 'hide' }] }
  const second: Bend = { ...newBend('b', 'trailhead.test', 2), look: { case: 'lowercase' }, css: 'p { color: blue }', zaps: [{ selector: '.promo', mode: 'hide' }] }
  const css = pageCss(inOrder([second, first]))
  assert.deepEqual(['.ad {', '.promo {', 'font-family: "Georgia"', 'text-transform: lowercase', 'color: red', 'color: blue'].map((part) => css.indexOf(part)).every((at, index, all) => at >= 0 && (index === 0 || at > all[index - 1])), true)
  assert.equal(css.includes('uppercase'), false)
})

test('styles that use Arc’s colour names get them from the Space', () => {
  const css = pageCss([{ ...calm, css: 'body { background: var(--arc-palette-background) }' }], { color: '#7c6cf2', dark: false })
  assert.match(css, /--arc-palette-background: color-mix\(in oklab, #7c6cf2 26%, #f4f2fb\);/)
  assert.equal(pageCss([{ ...calm, css: 'body { margin: 0 }' }], { color: '#7c6cf2', dark: false }).includes('--arc-'), false)
})

test('a shared Bend’s styles load nothing from other sites until a host is allowed', () => {
  const css = 'body { background: url(https://spy.test/pixel.gif) }'
  assert.equal(pageCss([{ ...calm, css, network: [] }]), 'body { background: url(data:,) }')
  assert.equal(pageCss([{ ...calm, css, network: ['spy.test'] }]), css)
  assert.equal(pageCss([{ ...calm, css, network: [ANY_HOST] }]), css)
})

test('a Bend says what it holds and where', () => {
  assert.equal(bendParts(calm), 'nothing yet')
  assert.equal(bendParts({ ...calm, look: { zoom: 110 }, zaps: [{ selector: '.a', mode: 'hide' }, { selector: '.b', mode: 'hide' }], css: 'p{}', script: { code: 'x', runAt: 'ready', on: true } }), 'look, 2 zaps, styles, script')
  assert.equal(bendSites({ sites: ['trailhead.test', 'trailhead.blog/stories'] }), 'trailhead.test and 1 more')
  assert.equal(bendSites({ sites: ['*'] }), 'Every site')
})

test('a Mac font comes with the nearest fonts elsewhere', () => {
  assert.deepEqual(fontWithFallbacks('charter'), { family: 'Charter', fallbacks: ['Cambria', 'Georgia', 'serif'] })
  assert.deepEqual(fontWithFallbacks('Some Font'), { family: 'Some Font', fallbacks: ['system-ui', 'sans-serif'] })
  assert.equal(fontWithFallbacks('x"; } body {'), undefined)
})
