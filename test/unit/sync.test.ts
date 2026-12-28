import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { History } from '../../src/main/core/history.ts'
import {
  changePassword,
  createHeader,
  SyncCryptoError,
  unlockHeader,
  unsealWith,
  sealWith,
  type Keyring
} from '../../src/main/sync/crypto.ts'
import { defaultDeviceName, deviceName, platformOf, saveDeviceName } from '../../src/main/sync/device.ts'
import { HEADER_FILE, newSyncId, readHeader, removeSyncFiles, SyncEngine, writeAtomic, writeHeader } from '../../src/main/sync/engine.ts'
import { FolderHashes, isDeviceFile, ownerOf, SYNC_PATH } from '../../src/main/sync/paths.ts'
import { gunzipSync, gzipSync } from 'node:zlib'
import { chunkContext, decodeChunk, encodeChunk } from '../../src/main/sync/log.ts'
import { locationName, syncExposure, type SyncRecord } from '../../src/shared/sync.ts'

/** Cheap key derivation, so tests stay fast; real folders use DEFAULT_KDF_COST. */
const FAST = { N: 2 ** 10, r: 8, p: 1 }
const PASSWORD = 'correct horse battery staple'
const PROFILE = newSyncId()
const HOUR = 3600_000

const rejectsWith = (code: SyncCryptoError['code']) => (err: unknown) => err instanceof SyncCryptoError && err.code === code
const throwsWith = rejectsWith

async function newSyncFolder(password = PASSWORD) {
  const root = mkdtempSync(join(tmpdir(), 'yarc-sync-'))
  const { header, keyring } = await createHeader(password, FAST)
  writeHeader(root, header)
  return { root, header, keyring }
}

/** A computer syncing one profile's history through `root`. */
function computer(root: string, keyring: Keyring, folderId: string) {
  const history = new History(undefined)
  history.link(folderId)
  const engine = new SyncEngine({ root, deviceId: newSyncId(), keyring })
  return {
    history,
    engine,
    async sync() {
      await engine.lastSeq(PROFILE, history)
      engine.send(PROFILE, history)
      return engine.receive(PROFILE, history)
    },
    visitsTo(url: string) {
      return history.recent(1000).filter((visit) => visit.url === url).length
    }
  }
}

async function twoComputers() {
  const folder = await newSyncFolder()
  const mac = computer(folder.root, folder.keyring, folder.header.folderId)
  const pc = computer(folder.root, folder.keyring, folder.header.folderId)
  return { ...folder, mac, pc }
}

function filesIn(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((path) => statSync(join(dir, path)).isFile())
}

describe('the sync password', () => {
  test('the same password opens the folder on another computer', async () => {
    const { header, keyring } = await newSyncFolder()
    const opened = await unlockHeader(header, PASSWORD)
    assert.deepEqual(opened.keyring, keyring)
  })

  test('a wrong password is refused as a wrong password, not as damage', async () => {
    const { header } = await newSyncFolder()
    await assert.rejects(unlockHeader(header, 'correct horse battery stable'), rejectsWith('wrong-password'))
  })

  test('the password is compared after Unicode normalization, so macOS and Windows agree', async () => {
    const { header } = await newSyncFolder('café')
    await unlockHeader(header, 'café')
  })

  test('a damaged keyring with the right password is reported as damage', async () => {
    const { header } = await newSyncFolder()
    const keyring = Buffer.from(header.keyring, 'base64')
    keyring[keyring.length - 1] ^= 1
    await assert.rejects(unlockHeader({ ...header, keyring: keyring.toString('base64') }, PASSWORD), rejectsWith('corrupt'))
  })

  test('an empty password still encrypts, and anyone can open it with an empty password', async () => {
    const { header } = await newSyncFolder('')
    await assert.rejects(unlockHeader(header, 'guess'), rejectsWith('wrong-password'))
    await unlockHeader(header, '')
  })

  test('the empty-password warning lists everything the sync writes', () => {
    assert.deepEqual(syncExposure(), [
      'Every URL visited, including search terms and anything else in the address',
      'Page titles',
      'When each page was visited',
      'Which of your computers visited it',
      'URLs deleted from history, and when they were deleted',
      'When history was cleared',
      'The names of synced profiles',
      'The name of each computer, and whether it’s a Mac, Windows or Linux computer',
      'Your spaces: names, emoji and colors',
      'Pinned tabs and favorites: addresses, titles and icons, and folder names',
      'Settings, including Traffic Control rules and the sites ad blocking is off for',
      'Your Bends: the sites you have them for, and their styles and scripts'
    ])
  })

  test('a folder in iCloud Drive is called iCloud Drive, on a Mac and with iCloud for Windows', () => {
    assert.equal(locationName({ kind: 'folder', path: '/Users/you/Library/Mobile Documents/com~apple~CloudDocs/YARC Sync' }), 'iCloud Drive')
    assert.equal(locationName({ kind: 'folder', path: 'C:\\Users\\you\\iCloudDrive\\YARC Sync' }), 'iCloud Drive')
    assert.equal(locationName({ kind: 'folder', path: '/Users/you/Syncthing/iCloudDrive notes' }), 'the sync folder')
  })
})

describe('sealed data', () => {
  test('round-trips, with a different nonce every time', async () => {
    const { keyring } = await newSyncFolder()
    const one = sealWith(keyring, Buffer.from('hello'), 'ctx')
    const two = sealWith(keyring, Buffer.from('hello'), 'ctx')
    assert.notDeepEqual(one, two)
    assert.equal(unsealWith(keyring, one, 'ctx').toString(), 'hello')
  })

  test('a changed byte anywhere is rejected', async () => {
    const { keyring } = await newSyncFolder()
    const sealed = sealWith(keyring, Buffer.from('https://example.com/secret'), 'ctx')
    for (const at of [1, 12, 25, sealed.length - 1]) {
      const tampered = Buffer.from(sealed)
      tampered[at] ^= 1
      assert.throws(() => unsealWith(keyring, tampered, 'ctx'), (error) => error instanceof SyncCryptoError)
    }
  })

  test('a file moved to another log is rejected', async () => {
    const { keyring } = await newSyncFolder()
    const sealed = sealWith(keyring, Buffer.from('x'), chunkContext(PROFILE, 'aaaa'))
    assert.throws(() => unsealWith(keyring, sealed, chunkContext(PROFILE, 'bbbb')), throwsWith('corrupt'))
  })
})

describe('changing the password', () => {
  test('the old password stops working and the new one opens everything written before', async () => {
    const { header, keyring } = await newSyncFolder()
    const before = sealWith(keyring, Buffer.from('old visit'), 'ctx')
    const changed = await changePassword(header, keyring, 'new password', FAST)
    await assert.rejects(unlockHeader(changed.header, PASSWORD), rejectsWith('wrong-password'))
    const reopened = await unlockHeader(changed.header, 'new password')
    assert.equal(unsealWith(reopened.keyring, before, 'ctx').toString(), 'old visit')
  })

  test('a computer that still has the old keys can’t read what is written after the change', async () => {
    const { header, keyring } = await newSyncFolder()
    const changed = await changePassword(header, keyring, 'new password', FAST)
    const after = sealWith(changed.keyring, Buffer.from('new visit'), 'ctx')
    assert.throws(() => unsealWith(keyring, after, 'ctx'), throwsWith('unknown-key'))
  })

  test('re-encrypting a log moves it to the new key and keeps it readable', async () => {
    const { root, mac, pc, header } = await twoComputers()
    mac.history.visit('https://example.com/', 'Example')
    await mac.sync()
    const changed = await changePassword(header, mac.engine.keyring, 'new password', FAST)
    writeHeader(root, changed.header)
    mac.engine.keyring = changed.keyring
    await mac.engine.reencrypt(PROFILE, mac.history)
    await assert.rejects(unlockHeader((await readHeader(root))!, PASSWORD), rejectsWith('wrong-password'))
    pc.engine.keyring = (await unlockHeader((await readHeader(root))!, 'new password')).keyring
    await pc.sync()
    assert.equal(pc.visitsTo('https://example.com/'), 1)
  })
})

describe('merging another computer’s history', () => {
  test('a visit on one computer shows up on the other, with its title', async () => {
    const { mac, pc } = await twoComputers()
    mac.history.visit('https://example.com/', 'Example Domain')
    await mac.sync()
    await pc.sync()
    assert.equal(pc.visitsTo('https://example.com/'), 1)
    assert.equal(pc.history.search('example')[0].title, 'Example Domain')
  })

  test('reading the same log again never counts a visit twice', async () => {
    const { mac, pc } = await twoComputers()
    mac.history.visit('https://example.com/', 'Example')
    await mac.sync()
    await pc.sync()
    await pc.sync()
    // Even when the computer forgot which files it read (as after a crash), the cursor holds.
    pc.history.forgetFiles([...pc.history.readFiles().keys()])
    await pc.sync()
    assert.equal(pc.visitsTo('https://example.com/'), 1)
    // And the computer that made the visit doesn't get it back from the other one.
    await mac.sync()
    assert.equal(mac.visitsTo('https://example.com/'), 1)
  })

  test('the same visit sent again under new numbers (sync turned off and on) is recognised', async () => {
    const { mac, pc } = await twoComputers()
    const time = Date.now() - HOUR
    mac.history.visit('https://example.com/', 'Example', time)
    await mac.sync()
    await pc.sync()
    pc.history.applyRemote('another-device', [{ kind: 'visit', seq: 1, url: 'https://example.com/', title: 'Example', time }], 1)
    assert.equal(pc.visitsTo('https://example.com/'), 1)
  })

  test('a deleted URL is deleted on the other computer too', async () => {
    const { mac, pc } = await twoComputers()
    mac.history.visit('https://example.com/private', 'Private')
    mac.history.visit('https://example.com/keep', 'Keep')
    await mac.sync()
    await pc.sync()
    pc.history.deleteUrl('https://example.com/private')
    await pc.sync()
    await mac.sync()
    assert.equal(mac.visitsTo('https://example.com/private'), 0)
    assert.equal(mac.visitsTo('https://example.com/keep'), 1)
  })

  test('a deletion also removes an older visit that arrives later from a computer that was offline', async () => {
    const { mac } = await twoComputers()
    const deletedAt = Date.now()
    mac.history.applyRemote('laptop', [{ kind: 'delete', seq: 1, url: 'https://example.com/private', time: deletedAt }], 1)
    mac.history.applyRemote('offline-pc', [{ kind: 'visit', seq: 1, url: 'https://example.com/private', title: 'Private', time: deletedAt - HOUR }], 1)
    assert.equal(mac.visitsTo('https://example.com/private'), 0)
  })

  test('clearing history on one computer clears what came before it everywhere', async () => {
    const { mac, pc } = await twoComputers()
    mac.history.visit('https://example.com/one', 'One')
    mac.history.visit('https://example.com/two', 'Two')
    await mac.sync()
    await pc.sync()
    pc.history.clear()
    await pc.sync()
    await mac.sync()
    assert.equal(mac.history.recent().length, 0)
    // History made after the clear (on a computer that saw it) is kept.
    mac.history.visit('https://example.com/three', 'Three')
    await mac.sync()
    await pc.sync()
    assert.equal(pc.visitsTo('https://example.com/three'), 1)
  })

  test('clearing the last hour on one computer clears that hour everywhere, and nothing older', async () => {
    const { mac, pc } = await twoComputers()
    mac.history.visit('https://example.com/often', 'Often', Date.now() - 5 * HOUR)
    mac.history.visit('https://example.com/often', 'Often')
    await mac.sync()
    pc.history.visit('https://example.com/new', 'New')
    await pc.sync()
    await mac.sync()
    pc.history.clearSince(Date.now() - HOUR)
    await pc.sync()
    await mac.sync()
    assert.equal(mac.visitsTo('https://example.com/often'), 1)
    assert.equal(mac.visitsTo('https://example.com/new'), 0)
    mac.history.visit('https://example.com/new', 'New')
    await mac.sync()
    await pc.sync()
    assert.equal(pc.visitsTo('https://example.com/new'), 1, 'a visit made after the clear is kept')
  })

  test('a visit inside the cleared hour that arrives later from a computer that was offline is removed too', async () => {
    const { mac, pc } = await twoComputers()
    pc.history.visit('https://example.com/older', 'Older', Date.now() - 2 * HOUR)
    pc.history.visit('https://example.com/inside', 'Inside', Date.now() - HOUR / 2)
    mac.history.clearSince(Date.now() - HOUR)
    await pc.sync()
    await mac.sync()
    assert.equal(mac.visitsTo('https://example.com/older'), 1)
    assert.equal(mac.visitsTo('https://example.com/inside'), 0)
  })

  test('a YARC that doesn’t know a cleared hour can’t read past it, so it applies it once it is updated', async () => {
    const { root, keyring, mac } = await twoComputers()
    mac.history.visit('https://example.com/', 'Example')
    await mac.sync()
    mac.history.clearSince(Date.now() - HOUR)
    await mac.sync()
    const log = join(root, 'history', PROFILE, mac.engine.deviceId)
    const versions = readdirSync(log).map((name) => {
      const sealed = readFileSync(join(log, name))
      return JSON.parse(gunzipSync(unsealWith(keyring, sealed, chunkContext(PROFILE, mac.engine.deviceId))).toString()).version as number
    })
    assert.deepEqual(versions.sort(), [1, 2])
  })

  test('a computer whose clock runs ahead doesn’t make later visits elsewhere look deleted', async () => {
    const { mac } = await twoComputers()
    // The laptop's clock is 2 hours fast: its deletion is stamped in this computer's future.
    mac.history.applyRemote('fast-laptop', [{ kind: 'delete', seq: 1, url: 'https://example.com/', time: Date.now() + 2 * HOUR }], 1)
    // Visiting the page here afterwards is stamped after the deletion, so the visit stays.
    mac.history.visit('https://example.com/', 'Example')
    assert.equal(mac.visitsTo('https://example.com/'), 1)
    assert.ok(mac.history.recent()[0].time > Date.now() + HOUR)
  })

  test('a clock that is wildly wrong can’t drag this computer’s timestamps along', async () => {
    const { mac } = await twoComputers()
    mac.history.applyRemote('broken-clock', [{ kind: 'visit', seq: 1, url: 'https://example.com/', title: '', time: Date.now() + 365 * 24 * HOUR }], 1)
    assert.ok(mac.history.now() < Date.now() + HOUR)
  })

  test('a chunk that is only partly downloaded waits, and is applied once complete', async () => {
    const { root, keyring, mac } = await twoComputers()
    const device = newSyncId()
    const records: SyncRecord[] = [{ kind: 'visit', seq: 1, url: 'https://example.com/', title: 'Example', time: Date.now() }]
    const full = encodeChunk({ first: 1, last: 1, records }, keyring, chunkContext(PROFILE, device))
    const dir = join(root, 'history', PROFILE, device)
    const file = join(dir, newSyncId())
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, full.subarray(0, full.length - 10))
    const partial = await mac.sync()
    assert.equal(partial.waiting, 1)
    assert.equal(mac.history.cursor(device), 0)
    writeFileSync(file, full)
    await mac.sync()
    assert.equal(mac.visitsTo('https://example.com/'), 1)
  })

  test('a chunk that arrives before the one it follows waits for it', async () => {
    const { root, keyring, mac } = await twoComputers()
    const device = newSyncId()
    const visit = (seq: number): SyncRecord => ({ kind: 'visit', seq, url: `https://example.com/${seq}`, title: '', time: Date.now() + seq })
    const dir = join(root, 'history', PROFILE, device)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, newSyncId()), encodeChunk({ first: 2, last: 2, records: [visit(2)] }, keyring, chunkContext(PROFILE, device)))
    await mac.sync()
    assert.equal(mac.history.recent().length, 0)
    writeFileSync(join(dir, newSyncId()), encodeChunk({ first: 1, last: 1, records: [visit(1)] }, keyring, chunkContext(PROFILE, device)))
    await mac.sync()
    assert.equal(mac.history.recent().length, 2)
  })

  test('a computer with the wrong keys syncs nothing', async () => {
    const { mac } = await twoComputers()
    mac.history.visit('https://example.com/', 'Example')
    await mac.sync()
    const stranger = await newSyncFolder()
    const outsider = computer(mac.engine.root, stranger.keyring, stranger.header.folderId)
    const got = await outsider.sync()
    assert.equal(got.applied, 0)
    assert.equal(outsider.history.recent().length, 0)
  })
})

describe('keeping logs small', () => {
  test('compaction merges small chunks, drops deleted visits, and a new computer still gets the same history', async () => {
    const folder = await newSyncFolder()
    const mac = computer(folder.root, folder.keyring, folder.header.folderId)
    mac.engine = new SyncEngine({ root: folder.root, deviceId: mac.engine.deviceId, keyring: folder.keyring, compactAfter: 4 })
    for (let page = 0; page < 6; page++) {
      mac.history.visit(`https://example.com/${page}`, `Page ${page}`)
      await mac.sync()
    }
    mac.history.deleteUrl('https://example.com/0')
    await mac.sync()
    const ownLog = join(folder.root, 'history', PROFILE, mac.engine.deviceId)
    assert.equal(readdirSync(ownLog).length, 7)
    assert.equal(await mac.engine.compact(PROFILE, mac.history), true)
    assert.equal(readdirSync(ownLog).length, 1)
    const pc = computer(folder.root, folder.keyring, folder.header.folderId)
    await pc.sync()
    assert.deepEqual(
      pc.history
        .recent()
        .map((visit) => visit.url)
        .sort(),
      ['https://example.com/1', 'https://example.com/2', 'https://example.com/3', 'https://example.com/4', 'https://example.com/5']
    )
  })

  test('compaction drops the visits of a cleared hour and keeps the clearing, for computers that haven’t read it', async () => {
    const { root, keyring, mac, pc } = await twoComputers()
    mac.engine = new SyncEngine({ root, deviceId: mac.engine.deviceId, keyring, compactAfter: 2 })
    mac.history.visit('https://example.com/older', 'Older', Date.now() - 2 * HOUR)
    mac.history.visit('https://example.com/inside', 'Inside')
    await mac.sync()
    mac.history.clearSince(Date.now() - HOUR)
    await mac.sync()
    assert.equal(await mac.engine.compact(PROFILE, mac.history), true)
    const log = join(root, 'history', PROFILE, mac.engine.deviceId)
    const [records, ...others] = readdirSync(log).map((name) => decodeChunk(readFileSync(join(log, name)), keyring, chunkContext(PROFILE, mac.engine.deviceId)).records)
    assert.equal(others.length, 0)
    assert.deepEqual(records.map((record) => (record.kind === 'visit' ? record.url : record.kind)), ['https://example.com/older', 'clear-since'])
    pc.history.visit('https://example.com/inside', 'Inside', Date.now() - HOUR / 2)
    await pc.sync()
    assert.equal(pc.visitsTo('https://example.com/inside'), 0)
    assert.equal(pc.visitsTo('https://example.com/older'), 1)
  })

  test('numbering continues after sync is turned off and on, so other computers don’t skip new visits', async () => {
    const { mac, pc, header } = await twoComputers()
    mac.history.visit('https://example.com/1', 'One')
    await mac.sync()
    await pc.sync()
    mac.history.unlink()
    mac.history.link(header.folderId)
    mac.history.visit('https://example.com/2', 'Two')
    await mac.sync()
    await pc.sync()
    assert.equal(pc.visitsTo('https://example.com/2'), 1)
    assert.equal(pc.visitsTo('https://example.com/1'), 1)
  })
})

describe('what lands in the folder', () => {
  test('no URL, title or profile name appears anywhere, and file names are random IDs', async () => {
    const { root, mac, pc } = await twoComputers()
    const secrets = ['secret-site.example', 'Top Secret Page Title', 'Work Profile Name']
    mac.history.visit('https://secret-site.example/path?q=private', 'Top Secret Page Title')
    mac.engine.writeProfiles([{ key: PROFILE, name: 'Work Profile Name' }])
    mac.engine.writeSidebar({ [`node/${newSyncId()}`]: { time: 1, device: mac.engine.deviceId, value: { kind: 'tab', url: 'https://secret-site.example/', title: 'Top Secret Page Title' } } })
    await mac.sync()
    pc.history.deleteUrl('https://secret-site.example/path?q=private')
    pc.history.clear()
    await pc.sync()
    const files = filesIn(root)
    assert.ok(files.length >= 4)
    for (const file of files) {
      const bytes = readFileSync(join(root, file))
      for (const secret of secrets) {
        assert.equal(bytes.includes(Buffer.from(secret)), false, `${file} contains "${secret}"`)
        assert.equal(bytes.includes(Buffer.from(secret, 'utf16le')), false, `${file} contains "${secret}" (UTF-16)`)
      }
      if (file === HEADER_FILE) continue
      for (const part of file.split(/[\\/]/).slice(1)) assert.match(part, /^[0-9a-f]{32}$/, file)
    }
  })
})

describe('spaces and pinned tabs', () => {
  test('every computer reads the others’ entries, and its own after starting over', async () => {
    const { root, keyring, mac, pc } = await twoComputers()
    const entry = { time: 5, device: mac.engine.deviceId, value: { name: 'Work' } }
    mac.engine.writeSidebar({ 'space/work': entry })
    assert.deepEqual(await pc.engine.readSidebars(), { entries: { 'space/work': entry }, complete: true })
    const macAgain = new SyncEngine({ root, deviceId: mac.engine.deviceId, keyring })
    assert.deepEqual(await macAgain.readSidebars(), { entries: { 'space/work': entry }, complete: true })
  })

  test('a file moved to another computer’s name is ignored', async () => {
    const { root, mac, pc } = await twoComputers()
    mac.engine.writeSidebar({ spaces: { time: 1, device: mac.engine.deviceId, value: ['work'] } })
    renameSync(join(root, 'sidebar', mac.engine.deviceId), join(root, 'sidebar', pc.engine.deviceId))
    assert.deepEqual(await mac.engine.readSidebars(), { entries: {}, complete: false })
  })

  test('a file whose entries aren’t entries is skipped, and the others still merge', async () => {
    const { root, keyring, mac, pc } = await twoComputers()
    const entry = { time: 1, device: mac.engine.deviceId, value: ['work'] }
    mac.engine.writeSidebar({ spaces: entry })
    writeAtomic(join(root, 'sidebar', pc.engine.deviceId), sealWith(keyring, gzipSync(Buffer.from('{"version":1,"entries":null}')), `sidebar/${pc.engine.deviceId}`))
    assert.deepEqual(await mac.engine.readSidebars(), { entries: { spaces: entry }, complete: false })
  })

  test('a pinned tab or folder missing its fields is skipped', async () => {
    const { mac, pc } = await twoComputers()
    pc.engine.writeSidebar({ 'node/x': { time: 2, device: pc.engine.deviceId, value: { parent: 'work' } } })
    assert.deepEqual(await mac.engine.readSidebars(), { entries: {}, complete: false })
  })

  test('a file with a value of the wrong shape for its key is skipped too', async () => {
    const { mac, pc } = await twoComputers()
    pc.engine.writeSidebar({ 'children/folder': { time: 1, device: pc.engine.deviceId, value: 5 } })
    assert.deepEqual(await mac.engine.readSidebars(), { entries: {}, complete: false })
  })
})

describe('which computer a visit came from', () => {
  /** As an older YARC left it: received, but without the device. */
  const forgetDevices = (history: History) => (history as unknown as { db: { exec(sql: string): void } }).db.exec("UPDATE visits SET device = ''")
  const deviceOf = (history: History, url: string) => history.recent(1000).find((visit) => visit.url === url)?.device

  test('a received visit carries the sending computer’s ID', async () => {
    const { mac, pc } = await twoComputers()
    mac.history.visit('https://example.com/', 'Example')
    await mac.sync()
    await pc.sync()
    assert.equal(deviceOf(pc.history, 'https://example.com/'), mac.engine.deviceId)
    assert.equal(deviceOf(mac.history, 'https://example.com/'), '')
    assert.deepEqual(pc.history.devices(), [mac.engine.deviceId])
  })

  test('visits received by an older YARC are labelled from the logs in the folder, once', async () => {
    const { mac, pc } = await twoComputers()
    mac.history.visit('https://example.com/from-mac', 'Mac')
    pc.history.visit('https://example.com/from-pc', 'PC')
    await mac.sync()
    await pc.sync()
    forgetDevices(pc.history)
    assert.deepEqual(pc.history.devices(), [])

    await pc.engine.labelReceived(PROFILE, pc.history)
    assert.equal(deviceOf(pc.history, 'https://example.com/from-mac'), mac.engine.deviceId)
    assert.equal(deviceOf(pc.history, 'https://example.com/from-pc'), '')
    assert.equal(pc.history.meta('labelled'), '1')

    forgetDevices(pc.history)
    await new SyncEngine({ root: pc.engine.root, deviceId: pc.engine.deviceId, keyring: pc.engine.keyring }).labelReceived(PROFILE, pc.history)
    assert.deepEqual(pc.history.devices(), [])
  })

  test('a visit both computers have in their own logs stays this computer’s', async () => {
    const { mac, pc } = await twoComputers()
    const imported = { url: 'https://example.com/imported', title: 'Imported', time: Date.now() - HOUR }
    mac.history.import([imported])
    pc.history.import([imported])
    mac.history.visit('https://example.com/from-mac', 'Mac')
    await mac.sync()
    await pc.sync()
    forgetDevices(pc.history)
    await pc.engine.labelReceived(PROFILE, pc.history)
    assert.equal(deviceOf(pc.history, 'https://example.com/imported'), '')
    assert.equal(deviceOf(pc.history, 'https://example.com/from-mac'), mac.engine.deviceId)
  })

  test('labelling isn’t done while a chunk can’t be read, and is tried again at the next launch', async () => {
    const { root, keyring, mac, pc } = await twoComputers()
    mac.history.visit('https://example.com/1', 'One')
    await mac.sync()
    await pc.sync()
    forgetDevices(pc.history)
    const partial = join(root, 'history', PROFILE, mac.engine.deviceId, newSyncId())
    writeFileSync(partial, 'still downloading')
    await pc.engine.labelReceived(PROFILE, pc.history)
    assert.equal(deviceOf(pc.history, 'https://example.com/1'), mac.engine.deviceId)
    assert.equal(pc.history.meta('labelled'), undefined)

    forgetDevices(pc.history)
    writeFileSync(partial, encodeChunk({ first: 2, last: 2, records: [] }, keyring, chunkContext(PROFILE, mac.engine.deviceId)))
    await pc.engine.labelReceived(PROFILE, pc.history)
    assert.equal(deviceOf(pc.history, 'https://example.com/1'), '', 'one try per launch')
    await new SyncEngine({ root, deviceId: pc.engine.deviceId, keyring }).labelReceived(PROFILE, pc.history)
    assert.equal(deviceOf(pc.history, 'https://example.com/1'), mac.engine.deviceId)
    assert.equal(pc.history.meta('labelled'), '1')
  })

  test('labelling isn’t done while another computer’s log can’t be listed', async () => {
    const { root, mac, pc } = await twoComputers()
    mac.history.visit('https://example.com/1', 'One')
    await mac.sync()
    await pc.sync()
    forgetDevices(pc.history)
    const log = join(root, 'history', PROFILE, mac.engine.deviceId)
    rmSync(log, { recursive: true })
    writeFileSync(log, 'not a folder')
    await pc.engine.labelReceived(PROFILE, pc.history)
    assert.equal(pc.history.meta('labelled'), undefined)
  })

  test('a computer that never received anything has nothing to label', async () => {
    const { mac, pc } = await twoComputers()
    mac.history.visit('https://example.com/', 'Example')
    await mac.sync()
    await pc.engine.labelReceived(PROFILE, pc.history)
    assert.equal(pc.history.meta('labelled'), '1')
  })

  test('every computer reads the others’ names, not its own', async () => {
    const { root, mac, pc } = await twoComputers()
    mac.engine.writeDevice({ name: 'Anna’s MacBook', platform: 'mac' })
    pc.engine.writeDevice({ name: 'Desk', platform: 'windows' })
    assert.deepEqual([...(await pc.engine.readDevices())], [[mac.engine.deviceId, { name: 'Anna’s MacBook', platform: 'mac' }]])
    assert.deepEqual([...(await mac.engine.readDevices())], [[pc.engine.deviceId, { name: 'Desk', platform: 'windows' }]])
    assert.ok(!readFileSync(join(root, 'devices', mac.engine.deviceId)).toString('latin1').includes('MacBook'))
  })

  test('the name file is only written again when the name changes', async () => {
    const { root, mac } = await twoComputers()
    const file = join(root, 'devices', mac.engine.deviceId)
    mac.engine.writeDevice({ name: 'Mac', platform: 'mac' })
    const first = readFileSync(file)
    mac.engine.writeDevice({ name: 'Mac', platform: 'mac' })
    assert.deepEqual(readFileSync(file), first)
    mac.engine.writeDevice({ name: 'Studio', platform: 'mac' })
    assert.notDeepEqual(readFileSync(file), first)
  })

  test('a name file moved to another computer’s ID, or without a usable name, is ignored', async () => {
    const { root, keyring, mac, pc } = await twoComputers()
    pc.engine.writeDevice({ name: 'Desk', platform: 'windows' })
    renameSync(join(root, 'devices', pc.engine.deviceId), join(root, 'devices', newSyncId()))
    for (const content of ['{"name":5,"platform":"mac"}', '{"name":"  \\n "}', 'null', 'not json']) {
      const device = newSyncId()
      writeAtomic(join(root, 'devices', device), sealWith(keyring, Buffer.from(content), `devices/${device}`))
    }
    assert.equal(readdirSync(join(root, 'devices')).length, 5)
    assert.equal((await mac.engine.readDevices()).size, 0)
  })

  test('what another computer says about itself is cut to a name and a known kind', async () => {
    const { root, keyring, mac } = await twoComputers()
    const device = newSyncId()
    const said = JSON.stringify({ name: `  Very\n long ${'x'.repeat(100)}`, platform: 'toaster', extra: true })
    writeAtomic(join(root, 'devices', device), sealWith(keyring, Buffer.from(said), `devices/${device}`))
    assert.deepEqual((await mac.engine.readDevices()).get(device), { name: `Very long ${'x'.repeat(30)}`, platform: 'unknown' })
  })

  test('a computer is called its network name without the domain, until the user names it', () => {
    assert.equal(defaultDeviceName('Annas-MacBook-Pro.local'), 'Annas-MacBook-Pro')
    assert.equal(defaultDeviceName('desk.corp.example.com'), 'desk')
    assert.equal(defaultDeviceName(''), 'Computer')
    assert.equal(platformOf('darwin'), 'mac')
    assert.equal(platformOf('win32'), 'windows')
    assert.equal(platformOf('freebsd'), 'unknown')

    const dir = mkdtempSync(join(tmpdir(), 'yarc-device-'))
    const savedFile = () => JSON.parse(readFileSync(join(dir, 'device.json'), 'utf8'))
    writeFileSync(join(dir, 'device.json'), JSON.stringify({ id: 'abc' }))
    assert.equal(deviceName(dir), defaultDeviceName())
    assert.equal(saveDeviceName(dir, `  Work\tlaptop ${'x'.repeat(60)}`), `Work laptop ${'x'.repeat(28)}`)
    assert.equal(saveDeviceName(dir, '  Work laptop '), 'Work laptop')
    assert.deepEqual(savedFile(), { id: 'abc', name: 'Work laptop' })
    assert.equal(deviceName(dir), 'Work laptop')
    assert.equal(saveDeviceName(dir, '   '), defaultDeviceName())
    assert.deepEqual(savedFile(), { id: 'abc' })
  })

  test('device names travel like the other files, each owned by its device', async () => {
    const { root, mac } = await twoComputers()
    mac.engine.writeDevice({ name: 'Mac', platform: 'mac' })
    const path = `devices/${mac.engine.deviceId}`
    assert.ok(SYNC_PATH.test(path))
    assert.ok(isDeviceFile(path))
    assert.equal(ownerOf(path), mac.engine.deviceId)
    assert.ok(!SYNC_PATH.test('devices/My Laptop'))
    assert.ok((await new FolderHashes(root).list()).has(path))
    removeSyncFiles(root)
    assert.deepEqual(filesIn(root), [])
  })
})
