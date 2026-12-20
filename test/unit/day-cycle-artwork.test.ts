import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dayCycleSvg } from '../../scripts/day-cycle/artwork.mts'
import { DYNAMIC_ICON_SLOTS } from '../../src/shared/day-cycle.ts'

test('every quarter hour has a drawing with all its colours and masks', () => {
  for (let slot = 0; slot < DYNAMIC_ICON_SLOTS; slot++) {
    const hour = slot * 24 / DYNAMIC_ICON_SLOTS
    const svg = dayCycleSvg(hour)
    const name = 'Hour ' + hour
    assert.match(svg, /<svg\b/, name)
    assert.doesNotMatch(svg, /NaN|Infinity|undefined/, name)
    const ids = new Set(Array.from(svg.matchAll(/\bid="([^"]+)"/g), match => match[1]))
    for (const [, id] of svg.matchAll(/url\(#([^)]+)\)/g)) assert.ok(ids.has(id), name + ' refers to ' + id)
  }
})

test('the rim stays above the reflections and the crescent has no eclipse across it', () => {
  const noon = dayCycleSvg(12)
  assert.ok(noon.includes('url(#edge)'))
  const rim = noon.lastIndexOf('fill="white"')
  assert.ok(noon.lastIndexOf('url(#edge)') < rim && rim < noon.indexOf('url(#sunlight)'))
  assert.match(dayCycleSvg(18), /id="north-star"/)
  assert.doesNotMatch(noon, /id="north-star"/)
  const midnight = dayCycleSvg(0)
  assert.match(midnight, /id="moon"/)
  assert.doesNotMatch(midnight, /url\(#eclipse\)/)
  assert.equal(dayCycleSvg(24), midnight)
})
