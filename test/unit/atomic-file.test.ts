import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { cancelAtomicWrite, writeFileAtomic, writeFileAtomicAsync } from '../../src/main/core/atomic-file.ts'

const tempDir = () => mkdtempSync(join(tmpdir(), 'yarc-atomic-'))

describe('atomic file writes', () => {
  test('synchronous atomic write sets owner-only permissions and leaves no temp file', () => {
    const dir = tempDir()
    const file = join(dir, 'state.json')
    writeFileAtomic(file, '{"ok":true}')
    assert.equal(readFileSync(file, 'utf8'), '{"ok":true}')
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.deepEqual(readdirSync(dir), ['state.json'])
  })

  test('asynchronous atomic write creates missing folders, writes with 0o600 and cleans up temp files', async () => {
    const dir = tempDir()
    const file = join(dir, 'nested', 'state.json')
    const written = await writeFileAtomicAsync(file, '{"async":true}')
    assert.equal(written, true)
    assert.equal(readFileSync(file, 'utf8'), '{"async":true}')
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.deepEqual(readdirSync(join(dir, 'nested')), ['state.json'])
  })

  test('a synchronous flush at quit cannot be overwritten by an earlier async write finishing late', async () => {
    const dir = tempDir()
    const file = join(dir, 'state.json')
    const staleWrite = writeFileAtomicAsync(file, '{"version":"stale"}')
    writeFileAtomic(file, '{"version":"final-at-quit"}')
    assert.equal(await staleWrite, false)
    assert.equal(readFileSync(file, 'utf8'), '{"version":"final-at-quit"}')
    assert.deepEqual(readdirSync(dir), ['state.json'])
  })

  test('overlapping async writes always leave the newest payload on disk with no leftover temp files', async () => {
    const dir = tempDir()
    const file = join(dir, 'state.json')
    const writes = Array.from({ length: 12 }, (_unused, index) => writeFileAtomicAsync(file, `{"step":${index}}`))
    const outcomes = await Promise.all(writes)
    assert.equal(outcomes[outcomes.length - 1], true)
    assert.equal(readFileSync(file, 'utf8'), '{"step":11}')
    assert.deepEqual(readdirSync(dir), ['state.json'])
  })

  test('canceling an in-flight async write stops a deleted file from coming back', async () => {
    const dir = tempDir()
    const file = join(dir, 'session-cookies.json')
    writeFileAtomic(file, '{"cookies":[]}')
    const pending = writeFileAtomicAsync(file, '{"cookies":["resurrected"]}')
    cancelAtomicWrite(file)
    rmSync(file, { force: true })
    assert.equal(await pending, false)
    assert.equal(existsSync(file), false)
    assert.deepEqual(readdirSync(dir), [])
  })
})
