import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const KiB = 1024
const BUDGETS = {
  surfaces: {
    'index.html': { entryJs: 16 * KiB, js: 320 * KiB, css: 35 * KiB, total: 355 * KiB },
    'overlay.html': { entryJs: 190 * KiB, js: 521 * KiB, css: 139 * KiB, total: 660 * KiB }
  },
  files: { 'preload/ui.js': 19 * KiB, 'main/index.js': 925 * KiB }
}

const outDir = process.argv[2] ?? join(import.meta.dirname, '..', 'out')
const format = (bytes) => `${(bytes / KiB).toFixed(1)} KiB (${bytes} B)`
const failures = []

for (const [htmlFile, limits] of Object.entries(BUDGETS.surfaces)) {
  const html = readFileSync(join(outDir, 'renderer', htmlFile), 'utf8')
  const sizes = new Map()
  const entry = new Set()
  for (const [, attr, raw] of html.matchAll(/\b(src|href)="((?:\.\/|\/)[^"]+)"/g)) {
    if (!raw.endsWith('.js') && !raw.endsWith('.css')) continue
    const asset = raw.replace(/^\/+/, '')
    if (attr === 'src') entry.add(asset)
    if (!sizes.has(asset)) sizes.set(asset, statSync(join(outDir, 'renderer', asset)).size)
  }
  if (!entry.size) failures.push(`${htmlFile}: no entry script found`)
  const sum = (match) => [...sizes].reduce((total, [asset, size]) => (match(asset) ? total + size : total), 0)
  const measured = { entryJs: sum((asset) => entry.has(asset)), js: sum((asset) => asset.endsWith('.js')), css: sum((asset) => asset.endsWith('.css')), total: sum(() => true) }
  console.log(`${htmlFile}: ${Object.entries(measured).map(([key, bytes]) => `${key} ${format(bytes)} / ${format(limits[key])}`).join(', ')}`)
  for (const [key, bytes] of Object.entries(measured)) if (bytes > limits[key]) failures.push(`${htmlFile} ${key}: ${format(bytes)} exceeds budget ${format(limits[key])}`)
}

for (const [filePath, limit] of Object.entries(BUDGETS.files)) {
  const bytes = statSync(join(outDir, filePath)).size
  console.log(`${filePath}: ${format(bytes)} / ${format(limit)}`)
  if (bytes > limit) failures.push(`${filePath}: ${format(bytes)} exceeds budget ${format(limit)}`)
}

if (failures.length) {
  console.error('\nBundle budget check failed:\n' + failures.map((line) => `- ${line}`).join('\n'))
  process.exit(1)
}
