import { expect, test } from '@playwright/test'
import { activeTabId, app, base, capturedMenuLabels, captureNextMenu, dispatch, endProcess, hits, inActiveTab, openCommandBar, openTab, otherSite, pageWithUrl, paste, publicSite, selfSignedSite, sidebar, space, state, toasts, useApp } from './app'

useApp()

const shownProblem = async () => (await sidebar()).getByRole('alert')

/** Chromium's own hang detection is off while Playwright is attached, so tests say what it would have noticed. */
const chromiumSays = (event: 'unresponsive' | 'responsive', id: string) =>
  app.evaluate((_electron, [name, tabId]) => void (globalThis as any).arcBrowser.live.get(tabId).wc.emit(name), [event, id] as const)

const pageIsOnScreen = (id: string) =>
  app.evaluate((_electron, tabId) => {
    const browser = (globalThis as any).arcBrowser
    return browser.window.isShown(browser.live.get(tabId).view)
  }, id)

/** Asked in main: Playwright is done with a page whose process ended, even after it loads again. */
const titleInFront = () => inActiveTab<string>('document.title')

/** The page in front never answers anything again. */
async function hangActivePage(): Promise<void> {
  await inActiveTab('void setTimeout(() => { for (;;); })')
  await chromiumSays('unresponsive', await activeTabId())
}

/** Playwright takes the connection away only from the pages it knows. */
async function goOffline(...openPages: string[]): Promise<void> {
  await Promise.all(openPages.map(pageWithUrl))
  await app.context().setOffline(true)
}

test('a page that can’t be reached says so where the page would be, and Try Again shows it once the site is back', async () => {
  await openTab('/down-once')
  const problem = await shownProblem()
  await expect(problem.getByRole('heading')).toHaveText('Can’t reach 127.0.0.1')

  await problem.getByRole('button', { name: 'Try Again' }).click()

  await expect((await pageWithUrl('/down-once')).locator('h1')).toHaveText('down-once')
  await expect(problem).toHaveCount(0)
})

test('a site whose certificate can’t be checked says it isn’t safe, and Open Anyway shows the page, marked not secure', async () => {
  await openTab(`${selfSignedSite}/nas`)
  const problem = await shownProblem()
  await expect(problem.getByRole('heading')).toHaveText('127.0.0.1 isn’t safe to open')
  const addressField = (await sidebar()).getByTitle(`Not secure: ${selfSignedSite}/nas`)
  await expect(addressField).toBeVisible()

  await problem.getByRole('button', { name: 'Open Anyway' }).click()

  await expect((await pageWithUrl('/nas')).locator('h1')).toHaveText('nas')
  await expect(problem).toHaveCount(0)
  await expect(addressField).toBeVisible()
})

test('a site typed by name that has no https says so, and opens without it only when asked', async () => {
  const typed = `${new URL(publicSite()).host}/forum`
  const bar = await openCommandBar()
  await bar.getByRole('combobox').fill(typed)
  await expect(bar.getByRole('option', { name: 'Open URL' })).toBeVisible()
  await bar.getByRole('combobox').press('Enter')
  const problem = await shownProblem()
  await expect(problem.getByRole('heading')).toHaveText('Can’t open shop.test privately')
  expect(hits).not.toContain('/forum')

  await problem.getByRole('button', { name: 'Open Without Encryption' }).click()

  await expect((await pageWithUrl('/forum')).locator('h1')).toHaveText('forum')
  await expect(problem).toHaveCount(0)
  await expect((await sidebar()).getByRole('button', { name: `Address: ${new URL(publicSite()).host}, not secure` })).toBeVisible()
})

test('a site without https that was pasted with other text, or in a list, can be opened without it too', async () => {
  const site = new URL(publicSite()).host
  await paste((await openCommandBar()).getByRole('combobox'), `The plan is at ${site}/plan, see you there`, { thenEnterAtOnce: true })
  await expect((await shownProblem()).getByRole('heading')).toHaveText('Can’t open shop.test privately')

  await paste((await openCommandBar()).getByRole('combobox'), `${site}/one\n${site}/two`, { thenEnterAtOnce: true })

  await expect.poll(async () => (await space()).today.length).toBe(3)
  await expect((await shownProblem()).getByRole('button', { name: 'Open Without Encryption' })).toBeVisible()
})

test('a link that asks for https is never offered without it', async () => {
  await dispatch({ type: 'open', url: `${publicSite().replace('http:', 'https:')}/forum` })

  const problem = await shownProblem()
  await expect(problem.getByRole('heading')).toHaveText('This page didn’t load')
  await expect(problem.getByRole('button')).toHaveText(['Try Again'])
})

test('a site that isn’t safe leads with the way out: back to the page before, or closing a tab that has none', async () => {
  await openTab('/one')
  const problem = await shownProblem()
  await dispatch({ type: 'open', url: `${selfSignedSite}/nas`, where: 'current' })
  await expect(problem.getByRole('button')).toHaveText(['Go Back', 'Open Anyway'])
  await problem.getByRole('button', { name: 'Go Back' }).click()
  await expect(problem).toHaveCount(0)
  await expect((await pageWithUrl('/one')).locator('h1')).toHaveText('one')

  await openTab(`${selfSignedSite}/nas`)
  await problem.getByRole('button', { name: 'Close Tab' }).click()

  await expect(problem).toHaveCount(0)
  await expect.poll(async () => (await space()).today.map((tab) => tab.url)).toEqual([`${base}/one`])
})

test('a site that can’t be found says so, and going to a page that works shows that page', async () => {
  await openTab('http://nowhere.test/')
  const problem = await shownProblem()
  await expect(problem.getByRole('heading')).toHaveText('Can’t find nowhere.test')

  await dispatch({ type: 'open', url: `${base}/one`, where: 'current' })

  await expect((await pageWithUrl('/one')).locator('h1')).toHaveText('one')
  await expect(problem).toHaveCount(0)
})

test('a page that crashed says so where it was, and Reload brings it back', async () => {
  const id = await openTab('/one')
  await endProcess(id)
  const seenByYarc = () =>
    app.evaluate((_electron, tabId) => {
      const tab = (globalThis as any).arcBrowser.live.get(tabId)
      return tab ? `page crashed: ${tab.wc.isCrashed()}, says: ${tab.problem?.kind}` : 'the tab is no longer loaded'
    }, id)
  await expect.poll(seenByYarc, 'YARC notices that the page crashed').toBe('page crashed: true, says: crashed')
  const problem = await shownProblem()
  await expect(problem.getByRole('heading')).toHaveText('This page stopped working')

  await problem.getByRole('button', { name: 'Reload' }).click()

  await expect(problem).toHaveCount(0)
  await expect.poll(titleInFront).toBe('Page one')
})

test('a page still zooms and has its menu when a frame of another site in it crashed', async () => {
  await openTab('/comments-of-another-site')
  const page = await pageWithUrl('/comments-of-another-site')
  await expect(page.frameLocator('iframe').getByLabel('Reply')).toBeVisible()
  const crashFrame = () => app.evaluate(() => void process.kill((globalThis as any).arcBrowser.activeTab().wc.mainFrame.frames[0].osProcessId, 'SIGKILL'))
  const frameIsGone = () => app.evaluate(() => (globalThis as any).arcBrowser.activeTab().wc.mainFrame.frames[0].isDestroyed())
  await crashFrame()
  await expect.poll(frameIsGone).toBe(true)

  await dispatch({ type: 'zoom', delta: 1 })
  await expect((await toasts()).locator('.toast')).toHaveText('Zoom 110%')

  await captureNextMenu('pageMenu')
  await page.mouse.click(400, 500, { button: 'right' })
  expect(await capturedMenuLabels('pageMenu')).toContain('Save Page As…')
})

// Electron 45.8.1 and 45.8.2 crash here (electron/electron#56405); GitHub's pull request pages did.
test('a page survives asking what is visible inside size containers it hasn’t drawn yet', async () => {
  const id = await openTab('/one')

  await inActiveTab(`{
    const style = document.createElement('style')
    style.textContent = '.box { container-type: inline-size; display: inline-block; content-visibility: auto }'
    document.head.append(style)
    const children = [0, 1, 2].map(() => {
      const box = document.createElement('span')
      box.className = 'box'
      box.append(document.createElement('span'))
      document.body.append(box)
      return box.firstChild
    })
    children.forEach((child) => child.checkVisibility())
    document.body.style.fontSize = '14px'
    children.forEach((child) => child.checkVisibility())
  }`)

  expect(await app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.live.get(tabId).wc.isCrashed(), id)).toBe(false)
})

test('a page that came from a form can be reloaded after a crash too', async () => {
  const id = await openTab('/one')
  await inActiveTab(`document.body.innerHTML = '<form method="post" action="/order"></form>'; document.forms[0].submit()`)
  await expect((await pageWithUrl('/order')).locator('h1')).toHaveText('order')
  await endProcess(id)

  await (await shownProblem()).getByRole('button', { name: 'Reload' }).click()

  await expect(await shownProblem()).toHaveCount(0)
  await expect.poll(titleInFront).toBe('Page order')
})

test('a tab whose address can’t be an address says the site can’t be found', async () => {
  await app.evaluate(() => void (globalThis as any).arcBrowser.tabs.newTab('https://['))

  await expect((await shownProblem()).getByRole('heading')).toHaveText('Can’t find the site')
})

test('in Split View a page that can’t be reached says so in its own pane, and Try Again there shows it', async () => {
  await openTab('/left')
  await dispatch({ type: 'open', url: `${base}/right`, where: 'split' })
  await expect((await pageWithUrl('/right')).locator('h1')).toHaveText('right')
  const problem = await shownProblem()
  // Chromium asks again by itself when a connection it had used before drops, so the page is on another site.
  await dispatch({ type: 'open', url: `${otherSite()}/down-once`, where: 'current' })
  await expect(problem.getByRole('heading')).toHaveText('Can’t reach localhost')

  await problem.getByRole('button', { name: 'Try Again' }).click()

  await expect((await pageWithUrl('/down-once')).locator('h1')).toHaveText('down-once')
  await expect(problem).toHaveCount(0)
})

test('a page that stops responding says so until it responds, and Wait shows it until it stops again', async () => {
  const id = await openTab('/one')
  const problem = await shownProblem()

  await chromiumSays('unresponsive', id)
  await expect(problem.getByRole('heading')).toHaveText('127.0.0.1 isn’t responding')
  await chromiumSays('responsive', id)
  await expect(problem).toHaveCount(0)
  await expect.poll(() => pageIsOnScreen(id)).toBe(true)

  await chromiumSays('unresponsive', id)
  await problem.getByRole('button', { name: 'Wait' }).click()
  await expect(problem).toHaveCount(0)
  await expect.poll(() => pageIsOnScreen(id)).toBe(true)

  await chromiumSays('unresponsive', id)
  await expect(problem.getByRole('heading')).toHaveText('127.0.0.1 isn’t responding')
})

test('Reload, Back and a new address all get out of a page that hangs', async () => {
  const id = await openTab('/one')
  await dispatch({ type: 'open', url: `${base}/two`, where: 'current' })
  await expect.poll(async () => (await state()).live[id]).toMatchObject({ title: 'Page two', loading: false })
  const problem = await shownProblem()

  await hangActivePage()
  await problem.getByRole('button', { name: 'Reload' }).click()
  await expect(problem).toHaveCount(0)
  await expect.poll(titleInFront).toBe('Page two')

  await hangActivePage()
  await expect(problem).toBeVisible()
  await dispatch({ type: 'back' })
  await expect(problem).toHaveCount(0)
  await expect.poll(titleInFront).toBe('Page one')

  await hangActivePage()
  await expect(problem).toBeVisible()
  await dispatch({ type: 'open', url: `${base}/three`, where: 'current' })
  await expect(problem).toHaveCount(0)
  await expect.poll(titleInFront).toBe('Page three')
})

test('an error the site sends without a page is explained, and its own error page is left alone', async () => {
  const problem = await shownProblem()

  await openTab('/empty-404')
  await expect(problem).toContainText('This page isn’t there')
  await expect(problem).toContainText('HTTP 404')

  await openTab('/empty-500')
  await expect(problem).toContainText('The site has a problem')
  await expect(problem).toContainText('HTTP 500')

  const id = await openTab('/own-404')
  await expect((await pageWithUrl('/own-404')).locator('h1')).toHaveText('own-404')
  expect(await inActiveTab('document.title'), 'the page has answered since YARC asked it').toBe('Page own-404')
  expect(await pageIsOnScreen(id)).toBe(true)
  await expect(problem).toHaveCount(0)
})

test('a page opened without a connection shows by itself once it is back, a tab out of sight when it is selected', async () => {
  const inSight = await openTab('/one')
  const outOfSight = await openTab('/two')
  const problem = await shownProblem()
  await goOffline('/one', '/two')
  await dispatch({ type: 'open', url: `${base}/out-of-sight`, where: 'current' })
  await expect(problem.getByRole('heading')).toHaveText('You’re offline')
  await dispatch({ type: 'activate', id: inSight })
  await expect(problem).toHaveCount(0)
  await dispatch({ type: 'open', url: `${base}/shown`, where: 'current' })
  await expect(problem.getByRole('heading')).toHaveText('You’re offline')

  await app.context().setOffline(false)

  await expect((await pageWithUrl('/shown')).locator('h1')).toHaveText('shown')
  await expect(problem).toHaveCount(0)
  expect(hits).not.toContain('/out-of-sight')

  await dispatch({ type: 'activate', id: outOfSight })

  await expect((await pageWithUrl('/out-of-sight')).locator('h1')).toHaveText('out-of-sight')
  await expect(problem).toHaveCount(0)
})

test('a form that couldn’t be sent without a connection isn’t sent by itself once it is back', async () => {
  await openTab('/one')
  const problem = await shownProblem()
  await goOffline('/one')
  await inActiveTab(`document.body.innerHTML = '<form method="post" action="/order"></form>'; document.forms[0].submit()`)
  await expect(problem.getByRole('heading')).toHaveText('You’re offline')

  await app.context().setOffline(false)
  await openTab('/after')

  expect(hits).not.toContain('/order')
})
