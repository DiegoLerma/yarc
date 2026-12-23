import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { NsisUpdater } from 'electron-updater'
import { holdsOnlyInstalled, removeInstalledDownload } from '../../src/main/update/installed-download.ts'
import { windowsInstallerName } from '../../src/main/update/release.ts'

const RUNNING = '0.4.25'

function downloadedInstaller(version: string): { cache: string; updater: NsisUpdater } {
  const folder = mkdtempSync(join(tmpdir(), 'yarc-update-'))
  const cache = join(folder, 'yarc-updater')
  mkdirSync(join(cache, 'pending'), { recursive: true })
  for (const file of ['installer.exe', 'current.blockmap', 'pending/current.blockmap', 'pending/update-info.json', `pending/${windowsInstallerName(version, 'x64')}`]) {
    writeFileSync(join(cache, file), '')
  }
  return { cache, updater: updaterCachingIn(folder) }
}

function updaterCachingIn(folder: string): NsisUpdater {
  const appUpdateConfigPath = join(folder, 'app-update.yml')
  writeFileSync(appUpdateConfigPath, 'updaterCacheDirName: yarc-updater\n')
  const nothing = (): void => undefined
  return new NsisUpdater(null, {
    version: RUNNING,
    name: 'YARC',
    isPackaged: true,
    appUpdateConfigPath,
    userDataPath: folder,
    baseCachePath: folder,
    whenReady: async () => undefined,
    relaunch: nothing,
    quit: nothing,
    onQuit: nothing
  })
}

test('the installer of the version that runs is removed; what makes the next download small stays', async () => {
  const { cache, updater } = downloadedInstaller(RUNNING)
  await removeInstalledDownload(updater, RUNNING)
  assert.deepEqual(readdirSync(join(cache, 'pending')), [])
  assert.deepEqual(readdirSync(cache).sort(), ['current.blockmap', 'installer.exe', 'pending'])
})

test('an update that still waits to be installed is kept', async () => {
  const { cache, updater } = downloadedInstaller('0.4.26')
  await removeInstalledDownload(updater, RUNNING)
  assert.deepEqual(readdirSync(join(cache, 'pending')).sort(), ['YARC-Setup-0.4.26-x64.exe', 'current.blockmap', 'update-info.json'])
})

test('a copy that never downloaded an update has nothing to remove', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'yarc-update-'))
  await removeInstalledDownload(updaterCachingIn(folder), RUNNING)
  assert.deepEqual(readdirSync(folder), ['app-update.yml'])
})

test('a download is done with once it holds no version newer than the one that runs', () => {
  assert.equal(holdsOnlyInstalled(['YARC-Setup-0.4.25-x64.exe', 'update-info.json'], RUNNING), true)
  assert.equal(holdsOnlyInstalled(['YARC-Setup-0.4.9-arm64.exe'], RUNNING), true, 'older, and the rest already deleted')
  assert.equal(holdsOnlyInstalled(['temp-YARC-Setup-0.4.24-x64.exe', 'YARC-Setup-0.4.25-x64.exe'], RUNNING), true, 'an older download that was cut off')
  assert.equal(holdsOnlyInstalled(['YARC-Setup-0.5.0-beta.1-x64.exe'], '0.5.0'), true, 'the test version of the one that runs')
})

test('a newer version, or files YARC doesn’t know, are left alone', () => {
  assert.equal(holdsOnlyInstalled(['YARC-Setup-0.4.100-x64.exe', 'update-info.json'], RUNNING), false)
  assert.equal(holdsOnlyInstalled(['YARC-Setup-0.4.25-x64.exe', 'temp-YARC-Setup-0.4.26-x64.exe'], RUNNING), false)
  assert.equal(holdsOnlyInstalled(['YARC-Setup-0.5.0-x64.exe'], '0.5.0-beta.1'), false)
  assert.equal(holdsOnlyInstalled(['Setup.exe', 'YARC-Setup-next-x64.exe', 'update-info.json'], RUNNING), false)
  assert.equal(holdsOnlyInstalled([], RUNNING), false)
})
