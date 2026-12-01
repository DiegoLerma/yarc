import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { installedExtensions } from '../../src/main/features/installed-extensions.ts'

const write = (path: string, json: unknown) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify(json))
}

test('installedExtensions reads each extension’s name from disk, its translated one too', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'extensions-'))
  write(join(folder, 'plainid', '1.0.0_0', 'manifest.json'), { name: 'Plain' })
  write(join(folder, 'translatedid', '2.1_0', 'manifest.json'), { name: '__MSG_appName__', default_locale: 'en_US' })
  write(join(folder, 'translatedid', '2.1_0', '_locales', 'en_US', 'messages.json'), { APPNAME: { message: 'Translated' } })
  mkdirSync(join(folder, 'brokenid', '1'), { recursive: true })
  const found = await installedExtensions(folder)
  assert.deepEqual(found.toSorted((a, b) => a.id.localeCompare(b.id)), [
    { id: 'plainid', name: 'Plain' },
    { id: 'translatedid', name: 'Translated' }
  ])
  assert.deepEqual(await installedExtensions(join(folder, 'missing')), [])
})
