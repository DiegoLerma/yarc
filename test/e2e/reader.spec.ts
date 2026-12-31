import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type CDPSession, type Page } from '@playwright/test'
import { activeTabId, answerSaveDialogWith, app, base, bringToFront, capturedMenuLabels, captureNextMenu, chooseFromCapturedMenu, dispatch, inActiveTab, moveAddressTo, openCommandBar, openTab, pageWithUrl, pressInActiveTab, restart, scratchFolder, sidebar, state, toasts, useApp } from './app'
import { ARTICLES } from './articles'

useApp()

const askForReader = () => dispatch({ type: 'command', id: 'readPage' })
const readerButton = async () => (await sidebar()).getByRole('button', { name: 'Read This Page' })
const reader = async () => {
  const { live, spaces, activeSpaceId } = await state()
  return live[spaces.find(({ id }) => id === activeSpaceId)!.activeItemId!]?.reader
}

const devTools = new WeakMap<Page, CDPSession>()
/** The reader is closed to the page's own scripts, and so to Playwright's locators: DevTools sees into it. */
async function askDevTools(page: Page, method: string, given: object = {}): Promise<any> {
  if (!devTools.has(page)) devTools.set(page, await page.context().newCDPSession(page))
  return devTools.get(page)!.send(method as 'DOM.getDocument', given)
}

async function readerHtml(page: Page): Promise<string> {
  const { root } = await askDevTools(page, 'DOM.getDocument', { depth: 0 })
  const { nodeId } = await askDevTools(page, 'DOM.querySelector', { nodeId: root.nodeId, selector: 'dialog[data-yarc-reader]' })
  if (!nodeId) return ''
  return (await askDevTools(page, 'DOM.getOuterHTML', { nodeId, includeShadowDOM: true })).outerHTML
}
const readerText = async (page: Page) => (await readerHtml(page)).replace(/<[^>]+>/g, '\n').replace(/\s*\n\s*/g, '\n')
const topOfReader = async (page: Page) => (await readerText(page)).trim().split('\n').slice(0, 5)

async function inReader(page: Page, role: string, name?: string): Promise<{ backendNodeId: number }> {
  const { root } = await askDevTools(page, 'DOM.getDocument', { depth: 0 })
  const { nodes } = await askDevTools(page, 'Accessibility.queryAXTree', { nodeId: root.nodeId, role, accessibleName: name })
  const shown = nodes.filter((node: { ignored: boolean }) => !node.ignored)
  expect(shown, `one ${role} called ${name}`).toHaveLength(1)
  return { backendNodeId: shown[0].backendDOMNodeId }
}
async function boxInReader(page: Page, role: string, name?: string): Promise<{ x: number; y: number; width: number; height: number }> {
  const { model } = await askDevTools(page, 'DOM.getBoxModel', await inReader(page, role, name))
  return { x: model.border[0], y: model.border[1], width: model.width, height: model.height }
}
async function clickInReader(page: Page, role: string, name?: string, how: { button?: 'right'; clickCount?: number } = {}): Promise<void> {
  await askDevTools(page, 'DOM.scrollIntoViewIfNeeded', await inReader(page, role, name))
  const { x, y, width, height } = await boxInReader(page, role, name)
  await page.mouse.click(x + width / 2, y + height / 2, how)
}

type AskFilm = <Result>(question: (film: HTMLVideoElement) => Result) => Promise<Awaited<Result>>
/** Asks the reader's own copy of the article's film. */
async function filmInReader(page: Page): Promise<AskFilm> {
  const { object } = await askDevTools(page, 'DOM.resolveNode', await inReader(page, 'Video'))
  return async (question) => (await askDevTools(page, 'Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: `function () { return (${question})(this) }`, awaitPromise: true, returnByValue: true, userGesture: true })).result.value
}
const howItPlays = ({ paused, muted, volume, loop, controls, currentTime }: HTMLMediaElement) => ({ paused, muted, volume, loop, controls, currentTime })

async function openInReader(kind: string): Promise<Page> {
  await openTab(`/article/${kind}`)
  await expect(await readerButton()).toBeVisible()
  await askForReader()
  await expect.poll(reader).toBe('open')
  return pageWithUrl(`/article/${kind}`)
}

test('an article opens without the rest of its page, from the address field and from the command bar', async () => {
  await openTab('/article/news')
  const page = await pageWithUrl('/article/news')
  const button = await readerButton()

  await button.click()
  await expect(button).toHaveAttribute('aria-pressed', 'true')
  const text = await readerText(page)
  for (const shown of ['The Manner of Ships', 'Ida Brandt', '2 min read', 'Paragraph 1.', 'a second notebook', 'Paragraph 4.', 'The quay at dusk.']) expect(text).toContain(shown)
  for (const around of ['World', 'Harbours', 'Share this', 'buy a yacht', 'Get our letter', 'Comment 1', 'Most read', 'All rights reserved']) expect(text).not.toContain(around)
  await pressInActiveTab('Escape', [])
  await expect(button).toHaveAttribute('aria-pressed', 'false')
  expect(await readerHtml(page)).toBe('')

  const bar = await openCommandBar()
  await bar.locator('.command input').fill('reader view')
  await bar.locator('.result', { hasText: 'Read This Page' }).click()
  await expect.poll(reader).toBe('open')
  await clickInReader(page, 'button', 'Done')
  await expect.poll(reader).toBe('offered')
})

test('the book in a narrow address field leaves the site’s name as much room as on any other page', async () => {
  await moveAddressTo('sidebar')
  const roomForTheName = async () => Math.round((await (await sidebar()).getByRole('button', { name: /^Address: / }).boundingBox())!.width)
  await openTab('/no-article')
  const without = await roomForTheName()

  await openTab('/article/news')
  await expect(await readerButton()).toBeVisible()
  expect(await roomForTheName()).toBe(without)
})

test('while the reader is open, the command bar and the menu say that they close it', async () => {
  await openTab('/one')
  const readerInMenu = async () => {
    await captureNextMenu('appMenu')
    await dispatch({ type: 'appMenu', x: 0, y: 0 })
    return (await capturedMenuLabels('appMenu')).filter((label) => label.includes('Read'))
  }
  expect(await readerInMenu(), 'a page without an article').toEqual(['Read This Page'])

  await openInReader('news')
  expect(await readerInMenu()).toEqual(['Close Reader'])
  const bar = await openCommandBar()
  await bar.locator('.command input').fill('exit reader')
  await expect(bar.locator('.result.sel')).toContainText('Close Reader')
  await bar.locator('.command input').press('Enter')
  await expect.poll(reader).toBe('offered')
  expect(await readerInMenu()).toEqual(['Read This Page'])
})

test('F9 opens the reader and closes it, and stays the page’s own where the page uses it, as an editor does', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: a Mac’s menu bar ignores keys sent by a test')
  await openTab('/article/news')
  await expect(await readerButton()).toBeVisible()
  await bringToFront()
  await pressInActiveTab('F9', [])
  await expect.poll(reader).toBe('open')
  await pressInActiveTab('F9', [])
  await expect.poll(reader).toBe('offered')

  await openTab('/article/editor')
  await expect(await readerButton()).toBeVisible()
  await pressInActiveTab('F9', [])
  // Keys reach a page in the order they were sent: once Q has arrived, the page has answered for F9.
  await pressInActiveTab('Q', [])
  await expect.poll(() => inActiveTab('keys.join()')).toBe('F9,q')
  expect(await reader()).toBe('offered')
})

test('a site signs the article with its address, whatever it calls itself', async () => {
  await app.evaluate(({ session }, news) => {
    const { profileId } = (globalThis as any).arcBrowser.space
    session.fromPartition(`persist:profile-${profileId}`).protocol.handle('http', () => new Response(news, { headers: { 'content-type': 'text/html' } }))
  }, ARTICLES.news!)
  await openTab('http://abankyoutrust.test/')
  await askForReader()
  await expect.poll(reader).toBe('open')
  expect((await topOfReader(await pageWithUrl('//abankyoutrust.test/')))[0]).toBe('abankyoutrust.test')
})

test('a blog, documentation, a letter without headings, pictures and a page from right to left are all read whole', async () => {
  const blog = await readerText(await openInReader('blog'))
  expect(blog).toMatch(/On keeping a ledger[^]*A post without paragraphs[^]*The end of the post/)
  expect(blog).not.toContain('Posts of 2025')

  const documentation = await openInReader('documentation')
  const code = (await readerHtml(documentation)).match(/<pre[^]*<\/pre>/)![0].split(/<[^>]+>/).join('')
  expect(code.trimEnd(), 'each line of code on a line of its own').toBe('moor(ship)\n  .at(quay)')
  const reference = await readerText(documentation)
  for (const shown of ['mooring', 'Ties a ship', 'Usage', 'How many ropes', 'Paragraph 5.']) expect(reference).toContain(shown)
  for (const around of ['See anchor', 'Copy the code', '#']) expect(reference).not.toContain(around)

  expect(await readerText(await openInReader('without-headings'))).toMatch(/A letter from the harbour[^]*Paragraph 1\.[^]*Paragraph 6\./)

  const pictures = await readerHtml(await openInReader('pictures'))
  expect(pictures.match(/<figure>/g)).toHaveLength(10)
  expect(pictures).toMatch(/alt="Harbour 10"[^]*Harbour number 10\./)

  expect(await readerHtml(await openInReader('right-to-left'))).toMatch(/<article lang="ar" dir="rtl"><p class="site"><bdi>127\.0\.0\.1<\/bdi><\/p>[^]*دفتر الميناء[^]*<bdi>\d min read<\/bdi>/)
})

test('an article in several boxes is read from its first line to its last, also inside a form', async () => {
  const page = await openInReader('in-several-boxes')
  const text = await readerText(page)
  for (const shown of ['The introduction.', 'Paragraph 1.', 'Paragraph 12.', 'Ferries', 'The harbourmaster', 'The end.']) expect(text).toContain(shown)
  for (const around of ['Home', 'Weather', 'Advertisement']) expect(text).not.toContain(around)
  expect((await topOfReader(page))[1], 'the headline, not what the page tells search engines').toBe('Nobody sailed on Sunday')
})

test('the title, the writer and the day are the article’s own, not the site’s name or those of an answer', async () => {
  await openTab('/article/blog-with-its-name-on-top')
  const page = await pageWithUrl('/article/blog-with-its-name-on-top')
  await askDevTools(page, 'Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' })
  const day = await page.evaluate(() => new Date(2026, 11, 20).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }))
  await askForReader()
  await expect.poll(reader).toBe('open')
  expect(await topOfReader(page)).toEqual(['127.0.0.1', 'The harbour’s last ferry', day, '·', expect.stringContaining('min read')])
})

test('words meant only for screen readers stay out of the article', async () => {
  const text = await readerText(await openInReader('editor'))
  expect(text).toContain('Paragraph 6.')
  expect(text).not.toContain('Said aloud only')
})

test('an article that its page fetches after loading gets its book too', async () => {
  await openInReader('fetched-later')
})

for (const [what, kind] of Object.entries({ 'a front page': 'front-page', 'a timeline': 'timeline', 'an inbox': 'inbox', 'a sign-in page': 'sign-in' })) {
  test(`${what} has no reader, and asking for it says so`, async () => {
    await openTab(`/article/${kind}`)
    await askForReader()
    await expect((await toasts()).getByText('There’s no article on this page to read')).toBeVisible()
    await expect(await readerButton()).toHaveCount(0)
  })
}

test('the reader opens where you were on the page, and the page is where you stopped reading', async () => {
  await openTab('/article/pictures')
  const page = await pageWithUrl('/article/pictures')
  await expect(await readerButton()).toBeVisible()
  const isShown = (caption: string) => page.getByText(caption).evaluate((element) => element.getBoundingClientRect().top > 0 && element.getBoundingClientRect().bottom < innerHeight)

  await page.getByText('Harbour number 5.').scrollIntoViewIfNeeded()
  const before = await page.evaluate(() => scrollY)
  await askForReader()
  await expect.poll(reader).toBe('open')
  const { y, height } = await boxInReader(page, 'image', 'Harbour 5')
  expect(y + height, 'the fifth harbour is on the screen').toBeGreaterThan(0)
  expect(y).toBeLessThan(await page.evaluate(() => innerHeight))
  await askForReader()
  await expect.poll(reader).toBe('offered')
  expect(await page.evaluate(() => scrollY), 'nothing read, nothing moved').toBe(before)

  await askForReader()
  await expect.poll(reader).toBe('open')
  await pressInActiveTab('End', [])
  await expect.poll(() => readerText(page)).toContain('Finished')
  await pressInActiveTab('Escape', [])
  await expect.poll(reader).toBe('offered')
  await expect.poll(() => isShown('Harbour number 10.')).toBe(true)
})

for (const [what, kind] of Object.entries({ 'a page that scrolls inside itself': 'in-its-own-scroller', 'a page with a film that stays on the screen': 'film-that-stays' })) {
  test(`on ${what}, the reader opens where you were too`, async () => {
    await openTab(`/article/${kind}`)
    const page = await pageWithUrl(`/article/${kind}`)
    await page.getByText('Paragraph 20.').scrollIntoViewIfNeeded()
    await askForReader()
    await expect.poll(reader).toBe('open')
    await expect.poll(() => readerText(page)).toMatch(/[1-3] min left/)
  })
}

test('the reader closes when its page goes on to another article, and stays when the page only tidies its address', async () => {
  const page = await openInReader('news?from=mail')
  await page.evaluate(() => history.replaceState(null, '', '?tidy'))
  await page.evaluate(() => history.pushState(null, '', location.href))
  expect(await reader()).toBe('open')
  await page.evaluate(() => history.pushState(null, '', '?article=2'))
  await expect.poll(reader).toBe('offered')
  expect(await readerHtml(page)).toBe('')
})

test('the size and the letter you read in are kept for the next article, and after a restart', async () => {
  const page = await openInReader('news')
  await clickInReader(page, 'button', 'Larger text')
  await clickInReader(page, 'button', 'Larger text')
  await clickInReader(page, 'button', 'Sans')
  await expect.poll(async () => (await state()).settings).toMatchObject({ readerTextSize: 21, readerSans: true })

  await restart()
  const next = await readerHtml(await openInReader('blog'))
  expect(next).toContain('--size: 21px')
  expect(next).toMatch(/<button aria-pressed="true">Sans/)
})

test('the article is read in the light of its space, and changes with it', async () => {
  const { activeSpaceId } = await state()
  await dispatch({ type: 'updateSpace', id: activeSpaceId, background: '', color: '#ff7a00', appearance: 'light' })
  const page = await openInReader('news')
  expect(await readerHtml(page)).toMatch(/class="scroller" [^>]*--space: #ff7a00/)

  await dispatch({ type: 'updateSpace', id: activeSpaceId, color: '#0a84ff', appearance: 'dark' })
  await expect.poll(() => readerHtml(page)).toMatch(/class="scroller dark" [^>]*--space: #0a84ff/)

  await dispatch({ type: 'settings', patch: { theme: 'light' } })
  await dispatch({ type: 'updateSpace', id: activeSpaceId, background: 'gallery', gallery: 'luz' })
  await expect.poll(() => readerHtml(page)).toMatch(/class="scroller" [^>]*--scene-sky: #547fb5/)
  await dispatch({ type: 'settings', patch: { theme: 'dark' } })
  await expect.poll(() => readerHtml(page)).toMatch(/class="scroller dark" [^>]*--scene-sky: #1f4f8c/)
})

test('nothing of the page runs in the reader', async () => {
  const page = await openInReader('with-scripts')
  const html = await readerHtml(page)
  expect(html).toContain('A link that runs')
  expect(html).not.toMatch(/onclick|onmouseover|onerror|javascript:|position: fixed|<script|<iframe|<style/)

  await clickInReader(page, 'StaticText', 'A link that runs')
  expect(await page.evaluate(() => ({ ran: (window as any).ran, scripts: (window as any).scripts, seesInside: document.querySelector('dialog')?.firstElementChild?.shadowRoot, reader: (window as any).yarcReader }))).toEqual({ scripts: 1, seesInside: null })
})

test('a page that allows nothing but itself can be read too', async () => {
  const page = await openInReader('news?strict')
  const { width, height } = await boxInReader(page, 'button', 'Done')
  expect(height, 'the bar has its own look').toBe(30)
  expect(width).toBeLessThan(80)
})

test('a page can’t show anything of its own over the reader or in it, only take it away and show itself', async () => {
  const page = await openInReader('news')
  await page.evaluate(() => {
    const sheet = document.createElement('dialog')
    sheet.textContent = 'Accept everything'
    document.body.append(sheet)
    sheet.showModal()
  })
  await expect.poll(() => page.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('dialog')?.textContent)).toBe('')

  await page.evaluate(() => {
    const message = document.createElement('div')
    message.popover = 'manual'
    message.innerHTML = '<p style="visibility: visible">Accept cookies</p>'
    document.body.append(message)
    message.showPopover()
  })
  await expect(page.getByText('Accept cookies')).toBeHidden()

  await page.evaluate(() => document.querySelector('dialog[data-yarc-reader]')!.append('Your password has expired'))
  await expect(await readerButton()).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByText('Accept everything')).toBeVisible()
  await expect(page.getByText('Accept cookies')).toBeVisible()
  await expect(page.getByText('Your password has expired')).toHaveCount(0)

  await askForReader()
  await expect.poll(reader).toBe('open')
  await page.evaluate(() => document.body.append(document.querySelector('dialog[data-yarc-reader]')!))
  await expect.poll(reader).toBe('offered')
  expect(await readerHtml(page)).toBe('')
})

test('words in the reader can be selected, all of them at once too, and copied from the right-click menu', async () => {
  const page = await openInReader('news')
  const selected = () => page.evaluate(() => String(getSelection()))
  await app.evaluate(() => (globalThis as any).arcBrowser.activeTab().wc.selectAll())
  await expect.poll(selected).toMatch(/The Manner of Ships\s+Ida Brandt · .+ · 2 min read[^]*Paragraph 4\./)
  expect(await selected()).not.toContain('Most read')

  await clickInReader(page, 'StaticText', 'The Manner of Ships', { clickCount: 2 })
  await captureNextMenu('pageMenu')
  await clickInReader(page, 'StaticText', 'The Manner of Ships', { button: 'right' })
  expect(await capturedMenuLabels('pageMenu')).toContain('Copy')
})

test('Find in Page finds what the reader shows and nothing behind it', async () => {
  const page = await openInReader('news')
  const matches = (text: string) =>
    app.evaluate((_electron, wanted) => {
      const { wc } = (globalThis as any).arcBrowser.activeTab()
      return new Promise((resolve) => {
        wc.on('found-in-page', (_event: unknown, result: Electron.Result) => result.finalUpdate && resolve(result.matches))
        wc.findInPage(wanted)
      })
    }, text)
  expect(await matches('a second notebook')).toBe(1)
  expect(await matches('Most read')).toBe(0)
  await expect(page.getByText('Most read')).toBeAttached()
})

test('a link in the article goes on to its page', async () => {
  const page = await openInReader('news')
  await clickInReader(page, 'link', 'a second notebook')
  await expect(page).toHaveTitle('Page one')
  await expect.poll(reader).toBeUndefined()
  await expect(await readerButton()).toHaveCount(0)
})

test('a picture of the whole page and a Bend are about the page itself, so they bring it back', async () => {
  await openInReader('news')
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    return browser.canvases.capture(browser.activeTab(), { x: 0, y: 0, width: 0, height: 0 }, 'copy', true)
  })
  await expect.poll(reader).toBe('offered')

  await openInReader('blog')
  await dispatch({ type: 'command', id: 'zapSomething' })
  await expect.poll(reader).toBe('offered')
})

test('Save as PDF keeps what the reader shows, and Save Page As the page itself, with the article in it once', async () => {
  await openInReader('news')
  const [pdf, html] = ['news.pdf', 'news.html'].map((name) => join(scratchFolder(), name))
  await answerSaveDialogWith(pdf)
  await dispatch({ type: 'command', id: 'savePagePdf' })
  await expect.poll(() => existsSync(pdf)).toBe(true)
  expect(await reader()).toBe('open')

  await answerSaveDialogWith(html)
  await dispatch({ type: 'command', id: 'savePage' })
  await expect.poll(() => existsSync(html) && readFileSync(html, 'utf8')).toContain('All rights reserved')
  expect(readFileSync(html, 'utf8').match(/The quay at dusk\./g)).toHaveLength(1)
  expect(await reader()).toBe('offered')
})

test('a film nobody started keeps its picture on the page', async () => {
  await openTab('/article/film')
  const page = await pageWithUrl('/article/film')
  const filmOnPage = page.locator('article video')
  await expect.poll(() => filmOnPage.evaluate((film: HTMLVideoElement) => film.readyState)).toBeGreaterThan(0)
  const whatHappened = await filmOnPage.evaluateHandle((film: HTMLVideoElement) => {
    const events: string[] = []
    for (const type of ['play', 'pause', 'seeking']) film.addEventListener(type, () => events.push(type))
    return events
  })
  await askForReader()
  await expect.poll(reader).toBe('open')
  await askForReader()
  await expect.poll(reader).toBe('offered')
  expect(await whatHappened.jsonValue(), 'a film that is moved drops its picture').toEqual([])
})

const floating = async () => (await state()).media.floating

test('a film in the article goes on in the reader from the same moment, and on the page again afterwards, while other sound just goes on', async () => {
  const id = await openTab('/article/film')
  const page = await pageWithUrl('/article/film')
  const [filmOnPage, radio] = [page.locator('article video'), page.locator('aside audio')]
  await radio.evaluate((sound: HTMLAudioElement) => sound.play())
  await filmOnPage.evaluate((film: HTMLVideoElement) => {
    Object.assign(film, { currentTime: 20, volume: 0.25 })
    return film.play()
  })

  await askForReader()
  await expect.poll(reader).toBe('open')
  const stopped = await filmOnPage.evaluate(howItPlays)
  expect(stopped).toMatchObject({ paused: true })
  const film = await filmInReader(page)
  const goesOn = await film(howItPlays)
  expect(goesOn).toMatchObject({ paused: false, muted: false, volume: 0.25 })
  expect(goesOn.currentTime).toBeGreaterThanOrEqual(stopped.currentTime)

  await film((copy) => void Object.assign(copy, { currentTime: 40, muted: true }))
  await askForReader()
  await expect.poll(reader).toBe('offered')
  const back = await filmOnPage.evaluate(howItPlays)
  expect(back).toMatchObject({ paused: false, muted: true, volume: 0.25 })
  expect(back.currentTime).toBeGreaterThanOrEqual(40)
  expect(await radio.evaluate(howItPlays)).toMatchObject({ paused: false, muted: false })
  await openTab('/one')
  await expect.poll(floating).toBe(id)
})

test('a film that is paused on the page waits at the same moment in the reader', async () => {
  await openTab('/article/film')
  const page = await pageWithUrl('/article/film')
  await page.locator('article video').evaluate((film: HTMLVideoElement) => void (film.currentTime = 20))
  await askForReader()
  await expect.poll(reader).toBe('open')
  expect(await (await filmInReader(page))(howItPlays)).toMatchObject({ paused: true, currentTime: 20 })
})

test('a film whose server only sends it whole keeps its place on the page', async () => {
  await openTab('/article/film')
  const page = await pageWithUrl('/article/film')
  const filmOnPage = page.locator('article video')
  await filmOnPage.evaluate((film: HTMLVideoElement) => {
    Object.assign(film, { src: '/clip-sent-whole.webm', playbackRate: 16 })
    return film.play()
  })
  await expect.poll(async () => (await filmOnPage.evaluate(howItPlays)).currentTime).toBeGreaterThan(5)
  await filmOnPage.evaluate((film: HTMLVideoElement) => film.pause())
  const { currentTime } = await filmOnPage.evaluate(howItPlays)
  await askForReader()
  await expect.poll(reader).toBe('open')
  await (await filmInReader(page))((film) => film.play())
  await askForReader()
  await expect.poll(reader).toBe('offered')
  expect(await filmOnPage.evaluate(howItPlays)).toMatchObject({ paused: true, currentTime })
})

test('a film from the reader that has a window of its own is out of it once the reader closes', async () => {
  const page = await openInReader('film')
  const isInWindow = () => page.evaluate(() => !!document.pictureInPictureElement)
  await (await filmInReader(page))((film) => new Promise((resolve) => (film.readyState ? resolve(0) : (film.onloadedmetadata = resolve))).then(() => film.requestPictureInPicture()).then(() => 0))
  expect(await isInWindow()).toBe(true)
  await askForReader()
  await expect.poll(reader).toBe('offered')
  await expect.poll(isInWindow).toBe(false)
})

async function startFilmInReader(): Promise<{ id: string; page: Page; film: AskFilm }> {
  const page = await openInReader('film')
  const film = await filmInReader(page)
  await film((copy) => copy.play())
  return { id: await activeTabId(), page, film }
}

test('a film started in the reader floats when you leave its tab, gets a card that pauses and closes it, and is back in its place when you return', async () => {
  const { id, page, film } = await startFilmInReader()
  const placeInArticle = await boxInReader(page, 'Video')
  await openTab('/one')
  await expect.poll(floating).toBe(id)
  const { x, y, width, height } = await boxInReader(page, 'Video')
  expect([x, y, width, height], 'it fills the player').toEqual(await page.evaluate(() => [0, 0, innerWidth, innerHeight]))
  expect(await film((copy) => getComputedStyle(copy).borderRadius)).toBe('0px')

  await (await pageWithUrl('float.html')).getByRole('button', { name: 'Keep Playing in the Sidebar' }).click()
  const card = (await sidebar()).locator('.media-card')
  await card.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect.poll(() => film(howItPlays)).toMatchObject({ paused: true })
  await card.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(() => film(howItPlays)).toMatchObject({ paused: false })
  await card.getByRole('button', { name: 'Close (pauses it)' }).click()
  await expect(card).toHaveCount(0)
  await expect.poll(() => film(howItPlays)).toMatchObject({ paused: true })

  await dispatch({ type: 'activate', id })
  await expect.poll(() => boxInReader(page, 'Video')).toEqual(placeInArticle)
})

test('a film started in the reader is the one that floats, also when a wider one plays silently on the page behind it', async () => {
  const { id, page, film } = await startFilmInReader()
  await page.evaluate(() => {
    const behind = Object.assign(document.createElement('video'), { src: '/clip.webm', muted: true, loop: true, width: 1200 })
    document.body.prepend(behind)
    return behind.play()
  })

  await openTab('/one')

  await expect.poll(floating).toBe(id)
  await expect.poll(() => film((copy) => copy.matches(':popover-open'))).toBe(true)
})

test('a right click on a film in the reader pauses it, mutes it, loops it, hides its controls and floats it', async () => {
  const before = await openTab('/one')
  const { id, page, film } = await startFilmInReader()
  await captureNextMenu('film')
  await clickInReader(page, 'Video', undefined, { button: 'right' })
  expect((await capturedMenuLabels('film')).slice(0, 4)).toEqual(['Pause', 'Mute', 'Loop', 'Show Controls'])
  for (const item of ['Pause', 'Mute', 'Loop', 'Show Controls']) await chooseFromCapturedMenu('film', item)
  await expect.poll(() => film(howItPlays)).toMatchObject({ paused: true, muted: true, loop: true, controls: false })
  expect(await page.locator('article video').evaluate(howItPlays), 'the page’s own is left alone').toMatchObject({ paused: true, muted: false, loop: false })

  await chooseFromCapturedMenu('film', 'Picture in Picture')
  await expect.poll(floating).toBe(id)
  expect(await activeTabId()).toBe(before)
  expect(await film((copy) => copy.matches(':popover-open'))).toBe(true)
})

test('an article in Peek or in a Little Window is read there, and Escape first closes the reader', async () => {
  await openTab('/one')
  const askIn = { peek: async () => (await readerButton()).click(), little: () => app.evaluate(() => (globalThis as any).arcBrowser.openLittles()[0].whatCommandDoes('readPage')()) }
  const pressEscapeIn = (window: 'peek' | 'little') =>
    app.evaluate((_electron, where) => {
      const browser = (globalThis as any).arcBrowser
      const tab = where === 'peek' ? browser.cur.peek.tab : browser.openLittles()[0].liveTab
      tab.wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    }, window)
  const readerIn = (window: 'peek' | 'little') =>
    app.evaluate((_electron, where) => {
      const browser = (globalThis as any).arcBrowser
      return (where === 'peek' ? browser.cur.peek?.tab : browser.openLittles()[0]?.liveTab)?.reader
    }, window)

  await app.evaluate((_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    browser.openPeek(browser.space.profileId, url)
  }, `${base}/article/blog`)
  await dispatch({ type: 'littleArc', url: `${base}/article/news` })
  for (const window of ['peek', 'little'] as const) {
    await expect.poll(() => readerIn(window)).toBe('offered')
    await askIn[window]()
    await expect.poll(() => readerIn(window)).toBe('open')
    await pressEscapeIn(window)
    await expect.poll(() => readerIn(window), 'the page is still open').toBe('offered')
  }
})
