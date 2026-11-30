import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ArcBoost } from '../../src/main/importers/arc-boosts.ts'
import { boostParts, boostToBend } from '../../src/main/importers/boost-to-bend.ts'

const boost = (data: object, changes: Partial<ArcBoost> = {}): ArcBoost => ({ id: 'boost-1', hostPattern: 'skyline.test', title: '', author: '', type: 'edited', isActive: true, featuresUsed: [], data, ...changes })
const wheel = { colorWheelDriven: { _0: { primaryHueDegrees: 120, primarySaturation: 1, secondaryHueOffset: 120, invertLightness: true, baseAppearance: { dark: {} } } } }

test('a Boost keeps its site, switch, zaps and styles, and remembers where it came from', () => {
  const bend = boostToBend(boost({ zaps: ['.ad', 'aside > .promo'], css: 'p { margin: 0 }' }, { isActive: false }), 'bend-1', 4)!
  assert.deepEqual(
    { id: bend.id, name: bend.name, on: bend.on, sites: bend.sites, zaps: bend.zaps, css: bend.css, from: bend.from, order: bend.order, network: bend.network },
    { id: 'bend-1', name: 'skyline.test', on: false, sites: ['skyline.test'], zaps: [{ selector: '.ad', mode: 'hide' }, { selector: 'aside > .promo', mode: 'hide' }], css: 'p { margin: 0 }', from: { arc: 'boost-1' }, order: 4, network: ['*'] }
  )
})

test('an installed Boost keeps its name and author', () => {
  const bend = boostToBend(boost({ zaps: [], css: 'a{}' }, { title: 'Quiet Inbox', author: 'mossy', type: 'installed' }), 'bend-1', 1)!
  assert.deepEqual([bend.name, bend.by], ['Quiet Inbox', 'mossy'])
})

test('font, letter case and text size become the look', () => {
  const { look } = boostToBend(boost({ zaps: [], font: { family: 'Helvetica Neue' }, textTransform: 'lowercase', textZoom: { level: 150 } }), 'bend-1', 1)!
  assert.deepEqual(look, { font: { family: 'Helvetica Neue', fallbacks: ['Arial', 'Liberation Sans', 'sans-serif'] }, zoom: 150, case: 'lowercase' })
})

test('the colour wheel becomes a wash: its hue the main colour, the offset hue the second, inverted lightness a flip', () => {
  const bend = boostToBend(boost({ zaps: [], colorScheme: wheel }), 'bend-1', 1)!
  assert.deepEqual(bend.look, { appearance: 'dark', wash: { main: '#00ff00', second: '#0000ff', amount: 0.6, flip: true, sparePhotos: true } })
  assert.deepEqual(bend.from?.wheel, wheel.colorWheelDriven._0)
})

test('a theme-driven Boost follows the Space’s colours', () => {
  assert.equal(boostToBend(boost({ zaps: [], colorScheme: { themeDriven: {} } }), 'bend-1', 1)!.look.wash?.follow, true)
})

test('a script comes over as the author wrote it; whether it runs here is decided elsewhere', () => {
  assert.deepEqual(boostToBend(boost({ zaps: [], js: 'next()' }), 'bend-1', 1)!.script, { code: 'next()', runAt: 'ready', on: true })
})

test('importing again keeps the Bend’s place, Spaces and switch', () => {
  const first = boostToBend(boost({ zaps: ['.ad'] }), 'bend-1', 3)!
  const kept = { ...first, on: false, when: { ...first.when, spaces: ['work'] } }
  const again = boostToBend(boost({ zaps: ['.ad', '.new'] }), kept.id, 9, kept)!
  assert.deepEqual([again.on, again.when.spaces, again.order, again.zaps.length], [false, ['work'], 3, 2])
})

test('a Boost is described by what it holds, and an empty one by nothing', () => {
  assert.equal(boostParts(boost({ zaps: ['.a'], colorScheme: wheel, font: { family: 'Charter' }, textTransform: 'lowercase', textZoom: { level: 150 } })), 'Colours, font, lowercase, text at 150%, 1 zap')
  assert.equal(boostParts(boost({ zaps: ['.a', '.b'], css: 'a{}\nb{}', js: 'one()\ntwo()\nthree()' })), '2 zaps, 2 lines of styles, a 3-line script')
  assert.equal(boostParts(boost({ zaps: [] })), '')
})
