import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'

const KiB = 1024
const SCRIPT = join(import.meta.dirname, '..', '..', 'scripts', 'check-bundle-budget.mjs')

function makeTempBuild(files: Record<string, string | Buffer>): string {
  const root = mkdtempSync(join(tmpdir(), 'yarc-budget-'))
  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = join(root, relativePath)
    mkdirSync(dirname(fullPath), { recursive: true })
    writeFileSync(fullPath, content)
  }
  return root
}

function baseBuild(overrides: Record<string, string | Buffer> = {}): Record<string, string | Buffer> {
  return {
    'renderer/index.html': '<script type="module" src="./assets/index.js"></script><link rel="modulepreload" href="./assets/shared.js"><link rel="stylesheet" href="./assets/index.css">',
    'renderer/overlay.html': '<script type="module" src="./assets/overlay.js"></script><link rel="modulepreload" href="./assets/shared.js"><link rel="stylesheet" href="./assets/overlay.css">',
    'renderer/assets/index.js': Buffer.alloc(10 * KiB),
    'renderer/assets/overlay.js': Buffer.alloc(20 * KiB),
    'renderer/assets/shared.js': Buffer.alloc(150 * KiB),
    'renderer/assets/Settings.js': Buffer.alloc(40 * KiB),
    'renderer/assets/index.css': Buffer.alloc(20 * KiB),
    'renderer/assets/overlay.css': Buffer.alloc(20 * KiB),
    'preload/ui.js': Buffer.alloc(12 * KiB),
    'main/index.js': Buffer.alloc(700 * KiB),
    ...overrides
  }
}

describe('built bundle size budgets', () => {
  test('a build within its ceilings passes', (testContext) => {
    const outDir = makeTempBuild(baseBuild())
    testContext.after(() => rmSync(outDir, { recursive: true, force: true }))
    const result = spawnSync(process.execPath, [SCRIPT, outDir], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /index\.html:.*entryJs 10\.0 KiB/)
    assert.match(result.stdout, /renderer\/assets \(js\+css\): 260\.0 KiB/)
    assert.match(result.stdout, /main\/index\.js: 700\.0 KiB/)
  })

  test('oversized stylesheets fail even when the page totals fit', (testContext) => {
    const outDir = makeTempBuild(
      baseBuild({
        'renderer/assets/index.css': Buffer.alloc(50 * KiB),
        'renderer/assets/overlay.css': Buffer.alloc(50 * KiB)
      })
    )
    testContext.after(() => rmSync(outDir, { recursive: true, force: true }))
    const result = spawnSync(process.execPath, [SCRIPT, outDir], { encoding: 'utf8' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /index\.html css/)
    assert.match(result.stderr, /overlay\.html css/)
    assert.doesNotMatch(result.stderr, /\.html total/)
  })

  test('a build over its ceiling fails', (testContext) => {
    const outDir = makeTempBuild(
      baseBuild({
        'renderer/assets/index.js': Buffer.alloc(20 * KiB),
        'renderer/assets/lazy-panel.js': Buffer.alloc(650 * KiB),
        'main/index.js': Buffer.alloc(1300 * KiB)
      })
    )
    testContext.after(() => rmSync(outDir, { recursive: true, force: true }))
    const result = spawnSync(process.execPath, [SCRIPT, outDir], { encoding: 'utf8' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /index\.html entryJs/)
    assert.match(result.stderr, /renderer\/assets \(js\+css\)/)
    assert.match(result.stderr, /main\/index\.js/)
    assert.doesNotMatch(result.stderr, /overlay\.html/)
  })
})
