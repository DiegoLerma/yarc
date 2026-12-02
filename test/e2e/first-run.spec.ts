import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, dispatch, overlay, overlayKind, pageWithUrl, sidebar, state, useApp, userData } from './app'

useApp({ YARC_STARTUP_SCREENS: '1' })

/** The scan at launch looks in an empty test folder; these stand in for what it would find. */
async function findBrowsers(found: object[]) {
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.imports.found !== undefined)).toBe(true)
  await app.evaluate((_electron, found) => ((globalThis as any).arcBrowser.imports.found = found), found)
}

async function welcome() {
  await expect.poll(overlayKind).toBe('onboarding')
  return overlay()
}

const showAllAboard = () => dispatch({ type: 'overlay', mode: { kind: 'onboarding', screen: 'aboard' } })

/** What Show Me Around does once the welcome has gone. */
async function startTour() {
  await welcome()
  await dispatch({ type: 'finishOnboarding', tour: true })
}

const practiceTab = async () => {
  const practice = await pageWithUrl('yarc://practice/')
  await expect(practice.locator('h1')).toHaveText('Five things, one minute.')
  return practice
}

test('a new install is welcomed on the sea and can bring its Arc spaces aboard', async () => {
  const welcomed = await welcome()
  await expect(welcomed.locator('.hello h1')).toHaveText('Hello.')
  const arc = join(userData, 'fake-arc')
  mkdirSync(arc)
  writeFileSync(join(arc, 'StorableSidebar.json'), readFileSync('docs/fixtures/StorableSidebar.sample.json'))
  await findBrowsers([
    { id: 'arc:Profile 1', browser: 'Arc', name: 'Work', detail: '1 space', ticked: true, source: 'arc', path: arc, profile: 'Profile 1' },
    { id: 'chromium:x', browser: 'Chrome', name: '', detail: 'Bookmarks and history', ticked: false, source: 'chromium', path: join(userData, 'nothing'), profile: 'Default' }
  ])
  const spacesBefore = (await state()).spaces.map((space) => space.id)

  await welcomed.getByRole('button', { name: "Let's Go" }).click()
  await expect(welcomed.locator('.changing-ships h1')).toHaveText('Changing ships?')
  await expect(welcomed.locator('.import-card-head p')).toContainText('Arc')
  await welcomed.getByRole('button', { name: 'Bring 1 Aboard' }).click()

  await expect(welcomed.locator('.all-aboard h1')).toHaveText('All aboard.')
  await expect(welcomed.locator('.all-aboard .lead')).toContainText(/^1 space.* came over from Arc\.$/)
  await expect(welcomed.locator('.left-behind')).toBeVisible()
  await expect(welcomed.locator('.default-row')).toContainText('opens your links')
  // On a new install the import takes the place of the untouched first space.
  expect((await state()).spaces.filter((space) => !spacesBefore.includes(space.id)).map((space) => space.name)).toEqual(['Work'])
  expect((await state()).getStartedUsed).toContain('importArc')
})

test('starting fresh says so and leaves out what Arc keeps, and skipping the tour leaves the sidebar in place', async () => {
  const welcomed = await welcome()
  await findBrowsers([])
  await welcomed.getByRole('button', { name: "Let's Go" }).click()
  await expect(welcomed.locator('.import-card-note')).toContainText('No other browser found')

  await welcomed.getByRole('button', { name: 'Start Fresh' }).click()

  await expect(welcomed.locator('.all-aboard .lead')).toHaveText('A fresh start. Your first space is ready.')
  await expect(welcomed.locator('.left-behind')).toHaveCount(0)

  await welcomed.getByRole('button', { name: 'Skip the Tour' }).click()

  await expect.poll(overlayKind).toBe('none')
  await expect((await sidebar()).locator('.sidebar')).toBeVisible()
  await expect((await sidebar()).locator('.sidebar.waiting')).toHaveCount(0)
})

test('with Reduce Motion on, Show Me Around starts the tour on a practice tab that ticks off a step done out of order, while the card stays on its step until Skip this one', async () => {
  const welcomed = await welcome()
  await showAllAboard()
  await welcomed.emulateMedia({ reducedMotion: 'reduce' })

  await welcomed.getByRole('button', { name: 'Show Me Around' }).click()

  await expect.poll(overlayKind).toBe('tour')
  await expect(welcomed.locator('.tour-float h2')).toHaveText('Hide the sidebar')
  const practice = await practiceTab()
  expect(await practice.evaluate(() => 'arc' in window), 'the practice tab is a web page, without YARC’s own API').toBe(false)

  await dispatch({ type: 'command', id: 'togglePin' })

  await expect(practice.locator('.practice-progress')).toContainText('1 of 5')
  await expect(practice.locator('.practice-card li.done')).toHaveText(/Pin this tab/)
  await expect(practice.locator('.practice-card li:not(.done) kbd').first()).not.toBeEmpty()
  await expect(welcomed.locator('.tour-dots')).toHaveAttribute('aria-label', '1 of 5 done')
  await expect(welcomed.locator('.tour-float h2')).toHaveText('Hide the sidebar')

  await welcomed.getByRole('button', { name: 'Skip this one' }).click()

  await expect(welcomed.locator('.tour-float h2')).toHaveText('The command bar')
})

test('the practice tab shows the keys for every step as soon as it opens', async () => {
  await startTour()

  const practice = await practiceTab()

  await expect(practice.locator('.practice-card kbd')).toHaveCount(5)
  for (const keys of await practice.locator('.practice-card kbd').all()) await expect(keys).not.toBeEmpty()
})

test('the practice tab shows the keys again after it reloads', async () => {
  await startTour()
  const practice = await practiceTab()

  await practice.reload()

  await expect(practice.locator('.practice-card kbd')).toHaveCount(5)
  for (const keys of await practice.locator('.practice-card kbd').all()) await expect(keys).not.toBeEmpty()
})
