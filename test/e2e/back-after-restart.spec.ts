import { expect, test } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, base, capturedMenuLabels, captureNextMenu, dispatch, hits, openTab, overlay, pageWithUrl, restart, sidebar, space, state, toasts, useApp, userData } from './app'

useApp()

const savedHistories = () => join(userData, 'tab-histories.json')
const saved = () => (existsSync(savedHistories()) ? readFileSync(savedHistories(), 'utf8') : '')
const button = async (name: 'Back' | 'Forward') => (await sidebar()).getByRole('button', { name: new RegExp(`^${name}`) })

async function browseInNewTab(first: string, ...next: string[]): Promise<string> {
  const id = await openTab(first)
  for (const path of next) {
    await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.activeTab().load(url), `${base}${path}`)
    await expect.poll(async () => (await state()).live[id]).toMatchObject({ url: `${base}${path}`, loading: false })
  }
  return id
}

async function clearHistory(): Promise<void> {
  await dispatch({ type: 'command', id: 'clearData' })
  const sheet = (await overlay()).getByRole('dialog', { name: 'Clear Browsing Data' })
  await expect(sheet).toContainText('Back and Forward start over in your tabs.')
  await sheet.getByRole('button', { name: 'Clear Data' }).click()
  await expect((await toasts()).locator('.toast', { hasText: 'Cleared' })).toBeVisible()
}

const showing = async (path: string) => expect((await pageWithUrl(path)).locator('h1')).toHaveText(path.slice(1))

test('after a restart Back and Forward still lead to the pages before and after the one a tab shows', async () => {
  await browseInNewTab('/one', '/two', '/three')
  await dispatch({ type: 'back' })
  await showing('/two')

  await restart()

  await showing('/two')
  await captureNextMenu('behind')
  await (await button('Back')).click({ button: 'right' })
  expect(await capturedMenuLabels('behind')).toEqual(['Page one', '', 'Show Full History'])
  await (await button('Back')).click()
  await showing('/one')
  await (await button('Forward')).click()
  await showing('/two')
  await (await button('Forward')).click()
  await showing('/three')
})

test('a start loads only the tab in front, and one opened later is as its site has it by then', async () => {
  const news = await browseInNewTab('/before-the-news', '/news')
  await openTab('/in-front')
  const askedBefore = hits.length

  await restart()

  await showing('/in-front')
  expect(hits.slice(askedBefore).filter((path) => path !== '/favicon.ico')).toEqual(['/in-front'])
  await dispatch({ type: 'activate', id: news })
  await expect((await pageWithUrl('/news')).locator('h1')).toHaveText('edition 2')
  await expect(await button('Back')).toBeEnabled()
  const visits = await app.evaluate((_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    return browser.profiles.history(browser.space.profileId).search('news').find((page: { url: string }) => page.url === url).visitCount
  }, `${base}/news`)
  expect(visits, 'opening a tab from before the restart is no new visit').toBe(1)
})

test('a tab not opened since one restart still has Back after the next', async () => {
  const id = await browseInNewTab('/one', '/two')
  await openTab('/in-front')
  await restart()
  await openTab('/something-else')
  await restart()

  await dispatch({ type: 'activate', id })

  await showing('/two')
  await expect(await button('Back')).toBeEnabled()
})

test('a page from a Little Window that became a tab has Back after a restart too', async () => {
  await dispatch({ type: 'littleArc', url: `${base}/one` })
  await pageWithUrl('/one')
  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.openLittles()[0].liveTab.load(url), `${base}/two`)
  await (await pageWithUrl('little.html')).getByTitle('Move this page into the main window').click()
  await expect.poll(async () => (await space()).today[0]?.url).toBe(`${base}/two`)

  await restart()

  await showing('/two')
  await expect(await button('Back')).toBeEnabled()
})

test('what is kept has the addresses, but nothing that was typed and nothing from an incognito window', async () => {
  await browseInNewTab('/one', '/two')
  await (await pageWithUrl('/two')).evaluate(() => {
    document.body.innerHTML = '<input value="typed in a field">'
    history.pushState({ note: 'kept by the page' }, '', '/two-more')
  })
  await expect.poll(async () => (await space()).today[0].url).toBe(`${base}/two-more`)
  await app.evaluate((_electron, url) => void (globalThis as any).arcBrowser.openIncognito(url), `${base}/in-secret`)
  await showing('/in-secret')

  await restart()

  expect(saved()).toContain(`${base}/one`)
  expect(saved()).toContain(`${base}/two-more`)
  for (const secret of ['typed in a field', 'kept by the page', '/in-secret', 'pageState']) expect(saved()).not.toContain(secret)
})

test('clearing history takes the pages behind Back with it, in this profile only', async () => {
  await browseInNewTab('/kept-one', '/kept-two')
  const home = await space()
  await dispatch({ type: 'createSpace', name: 'Work', color: '#7c6cf2', profileId: 'new', profileName: 'Office' })
  const asleep = await browseInNewTab('/asleep-one', '/asleep-two')
  await browseInNewTab('/one', '/two')
  await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.sleepLive(id), asleep)
  await expect.poll(saved).toContain('/asleep-one')

  await clearHistory()

  await expect(await button('Back')).toBeDisabled()
  await expect.poll(saved).not.toContain('/asleep')
  expect(saved()).toContain('/kept-one')
  for (const cleared of ['/one', '/two']) expect(saved()).not.toContain(`${base}${cleared}`)
  await dispatch({ type: 'activate', id: asleep })
  await showing('/asleep-two')
  await expect(await button('Back')).toBeDisabled()

  await restart()
  await showing('/asleep-two')
  await expect(await button('Back')).toBeDisabled()
  await dispatch({ type: 'switchSpace', id: home.id })
  await showing('/kept-two')
  await expect(await button('Back')).toBeEnabled()
})

// The page tells the browser what its fields hold only a second or so after typing.
const chromiumRemembers = (id: string, typed: string) =>
  app.evaluate(
    (_electron, [tab, text]) => Buffer.from((globalThis as any).arcBrowser.live.get(tab).captureSnapshot().entries.at(-1).pageState, 'base64').includes(text, 0, 'utf16le'),
    [id, typed] as const
  )

test('clearing history leaves what you were writing in a tab that sleeps', async () => {
  const asleep = await browseInNewTab('/one', '/writing')
  await (await pageWithUrl('/writing')).getByLabel('Note').fill('a reply')
  await expect.poll(() => chromiumRemembers(asleep, 'a reply')).toBe(true)
  await openTab('/in-front')
  await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.sleepLive(id), asleep)

  await clearHistory()
  await dispatch({ type: 'activate', id: asleep })

  await expect((await pageWithUrl('/writing')).getByLabel('Note')).toHaveValue('a reply')
  await expect(await button('Back')).toBeDisabled()
})

test('clearing history also takes them from a tab that is loading its page again', async () => {
  await browseInNewTab('/one', '/hangs-on-wake')
  await dispatch({ type: 'reload' })
  await expect.poll(() => hits.filter((path) => path === '/hangs-on-wake').length).toBe(2)

  await clearHistory()

  await expect(await button('Back')).toBeDisabled()
})

test('removing a profile removes where its tabs had been', async () => {
  await dispatch({ type: 'createSpace', name: 'Work', color: '#7c6cf2', profileId: 'new', profileName: 'Office' })
  const work = await space()
  await browseInNewTab('/one', '/two')
  await expect.poll(saved).toContain('/one')

  await dispatch({ type: 'deleteSpace', id: work.id })

  await expect.poll(saved).not.toContain('/one')
})

test('a damaged file costs the tabs their Back, not the start', async () => {
  const id = await browseInNewTab('/one', '/two')
  await app.close()
  for (const damaged of ['{"tabs":', JSON.stringify([[id, { entries: [null], index: 7, url: `${base}/two` }], [id], null])]) {
    writeFileSync(savedHistories(), damaged)
    await restart()
    await showing('/two')
    await app.close()
  }
})
