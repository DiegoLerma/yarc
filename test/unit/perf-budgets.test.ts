import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { checkBundleBudgets, referencedAssets } from '../../scripts/check-bundle-budget.mjs'
import { defaultState, MAX_ARCHIVE, normalize, Store } from '../../src/main/core/store.ts'
import type { ArchivedTab, PersistedState, TabItem } from '../../src/shared/types.ts'

const KiB = 1024
// Daily-use profile with 100 open tabs and MAX_ARCHIVE (1,000) archived entries using compact icon URLs.
const MAX_NORMALIZED_STATE_BYTES = 260 * KiB

function heavyState(): PersistedState {
  const base = defaultState()
  const space = base.spaces[0]
  const now = 1_760_000_000_000
  const iconFor = (index: number) => (index % 2 === 0 ? `yarc://favicon/${String(index).padStart(16, '0')}.png` : undefined)
  const makeTab = (index: number): TabItem => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    url: `https://site-${index % 40}.example/docs/page-${index}`,
    title: `Page ${index} documentation`,
    favicon: iconFor(index),
    lastActive: now - index * 60_000
  })

  base.profiles[0].favorites = Array.from({ length: 6 }, (_unused, index) => ({
    ...makeTab(index),
    savedUrl: `https://site-${index}.example/home`
  }))
  space.pinned = Array.from({ length: 24 }, (_unused, index) => ({
    kind: 'tab' as const,
    ...makeTab(index + 6),
    savedUrl: `https://site-${(index + 6) % 40}.example/docs/page-${index + 6}`
  }))
  space.today = Array.from({ length: 70 }, (_unused, index) => makeTab(index + 30))
  space.activeItemId = space.today[0].id
  base.archive = Array.from({ length: MAX_ARCHIVE }, (_unused, index): ArchivedTab => ({
    id: `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    url: `https://site-${index % 100}.example/archive/article-${index}`,
    title: `Archived article ${index}`,
    favicon: iconFor(index),
    spaceId: space.id,
    archivedAt: now - index * 300_000
  }))
  return base
}

function makeTempBuild(files: Record<string, string | Buffer>): string {
  const root = mkdtempSync(join(tmpdir(), 'yarc-budget-'))
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(root, relPath)
    mkdirSync(join(fullPath, '..'), { recursive: true })
    writeFileSync(fullPath, content)
  }
  return root
}

describe('state persistence size budget', () => {
  test('a normalized daily-use profile stays within the state.json size budget on disk', () => {
    const normalized = normalize(heavyState())
    const serialized = JSON.stringify(normalized)
    assert.ok(
      Buffer.byteLength(serialized) <= MAX_NORMALIZED_STATE_BYTES,
      `Expected normalized state <= ${MAX_NORMALIZED_STATE_BYTES} B, got ${Buffer.byteLength(serialized)} B`
    )

    const dir = mkdtempSync(join(tmpdir(), 'yarc-state-budget-'))
    try {
      const file = join(dir, 'state.json')
      const store = new Store(file, normalized)
      store.flush()
      const writtenBytes = readFileSync(file).byteLength
      assert.ok(writtenBytes <= MAX_NORMALIZED_STATE_BYTES, `Expected flushed state.json <= ${MAX_NORMALIZED_STATE_BYTES} B, got ${writtenBytes} B`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('built bundle size budgets', () => {
  test('referencedAssets parses script, modulepreload, and stylesheet refs regardless of attribute order and deduplicates them', () => {
    const html = `<!doctype html>
      <!-- <script src="./assets/commented.js"></script> -->
      <script crossorigin src="./assets/entry.js?v=1" type="module"></script>
      <link href="./assets/chunk.js#hash" rel="modulepreload" crossorigin>
      <link rel="modulepreload" href="./assets/chunk.js">
      <link rel="stylesheet" href="./assets/app.css">
      <link rel="stylesheet" href="https://cdn.example/external.css">
      <link rel="icon" href="./assets/icon.svg">`
    assert.deepEqual(referencedAssets(html), {
      entryScripts: ['./assets/entry.js'],
      js: ['./assets/entry.js', './assets/chunk.js'],
      css: ['./assets/app.css']
    })
  })

  test('checkBundleBudgets passes when all surfaces and entry bundles stay within budget', () => {
    const outDir = makeTempBuild({
      'renderer/index.html': '<script type="module" src="./assets/index.js"></script><link rel="modulepreload" href="./assets/shared.js"><link rel="stylesheet" href="./assets/index.css">',
      'renderer/assets/index.js': Buffer.alloc(100),
      'renderer/assets/shared.js': Buffer.alloc(200),
      'renderer/assets/index.css': Buffer.alloc(50),
      'main/index.js': Buffer.alloc(400)
    })
    try {
      const report = checkBundleBudgets(outDir, {
        surfaces: { 'index.html': { entryJs: 150, js: 350, css: 60, total: 400 } },
        files: { 'main/index.js': 500 }
      })
      assert.equal(report.ok, true)
      assert.equal(report.surfaces[0].entryJsBytes, 100)
      assert.equal(report.surfaces[0].jsBytes, 300)
      assert.equal(report.surfaces[0].cssBytes, 50)
      assert.equal(report.surfaces[0].totalBytes, 350)
      assert.equal(report.files[0].bytes, 400)
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  test('checkBundleBudgets reports oversized surfaces, missing assets, and path traversal', () => {
    const outDir = makeTempBuild({
      'renderer/overlay.html': '<script type="module" src="./assets/overlay.js"></script><link rel="stylesheet" href="./assets/overlay.css">',
      'renderer/assets/overlay.js': Buffer.alloc(300),
      'renderer/assets/overlay.css': Buffer.alloc(120),
      'renderer/broken.html': '<script type="module" src="./assets/missing.js"></script>',
      'renderer/empty.html': '<!doctype html><html><body></body></html>',
      'renderer/escape.html': '<script type="module" src="../main/index.js"></script>',
      'main/index.js': Buffer.alloc(600)
    })
    try {
      const report = checkBundleBudgets(outDir, {
        surfaces: {
          'overlay.html': { entryJs: 200, js: 250, css: 100, total: 350 },
          'broken.html': { entryJs: 500, js: 500, css: 500, total: 500 },
          'empty.html': { entryJs: 500, js: 500, css: 500, total: 500 },
          'escape.html': { entryJs: 500, js: 500, css: 500, total: 500 },
          'absent.html': { entryJs: 500, js: 500, css: 500, total: 500 }
        },
        files: { 'main/index.js': 500 }
      })
      assert.equal(report.ok, false)
      assert.ok(report.failures.some((line) => line.includes('overlay.html entryJs')))
      assert.ok(report.failures.some((line) => line.includes('overlay.html js')))
      assert.ok(report.failures.some((line) => line.includes('overlay.html css')))
      assert.ok(report.failures.some((line) => line.includes('overlay.html total')))
      assert.ok(report.failures.some((line) => line.includes('Missing built asset: ./assets/missing.js')))
      assert.ok(report.failures.some((line) => line.includes('No entry script referenced by empty.html')))
      assert.ok(report.failures.some((line) => line.includes('escapes build directory')))
      assert.ok(report.failures.some((line) => line.includes('Missing built HTML entry: absent.html')))
      assert.ok(report.failures.some((line) => line.includes('main/index.js')))
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })
})
