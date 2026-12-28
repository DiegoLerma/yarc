import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { app, base, dispatch, overlay, overlayKind, pageWithUrl, sidebar, space, state, useApp, userData } from './app'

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

test('a new install opens on the harbour at night and can bring its Arc spaces aboard by sunrise', async () => {
  const welcomed = await welcome()
  await expect(welcomed.locator('.hello h1')).toHaveText('Hello.')
  const captain = welcomed.locator('.harbour-captain')
  await expect(captain).toHaveAttribute('data-pose', 'rest')
  await expect.poll(() => captain.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  await expect(welcomed.locator('.harbour-moon')).toBeVisible()
  await expect(welcomed.locator('.harbour-polaris')).toBeVisible()
  await expect(welcomed.locator('.harbour-boat[data-underway="false"]')).toHaveCount(3)
  await expect(welcomed.locator('.harbour-details')).not.toHaveAttribute('data-moving')
  expect((await state()).seaMoving).toBe(false)
  const arc = join(userData, 'fake-arc')
  mkdirSync(arc)
  writeFileSync(join(arc, 'StorableSidebar.json'), readFileSync('docs/fixtures/StorableSidebar.sample.json'))
  await findBrowsers([
    { id: 'arc:Profile 1', browser: 'Arc', name: 'Work', detail: '1 space', ticked: true, source: 'arc', path: arc, profile: 'Profile 1' },
    { id: 'chromium:x', browser: 'Chrome', name: '', detail: 'Bookmarks and history', ticked: false, source: 'chromium', path: join(userData, 'nothing'), profile: 'Default' }
  ])
  const spacesBefore = (await state()).spaces.map((space) => space.id)

  await expect(welcomed.getByRole('button', { name: "Let's Go" })).toBeFocused()
  await welcomed.keyboard.press('Enter')
  await expect(welcomed.locator('.changing-ships h1')).toHaveText('Changing ships?')
  await expect(captain).toBeVisible()
  await expect(welcomed.locator('.import-card-head p')).toContainText('Arc')
  await welcomed.getByRole('button', { name: 'Bring 1 Aboard' }).click()

  await expect(welcomed.locator('.all-aboard h1')).toHaveText('All aboard.')
  await expect(welcomed.locator('.harbour-sun')).toBeVisible()
  await expect(captain).toHaveAttribute('data-pose', 'watch')
  await expect(welcomed.locator('.harbour-wake').first()).toBeVisible()
  await expect(welcomed.locator('.all-aboard .lead')).toContainText(/^1 space.* came over from Arc\.$/)
  await expect(welcomed.locator('.left-behind')).toBeVisible()
  const how = welcomed.locator('.left-behind summary')
  await how.press('Enter')
  await expect(welcomed.locator('.left-behind details p')).toBeVisible()
  await how.press('Enter')
  await expect(welcomed.locator('.left-behind details p')).toBeHidden()
  const defaultBrowser = await app.evaluate(({ app: electronApp }) => electronApp.getApplicationNameForProtocol('https://').replace(/\.app$/i, ''))
  await expect(welcomed.locator('.default-row')).toContainText(defaultBrowser ? `${defaultBrowser} still opens your links.` : 'Another browser opens your links.')
  // On a new install the import takes the place of the untouched first space.
  expect((await state()).spaces.filter((space) => !spacesBefore.includes(space.id)).map((space) => space.name)).toEqual(['Work'])
  expect((await state()).getStartedUsed).toContain('importArc')
})

test('the welcome says only what really came over, and how to get the history it couldn’t read', async () => {
  const welcomed = await welcome()
  const chrome = join(userData, 'fake-chrome')
  mkdirSync(chrome)
  writeFileSync(join(chrome, 'Bookmarks'), JSON.stringify({ roots: { bookmark_bar: { children: [{ type: 'url', name: 'Docs', url: `${base}/docs` }] } } }))
  writeFileSync(join(chrome, 'History'), 'not a database')
  const edge = join(userData, 'fake-edge')
  mkdirSync(edge)
  const history = new DatabaseSync(join(edge, 'History'))
  history.exec('CREATE TABLE urls (id INTEGER, url TEXT, title TEXT); CREATE TABLE visits (url INTEGER, visit_time INTEGER, transition INTEGER)')
  history.exec(`INSERT INTO urls VALUES (1, '${base}/visited', 'Visited'); INSERT INTO visits VALUES (1, 13400000000000000, 0)`)
  history.close()
  await findBrowsers([
    { id: 'arc:gone', browser: 'Arc', name: '', detail: '1 space', ticked: true, source: 'arc', path: join(userData, 'no-arc'), profile: 'Default' },
    { id: 'chromium:fake', browser: 'Chrome', name: '', detail: 'Bookmarks and history', ticked: true, source: 'chromium', path: chrome, profile: 'Default' },
    { id: 'chromium:edge', browser: 'Edge', name: '', detail: 'Bookmarks and history', ticked: true, source: 'chromium', path: edge, profile: 'Default' }
  ])
  await welcomed.getByRole('button', { name: "Let's Go" }).click()

  await welcomed.getByRole('button', { name: 'Bring 3 Aboard' }).click()

  await expect(welcomed.locator('.all-aboard .lead')).toHaveText('2 spaces, 1 pinned tab and your history came over from Chrome and Edge.')
  await expect(welcomed.locator('.all-aboard .onboarding-small')).toHaveText([
    'Arc couldn’t be imported. Quit Arc, then try again in Settings › Import & Export.',
    'Chrome’s history couldn’t be read. Quit Chrome, then import it again in Settings › Import & Export.'
  ])
  await expect(welcomed.locator('.left-behind')).toHaveCount(0)
})

test('starting fresh says so and leaves out what Arc keeps, and skipping the tour leaves the sidebar in place', async () => {
  const welcomed = await welcome()
  await findBrowsers([])
  await welcomed.getByRole('button', { name: "Let's Go" }).click()
  await expect(welcomed.locator('.import-card-note')).toContainText('No other browser found')
  await expect(welcomed.locator('.import-card button')).toHaveCount(1)

  await welcomed.getByRole('button', { name: 'Start Fresh' }).click()

  await expect(welcomed.locator('.all-aboard .lead')).toHaveText('A fresh start. Your first space is ready.')
  await expect(welcomed.locator('.left-behind')).toHaveCount(0)

  await welcomed.getByRole('button', { name: 'Skip the Tour' }).click()

  await expect.poll(overlayKind).toBe('none')
  await expect((await sidebar()).locator('.sidebar')).toBeVisible()
  await expect((await sidebar()).locator('.sidebar.waiting')).toHaveCount(0)
  await expect((await sidebar()).locator('.harbour-captain')).toBeVisible()
  expect((await state()).getStartedUsed, 'the command bar doesn’t ask again about what the welcome asked').toEqual(['importArc', 'tour'])
})

test('leaving the welcome with Escape before it asked anything keeps its questions for the command bar', async () => {
  const welcomed = await welcome()
  await expect(welcomed.getByRole('button', { name: "Let's Go" })).toBeFocused()

  await app.evaluate(() => (globalThis as any).arcBrowser.window.overlay.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }))

  await expect.poll(overlayKind).toBe('none')
  expect((await state()).getStartedUsed).toBeUndefined()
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

  await welcomed.getByRole('button', { name: 'Skip This One' }).click()

  await expect(welcomed.locator('.tour-float h2')).toHaveText('The command bar')
})

test('the practice tab shows the keys for every step as soon as it opens', async () => {
  await startTour()

  const practice = await practiceTab()

  await expect(practice.locator('.practice-drag')).toHaveText('Drag a tab')
  await expect(practice.locator('.practice-card kbd')).toHaveCount(4)
  for (const keys of await practice.locator('.practice-card kbd').all()) await expect(keys).not.toBeEmpty()
})

test('the practice tab shows the keys again after it reloads', async () => {
  await startTour()
  const practice = await practiceTab()

  await practice.reload()

  await expect(practice.locator('.practice-drag')).toHaveText('Drag a tab')
  await expect(practice.locator('.practice-card kbd')).toHaveCount(4)
  for (const keys of await practice.locator('.practice-card kbd').all()) await expect(keys).not.toBeEmpty()
})

test('the guide and each step fit above the bottom edge of the smallest window', async () => {
  await startTour()
  const practice = await practiceTab()
  const guide = await overlay()
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(520, 360))
  await expect.poll(() => practice.evaluate(() => window.innerHeight)).toBeLessThanOrEqual(360)
  for (const title of ['Hide the sidebar', 'The command bar', 'Pin what you keep', 'Split view', 'Little Window']) {
    await expect(guide.locator('.tour-float h2')).toHaveText(title)
    await expect.poll(() => guide.locator('.tour-float p').evaluate((text) => text.scrollHeight <= text.clientHeight)).toBe(true)
    await expect(practice.locator('li[aria-current]')).toBeInViewport({ ratio: 1 })
    await guide.getByRole('button', { name: 'Skip This One' }).click()
  }
})

test('pinning the practice tab leaves a distinct second tab for the next step', async () => {
  await startTour()
  const practice = await practiceTab()
  await dispatch({ type: 'command', id: 'toggleSidebar' })
  await dispatch({ type: 'command', id: 'toggleSidebar' })
  await dispatch({ type: 'command', id: 'newTab' })
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
  await dispatch({ type: 'command', id: 'togglePin' })

  await expect(practice.locator('[aria-current]')).toContainText('Put two tabs side by side')
  const current = await space()
  expect(current.pinned).toMatchObject([{ id: current.activeItemId, url: 'yarc://practice/' }])
  expect(current.today).toMatchObject([{ title: 'Second tab', url: 'yarc://practice/?second' }])
  expect(current.today[0].id).not.toBe(current.activeItemId)

  await dispatch({ type: 'splitWith', id: current.today[0].id })
  await expect(practice.locator('.practice-progress')).toContainText('4 of 5')
  await dispatch({ type: 'command', id: 'littleArc' })
  await expect(practice.locator('.practice-progress')).toContainText('5 of 5')
  await (await overlay()).getByRole('button', { name: 'Start Browsing' }).click()
  await expect((await sidebar()).locator('.start-search')).toBeVisible()
  expect(await space()).toMatchObject({ today: [], pinned: [], splits: [] })
})

test('Enter cannot skip the import while YARC is looking for browsers', async () => {
  const page = await welcome()
  await findBrowsers([])
  await app.evaluate(() => { (globalThis as any).arcBrowser.imports.found = undefined })
  await dispatch({ type: 'overlay', mode: { kind: 'onboarding', screen: 'import' } })
  const fresh = page.getByRole('button', { name: 'Start Fresh' })
  await expect(fresh).toBeDisabled()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Looking for other browsers…')).toBeVisible()
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.imports.found = []
    browser.emitSoon()
  })
  await expect(fresh).toBeEnabled()
})

test('Start Browsing leaves a reused practice tab alone', async () => {
  await startTour()
  await practiceTab()
  const id = (await space()).activeItemId
  await dispatch({ type: 'endTour' })
  await app.evaluate(() => (globalThis as any).arcBrowser.practice.start())
  await dispatch({ type: 'endTour', browse: true })
  expect((await space()).today).toMatchObject([{ id }])
})

test('Start Browsing closes a practice tab that has only just opened', async () => {
  await app.evaluate(() => {
    const { practice } = (globalThis as any).arcBrowser
    practice.start()
    practice.end(true)
  })

  await expect((await sidebar()).locator('.start-search')).toBeVisible()
  expect((await space()).today).toEqual([])
})

test('Start Browsing keeps a practice tab used for another page', async () => {
  await startTour()
  const page = await practiceTab()
  const url = `${base}/reading`
  await page.goto(url)
  await expect.poll(async () => (await space()).today[0]?.url).toBe(url)
  await dispatch({ type: 'endTour', browse: true })
  const after = await space()
  expect(after.today).toMatchObject([{ id: after.activeItemId, url }])
})
