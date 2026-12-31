import { expect, test } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHeader } from '../../src/main/sync/crypto.ts'
import { newSyncId, SyncEngine, writeHeader } from '../../src/main/sync/engine.ts'
import type { SidebarMap } from '../../src/main/sync/sidebar-map.ts'
import type { HistorySyncStatus } from '../../src/shared/sync'
import { app, base, dispatch, openTab, overlay, scratchFolder, space, state, useApp, userData } from './app'

useApp()

const PASSWORD = 'correct horse battery staple'
const PROFILE_KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'

const sync = async (): Promise<HistorySyncStatus> => (await state()).historySync
const spaceNames = async () => (await state()).spaces.map((one) => one.name)
const pinnedUrls = async () => (await space()).pinned.flatMap((node) => (node.kind === 'tab' ? [node.savedUrl] : []))

async function joinFolder(folder: string): Promise<void> {
  await app.evaluate((_electron, path) => (globalThis as any).arcBrowser.historySync.setUpFolder(path), folder)
  await dispatch({ type: 'syncConnect', password: PASSWORD })
  await expect.poll(async () => (await sync()).state).toBe('on')
}

/** Another computer, syncing `entries` through a folder of its own. */
async function laptopSyncing(entries: (laptop: string) => SidebarMap): Promise<SyncEngine> {
  const folder = scratchFolder()
  const { header, keyring } = await createHeader(PASSWORD)
  writeHeader(folder, header)
  const laptop = new SyncEngine({ root: folder, deviceId: newSyncId(), keyring })
  laptop.writeSidebar(entries(laptop.deviceId))
  return laptop
}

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

const workOnLaptop = (laptop: string) => laptopSpace(laptop, 'laptop-work', 'Work', `${base}/from-laptop`)

async function pinHere(path: string): Promise<void> {
  await dispatch({ type: 'togglePin', id: await openTab(path) })
}

test('joining a sync brings in the spaces, pinned tabs and settings another computer syncs, and pins then go both ways with Sync Now', async () => {
  const lastSync = async () => {
    const status = await sync()
    return status.state === 'on' ? (status.lastSync ?? 0) : 0
  }
  const laptop = await laptopSyncing(workOnLaptop)

  await joinFolder(laptop.root)
  await expect.poll(spaceNames).toEqual(['Work'])
  await expect.poll(pinnedUrls).toEqual([`${base}/from-laptop`])
  expect((await state()).settings.searchEngine).toBe('duckduckgo')
  await expect.poll(lastSync, { message: 'the first sync after joining is done' }).toBeGreaterThan(0)

  await pinHere('/pinned-here')
  const before = await lastSync()
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'sync' } })
  await (await overlay()).getByRole('button', { name: 'Sync Now' }).click()
  await expect.poll(lastSync).toBeGreaterThan(before)
  await expect.poll(async () => Object.values((await laptop.readSidebars()).entries).map((entry) => (entry.value as { url?: string } | null)?.url)).toContain(`${base}/pinned-here`)

  laptop.writeSidebar({ ...workOnLaptop(laptop.deviceId), 'node/laptop-work-tab': { time: Date.now() + 1000, device: laptop.deviceId, value: null } })
  await dispatch({ type: 'syncNow' })
  await expect.poll(pinnedUrls).toEqual([`${base}/pinned-here`])
})

test('the first sync with spaces on both computers asks which are the same, then folds them together', async () => {
  // The synced space's profile is another one here than the linked space's, so the canvas's files have to move.
  await app.evaluate((_electron, key) => ((globalThis as any).arcBrowser.state.profiles[0].syncKey = key), PROFILE_KEY)
  await dispatch({ type: 'createSpace', name: 'Desk', color: '#3fa7d6' })
  await pinHere('/desk-pin')
  await app.evaluate(() => (globalThis as any).arcBrowser.runCommand('newCanvas'))
  const canvasesHere = async () => (await space()).pinned.filter((node) => node.kind === 'canvas').map((node) => node.id)
  await expect.poll(canvasesHere).toHaveLength(1)
  const [canvasId] = await canvasesHere()
  const canvasFolder = async () => join(userData, 'Profiles', (await space()).profileId, 'Canvases', canvasId)
  await expect.poll(async () => existsSync(await canvasFolder())).toBe(true)
  const deskSpace = await space()
  const deskProfile = deskSpace.profileId
  const chatHistoryFile = join(userData, 'ai-chat-history.json')
  writeFileSync(
    chatHistoryFile,
    JSON.stringify({
      version: 1,
      threads: [
        {
          id: 'desk-thread',
          spaceId: deskSpace.id,
          profileId: deskProfile,
          title: 'Desk notes',
          updatedAt: Date.now(),
          provider: 'claude',
          model: 'claude-sonnet-4-6',
          effort: 'medium',
          messages: [{ id: 'm1', role: 'user', text: 'Keep Desk chat after linking', createdAt: Date.now() }]
        },
        {
          id: 'isolated-thread',
          spaceId: deskSpace.id,
          profileId: 'foreign-profile',
          title: 'Isolated secret',
          updatedAt: Date.now() - 1000,
          provider: 'claude',
          model: 'claude-sonnet-4-6',
          effort: 'medium',
          messages: [{ id: 'm2', role: 'user', text: 'Must remain hidden', createdAt: Date.now() - 1000 }]
        }
      ]
    })
  )
  const laptop = await laptopSyncing((device) => laptopSpace(device, 'laptop-office', 'Office', `${base}/from-office`))
  await joinFolder(laptop.root)
  await expect
    .poll(async () => {
      const status = await sync()
      return status.state === 'on' && status.linking?.synced.map((one) => one.name)
    })
    .toEqual(['Office'])

  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'sync' } })
  const settings = await overlay()
  await expect(settings.locator('.set-status-title', { hasText: 'Link your spaces' })).toBeVisible()
  await expect(settings.locator('.set-link-chips'), 'nothing is linked yet: the names differ').toContainText('Office')
  await settings.getByLabel('Synced space for Desk').selectOption({ label: 'Office' })
  await expect(settings.locator('.set-link-chips')).toHaveCount(0)
  await settings.getByRole('button', { name: 'Sync Spaces', exact: true }).click()

  await expect.poll(spaceNames).toContain('Office')
  expect(await spaceNames()).not.toContain('Desk')
  await expect.poll(pinnedUrls).toEqual([`${base}/from-office`, `${base}/desk-pin`])
  expect(await canvasesHere(), 'a canvas in a linked space stays').toEqual([canvasId])
  const linkedSpace = await space()
  expect(linkedSpace.profileId, 'the linked space took the synced space’s profile').not.toBe(deskProfile)
  expect(existsSync(await canvasFolder()), 'and the canvas’s files moved with it').toBe(true)
  await expect
    .poll(() => {
      const saved = JSON.parse(readFileSync(chatHistoryFile, 'utf8')) as { threads: { id: string; spaceId: string; profileId: string }[] }
      return saved.threads.map((thread) => [thread.id, thread.spaceId, thread.profileId])
    })
    .toEqual([
      ['desk-thread', linkedSpace.id, linkedSpace.profileId],
      ['isolated-thread', linkedSpace.id, 'foreign-profile']
    ])
  await dispatch({ type: 'toggleAiChat' })
  await expect
    .poll(() => app.windows().find((page) => page.url().includes('ai-chat.html')) ?? null)
    .not.toBeNull()
  const chat = app.windows().find((page) => page.url().includes('ai-chat.html'))!
  await expect(chat.getByText('Keep Desk chat after linking')).toBeVisible()
  await expect(chat.getByText('Must remain hidden')).toHaveCount(0)
  await expect(settings.locator('.set-status.ok', { hasText: 'Spaces and history are syncing' })).toBeVisible()
})
