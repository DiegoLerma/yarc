import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, encryptedTheOldWay, inActiveTab, openTab, pageWithUrl, restart, space, useApp, userData } from './app'

useApp()

test('a site stays signed in after quitting, also when saving the spaces and tabs fails then', async () => {
  await openTab('/one')
  await expect.poll(() => existsSync(join(userData, 'state.json')), { message: 'the spaces and tabs are saved once' }).toBe(true)
  const temporaryFileOfTheSaveAtQuit = join(userData, 'state.json.tmp')
  mkdirSync(temporaryFileOfTheSaveAtQuit)
  await app.evaluate(async () => {
    const { wc } = (globalThis as any).arcBrowser.activeTab()
    const { cookies } = wc.session
    const noticed = new Promise((resolve) => cookies.once('changed', resolve))
    await cookies.set({ url: wc.getURL(), name: 'signed-in', value: 'yes' })
    await noticed
  })
  await restart()
  await openTab('/one')
  expect(await inActiveTab<string>('document.cookie')).toContain('signed-in=yes')
})

test('after an update from a version that saved cookies another way, a site is still signed in when its tab loads', async () => {
  await openTab('/members')
  await expect((await pageWithUrl('/members')).getByRole('heading')).toHaveText('Please sign in')
  const cookies = [{ name: 'signed-in', value: 'yes', domain: '127.0.0.1', hostOnly: true, path: '/', secure: false, httpOnly: true, session: true, sameSite: 'lax' }]
  const encrypted = await encryptedTheOldWay(JSON.stringify(cookies))
  const { profileId } = await space()
  writeFileSync(join(userData, 'Profiles', profileId, 'session-cookies.json'), JSON.stringify({ version: 1, cookies: encrypted ?? cookies }))
  await restart()
  await expect((await pageWithUrl('/members')).getByRole('heading')).toHaveText('Welcome back')
})

test('opening a tab writes no error to the log', async () => {
  await openTab('/one')
  expect(readFileSync(join(userData, 'logs', 'main.log'), 'utf8')).not.toContain('unhandled promise rejection')
})
