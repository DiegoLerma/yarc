import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { isInside, UnpackedFolders, unpackedProblem } from '../../src/main/net/unpacked-extensions.ts'

test('unpacked folders are remembered across launches, once each', () => {
  const profile = mkdtempSync(join(tmpdir(), 'unpacked-'))
  const file = join(profile, 'unpacked-extensions.json')
  const folders = new UnpackedFolders(file)
  folders.add(join(profile, 'mine'))
  folders.add(join(profile, 'mine'))
  folders.add(join(profile, 'other'))
  const relaunched = new UnpackedFolders(file)
  assert.deepEqual(relaunched.list(), [join(profile, 'mine'), join(profile, 'other')])
  relaunched.forget(join(profile, 'mine'))
  assert.deepEqual(new UnpackedFolders(file).list(), [join(profile, 'other')])
})

test('a broken record of unpacked folders starts empty', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'unpacked-')), 'unpacked-extensions.json')
  writeFileSync(file, '{"not": "a list"}')
  assert.deepEqual(new UnpackedFolders(file).list(), [])
})

test('only a folder with a manifest, not from the Web Store, loads unpacked', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'unpacked-'))
  assert.match((await unpackedProblem(folder)) ?? '', /no manifest\.json/)
  writeFileSync(join(folder, 'manifest.json'), '{ broken')
  assert.match((await unpackedProblem(folder)) ?? '', /isn’t valid JSON/)
  writeFileSync(join(folder, 'manifest.json'), 'null')
  assert.match((await unpackedProblem(folder)) ?? '', /isn’t an extension’s manifest/)
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ name: 'Store', update_url: 'https://clients2.google.com/service/update2/crx' }))
  assert.match((await unpackedProblem(folder)) ?? '', /Chrome Web Store/)
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ name: 'Mine', manifest_version: 3, version: '1.0' }))
  assert.equal(await unpackedProblem(folder), undefined)
})

test('a folder whose record can’t be saved isn’t remembered', () => {
  const missing = join(mkdtempSync(join(tmpdir(), 'unpacked-')), 'gone', 'unpacked-extensions.json')
  const folders = new UnpackedFolders(missing)
  assert.throws(() => folders.add(join(tmpdir(), 'mine')))
  assert.deepEqual(folders.list(), [])
})

test('a folder inside the profile’s own Extensions folder is inside it; the folder itself and its neighbours aren’t', () => {
  const managed = join(tmpdir(), 'Profile', 'Extensions')
  assert.equal(isInside(managed, join(managed, 'abc', '1.0_0')), true)
  assert.equal(isInside(managed, managed), false)
  assert.equal(isInside(managed, join(managed, '..', 'Extensions2', 'abc')), false)
  assert.equal(isInside(managed, join(tmpdir(), 'elsewhere')), false)
})
