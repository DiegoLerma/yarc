import { expect, test, type ElectronApplication } from '@playwright/test'
import type { Action } from '../../src/shared/actions'
import type { Bend } from '../../src/shared/bends'
import { app, launchAnotherComputer, scratchFolder, useApp } from './app'

useApp()

const PASSWORD = 'correct horse battery staple'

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

/** Makes a Bend with its script switched on here, and syncs it to another computer, where it has arrived when this returns. */
async function bendSyncedToAnotherComputer(): Promise<ElectronApplication> {
  const folder = scratchFolder()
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

  const otherComputer = await launchAnotherComputer()
  await syncThrough(otherComputer, folder)
  await expect.poll(async () => (await bendsOn(otherComputer)).map((bend) => bend.name)).toEqual(['Calm Trailhead'])
  return otherComputer
}

test('a Bend synced to another computer arrives there whole with its script off, and deleting it there deletes it here too, for good', async () => {
  const otherComputer = await bendSyncedToAnotherComputer()

  const [arrived] = await bendsOn(otherComputer)

  expect(arrived).toMatchObject({ sites: ['trailhead.test'], look: { zoom: 110 }, zaps: [{ selector: 'aside.trending', mode: 'hide' }], css: 'article { max-width: 62ch }', script: { code: 'console.log("read me first")' } })
  expect(await scriptStateOn(otherComputer, 'calm-trailhead')).toBe('off')
  expect(await spaceIdsOn(otherComputer), 'its Space is the linked Space on the other computer').toContain(arrived.when.spaces[0])

  await dispatchOn(otherComputer, { type: 'bend', op: 'delete', id: 'calm-trailhead' })
  await syncNow(otherComputer)

  await expect
    .poll(async () => {
      await syncNow(app)
      return (await bendsOn(app)).length
    })
    .toBe(0)
  await syncNow(app)
  await syncNow(otherComputer)
  expect(await bendsOn(otherComputer), 'it doesn’t come back').toEqual([])
})
