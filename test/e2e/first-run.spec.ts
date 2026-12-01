import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, dispatch, overlayKind, pageWithUrl, restartFresh, state, useApp, userData } from './app'

useApp()

const welcome = { YARC_STARTUP_SCREENS: '1' }

/** The scan at launch looks in an empty test folder; these stand in for what it would find. */
async function findBrowsers(found: object[]) {
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.imports.found !== undefined)).toBe(true)
  await app.evaluate((_electron, found) => ((globalThis as any).arcBrowser.imports.found = found), found)
}

test('a new install is welcomed on the sea, brings Arc aboard, and skipping the tour leaves the sidebar in place', async () => {
  await restartFresh(welcome)
  const overlay = await pageWithUrl('overlay.html')
  await expect.poll(overlayKind).toBe('onboarding')
  await expect(overlay.locator('.hello h1')).toHaveText('Hello.')

  const arc = join(userData, 'fake-arc')
  mkdirSync(arc)
  writeFileSync(join(arc, 'StorableSidebar.json'), readFileSync('docs/fixtures/StorableSidebar.sample.json'))
  await findBrowsers([
    { id: 'arc:Profile 1', browser: 'Arc', name: 'Work', detail: '1 space', ticked: true, source: 'arc', path: arc, profile: 'Profile 1' },
    { id: 'chromium:x', browser: 'Chrome', name: '', detail: 'Bookmarks and history', ticked: false, source: 'chromium', path: join(userData, 'nothing'), profile: 'Default' }
  ])
  const spacesBefore = (await state()).spaces.map((space) => space.id)

  await overlay.getByRole('button', { name: "Let's Go" }).click()
  await expect(overlay.locator('.changing-ships h1')).toHaveText('Changing ships?')
  await expect(overlay.locator('.import-card-head p')).toContainText('Arc')
  await overlay.getByRole('button', { name: 'Bring 1 Aboard' }).click()

  await expect(overlay.locator('.all-aboard h1')).toHaveText('All aboard.')
  await expect(overlay.locator('.all-aboard .lead')).toContainText(/^1 space.* came over from Arc\.$/)
  await expect(overlay.locator('.left-behind')).toBeVisible()
  await expect(overlay.locator('.default-row')).toContainText('opens your links')
  // On a new install the import takes the place of the untouched first space.
  expect((await state()).spaces.filter((space) => !spacesBefore.includes(space.id)).map((space) => space.name)).toEqual(['Work'])
  expect((await state()).getStartedUsed).toContain('importArc')

  await overlay.getByRole('button', { name: 'Skip the Tour' }).click()
  await expect.poll(overlayKind).toBe('none')
  const sidebar = await pageWithUrl('index.html')
  await expect(sidebar.locator('.sidebar')).toBeVisible()
  await expect(sidebar.locator('.sidebar.waiting')).toHaveCount(0)
})

test('starting fresh says so, leaves out what Arc keeps, and Show Me Around starts the tour on a practice tab, also with Reduce Motion', async () => {
  await restartFresh(welcome)
  const overlay = await pageWithUrl('overlay.html')
  await expect.poll(overlayKind).toBe('onboarding')
  await findBrowsers([])

  await overlay.getByRole('button', { name: "Let's Go" }).click()
  await expect(overlay.locator('.import-card-note')).toContainText('No other browser found')
  await overlay.getByRole('button', { name: 'Start Fresh' }).click()

  await expect(overlay.locator('.all-aboard .lead')).toHaveText('A fresh start. Your first space is ready.')
  await expect(overlay.locator('.left-behind')).toHaveCount(0)
  await overlay.emulateMedia({ reducedMotion: 'reduce' })
  await overlay.getByRole('button', { name: 'Show Me Around' }).click()
  await expect.poll(overlayKind).toBe('tour')
  await expect(overlay.locator('.tour-float h2')).toHaveText('Hide the sidebar')

  const practice = await pageWithUrl('yarc://practice/')
  await expect(practice.locator('h1')).toHaveText('Five things, one minute.')
  await expect(practice.locator('.practice-card li').first().locator('kbd')).not.toBeEmpty()
  expect(await practice.evaluate(() => 'arc' in window)).toBe(false)
  await dispatch({ type: 'command', id: 'togglePin' })
  await expect(practice.locator('.practice-progress')).toContainText('1 of 5')
  await expect(practice.locator('.practice-card li.done')).toHaveText(/Pin this tab/)
  await expect(overlay.locator('.tour-float h2')).toHaveText('Hide the sidebar')
  await overlay.getByRole('button', { name: 'Skip this one' }).click()
  await expect(overlay.locator('.tour-float h2')).toHaveText('The command bar')
  await dispatch({ type: 'endTour' })
})
