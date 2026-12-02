import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { EMPTY, KEY_END, LOG_BLOCK, PATH_SEGMENT, TABLE_NAME, batch, boostKey, document, documentKey, keyText, log, noDocument, put, snappyLiterals, table, tombstone } from './arc-cache-fixture.ts'
import { crc32c, readArcBoosts, readLog, readTable, snappyDecompress } from '../../src/main/importers/arc-boosts.ts'

const news = {
  hostPattern: 'news.example',
  title: '',
  author: '',
  type: 'edited',
  isActive: 'false',
  creatorID: 'arc-account-1',
  createdDate: '2026-01-02T03:04:05Z',
  lastModified: '2026-02-03T04:05:06Z',
  featuresUsed: ['css', 'zaps'],
  data: JSON.stringify({ zaps: ['.banner'], css: 'body { color: teal }' })
}

test('a Boost comes back with its own fields, and never the Arc account', async (context) => {
  const dir = await cacheOf(context, { '000005.ldb': table([[put(1, boostKey('news'), document(news))]]) })
  const boosts = await readArcBoosts(dir)
  assert.deepEqual(boosts, [
    {
      id: 'news',
      hostPattern: 'news.example',
      title: '',
      author: '',
      type: 'edited',
      isActive: false,
      createdDate: '2026-01-02T03:04:05Z',
      lastModified: '2026-02-03T04:05:06Z',
      featuresUsed: ['css', 'zaps'],
      forkedFromBoostID: undefined,
      forkedFromSnapshotID: undefined,
      data: { zaps: ['.banner'], css: 'body { color: teal }' }
    }
  ])
  assert.doesNotMatch(JSON.stringify(boosts), /creatorID|arc-account-1/)
})

test('an installed Boost keeps where it came from; its look and whether it is on may be real values instead of text', async (context) => {
  const look = { zaps: [], textZoom: { level: 150 }, shift: -5, saturation: 0.5, invert: true, nothing: null }
  const installed = { ...news, type: 'installed', title: 'Calm', author: 'someone', isActive: true, forkedFromBoostID: 'origin', forkedFromSnapshotID: 'snapshot', data: look }
  const dir = await cacheOf(context, { '000005.ldb': table([[put(1, documentKey('users', 'me', 'boosts', 'calm'), document(installed))]]) })
  const [calm] = await readArcBoosts(dir)
  assert.deepEqual(
    { id: calm.id, title: calm.title, author: calm.author, type: calm.type, isActive: calm.isActive, from: [calm.forkedFromBoostID, calm.forkedFromSnapshotID] },
    { id: 'calm', title: 'Calm', author: 'someone', type: 'installed', isActive: true, from: ['origin', 'snapshot'] }
  )
  assert.deepEqual(calm.data, look)
})

test('data that is missing or is not JSON becomes {}', async (context) => {
  const { data: _data, ...withoutData } = news
  const rows = [put(1, boostKey('broken'), document({ ...news, data: '{"zaps": [' })), put(2, boostKey('empty'), document(withoutData))]
  const dir = await cacheOf(context, { '000005.ldb': table([rows]) })
  assert.deepEqual((await readArcBoosts(dir)).map((boost) => boost.data), [{}, {}])
})

test('only documents in a collection called boosts are Boosts', async (context) => {
  const rows = [
    put(1, documentKey('easels', 'sketch'), document(news)),
    put(2, documentKey('boosts', 'news', 'comments', 'first'), document(news)),
    put(3, Buffer.concat([keyText(TABLE_NAME, 'remote_document_read_time'), keyText(PATH_SEGMENT, 'boosts'), KEY_END]), EMPTY),
    put(4, boostKey('zero\0byte'), document(news))
  ]
  const dir = await cacheOf(context, { '000005.ldb': table([rows]) })
  assert.deepEqual(await ids(dir), ['zero\0byte'])
})

test('the newest write wins, whichever file holds it', async (context) => {
  const titled = (title: string): Buffer => document({ ...news, title })
  const dir = await cacheOf(context, {
    '000005.ldb': table([[put(10, boostKey('news'), titled('First'))]]),
    '000006.log': log([batch(20, [{ key: boostKey('news'), value: titled('Second') }])]),
    '000009.ldb': table([[put(3, boostKey('news'), titled('Oldest'))]])
  })
  assert.deepEqual((await readArcBoosts(dir)).map((boost) => boost.title), ['Second'])
})

test('a Boost removed from the cache or deleted on the server is gone', async (context) => {
  const rows = ['kept', 'removed-from-cache', 'deleted-on-server'].map((id, index) => put(index + 1, boostKey(id), document(news)))
  const removals = batch(10, [{ key: boostKey('removed-from-cache') }, { key: boostKey('deleted-on-server'), value: noDocument() }])
  const dir = await cacheOf(context, { '000005.ldb': table([rows]), '000006.log': log([removals]) })
  assert.deepEqual(await ids(dir), ['kept'])
})

test('damaged files give fewer Boosts, never an error', async (context) => {
  const lostFooter = table([[put(2, boostKey('in-cut-table'), document(news))]])
  const oneBadBlock = table([[put(3, boostKey('in-bad-block'), document(news))], [put(4, boostKey('in-good-block'), document(news))]])
  oneBadBlock[10] ^= 0xff
  const halfWrittenRemoval = log([batch(5, [{ key: boostKey('written') }, { key: boostKey('written'), value: document(news) }]), batch(7, [{ key: boostKey('whole') }])])
  const dir = await cacheOf(context, {
    '000005.ldb': table([[put(1, boostKey('whole'), document(news))]]),
    '000007.ldb': lostFooter.subarray(0, lostFooter.length - 20),
    '000008.ldb': oneBadBlock,
    '000009.log': halfWrittenRemoval.subarray(0, halfWrittenRemoval.length - 3),
    '000010.ldb': EMPTY,
    '000011.log': Buffer.from('not a log at all'),
    LOCK: EMPTY
  })
  assert.deepEqual(await ids(dir), ['in-good-block', 'whole', 'written'])
  assert.deepEqual(await readArcBoosts(join(dir, 'no-such-folder')), [])
})

test('a cache table gives back keys that share a prefix, over several blocks, compressed or not', () => {
  const rows = Array.from({ length: 50 }, (_, index) => put(index + 1, Buffer.from(`shared/prefix/${String(index).padStart(2, '0')}`), Buffer.from(`value ${index}`)))
  const removed = tombstone(51, Buffer.from('shared/prefix/removed'))
  const expected = [...rows.map((_, index) => [`shared/prefix/${String(index).padStart(2, '0')}`, index + 1, true, `value ${index}`]), ['shared/prefix/removed', 51, false, '']]
  for (const compressed of [true, false]) {
    const file = table([rows.slice(0, 20), rows.slice(20, 40), [...rows.slice(40), removed]], compressed)
    assert.deepEqual(readTable(file).map((entry) => [entry.key.toString(), entry.sequence, entry.live, entry.value.toString()]), expected)
    assert.deepEqual(readTable(file.subarray(0, file.length - 1)), [])
  }
})

test('each write in a batch of the cache log gets its own number, even when the batch is split over two blocks', () => {
  const large = Buffer.alloc(40000, 'x')
  const file = log([batch(7, [{ key: Buffer.from('small'), value: Buffer.from('one') }, { key: Buffer.from('gone') }]), batch(9, [{ key: Buffer.from('large'), value: large }])])
  assert.ok(file.length > LOG_BLOCK)
  assert.deepEqual(
    readLog(file).map((entry) => [entry.key.toString(), entry.sequence, entry.live, entry.value.length]),
    [
      ['small', 7, true, 3],
      ['gone', 8, false, 0],
      ['large', 9, true, 40000]
    ]
  )
  assert.deepEqual(readLog(file.subarray(0, LOG_BLOCK + 100)).map((entry) => entry.key.toString()), ['small', 'gone'])
})

test('compressed cache data unpacks into its plain bytes and its copies of earlier bytes', () => {
  const literalAbc = [0x08, 0x61, 0x62, 0x63]
  // Copy with a one-byte offset: 6 bytes from 3 back, so it reads what it is writing.
  assert.equal(snappyDecompress(Buffer.from([9, ...literalAbc, 0x09, 3])).toString(), 'abcabcabc')
  // Copy with a two-byte offset: 3 bytes from 3 back.
  assert.equal(snappyDecompress(Buffer.from([6, ...literalAbc, 0x0a, 3, 0])).toString(), 'abcabc')
  const long = Buffer.from('long literal '.repeat(30))
  assert.deepEqual(snappyDecompress(snappyLiterals(long)), long)
})

test('broken or cut-off compressed data is refused', () => {
  assert.throws(() => snappyDecompress(Buffer.from([9, 0x08, 0x61, 0x62, 0x63, 0x09, 4])), /Corrupt/)
  assert.throws(() => snappyDecompress(Buffer.from([9, 0x08, 0x61, 0x62, 0x63])), /Corrupt/)
  assert.throws(() => snappyDecompress(Buffer.from([3, 0x08, 0x61])), /Truncated/)
})

test('crc32c gives the published check value', () => {
  assert.equal(crc32c(Buffer.from('123456789')), 0xe3069283)
})

async function cacheOf(context: TestContext, files: Record<string, Buffer>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'arc-boosts-'))
  context.after(() => rm(dir, { recursive: true, force: true }))
  await Promise.all(Object.entries(files).map(([name, bytes]) => writeFile(join(dir, name), bytes)))
  return dir
}

async function ids(dir: string): Promise<string[]> {
  return (await readArcBoosts(dir)).map((boost) => boost.id).sort()
}
