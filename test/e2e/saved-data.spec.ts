import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, inActiveTab, openTab, restart, useApp, userData } from './app'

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

test('opening a tab writes no error to the log', async () => {
  await openTab('/one')
  expect(readFileSync(join(userData, 'logs', 'main.log'), 'utf8')).not.toContain('unhandled promise rejection')
})
