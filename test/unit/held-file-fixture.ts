import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import type { TestContext } from 'node:test'

/** Another program, like a virus scanner, has the file open: reading it fails this many times, or until `letGo` is called. */
export function holdFile(context: TestContext, file: string, failingReads = Infinity): { letGo: () => void; waited: () => number } {
  const read = fs.readFileSync
  let left = failingReads
  let waited = 0
  context.mock.method(fs, 'readFileSync', (path: string, options: 'utf8') => {
    if (path === file && left-- > 0) throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${path}'`), { code: 'EBUSY' })
    return read(path, options)
  })
  syncBuiltinESMExports()
  context.mock.method(Atomics, 'wait', (_cell: Int32Array, _index: number, _value: number, milliseconds: number) => {
    waited += milliseconds
    return 'timed-out'
  })
  return { letGo: () => void (left = 0), waited: () => waited }
}
