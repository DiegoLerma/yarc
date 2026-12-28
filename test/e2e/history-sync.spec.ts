import { expect, test, type Page } from '@playwright/test'
import { createSocket } from 'node:dgram'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { createHeader, unlockHeader } from '../../src/main/sync/crypto.ts'
import { newSyncId, readHeader, writeAtomic, writeHeader } from '../../src/main/sync/engine.ts'
import { chunkContext, decodeChunk, encodeChunk } from '../../src/main/sync/log.ts'
import type { HistorySyncStatus, SyncRecord } from '../../src/shared/sync'
import { app, base, dispatch, encryptedTheOldWay, openTab, overlay, restart, scratchFolder, state, useApp, userData } from './app'

useApp()

const SERVER_USER = 'yarc-test'
const SERVER_PASSWORD = 'only-for-this-test-server'
const SYNC_PASSWORD = 'correct horse battery staple'
const NEARBY_BEACON_PORT = 47391

let server: Server
let serverUrl = ''
/** What the WebDAV server serves: a new folder for every test, so no test finds a sync another one left there. */
let serverFolder = ''
let serverSyncFolder = ''

const bodyOf = async (request: IncomingMessage): Promise<Buffer> => {
  const pieces: Buffer[] = []
  for await (const piece of request) pieces.push(piece as Buffer)
  return Buffer.concat(pieces)
}

const davEntry = (href: string, file: string): string => {
  const info = statSync(file)
  const folder = info.isDirectory()
  return (
    `<d:response><d:href>${encodeURI(folder && !href.endsWith('/') ? `${href}/` : href)}</d:href><d:propstat><d:prop>` +
    `<d:resourcetype>${folder ? '<d:collection/>' : ''}</d:resourcetype><d:getetag>"${info.mtimeMs}-${info.size}"</d:getetag>` +
    `</d:prop></d:propstat></d:response>`
  )
}

/** A WebDAV server over a folder: just what a sync store asks of one. */
async function startWebDavServer(): Promise<void> {
  const signedIn = `Basic ${Buffer.from(`${SERVER_USER}:${SERVER_PASSWORD}`).toString('base64')}`
  server = createServer(async (request, response) => {
    const answer = (status: number, body: string | Buffer = '') => response.writeHead(status).end(body)
    if (request.headers.authorization !== signedIn) return answer(401)
    const href = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname)
    const file = join(serverFolder, href)
    const there = existsSync(file)
    switch (request.method) {
      case 'PROPFIND': {
        if (!there) return answer(404)
        const children = request.headers.depth !== '0' && statSync(file).isDirectory() ? readdirSync(file) : []
        const entries = [davEntry(href, file), ...children.map((name) => davEntry(`${href.replace(/\/$/, '')}/${name}`, join(file, name)))]
        return answer(207, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${entries.join('')}</d:multistatus>`)
      }
      case 'MKCOL':
        if (there) return answer(405)
        if (!existsSync(dirname(file))) return answer(409)
        mkdirSync(file)
        return answer(201)
      case 'PUT':
        if (!existsSync(dirname(file))) return answer(409)
        writeFileSync(file, await bodyOf(request))
        return answer(201)
      case 'GET':
        return there ? answer(200, readFileSync(file)) : answer(404)
      case 'DELETE':
        if (!there) return answer(404)
        rmSync(file, { recursive: true })
        return answer(204)
      default:
        return answer(405)
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/dav/`
}

test.beforeAll(startWebDavServer)
test.beforeEach(() => {
  serverFolder = scratchFolder()
  mkdirSync(join(serverFolder, 'dav'))
  serverSyncFolder = join(serverFolder, 'dav', 'YARC Sync')
})
test.afterAll(() => {
  server?.closeAllConnections()
  server?.close()
})

const sync = async (): Promise<HistorySyncStatus> => (await state()).historySync
const syncState = async () => (await sync()).state
const historyHere = () =>
  app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    return browser.profiles.history(browser.space.profileId).recent(100).map((visit: { url: string }) => visit.url) as string[]
  })
const syncKeyOfThisProfile = async () => {
  const current = await state()
  const profileId = current.spaces.find((candidate) => candidate.id === current.activeSpaceId)!.profileId
  return current.profiles.find((profile) => profile.id === profileId)!.syncKey!
}

const filesIn = (folder: string): string[] =>
  existsSync(folder) ? readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((path) => statSync(join(folder, path)).isFile()) : []

const keyringOf = async (syncFolder: string, password = SYNC_PASSWORD) => (await unlockHeader((await readHeader(syncFolder))!, password)).keyring

/** Every page visit in a sync folder, read the way another computer with the password would. */
async function visitsIn(syncFolder: string, password = SYNC_PASSWORD): Promise<string[]> {
  const keyring = await keyringOf(syncFolder, password)
  return filesIn(join(syncFolder, 'history')).flatMap((path) => {
    const [profileKey, device] = path.split(/[\\/]/)
    const { records } = decodeChunk(readFileSync(join(syncFolder, 'history', path)), keyring, chunkContext(profileKey, device))
    return records.flatMap((record) => (record.kind === 'visit' ? [record.url] : []))
  })
}

/** Turns sync on through the test's WebDAV server, without going through Settings. */
async function syncThroughServer(): Promise<void> {
  await dispatch({ type: 'syncServer', url: serverUrl, username: SERVER_USER, password: SERVER_PASSWORD })
  await dispatch({ type: 'syncConnect', password: SYNC_PASSWORD })
  await expect.poll(syncState).toBe('on')
  // A pass is what copies the new sync up to the server.
  await dispatch({ type: 'syncNow' })
}

/** A folder holding a sync another computer started with `password`. */
async function folderSyncedElsewhere(password = SYNC_PASSWORD): Promise<string> {
  const folder = scratchFolder()
  writeHeader(folder, (await createHeader(password)).header)
  return folder
}

const chooseFolder = (folder: string) => app.evaluate((_electron, path) => (globalThis as any).arcBrowser.historySync.setUpFolder(path), folder)

async function openSyncSettings(): Promise<Page> {
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'sync' } })
  return overlay()
}

async function signInToServer(settings: Page, serverPassword: string): Promise<void> {
  await settings.getByRole('button', { name: /^Your own server/ }).click()
  await settings.getByLabel('Server address').fill(serverUrl)
  await settings.getByLabel('Server user name').fill(SERVER_USER)
  await settings.getByLabel('Server password').fill(serverPassword)
  await settings.getByRole('button', { name: 'Connect', exact: true }).click()
}

async function startNearbySync(password: string): Promise<void> {
  await dispatch({ type: 'syncNearby' })
  await dispatch({ type: 'syncConnect', password, create: true })
}

test('Settings offers your own server and no cloud drive this build can’t sign in to, and a server that refuses the password turns nothing on', async () => {
  const settings = await openSyncSettings()
  await expect(settings.getByRole('button', { name: /^Your own server/ })).toBeVisible()
  await expect(settings.getByRole('button', { name: /^Google Drive/ })).toHaveCount(0)

  await signInToServer(settings, 'not the server password')

  await expect(settings.locator('.set-note.warn')).toContainText('refused the user name or password')
  expect(await syncState()).toBe('off')
})

test('sync through your own server is set up in Settings with a new sync password, then sends history there encrypted and brings in visits from other computers', async () => {
  const settings = await openSyncSettings()
  await signInToServer(settings, SERVER_PASSWORD)
  await expect(settings.getByText('No YARC sync there yet')).toBeVisible()
  const turnOn = settings.getByRole('button', { name: 'Turn On Sync' })
  await expect(turnOn, 'an empty password has to be asked for').toBeDisabled()
  await settings.getByLabel('Sync password', { exact: true }).fill(SYNC_PASSWORD)
  await settings.getByLabel('Sync password again').fill(SYNC_PASSWORD)
  await turnOn.click()
  await expect.poll(syncState).toBe('on')
  await expect(settings.locator('.set-status.ok', { hasText: 'Spaces and history are syncing' })).toBeVisible()

  await openTab('/secret-recipe')
  await expect.poll(historyHere).toContain(`${base}/secret-recipe`)
  await dispatch({ type: 'syncNow' })
  const onServer = filesIn(serverSyncFolder)
  expect(onServer).toContain('sync.json')
  for (const path of onServer) {
    expect(path, 'file names say nothing').toMatch(/^(sync\.json|(profiles|devices|sidebar|history)([\\/][0-9a-f]{16,64})+)$/)
    expect(readFileSync(join(serverSyncFolder, path)).includes('secret-recipe'), `${path} is readable without the password`).toBe(false)
  }
  expect(await visitsIn(serverSyncFolder)).toContain(`${base}/secret-recipe`)

  const otherComputer = newSyncId()
  const profileKey = await syncKeyOfThisProfile()
  const visit: SyncRecord = { kind: 'visit', seq: 1, url: 'https://example.com/from-the-laptop', title: 'From the laptop', time: Date.now() }
  writeAtomic(
    join(serverSyncFolder, 'history', profileKey, otherComputer, newSyncId()),
    encodeChunk({ first: 1, last: 1, records: [visit] }, await keyringOf(serverSyncFolder), chunkContext(profileKey, otherComputer))
  )
  await dispatch({ type: 'syncNow' })
  await expect.poll(historyHere).toContain('https://example.com/from-the-laptop')
})

test('sync through your own server carries on after a restart without asking for either password', async () => {
  await syncThroughServer()

  await restart()

  await expect.poll(syncState).toBe('on')
  expect(await sync()).toMatchObject({ state: 'on', location: { kind: 'server' } })
})

test('after an update from a version that saved the sync key another way, sync carries on without asking for a password', async () => {
  await syncThroughServer()
  const file = join(userData, 'Sync', 'key.json')
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { protected: string; data: string }
  const key = saved.protected === 'none' ? saved.data : await app.evaluate(async ({ safeStorage }, data) => (await safeStorage.decryptStringAsync(Buffer.from(data, 'base64'))).result, saved.data)
  const encrypted = await encryptedTheOldWay(key)
  writeFileSync(file, JSON.stringify(encrypted ? { protected: 'safeStorage', data: encrypted } : { protected: 'none', data: key }))

  await restart()

  await expect.poll(syncState).toBe('on')
})

test('joining a synced folder with the wrong password syncs nothing until the right one is given, and sync pauses while the folder’s sync.json is missing', async () => {
  const folder = await folderSyncedElsewhere()
  await chooseFolder(folder)
  expect(await sync()).toMatchObject({ state: 'setup', existing: true })

  await dispatch({ type: 'syncConnect', password: 'not the sync password' })
  expect(await sync()).toMatchObject({ state: 'setup', error: 'Wrong password. Nothing was synced.' })
  await dispatch({ type: 'syncConnect', password: SYNC_PASSWORD })
  await expect.poll(syncState).toBe('on')

  // As when iCloud Drive evicts the file, or the drive it's on is unplugged.
  renameSync(join(folder, 'sync.json'), join(folder, 'sync.json.away'))
  await dispatch({ type: 'syncNow' })
  expect(await sync()).toMatchObject({ state: 'locked', reason: 'missing-folder' })
  const settings = await openSyncSettings()
  await expect(settings.locator('.set-status.paused')).toContainText('Sync resumes once it’s back')
  await expect(settings.getByLabel('Sync password', { exact: true })).toHaveCount(0)

  renameSync(join(folder, 'sync.json.away'), join(folder, 'sync.json'))
  // The app retries by itself once a minute; don't wait for that here.
  await app.evaluate(() => (globalThis as any).arcBrowser.historySync.restoreThenPass(() => true))
  await expect.poll(syncState).toBe('on')
})

test('starting over after a forgotten password replaces the sync in the folder, and sends history again', async () => {
  const folder = await folderSyncedElsewhere('the forgotten password')
  const before = (await readHeader(folder))!.folderId
  await openTab('/secret-recipe')
  await expect.poll(historyHere).toContain(`${base}/secret-recipe`)
  await chooseFolder(folder)
  const settings = await openSyncSettings()
  await expect(settings.locator('.set-callout')).toContainText('A sync was found in the sync folder')

  await settings.getByRole('button', { name: 'Forgot the password?' }).click()
  const startOver = settings.locator('form', { has: settings.getByRole('button', { name: 'Start Over Here' }) })
  await startOver.getByLabel('Sync password', { exact: true }).fill('a brand new password')
  await startOver.getByLabel('Sync password again').fill('a brand new password')
  await startOver.getByRole('button', { name: 'Start Over Here' }).click()

  await expect.poll(syncState).toBe('on')
  expect((await readHeader(folder))!.folderId).not.toBe(before)
  await dispatch({ type: 'syncNow' })
  expect(await visitsIn(folder, 'a brand new password')).toContain(`${base}/secret-recipe`)
})

test('nearby sync shrugs off junk from the local network, and can be started over with a new password', async () => {
  await startNearbySync('the first nearby password')
  expect(await syncState()).toBe('on')
  await app.evaluate(() => {
    const seen = globalThis as { uncaughtInMain?: number }
    seen.uncaughtInMain = 0
    process.on('uncaughtExceptionMonitor', () => seen.uncaughtInMain!++)
  })
  const nearbyPort = await app.evaluate(() => (globalThis as any).arcBrowser.historySync.nearby.port as number)

  // Beacons go first: once the app has closed the connections below, it has read these too.
  const beacons = createSocket('udp4')
  for (const junk of ['null', '[]', '{"app":"yarc-sync","v":1}', 'not json']) await new Promise((resolve) => beacons.send(junk, NEARBY_BEACON_PORT, '127.0.0.1', resolve))
  beacons.close()
  for (const junk of ['null', '{"version":1,"group":7}', '{}']) {
    const frame = Buffer.concat([Buffer.alloc(4), Buffer.from(junk)])
    frame.writeUInt32BE(frame.length - 4)
    const connection = connect({ host: '127.0.0.1', port: nearbyPort })
    connection.on('error', () => {})
    connection.write(frame)
    await new Promise((resolve) => connection.once('close', resolve))
  }
  expect(await app.evaluate(() => (globalThis as { uncaughtInMain?: number }).uncaughtInMain)).toBe(0)
  expect(await sync()).toMatchObject({ state: 'on', location: { kind: 'nearby' } })

  await dispatch({ type: 'syncOff' })
  await startNearbySync('a different nearby password')
  expect(await sync()).toMatchObject({ state: 'on', location: { kind: 'nearby' } })
})
