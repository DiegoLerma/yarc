// A new version of an extension from the store: it comes by itself, or waits until you allow what it wants more.
import { expect, test, type Page } from '@playwright/test'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { app, dispatch, extensionDir, openTab, overlay, overlayKind, pageWithUrl, restart, sidebar, space, startAgain, useApp } from './app'
import { checkForUpdates, expectVersion, ID, install, KEY, profileFolder, publish, publishHalf, timesDownloaded } from './extension-store'

useApp()

const TABS = { permissions: ['tabs'] }
const ON_BANK = { matches: ['https://bank.test/*'], js: ['page.js'] }
const EVERYWHERE = { matches: ['<all_urls>'], js: ['page.js'] }

const puzzleButton = async () => (await sidebar()).getByRole('button', { name: /^Extensions/ })
const expectDot = async () => expect(await puzzleButton()).toHaveAccessibleName('Extensions: an update is waiting')
const expectNoDot = async () => expect(await puzzleButton()).toHaveAccessibleName('Extensions')
async function openExtensionList(): Promise<Page> {
  await (await puzzleButton()).click()
  return overlay()
}
const listRow = (page: Page) => page.locator(`.popover-row[data-id="${ID}"]`)
const reviewButton = (page: Page) => page.getByRole('button', { name: 'Review the update of Tab Tidy' })
const wishes = (page: Page) => page.getByRole('group', { name: 'The new version also wants to:' })

const remove = async () => dispatch({ type: 'removeExtension', profileId: (await space()).profileId, id: ID })

async function placesOnDisk(): Promise<string[]> {
  const profile = await profileFolder()
  return ['Extensions', 'Extension Updates'].map((folder) => join(profile, folder, ID)).filter(existsSync)
}

/** The process ends in the middle of the check, as a crash or a power cut ends it. */
async function checkAndCrashAt(moment: 'the end of unpacking' | 'the move into place' | 'the start of the new version'): Promise<void> {
  const { profileId } = await space()
  await app.evaluate(
    (_electron, { profile, crashAt }) => {
      const crash = () => process.kill(process.pid, 'SIGKILL')
      const disk = process.getBuiltinModule('node:fs').promises
      const { rename } = disk
      ;(globalThis as any).arcBrowser.store.flush()
      const isMoment = (from: string) => (crashAt === 'the end of unpacking') === !from.endsWith('_0')
      if (crashAt === 'the start of the new version') (globalThis as any).arcBrowser.profiles.get(profile).session.extensions.on('extension-unloaded', crash)
      else disk.rename = async (from, to) => (isMoment(String(from)) ? void crash() : rename(from, to))
    },
    { profile: profileId, crashAt: moment }
  )
  const exited = app.waitForEvent('close')
  await checkForUpdates().catch(() => {})
  await exited
}

test('an update that wants nothing more comes by itself', async () => {
  await install('1.0', TABS)
  publish('2.0', { permissions: ['tabs', 'storage'] })
  await checkForUpdates()
  await expectVersion('2.0')
  await expectNoDot()
  await openTab(`chrome-extension://${ID}/page.html`)
  await expect(await pageWithUrl(`${ID}/page.html`)).toHaveTitle('Page 2.0, background 2.0')
  expect(readdirSync(join(await profileFolder(), 'Extensions', ID)), 'the version before it is gone').toEqual(['2.0_0'])
})

test('an update that requires what you allowed earlier comes by itself', async () => {
  await install('1.0', { optional_permissions: ['tabs'], optional_host_permissions: ['https://*/*'] })
  await app.evaluate(
    (_electron, { profile, id }) => (globalThis as any).arcBrowser.extensions.byProfile.get(profile).access.allow(id, { permissions: ['tabs'], origins: ['https://bank.test/*'] }),
    { profile: (await space()).profileId, id: ID }
  )
  publish('2.0', { ...TABS, host_permissions: ['https://bank.test/*'] })
  await checkForUpdates()
  await expectVersion('2.0')
})

test('an update that wants more waits: the version you have goes on, also after a restart, and it is downloaded once', async () => {
  await install('1.0')
  publish('2.0', TABS)
  await checkForUpdates()
  await expectVersion('1.0')
  await expectDot()
  await restart()
  await expectVersion('1.0')
  await expectDot()
  await checkForUpdates()
  await expectVersion('1.0')
  expect(timesDownloaded('2.0')).toBe(1)
})

for (const [how, before, after] of [
  ['its permission for one site becomes one for all sites', { host_permissions: ['https://bank.test/*'] }, { host_permissions: ['<all_urls>'] }],
  ['its scripts run on more sites', { content_scripts: [ON_BANK] }, { content_scripts: [ON_BANK, EVERYWHERE] }]
] as const)
  test(`an update waits when ${how}`, async () => {
    await install('1.0', before)
    publish('2.0', after)
    await checkForUpdates()
    await expectVersion('1.0')
    const list = await openExtensionList()
    await reviewButton(list).click()
    await expect(wishes(list).getByRole('listitem')).toHaveText(['read and change what you see on all sites'])
  })

test('Update in the extension list installs the version that waits', async () => {
  await install('1.0')
  publish('2.0', { permissions: ['tabs', 'downloads'] })
  await checkForUpdates()
  const list = await openExtensionList()
  await expect(listRow(list)).toContainText('Update waiting')
  await reviewButton(list).click()
  await expect(wishes(list).getByRole('listitem')).toHaveText(['see your open tabs', 'manage your downloads'])
  await wishes(list).getByRole('button', { name: 'Update' }).click()
  await expectVersion('2.0')
  await expect(listRow(list)).toHaveText('Tab Tidy')
  await expect(listRow(list), 'the keyboard stays where you were').toBeFocused()
  await expectNoDot()
  await restart()
  await expectVersion('2.0')
})

test('Not Now takes the dot away and leaves Review, until a newer version wants something else', async () => {
  await install('1.0')
  publish('2.0', TABS)
  await checkForUpdates()
  await expectDot()
  const list = await openExtensionList()
  await reviewButton(list).click()
  await wishes(list).getByRole('button', { name: 'Not Now' }).click()
  await expect(wishes(list)).toHaveCount(0)
  await expect(reviewButton(list)).toBeFocused()
  await expect(listRow(list)).toContainText('Update waiting')
  await expectNoDot()

  await restart()
  await expectVersion('1.0')
  publish('3.0', TABS)
  await checkForUpdates()
  await expectNoDot()
  await expect(reviewButton(await openExtensionList())).toBeVisible()
  expect(readdirSync(join(await profileFolder(), 'Extension Updates', ID), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)).toEqual(['3.0_0'])

  publish('4.0', { permissions: ['tabs', 'history'] })
  await checkForUpdates()
  await expectDot()
  await expectVersion('1.0')
})

test('an answer counts only for what you were shown: a newer version that wants more waits again', async () => {
  await install('1.0')
  publish('2.0', { permissions: ['tabs', 'history'] })
  await checkForUpdates()
  const { profileId } = await space()
  await dispatch({ type: 'answerExtensionUpdate', profileId, id: ID, wants: ['see your open tabs'], allowed: true })
  await expectVersion('1.0')
  await expectDot()
  await dispatch({ type: 'answerExtensionUpdate', profileId, id: ID, wants: ['see your open tabs', 'see and change your history'], allowed: true })
  await expectVersion('2.0')
})

test('Settings reviews an update as well, with the keyboard alone', async () => {
  await install('1.0')
  publish('2.0', TABS)
  await checkForUpdates()
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'extensions' } })
  const settings = await overlay()
  await reviewButton(settings).press('Enter')
  await expect(wishes(settings)).toBeFocused()
  await settings.keyboard.press('Escape')
  await expect(wishes(settings)).toHaveCount(0)
  await expect(reviewButton(settings)).toBeFocused()
  expect(await overlayKind(), 'Escape folded only the review').toBe('settings')

  await settings.keyboard.press('Enter')
  await expect(wishes(settings)).toBeFocused()
  await settings.keyboard.press('Tab')
  await expect(wishes(settings).getByRole('button', { name: 'Not Now' })).toBeFocused()
  await settings.keyboard.press('Tab')
  await settings.keyboard.press('Enter')
  await expectVersion('2.0')
  await expect(settings.getByText('Update waiting')).toHaveCount(0)
})

test('an extension you loaded from a folder of your own shows no update, also when the store has one with its name', async () => {
  await install('1.0')
  publish('2.0', TABS)
  await checkForUpdates()
  await expectDot()
  const folder = extensionDir({ 'manifest.json': { manifest_version: 3, name: 'Tab Tidy', version: '1.5', key: KEY } })
  await app.evaluate((_electron, { profile, dir }) => (globalThis as any).arcBrowser.extensions.loadUnpacked(profile, dir), { profile: (await space()).profileId, dir: folder })
  await expectNoDot()
  await checkForUpdates()
  await expectVersion('1.5')
  await expect(listRow(await openExtensionList())).toHaveText('Tab Tidy')
})

test('removing an extension forgets the update that waits', async () => {
  await install('1.0')
  publish('2.0', TABS)
  await checkForUpdates()
  await expectDot()
  await remove()
  await expectVersion(undefined)
  await expect.poll(placesOnDisk).toEqual([])
  await restart()
  await expectVersion(undefined)
})

test('removing an extension while its update comes in leaves nothing behind', async () => {
  await install('1.0')
  const download = publishHalf('2.0')
  const checked = checkForUpdates()
  await expect.poll(() => timesDownloaded('2.0')).toBe(1)
  await remove()
  await expectVersion(undefined)
  download.sendTheRest()
  await checked
  await expectVersion(undefined)
  expect(await placesOnDisk()).toEqual([])
})

test('a start after an update was cut off has the version you had, and the update waits after the next check', async () => {
  await install('1.0')
  publish('2.0', TABS)
  await checkAndCrashAt('the end of unpacking')
  await startAgain()
  await expectVersion('1.0')
  await expectNoDot()
  await checkForUpdates()
  await expectVersion('1.0')
  await expectDot()
})

for (const [moment, starts] of [
  ['the move into place', '1.0'],
  ['the start of the new version', '2.0']
] as const)
  test(`a start after a crash at ${moment} has version ${starts}, whole`, async () => {
    await install('1.0', TABS)
    publish('2.0', TABS)
    await checkAndCrashAt(moment)
    await startAgain()
    await expectVersion(starts)
    await checkForUpdates()
    await expectVersion('2.0')
  })

test('an update that can’t be loaded leaves the version you have running, also after a crash while it was tried', async () => {
  await install('1.0', { content_scripts: [ON_BANK] })
  publish('2.0', { content_scripts: [{ ...ON_BANK, js: ['missing.js'] }] })
  await checkForUpdates()
  expect(timesDownloaded('2.0')).toBe(1)
  await expectVersion('1.0')
  await checkAndCrashAt('the start of the new version')
  await startAgain()
  await expectVersion('1.0')
  expect(readdirSync(join(await profileFolder(), 'Extensions', ID))).toEqual(['1.0_0'])
})
