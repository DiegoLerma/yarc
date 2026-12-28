import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, uptime } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'
import type { Download, DownloadHost, DownloadList } from '../../src/main/core/download-list.ts'
import { SavedDownloads } from '../../src/main/core/saved-downloads.ts'

const HOUR = 3600_000
let folder: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'yarc-downloads-'))
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

const listFile = () => join(folder, 'work.json')

const download = (changes: Partial<Download> = {}): Download => ({
  id: 'one',
  profileId: 'work',
  filename: 'film.mp4',
  path: join(folder, 'film.mp4'),
  url: 'https://films.test/film.mp4',
  address: 'https://films.test/film.mp4',
  state: 'completed',
  received: 100,
  total: 100,
  startedAt: Date.now(),
  ...changes
})

const halfHere = (name: string) => {
  writeFileSync(join(folder, name), 'x'.repeat(40))
  return { path: join(folder, name), mimeType: 'video/mp4', eTag: '"cut"', lastModified: '' }
}

function open(items: Download[] = [], profiles = ['work']): SavedDownloads {
  const list = { items, all: () => [...items, ...(saved?.earlier ?? [])] } as unknown as DownloadList
  const host = { profileIds: () => profiles, profiles: () => ({ downloadsFile: (id: string) => join(folder, `${id}.json`) }), changed: () => undefined } as unknown as DownloadHost
  const saved: SavedDownloads = new SavedDownloads(list, host)
  return saved
}

function openAfterRestart(...items: Download[]): Download[] {
  open(items).saveNow()
  return open().earlier
}

describe('the list of downloads that is kept', () => {
  test('comes back as it was, without what only counted while it ran', () => {
    const [row] = openAfterRestart(download({ timeLeft: '2 min left', missing: false }))
    assert.equal(row.filename, 'film.mp4')
    assert.equal(row.profileId, 'work')
    assert.equal(row.timeLeft, undefined)
    assert.equal(row.missing, undefined)
  })

  test('never holds the name and password of an address, nor a file that is its own address', () => {
    openAfterRestart(download({ url: 'https://me:secret@films.test/film.mp4', address: 'https://me:secret@films.test/film' }), download({ id: 'two', url: 'data:text/plain,secret', address: 'data:text/plain,secret' }))
    assert.doesNotMatch(readFileSync(listFile(), 'utf8'), /secret/)
    assert.match(readFileSync(listFile(), 'utf8'), /"https:\/\/films\.test\/film"/)
  })

  test('says which site a file came from that its page made, which can’t be asked for again', () => {
    const [row] = openAfterRestart(download({ url: 'blob:https://tally.test/1', address: 'blob:https://tally.test/1' }))
    assert.equal(row.url, 'blob:https://tally.test/1')
    assert.equal(row.address, '')
  })

  test('stops at 200 files, but keeps an older one that can still go on', () => {
    const files = Array.from({ length: 250 }, (_nothing, place) => download({ id: `file ${place}` }))
    files[240] = download({ id: 'half', state: 'progressing', half: { ...halfHere('film.mp4.1.yarcdownload'), kept: true } })
    const kept = openAfterRestart(...files)
    assert.equal(kept.length, 201)
    assert.equal(kept.at(-1)!.id, 'half')
  })

  test('starts empty when its file can’t be read', () => {
    writeFileSync(listFile(), '[{"id":')
    assert.deepEqual(open().earlier, [])
  })

  test('leaves out the files of a profile that is gone', () => {
    open([download()]).saveNow()
    const profiles = ['work']
    const saved = open([], profiles)
    assert.equal(saved.earlier.length, 1)
    profiles.pop()
    assert.deepEqual(saved.earlier, [])
  })

  test('isn’t written for a profile that is gone', () => {
    open([download()], []).saveNow()
    assert.equal(existsSync(listFile()), false)
  })
})

describe('a file that was not whole when YARC stopped', () => {
  test('can go on when YARC quit in order, with as much as is on the disk', () => {
    const half = { ...halfHere('film.mp4.1.yarcdownload'), kept: true }
    const [row] = openAfterRestart(download({ state: 'progressing', received: 10, half, startedAt: Date.now() - uptime() * 1000 - HOUR }))
    assert.equal(row.state, 'progressing')
    assert.equal(row.received, 40)
  })

  test('can go on after a crash of YARC', () => {
    const [row] = openAfterRestart(download({ state: 'progressing', half: halfHere('film.mp4.yarcdownload') }))
    assert.equal(row.state, 'progressing')
  })

  test('starts again after a crash of the computer, which can leave the end of the file empty', () => {
    const [row] = openAfterRestart(download({ state: 'progressing', half: halfHere('film.mp4.yarcdownload'), startedAt: Date.now() - uptime() * 1000 - HOUR }))
    assert.equal(row.state, 'interrupted')
    assert.equal(row.failure, 'YARC was closed')
    assert.deepEqual(readdirSync(folder), ['work.json'])
  })

  test('starts again when its half is gone or longer than the whole file', () => {
    const gone = { ...halfHere('film.mp4.1.yarcdownload'), path: join(folder, 'nowhere.yarcdownload'), kept: true }
    const tooLong = { ...halfHere('film.mp4.2.yarcdownload'), kept: true }
    const rows = openAfterRestart(download({ state: 'progressing', half: gone }), download({ id: 'two', state: 'progressing', total: 39, half: tooLong }))
    assert.deepEqual(rows.map(({ state, half }) => [state, half]), [['interrupted', undefined], ['interrupted', undefined]])
  })

  test('is kept when all of it was there', () => {
    const [row] = openAfterRestart(download({ state: 'progressing', total: 40, half: { ...halfHere('film.mp4.1.yarcdownload'), kept: true } }))
    assert.equal(row.received, 40)
    assert.ok(existsSync(row.half!.path))
  })

  test('is never removed under a name that isn’t its own', () => {
    const [row] = openAfterRestart(download({ state: 'progressing', half: halfHere('film.mp4') }))
    assert.equal(row.state, 'interrupted')
    assert.ok(existsSync(join(folder, 'film.mp4')))
  })
})
