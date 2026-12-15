import { expect, test } from '@playwright/test'
import { app, base, dispatch, inActiveTab, openTab, otherSite, overlay, overlayKind, sidebar, state, toasts, useApp } from './app'

useApp()

const LISTED = '/written-by-ai/ten-best-laptops'
const listLoaded = () => app.evaluate(() => (globalThis as any).arcBrowser.aiHints.sites.size > 0)
const badge = async () => (await sidebar()).locator('.row .ai-badge')
const notice = async () => (await overlay()).locator('.ai-notice-bar')

test('a page on the list of AI-written sites gets an AI badge on its tab, and a page that is not listed gets none', async () => {
  await expect.poll(listLoaded).toBe(true)
  const listed = await openTab(LISTED)

  await expect(await badge()).toHaveCount(1)
  expect((await state()).live[listed].aiListed).toBe(true)

  await dispatch({ type: 'close', id: listed })
  const unlisted = await openTab('/written-by-a-person')

  await expect(await badge()).toHaveCount(0)
  expect((await state()).live[unlisted].aiListed).toBeUndefined()
})

test('the first listed page on a site gets a notice at the top of the page, which leaves the badge behind when closed', async () => {
  await expect.poll(listLoaded).toBe(true)
  await openTab(LISTED)

  await expect(await notice()).toContainText('127.0.0.1 is on a list of sites written by AI')

  await (await notice()).getByTitle('Got it').click()

  await expect.poll(overlayKind).toBe('none')
  await expect(await badge()).toHaveCount(1)
})

const goTo = async (id: string, path: string) => {
  await inActiveTab(`location.href = ${JSON.stringify(path)}`)
  await expect.poll(async () => (await state()).live[id]?.url).toContain(path)
}

test('the notice shows on arriving at a listed site: not again for the next page there, and again after coming back from elsewhere', async () => {
  await expect.poll(listLoaded).toBe(true)
  const id = await openTab(LISTED)
  await (await notice()).getByTitle('Got it').click()
  await expect.poll(overlayKind).toBe('none')

  await goTo(id, '/written-by-ai/what-is-ram')

  await expect(await badge()).toHaveCount(1)
  expect(await overlayKind()).toBe('none')

  await goTo(id, `${otherSite()}/elsewhere`)
  await goTo(id, `${base}${LISTED}`)

  await expect.poll(overlayKind).toBe('ai-notice')
})

test('the notice leaves when another tab comes to the front or its own tab goes to another site', async () => {
  await expect.poll(listLoaded).toBe(true)
  const id = await openTab(LISTED)
  await expect.poll(overlayKind).toBe('ai-notice')

  await openTab('/written-by-a-person')

  await expect.poll(overlayKind).toBe('none')

  await dispatch({ type: 'activate', id })
  await goTo(id, `${otherSite()}/elsewhere`)
  await goTo(id, `${base}${LISTED}`)
  await expect.poll(overlayKind).toBe('ai-notice')

  await goTo(id, `${otherSite()}/elsewhere-again`)

  await expect.poll(overlayKind).toBe('none')
})

test('Don’t show for this site stops the notice there and keeps the badge', async () => {
  await expect.poll(listLoaded).toBe(true)
  const id = await openTab(LISTED)

  await (await notice()).getByRole('button', { name: 'Don’t show for this site' }).click()

  await expect.poll(overlayKind).toBe('none')
  expect((await state()).settings.aiHintsQuiet).toEqual(['127.0.0.1'])

  await goTo(id, `${otherSite()}/elsewhere`)
  await goTo(id, `${base}${LISTED}`)

  await expect(await badge()).toHaveCount(1)
  expect(await overlayKind()).toBe('none')
})

test('the badge’s popover says which list the site is on, and switches the hints off for that site until Settings shows them again', async () => {
  await expect.poll(listLoaded).toBe(true)
  await openTab(LISTED)
  await (await badge()).click()
  const popover = await overlay()

  await expect(popover.locator('.popover-title')).toHaveText('Listed as written by AI')
  await expect(popover.locator('.adblock-host')).toContainText('ai-ublock-blacklist')

  await popover.locator('.popover-row', { hasText: 'No hints on 127.0.0.1' }).click()

  await expect(await badge()).toHaveCount(0)
  expect((await state()).settings.aiHintsOff).toEqual(['127.0.0.1'])
  expect(await overlayKind()).toBe('none')

  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'general' } })
  await (await overlay()).getByRole('button', { name: 'Show Hints Again' }).click()

  await expect(await badge()).toHaveCount(1)
})

test('pointing at Says who? on the notice tells which list it is, and the notice stays', async () => {
  await expect.poll(listLoaded).toBe(true)
  await openTab(LISTED)

  await (await notice()).getByRole('button', { name: 'Says who?' }).hover()

  await expect((await overlay()).getByRole('tooltip')).toContainText('ai-ublock-blacklist')
  expect(await overlayKind()).toBe('ai-notice')
  await expect(await notice()).toBeVisible()
})

test('Turn off everywhere takes the badge away, and the toast’s Undo brings it back', async () => {
  await expect.poll(listLoaded).toBe(true)
  await openTab(LISTED)
  await (await badge()).click()

  await (await overlay()).locator('.popover-row', { hasText: 'Turn off everywhere' }).click()

  await expect(await badge()).toHaveCount(0)
  expect((await state()).settings.aiHints).toBe(false)

  await (await toasts()).locator('.toast', { hasText: 'AI hints are off everywhere' }).getByRole('button', { name: 'Undo' }).click()

  await expect(await badge()).toHaveCount(1)
  expect((await state()).settings.aiHints).toBe(true)
})
