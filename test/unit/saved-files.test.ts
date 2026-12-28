import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { fileSavedThrough } from '../../src/main/core/saved-files.ts'

function folderWith(...names: string[]): (name: string) => string {
  const folder = mkdtempSync(join(tmpdir(), 'yarc-saved-'))
  for (const name of names) writeFileSync(join(folder, name), '')
  return (name) => join(folder, name)
}

describe('the file a page saved', () => {
  test('is known once its swap file is gone, not while the page still writes', () => {
    const at = folderWith('drawing.svg', 'letter.txt', 'letter.txt.crswap')
    assert.equal(fileSavedThrough(at('drawing.svg.crswap')), at('drawing.svg'))
    assert.equal(fileSavedThrough(at('letter.txt.crswap')), undefined)
  })

  test('is found from a numbered swap file, and a number in its own name stays', () => {
    const at = folderWith('drawing.svg', 'report', 'report.1')
    assert.equal(fileSavedThrough(at('drawing.svg.1.crswap')), at('drawing.svg'))
    assert.equal(fileSavedThrough(at('report.1.crswap')), at('report.1'))
  })

  test('is nothing when the page gave up on a new file', () => {
    assert.equal(fileSavedThrough(folderWith()('new.txt.crswap')), undefined)
  })
})
