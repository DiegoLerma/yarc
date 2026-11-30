import { expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Action } from '../../src/shared/actions'
import type { Bend } from '../../src/shared/bends'
import { app, launchAnotherComputer, useApp } from './app'

useApp()

const PASSWORD = 'correct horse battery staple'
const scratch = mkdtempSync(join(tmpdir(), 'yarc-e2e-bends-sync-'))
let secondComputer: ElectronApplication | undefined
test.afterAll(async () => {
  await secondComputer?.close()
  rmSync(scratch, { recursive: true, force: true })
})

const dispatchOn = (computer: ElectronApplication, action: Action) => computer.evaluate((_electron, sent) => (globalThis as any).arcBrowser.dispatch(sent), action)
const syncNow = (computer: ElectronApplication) => computer.evaluate(() => (globalThis as any).arcBrowser.historySync.syncNow())
const bendsOn = (computer: ElectronApplication): Promise<Bend[]> => computer.evaluate(() => (globalThis as any).arcBrowser.bends.all())
const spaceIdsOn = (computer: ElectronApplication): Promise<string[]> => computer.evaluate(() => (globalThis as any).arcBrowser.state.spaces.map((space: { id: string }) => space.id))
const scriptStateOn = (computer: ElectronApplication, id: string): Promise<string> =>
  computer.evaluate((_electron, bendId) => {
    const bends = (globalThis as any).arcBrowser.bends
    return bends.scriptState(bends.get(bendId))
  }, id)

async function syncThrough(computer: ElectronApplication, folder: string): Promise<void> {
  await computer.evaluate((_electron, path) => (globalThis as any).arcBrowser.historySync.setUpFolder(path), folder)
  await dispatchOn(computer, { type: 'syncConnect', password: PASSWORD })
  await expect.poll(() => computer.evaluate(() => (globalThis as any).arcBrowser.historySync.status.state)).toBe('on')
}

test('a Bend made in one profile folder appears in a second synced one with its script off, and deleting it there removes it from the first', async () => {
  const folder = join(scratch, 'synced-folder')
  await syncThrough(app, folder)
  const [thisSpace] = await spaceIdsOn(app)
  await app.evaluate(
    (_electron, bend) => {
      const browser = (globalThis as any).arcBrowser
      browser.bends.put(bend)
      browser.bends.run(browser, { op: 'scriptHere', id: bend.id, on: true })
    },
    { bend: 1, id: 'calm-trailhead', name: 'Calm Trailhead', by: '', on: true, sites: ['trailhead.test'], when: { spaces: [thisSpace], appearance: 'any', frames: false, incognito: false }, look: { zoom: 110 }, zaps: [{ selector: 'aside.trending', mode: 'hide' }], css: 'article { max-width: 62ch }', script: { code: 'console.log("read me first")', runAt: 'ready', on: true }, network: ['*'], order: 1 }
  )
  expect(await scriptStateOn(app, 'calm-trailhead')).toBe('on')
  await syncNow(app)

  secondComputer = await launchAnotherComputer()
  await syncThrough(secondComputer, folder)
  await expect.poll(async () => (await bendsOn(secondComputer!)).map((bend) => bend.name)).toEqual(['Calm Trailhead'])
  const [arrived] = await bendsOn(secondComputer)
  expect(arrived).toMatchObject({ sites: ['trailhead.test'], look: { zoom: 110 }, zaps: [{ selector: 'aside.trending', mode: 'hide' }], css: 'article { max-width: 62ch }', script: { code: 'console.log("read me first")' } })
  expect(await scriptStateOn(secondComputer, 'calm-trailhead')).toBe('off')
  expect(await spaceIdsOn(secondComputer), 'its Space is the linked Space on the second computer').toContain(arrived.when.spaces[0])

  await dispatchOn(secondComputer, { type: 'bend', op: 'delete', id: 'calm-trailhead' })
  await syncNow(secondComputer)
  await expect
    .poll(async () => {
      await syncNow(app)
      return (await bendsOn(app)).length
    })
    .toBe(0)
  await syncNow(app)
  await syncNow(secondComputer)
  expect(await bendsOn(secondComputer), 'and it doesn’t come back').toEqual([])
})
