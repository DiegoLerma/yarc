import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHeader } from '../../src/main/sync/crypto.ts'
import { newSyncId, SyncEngine, writeHeader } from '../../src/main/sync/engine.ts'
import type { SidebarMap } from '../../src/main/sync/sidebar-map.ts'
import type { HistorySyncStatus } from '../../src/shared/sync'
import { app, base, dispatch, pageWithUrl, space, state, useApp, userData } from './app'

useApp()

const PASSWORD = 'correct horse battery staple'
const scratch = mkdtempSync(join(tmpdir(), 'yarc-e2e-spaces-'))
test.afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const sync = async (): Promise<HistorySyncStatus> => (await state()).historySync
const syncNow = () => app.evaluate(() => (globalThis as any).arcBrowser.historySync.passSoon())
const spaceNames = async () => (await state()).spaces.map((one) => one.name)
const pinnedUrls = async () => (await space()).pinned.flatMap((node) => (node.kind === 'tab' ? [node.savedUrl] : []))

async function joinFolder(folder: string): Promise<void> {
  await app.evaluate((_electron, path) => (globalThis as any).arcBrowser.historySync.setUpFolder(path), folder)
  await dispatch({ type: 'syncConnect', password: PASSWORD })
  await expect.poll(async () => (await sync()).state).toBe('on')
}

/** A folder another computer already syncs a space through. */
async function folderFromLaptop(folder: string, entries: (laptop: string) => SidebarMap) {
  mkdirSync(folder, { recursive: true })
  const { header, keyring } = await createHeader(PASSWORD)
  writeHeader(folder, header)
  const laptop = new SyncEngine({ root: folder, deviceId: newSyncId(), keyring })
  laptop.writeSidebar(entries(laptop.deviceId))
  return laptop
}

const PROFILE_KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'

const laptopSpace = (laptop: string, id: string, name: string, url: string): SidebarMap => {
  const entry = (value: unknown) => ({ time: Date.now() - 60_000, device: laptop, value })
  return {
    [`profile/${PROFILE_KEY}`]: entry({ name: 'Default' }),
    spaces: entry([id]),
    [`space/${id}`]: entry({ name, emoji: null, color: '#4a6cf7', color2: null, appearance: null, profile: PROFILE_KEY }),
    [`children/${id}`]: entry([`${id}-tab`]),
    [`node/${id}-tab`]: entry({ kind: 'tab', parent: id, url, title: null }),
    'setting/searchEngine': entry('duckduckgo')
  }
}

test('a new install takes the spaces, pinned tabs and settings another computer syncs, and sends back what it pins', async () => {
  const folder = join(scratch, 'first')
  const laptop = await folderFromLaptop(folder, (device) => laptopSpace(device, 'laptop-work', 'Work', `${base}/from-laptop`))
  await joinFolder(folder)
  await expect.poll(spaceNames).toEqual(['Work'])
  await expect.poll(pinnedUrls).toEqual([`${base}/from-laptop`])
  expect((await state()).settings.searchEngine).toBe('duckduckgo')

  await dispatch({ type: 'open', url: `${base}/pinned-here`, where: 'tab' })
  await dispatch({ type: 'togglePin', id: (await space()).today[0].id })
  await syncNow()
  await expect
    .poll(async () => Object.values((await laptop.readSidebars()).entries).map((entry) => (entry.value as { url?: string } | null)?.url))
    .toContain(`${base}/pinned-here`)

  laptop.writeSidebar({
    ...laptopSpace(laptop.deviceId, 'laptop-work', 'Work', `${base}/from-laptop`),
    'node/laptop-work-tab': { time: Date.now() + 1000, device: laptop.deviceId, value: null }
  })
  await syncNow()
  await expect.poll(pinnedUrls).toEqual([`${base}/pinned-here`])
})

test('the first sync with spaces on both computers asks which are the same, then folds them together', async () => {
  await dispatch({ type: 'syncOff' })
  // The synced space's profile is another one here than the linked space's, so the canvas's files have to move.
  await app.evaluate((_electron, key) => {
    const profiles = (globalThis as any).arcBrowser.state.profiles
    if (!profiles.some((profile: { syncKey?: string }) => profile.syncKey === key)) profiles[0].syncKey = key
  }, PROFILE_KEY)
  await dispatch({ type: 'createSpace', name: 'Desk', color: '#3fa7d6' })
  await dispatch({ type: 'open', url: `${base}/desk-pin`, where: 'tab' })
  await dispatch({ type: 'togglePin', id: (await space()).today[0].id })
  await expect.poll(pinnedUrls).toEqual([`${base}/desk-pin`])
  const folder = join(scratch, 'second')
  await folderFromLaptop(folder, (device) => laptopSpace(device, 'laptop-office', 'Office', `${base}/from-office`))
  await app.evaluate(() => (globalThis as any).arcBrowser.runCommand('newCanvas'))
  const canvasesHere = async () => (await space()).pinned.filter((node) => node.kind === 'canvas').map((node) => node.id)
  await expect.poll(canvasesHere).toHaveLength(1)
  const [canvasId] = await canvasesHere()
  const canvasFolder = async () => join(userData, 'Profiles', (await space()).profileId, 'Canvases', canvasId)
  await expect.poll(async () => existsSync(await canvasFolder())).toBe(true)
  const deskProfile = (await space()).profileId
  await joinFolder(folder)
  await expect.poll(async () => { const status = await sync(); return status.state === 'on' && status.linking?.synced.map((one) => one.name) }).toEqual(['Office'])

  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'sync' } })
  const overlay = await pageWithUrl('overlay.html')
  await expect(overlay.locator('.set-status-title', { hasText: 'Link your spaces' })).toHaveCount(1)
  await expect(overlay.locator('.set-link-chips'), 'nothing is linked yet: the names differ').toContainText('Office')
  await overlay.getByLabel('Synced space for Desk').selectOption({ label: 'Office' })
  await expect(overlay.locator('.set-link-chips')).toHaveCount(0)
  await overlay.getByRole('button', { name: 'Sync Spaces', exact: true }).click()
  await expect.poll(spaceNames).toContain('Office')
  expect(await spaceNames()).not.toContain('Desk')
  await expect.poll(pinnedUrls).toEqual([`${base}/from-office`, `${base}/desk-pin`])
  expect(await canvasesHere(), 'a canvas in a linked space stays').toEqual([canvasId])
  expect((await space()).profileId, 'the linked space took the synced space’s profile').not.toBe(deskProfile)
  expect(existsSync(await canvasFolder()), 'and the canvas’s files moved with it').toBe(true)
  await expect(overlay.locator('.set-status.ok', { hasText: 'Spaces and history are syncing' })).toHaveCount(1)
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
})

test('Sync Now in Settings syncs right away', async () => {
  if ((await sync()).state !== 'on') await joinFolder((await folderFromLaptop(join(scratch, 'third'), () => ({}))).root)
  const before = await sync()
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'sync' } })
  const overlay = await pageWithUrl('overlay.html')
  await overlay.getByRole('button', { name: 'Sync Now' }).click()
  await expect.poll(async () => { const status = await sync(); return status.state === 'on' && before.state === 'on' && (status.lastSync ?? 0) > (before.lastSync ?? 0) }).toBe(true)
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
})
