import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { dayCycleSvg } from '../../scripts/day-cycle/artwork.mts'

test('the export covers every quarter hour and refuses to overwrite hand edits', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-artwork-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const scripts = join(root, 'scripts')
  cpSync('scripts/day-cycle', scripts, { recursive: true })
  const run = (dir: string) => execFileSync(process.execPath, [join(scripts, 'export.mjs'), dir], { stdio: 'pipe' })
  const dir = join(root, 'day cycle')
  run(dir)
  const expected = Array.from({ length: 96 }, (_, i) => {
    const time = new Date(i * 15 * 60_000).toISOString().slice(11, 16)
    return time.replace(':', '') + '.svg'
  })
  assert.deepEqual(readdirSync(dir).sort(), expected)
  for (const name of expected) {
    const svg = readFileSync(join(dir, name), 'utf8')
    assert.match(svg, /<svg\b/, name)
    assert.doesNotMatch(svg, /NaN|Infinity|undefined/, name)
    const ids = new Set(Array.from(svg.matchAll(/\bid="([^"]+)"/g), match => match[1]))
    for (const [, id] of svg.matchAll(/url\(#([^)]+)\)/g)) assert.ok(ids.has(id), name + ' refers to ' + id)
  }
  const edited = join(dir, '1415.svg')
  writeFileSync(edited, '<svg/>')
  assert.throws(() => run(dir), /already exists/)
  assert.equal(readFileSync(edited, 'utf8'), '<svg/>')
  cpSync(edited, join(scripts, '1415.svg'))
  const next = join(root, 'next')
  run(next)
  for (const name of expected) {
    assert.equal(readFileSync(join(next, name), 'utf8'), readFileSync(join(dir, name), 'utf8'), name)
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
