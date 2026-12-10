import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { FAVICON_MAX, FAVICON_URL_PREFIX, FaviconCache, faviconKeyOf, parseFaviconKey } from '../../src/main/core/favicon-cache.ts'
import { defaultState, Store } from '../../src/main/core/store.ts'
import { sidebarValues, stampChanges, type SidebarMap } from '../../src/main/sync/sidebar-map.ts'

const PNG_BYTES = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex')
const PNG_DATA_URL = `data:image/png;base64,${PNG_BYTES.toString('base64')}`
const SVG_TEXT = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>'
const SVG_DATA_URL = `data:image/svg+xml;base64,${Buffer.from(SVG_TEXT).toString('base64')}`
const SVG_ENCODED_DATA_URL = `data:image/svg+xml,${encodeURIComponent(SVG_TEXT)}`

const tempDir = () => mkdtempSync(join(tmpdir(), 'yarc-favicons-'))

describe('favicon cache', () => {
  test('stores allowlisted data URLs once by content hash and reads them back from memory and disk', async () => {
    const dir = join(tempDir(), 'Favicons')
    const cache = new FaviconCache(dir)

    const url1 = cache.storeDataUrl(PNG_DATA_URL)
    const url2 = cache.storeDataUrl(PNG_DATA_URL)
    const svgUrl1 = cache.storeDataUrl(SVG_DATA_URL)
    const svgUrl2 = cache.storeDataUrl(SVG_ENCODED_DATA_URL)
    const svgPercent = cache.storeDataUrl('data:image/svg+xml;utf8,<svg width="100%" fill="%23fff">é</svg>')
    const pngPercentEncoded = `data:image/png,${Array.from(PNG_BYTES, (byte) => `%${byte.toString(16).padStart(2, '0')}`).join('')}`
    const pngFromPercent = cache.storeDataUrl(pngPercentEncoded)
    const pngBase64PercentEncoded = `data:image/png;base64,${PNG_BYTES.toString('base64').replaceAll('+', '%2B').replaceAll('/', '%2F').replaceAll('=', '%3D')}`
    const pngFromEscapedBase64 = cache.storeDataUrl(pngBase64PercentEncoded)

    assert.equal(url1, url2)
    assert.equal(url1, pngFromPercent)
    assert.equal(url1, pngFromEscapedBase64)
    assert.equal(svgUrl1, svgUrl2)
    assert.ok(svgPercent.startsWith(FAVICON_URL_PREFIX))
    assert.ok(url1.startsWith(FAVICON_URL_PREFIX))
    assert.ok(url1.endsWith('.png'))
    assert.ok(svgUrl1.endsWith('.svg'))
    assert.equal(readdirSync(dir).length, 3)
    const svgPercentRead = await cache.read(faviconKeyOf(svgPercent)!)
    assert.equal(svgPercentRead?.body.toString('utf8'), '<svg width="100%" fill="#fff">é</svg>')
    if (process.platform !== 'win32') {
      assert.equal(statSync(dir).mode & 0o777, 0o700)
      assert.equal(statSync(join(dir, faviconKeyOf(url1)!)).mode & 0o777, 0o600)
    }

    const fromMemory = await cache.read(faviconKeyOf(url1)!)
    assert.equal(fromMemory?.mime, 'image/png')
    assert.deepEqual(fromMemory?.body, PNG_BYTES)

    const cold = new FaviconCache(dir)
    const fromDisk = await cold.read(faviconKeyOf(url1)!)
    assert.equal(fromDisk?.mime, 'image/png')
    assert.deepEqual(fromDisk?.body, PNG_BYTES)
    assert.equal(cold.toDataUrl(url1), PNG_DATA_URL)
  })

  test('rejects path traversal, malformed keys, unknown extensions and oversized payloads', async () => {
    const dir = join(tempDir(), 'Favicons')
    const cache = new FaviconCache(dir)
    for (const bad of ['../state.json', '%2e%2e/state.json', 'abcd.png', `${'a'.repeat(64)}.html`, `${'A'.repeat(64)}.png`, `${'a'.repeat(64)}.png/extra`]) {
      assert.equal(parseFaviconKey(bad), undefined)
      assert.equal(await cache.read(bad), undefined)
    }

    const oversized = `data:image/png;base64,${Buffer.alloc(FAVICON_MAX + 1, 1).toString('base64')}`
    assert.equal(cache.storeDataUrl(oversized), oversized)
    const unknownMime = 'data:image/avif;base64,AAAA'
    assert.equal(cache.storeDataUrl(unknownMime), unknownMime)
    assert.equal(cache.storeDataUrl('https://example.com/favicon.ico'), 'https://example.com/favicon.ico')
    assert.equal(cache.toDataUrl(`${FAVICON_URL_PREFIX}${'0'.repeat(64)}.png`), undefined)
  })

  test('keeps inline data URLs without crashing startup when the cache path is blocked by a regular file', () => {
    const root = tempDir()
    const stateFile = join(root, 'state.json')
    const blockedCachePath = join(root, 'Favicons')
    writeFileSync(blockedCachePath, 'not-a-directory')

    const legacy = defaultState()
    legacy.spaces[0].today.push({ id: 'tab-1', url: 'https://blocked.test/', title: 'Blocked', favicon: PNG_DATA_URL, lastActive: 1 })
    writeFileSync(stateFile, JSON.stringify(legacy))

    const favicons = new FaviconCache(blockedCachePath)
    const store = new Store(stateFile, undefined, favicons)
    assert.equal(store.state.spaces[0].today[0].favicon, PNG_DATA_URL)
  })

  test('repairs a zero-byte cache file left behind after an interrupted write', () => {
    const dir = join(tempDir(), 'Favicons')
    const cache = new FaviconCache(dir)
    const url = cache.storeDataUrl(PNG_DATA_URL)
    const key = faviconKeyOf(url)!
    writeFileSync(join(dir, key), '')

    const cold = new FaviconCache(dir)
    assert.equal(cold.storeDataUrl(PNG_DATA_URL), url)
    assert.deepEqual(readFileSync(join(dir, key)), PNG_BYTES)
  })

  test('migrates legacy state.json on load and shrinks it under 250 KB', () => {
    const root = tempDir()
    const stateFile = join(root, 'state.json')
    const favicons = new FaviconCache(join(root, 'Favicons'))
    const paddedIcon = `data:image/svg+xml;base64,${Buffer.from(`${SVG_TEXT}<!--${'x'.repeat(1800)}-->`).toString('base64')}`

    const legacy = defaultState()
    const space = legacy.spaces[0]
    legacy.profiles[0].favorites.push({ id: 'fav-1', url: 'https://fav.test', title: 'Fav', savedUrl: 'https://fav.test', favicon: PNG_DATA_URL, lastActive: 0 })
    space.pinned.push({
      kind: 'folder',
      id: 'folder-1',
      name: 'Work',
      open: true,
      children: [{ kind: 'tab', id: 'pin-1', url: 'https://pin.test', title: 'Pin', savedUrl: 'https://pin.test', favicon: SVG_DATA_URL, lastActive: 0 }]
    })
    for (let index = 0; index < 100; index++) {
      space.today.push({ id: `tab-${index}`, url: `https://site.test/t/${index}`, title: `Tab ${index}`, favicon: index % 2 === 0 ? paddedIcon : undefined, lastActive: index })
    }
    for (let index = 0; index < 1000; index++) {
      legacy.archive.push({ id: `arch-${index}`, url: `https://site.test/a/${index}`, title: `Archived ${index}`, favicon: index % 2 === 0 ? paddedIcon : undefined, spaceId: space.id, archivedAt: index })
    }
    const legacyJson = JSON.stringify(legacy)
    writeFileSync(stateFile, legacyJson)
    writeFileSync(`${stateFile}.99999.1.tmp`, '{"partial":true}')

    const store = new Store(stateFile, undefined, favicons)
    store.flush()
    const migratedBytes = statSync(stateFile).size
    const savedText = readFileSync(stateFile, 'utf8')

    assert.ok(Buffer.byteLength(legacyJson) > 1_200_000)
    assert.ok(migratedBytes < 250_000, `migrated state.json should stay under 250 KB, got ${migratedBytes}`)
    assert.equal(savedText.includes('data:image/'), false)
    assert.equal(readdirSync(root).some((name) => name.endsWith('.tmp')), false)
    assert.ok(store.state.profiles[0].favorites[0].favicon?.startsWith(FAVICON_URL_PREFIX))
    assert.ok(store.state.archive[0].favicon?.startsWith(FAVICON_URL_PREFIX))
  })

  test('prunes only unreferenced icons past the grace window and removes stale temp files', () => {
    const dir = join(tempDir(), 'Favicons')
    const cache = new FaviconCache(dir)
    const keptUrl = cache.storeDataUrl(PNG_DATA_URL)
    const staleUrl = cache.storeDataUrl(SVG_DATA_URL)
    const recentUrl = cache.storeDataUrl(`data:image/gif;base64,${Buffer.from('GIF89a').toString('base64')}`)

    const now = Date.now()
    const twoHoursAgo = new Date(now - 2 * 3600_000)
    utimesSync(join(dir, faviconKeyOf(keptUrl)!), twoHoursAgo, twoHoursAgo)
    utimesSync(join(dir, faviconKeyOf(staleUrl)!), twoHoursAgo, twoHoursAgo)
    const staleTmp = join(dir, 'abandoned.tmp')
    writeFileSync(staleTmp, 'partial')
    utimesSync(staleTmp, twoHoursAgo, twoHoursAgo)

    const removed = cache.prune([keptUrl], 3600_000, now)
    assert.equal(removed, 1)
    assert.deepEqual(readdirSync(dir).sort(), [faviconKeyOf(keptUrl)!, faviconKeyOf(recentUrl)!].sort())
  })

  test('sync re-hydrates cached favicons only for new look/ entries and skips disk reads once stamped', () => {
    const dir = join(tempDir(), 'Favicons')
    const cache = new FaviconCache(dir)
    const cachedUrl = cache.storeDataUrl(PNG_DATA_URL)
    const missingUrl = `${FAVICON_URL_PREFIX}${'f'.repeat(64)}.png`

    const state = defaultState()
    state.profiles[0].syncKey = 'aaaaaaaaaaaaaaaa1111'
    state.profiles[0].favorites.push(
      { id: 'fav-ok', url: 'https://ok.test', title: 'OK', savedUrl: 'https://ok.test', favicon: cachedUrl, lastActive: 0 },
      { id: 'fav-missing', url: 'https://gone.test', title: 'Gone', savedUrl: 'https://gone.test', favicon: missingUrl, lastActive: 0 }
    )

    let lookups = 0
    const resolveFavicon = (favicon: string) => {
      lookups++
      return cache.toDataUrl(favicon)
    }

    const values = sidebarValues(state, true)
    const first: SidebarMap = stampChanges({}, values, 'laptop', { time: 1, faviconData: resolveFavicon })
    assert.equal(lookups, 2)
    assert.deepEqual(first['look/fav-ok'].value, { title: 'OK', favicon: PNG_DATA_URL })
    assert.deepEqual(first['look/fav-missing'].value, { title: 'Gone', favicon: null })

    lookups = 0
    stampChanges(first, values, 'laptop', { time: 2, faviconData: resolveFavicon })
    assert.equal(lookups, 0)
  })

  test('re-capturing a favicon writes the file back even after an earlier read raced a prune', async () => {
    const dir = join(tempDir(), 'Favicons')
    const writer = new FaviconCache(dir)
    const url = writer.storeDataUrl(PNG_DATA_URL)
    const key = faviconKeyOf(url)!

    const reader = new FaviconCache(dir)
    assert.deepEqual((await reader.read(key))?.body, PNG_BYTES)

    rmSync(join(dir, key))
    assert.equal(reader.storeDataUrl(PNG_DATA_URL), url)
    assert.deepEqual(readFileSync(join(dir, key)), PNG_BYTES)
  })

  test('stops writing new icon files after the limit until the next prune', () => {
    const dir = join(tempDir(), 'Favicons')
    const svgFor = (n: number) => `data:image/svg+xml;base64,${Buffer.from(`<svg><text>${n}</text></svg>`).toString('base64')}`
    const existingDataUrl = svgFor(0)
    const existingUrl = new FaviconCache(dir).storeDataUrl(existingDataUrl)

    const cache = new FaviconCache(dir, 2)
    assert.equal(cache.storeDataUrl(existingDataUrl), existingUrl)
    const first = cache.storeDataUrl(svgFor(1))
    const second = cache.storeDataUrl(svgFor(2))
    assert.ok(first.startsWith(FAVICON_URL_PREFIX))
    assert.ok(second.startsWith(FAVICON_URL_PREFIX))
    assert.equal(cache.storeDataUrl(svgFor(1)), first)

    const overLimit = svgFor(3)
    assert.equal(cache.storeDataUrl(overLimit), overLimit)
    assert.equal(readdirSync(dir).length, 3)

    cache.prune([existingUrl, first, second])
    const afterPrune = cache.storeDataUrl(overLimit)
    assert.ok(afterPrune.startsWith(FAVICON_URL_PREFIX))
    assert.equal(readdirSync(dir).length, 4)
  })
})
