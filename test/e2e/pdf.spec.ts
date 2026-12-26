import { expect, test, type Page } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { answerQuestion, answerSaveDialogWith, app, base, capturedMenuLabels, captureNextMenu, chooseFromCapturedMenu, dispatch, FORM_PDF, hits, mod, nextPdfStopsHalfway, openTab, pageWithUrl, pressInActiveTab, question, scratchFolder, space, state, toasts, useApp } from './app'

useApp()

const VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai'

const runInPdfViewer = <T>(code: string): Promise<T> =>
  app.evaluate(
    (_electron, [origin, source]) =>
      (globalThis as any).arcBrowser
        .allTabs()
        .flatMap((tab: any) => tab.wc.mainFrame.framesInSubtree)
        .find((frame: Electron.WebFrameMain) => frame.origin === origin)
        ?.executeJavaScript(source),
    [VIEWER, code] as const
  )
const TOOLBAR = `document.querySelector('pdf-viewer')?.shadowRoot?.querySelector('viewer-toolbar')?.shadowRoot`
const percentInToolbar = () => runInPdfViewer<string>(`${TOOLBAR}.querySelector('#zoom-controls input').value`)
/** With the room Chromium's viewer keeps free for a scroll bar, also where it then shows none. */
const partOfTheWidth = () =>
  runInPdfViewer<number>(`{
    const { viewport } = document.querySelector('pdf-viewer')
    ;(viewport.getPageScreenRect(0).width + viewport.scrollbarWidth) / viewport.size.width
  }`)

async function pdfIsShown(): Promise<void> {
  await expect.poll(() => runInPdfViewer(`${TOOLBAR}?.querySelector('viewer-page-selector')?.shadowRoot?.querySelector('#pagelength')?.textContent`), { message: 'the viewer has the PDF’s one page' }).toBe('1')
  await expect.poll(() => runInPdfViewer(`document.querySelector('pdf-viewer').loadState_`), { message: 'all of the PDF is here' }).toBe('success')
}

const pointOnThePdf = (partAcross: number, partDown: number) =>
  runInPdfViewer<{ x: number; y: number }>(`{
    const viewer = document.querySelector('pdf-viewer')
    const scroller = viewer.shadowRoot.querySelector('#scroller').getBoundingClientRect(), page = viewer.viewport.getPageScreenRect(0);
    ({ x: scroller.x + page.x + page.width * ${partAcross}, y: scroller.y + page.y + page.height * ${partDown} })
  }`)
const SENTENCE = [0.25, 0.055] as const
const FIELD = [0.5, 0.25] as const

async function openPdf(path = '/form.pdf'): Promise<Page> {
  await openTab(path)
  await pdfIsShown()
  return pageWithUrl(path)
}

const submitForm = async ({ action = '/made-for-you', enctype = 'application/x-www-form-urlencoded', target = '' } = {}) =>
  (await pageWithUrl('/one')).evaluate((sent) => {
    const form = Object.assign(document.createElement('form'), { method: 'post', ...sent })
    document.body.append(form)
    form.submit()
  }, { action, enctype, target })

async function sendFormForPdf(enctype?: string): Promise<void> {
  await openTab('/one')
  await submitForm({ enctype })
}

const pdfIsHalfway = () => expect.poll(() => runInPdfViewer(`document.querySelector('pdf-viewer')?.loadState_`), { message: 'the PDF is still coming in' }).toBe('loading')
const timesMadeForYou = () => hits.filter((hit) => hit === '/made-for-you').length

async function fillIn(page: Page, text: string): Promise<void> {
  const field = await pointOnThePdf(...FIELD)
  // The viewer takes no clicks until Chromium has drawn the page.
  await expect
    .poll(
      async () => {
        await page.mouse.click(field.x, field.y)
        return runInPdfViewer(`document.querySelector('pdf-viewer').formFieldFocus_`)
      },
      { message: 'the field has the keys' }
    )
    .toBe('text')
  await page.keyboard.type(text)
}

const said = async () => (await (await toasts()).locator('.toast').allTextContents()).join()

// The system's own save dialog can't be driven here: this does what choosing a place in it does.
const chooseInNextSaveDialog = (path: string) =>
  app.evaluate((_electron, chosen) => {
    const { session } = (globalThis as any).arcBrowser.activeTab().wc
    session.once('will-download', (_event: Electron.Event, item: Electron.DownloadItem) => {
      Object.assign(globalThis, { placeOffered: item.getSavePath() === '' && (item.getSaveDialogOptions().defaultPath || item.getFilename()) })
      item.setSavePath(chosen)
    })
  }, path)
const nameInDialog = async () => String(await app.evaluate(() => (globalThis as any).placeOffered)).split(/[\\/]/).pop()
const downloads = async () => (await state()).downloads.map(({ filename, state }) => [filename, state])
const saidAndSaved = async () => [await said(), await downloads()]

async function savePdfInside(page: Page): Promise<void> {
  // The viewer takes no clicks until Chromium has drawn it.
  await expect
    .poll(async () => {
      await captureNextMenu('pdfMenu')
      await page.locator('iframe').click({ button: 'right' })
      return capturedMenuLabels('pdfMenu')
    })
    .toContain('Save PDF As…')
  await chooseFromCapturedMenu('pdfMenu', 'Save PDF As…')
}

test('zooming a PDF makes the PDF larger and smaller, and the message says how large it is', async () => {
  await openPdf()
  const before = Number.parseInt(await percentInToolbar())

  await pressInActiveTab('=', [mod])
  await expect.poll(async () => Number.parseInt(await percentInToolbar())).toBeGreaterThan(before)
  await expect.poll(async () => (await said()) === `Zoom ${await percentInToolbar()}`).toBe(true)

  await dispatch({ type: 'zoom', delta: 0 })
  await expect.poll(partOfTheWidth, { message: 'the page is as wide as the window' }).toBeCloseTo(1, 1)
  await expect.poll(async () => (await said()) === `Zoom ${await percentInToolbar()}`).toBe(true)

  const fitting = Number.parseInt(await percentInToolbar())
  await pressInActiveTab('-', [mod])
  await expect.poll(async () => Number.parseInt(await percentInToolbar())).toBeLessThan(fitting)
  await expect.poll(async () => (await said()) === `Zoom ${await percentInToolbar()}`).toBe(true)
})

test('Ctrl and the mouse wheel zoom a PDF', async () => {
  test.skip(process.platform === 'darwin', 'macOS zooms with a pinch, which the viewer does itself')
  await openPdf()
  const before = Number.parseInt(await percentInToolbar())
  await app.evaluate(() => (globalThis as any).arcBrowser.activeTab().wc.sendInputEvent({ type: 'mouseWheel', x: 600, y: 400, deltaX: 0, deltaY: 120, wheelTicksY: 1, modifiers: ['control'] }))
  await expect.poll(async () => Number.parseInt(await percentInToolbar())).toBeGreaterThan(before)
  await expect.poll(async () => (await said()) === `Zoom ${await percentInToolbar()}`).toBe(true)
})

test('Save Page As on a PDF saves the PDF, also one a site only makes for a form you sent', async () => {
  await sendFormForPdf()
  await pdfIsShown()
  const file = join(scratchFolder(), 'mine.pdf')
  await chooseInNextSaveDialog(file)

  await dispatch({ type: 'command', id: 'savePage' })

  await expect.poll(downloads).toEqual([['mine.pdf', 'completed']])
  expect(await nameInDialog()).toBe('made-for-you.pdf')
  expect(readFileSync(file, 'latin1')).toBe(FORM_PDF)
  expect(timesMadeForYou(), 'the site isn’t asked for it again').toBe(1)
})

test('a PDF a site made for a form you sent can be saved once all of it is here, and until then YARC says so', async () => {
  const sendTheRest = nextPdfStopsHalfway()
  await sendFormForPdf()
  await pdfIsHalfway()
  const file = join(scratchFolder(), 'mine.pdf')
  await chooseInNextSaveDialog(file)

  await dispatch({ type: 'command', id: 'savePage' })
  await expect.poll(saidAndSaved).toEqual(['You can save this PDF once all of it has opened', []])

  sendTheRest()
  await pdfIsShown()
  await dispatch({ type: 'command', id: 'savePage' })
  await expect.poll(downloads).toEqual([['mine.pdf', 'completed']])
  expect(readFileSync(file, 'latin1')).toBe(FORM_PDF)
  expect(timesMadeForYou(), 'the site isn’t asked for it again').toBe(1)
})

test('saving a PDF made for a form the moment it appears doesn’t save an empty page instead', async () => {
  nextPdfStopsHalfway()
  await answerSaveDialogWith(join(scratchFolder(), 'mine.pdf'))
  await openTab('/one')
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.activeTab().wc.once('did-navigate', () => browser.dispatch({ type: 'command', id: 'savePagePdf' }))
  })
  await submitForm()

  await expect.poll(saidAndSaved).toEqual(['You can save this PDF once all of it has opened', []])
})

test('a PDF made for a form that YARC can’t copy isn’t swapped for the page at its address', async () => {
  await sendFormForPdf('multipart/form-data')
  await pdfIsShown()
  await runInPdfViewer(`Object.defineProperty(document.querySelector('pdf-viewer'), 'currentController', { value: {} }); 1`)
  await chooseInNextSaveDialog(join(scratchFolder(), 'mine.pdf'))

  await dispatch({ type: 'command', id: 'savePage' })

  await expect.poll(saidAndSaved).toEqual(['Couldn’t save the PDF', []])
  expect(timesMadeForYou()).toBe(1)
})

test('a PDF with an address of its own is saved at once, also while it is still loading', async () => {
  nextPdfStopsHalfway()
  await openTab('/form.pdf')
  await pdfIsHalfway()
  const file = join(scratchFolder(), 'form.pdf')
  await chooseInNextSaveDialog(file)

  await dispatch({ type: 'command', id: 'savePage' })

  await expect.poll(downloads).toEqual([['form.pdf', 'completed']])
  expect(readFileSync(file, 'latin1')).toBe(FORM_PDF)
  await pdfIsHalfway()
})

test('a PDF with an address of its own is saved at once also inside a page a site made for a form you sent', async () => {
  nextPdfStopsHalfway()
  await openTab('/one')
  await submitForm({ action: '/page-with-a-pdf' })
  await pdfIsHalfway()
  const file = join(scratchFolder(), 'form.pdf')
  await chooseInNextSaveDialog(file)

  await savePdfInside(await pageWithUrl('/page-with-a-pdf'))

  await expect.poll(downloads).toEqual([['form.pdf', 'completed']])
  expect(readFileSync(file, 'latin1')).toBe(FORM_PDF)
  await pdfIsHalfway()
})

test('a PDF made for a form inside a page isn’t swapped for the page at its address either', async () => {
  nextPdfStopsHalfway()
  await openTab('/one')
  const page = await pageWithUrl('/one')
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<iframe name="document" width="600" height="400"></iframe>'))
  await submitForm({ target: 'document' })
  await pdfIsHalfway()
  await chooseInNextSaveDialog(join(scratchFolder(), 'mine.pdf'))

  await savePdfInside(page)

  await expect.poll(saidAndSaved).toEqual(['You can save this PDF once all of it has opened', []])
  expect(timesMadeForYou()).toBe(1)
})

test('a Little Window says itself that its PDF is still opening, also when it is the only window', async () => {
  nextPdfStopsHalfway()
  await dispatch({ type: 'littleArc', url: `${base}/one` })
  await submitForm()
  await pdfIsHalfway()
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.close())

  await app.evaluate(() => (globalThis as any).arcBrowser.openLittles()[0].whatCommandDoes('savePage')())

  await expect.poll(saidAndSaved).toEqual(['You can save this PDF once all of it has opened', []])
})

test('a PDF you filled in is saved with what you wrote in it, also when you are still in the field', async () => {
  const page = await openPdf()
  const file = join(scratchFolder(), 'filled-in.pdf')
  await chooseInNextSaveDialog(file)
  await fillIn(page, 'Zeemeeuw')

  await dispatch({ type: 'command', id: 'savePage' })

  await expect.poll(downloads).toEqual([['filled-in.pdf', 'completed']])
  expect(await nameInDialog()).toBe('form.pdf')
  expect(readFileSync(file, 'latin1')).toContain('Zeemeeuw')
})

test('saving a large filled-in PDF twice at once saves it once, and it can be saved again after', async () => {
  await fillIn(await openPdf('/large-form.pdf'), 'Zeemeeuw')
  const [first, second] = ['first.pdf', 'second.pdf'].map((name) => join(scratchFolder(), name))
  await chooseInNextSaveDialog(first)

  await Promise.all([1, 2].map(() => dispatch({ type: 'command', id: 'savePage' })))
  await expect((await toasts()).locator('.toast', { hasText: 'Still copying the PDF' })).toBeVisible()
  await expect.poll(downloads).toEqual([['first.pdf', 'completed']])
  expect(readFileSync(first, 'latin1').includes('Zeemeeuw')).toBe(true)

  await chooseInNextSaveDialog(second)
  await dispatch({ type: 'command', id: 'savePage' })
  await expect.poll(downloads).toEqual([['second.pdf', 'completed'], ['first.pdf', 'completed']])
  expect(readFileSync(second, 'latin1').includes('Zeemeeuw')).toBe(true)
})

test('a filled-in PDF YARC can’t copy is only saved without your changes when you say so', async () => {
  await fillIn(await openPdf(), 'Zeemeeuw')
  await runInPdfViewer(`Object.defineProperty(document.querySelector('pdf-viewer'), 'currentController', { value: {} }); 1`)
  const file = join(scratchFolder(), 'empty.pdf')
  await chooseInNextSaveDialog(file)

  await dispatch({ type: 'command', id: 'savePage' })
  await expect(await question()).toContainText('Save the PDF without what you filled in?')
  await answerQuestion('Cancel')
  expect(await downloads()).toEqual([])

  await dispatch({ type: 'command', id: 'savePage' })
  await answerQuestion('Save Without Changes')
  await expect.poll(downloads).toEqual([['empty.pdf', 'completed']])
  expect(readFileSync(file, 'latin1')).toBe(FORM_PDF)
})

test('closing a PDF you are filling in says so, and Undo gives it back with what you wrote', async () => {
  await openTab('/one')
  const page = await openPdf()
  const id = (await space()).activeItemId
  await fillIn(page, 'Zeemeeuw')
  // Playwright's keys don't reach YARC, which only looks for text where a letter was typed.
  await pressInActiveTab('A', [])

  await pressInActiveTab('W', [mod])
  await (await toasts()).locator('.toast', { hasText: 'Closed a page you were writing in' }).getByRole('button', { name: 'Undo' }).click()

  await expect.poll(async () => (await space()).activeItemId).toBe(id)
  const file = join(scratchFolder(), 'taken-back.pdf')
  await chooseInNextSaveDialog(file)
  await dispatch({ type: 'command', id: 'savePage' })
  await expect.poll(downloads).toEqual([['taken-back.pdf', 'completed']])
  expect(readFileSync(file, 'latin1')).toContain('Zeemeeuw')
})

test('a PDF you drew on is saved with the drawing', async () => {
  const page = await openPdf()
  const file = join(scratchFolder(), 'drawn.pdf')
  await chooseInNextSaveDialog(file)
  await runInPdfViewer(`${TOOLBAR}.querySelector('#annotate').click()`)
  await expect
    .poll(
      async () => {
        const [from, to] = [await pointOnThePdf(0.3, 0.2), await pointOnThePdf(0.6, 0.3)]
        await page.mouse.move(from.x, from.y)
        await page.mouse.down()
        await page.mouse.move(to.x, to.y, { steps: 5 })
        await page.mouse.up()
        return runInPdfViewer(`document.querySelector('pdf-viewer').hasInk2AnnotationEdits_()`)
      },
      { message: 'the PDF has a line drawn on it' }
    )
    .toBe(true)

  await dispatch({ type: 'command', id: 'savePage' })

  await expect.poll(downloads).toEqual([['drawn.pdf', 'completed']])
  expect(FORM_PDF).not.toContain('/XObject')
  expect(readFileSync(file, 'latin1')).toContain('/XObject')
})

test('right-clicking a PDF offers to save and print it, and to copy and look up the text you selected', async () => {
  const page = await openPdf()
  const sentence = await pointOnThePdf(...SENTENCE)
  await captureNextMenu('pdfMenu')
  await page.mouse.click(sentence.x, sentence.y, { button: 'right' })
  const labels = await capturedMenuLabels('pdfMenu')
  expect(labels).toEqual(expect.arrayContaining(['Back', 'Forward', 'Reload', 'Save PDF As…', 'Print…', 'Copy URL', 'Inspect']))
  expect(labels).not.toContain('Save Page As…')

  const file = join(scratchFolder(), 'form.pdf')
  await chooseInNextSaveDialog(file)
  await chooseFromCapturedMenu('pdfMenu', 'Save PDF As…')
  await expect.poll(() => existsSync(file) && readFileSync(file, 'latin1')).toBe(FORM_PDF)

  await expect
    .poll(
      async () => {
        await page.mouse.click(sentence.x, sentence.y, { clickCount: 3 })
        return runInPdfViewer(`document.querySelector('pdf-viewer').currentController.getSelectedText().then(({ selectedText }) => selectedText.trim())`)
      },
      { message: 'the sentence is selected' }
    )
    .toBe('Name of the vessel below')
  await captureNextMenu('textMenu')
  await page.mouse.click(sentence.x, sentence.y, { button: 'right' })
  expect(await capturedMenuLabels('textMenu')).toEqual(expect.arrayContaining([expect.stringMatching(/copy/i), expect.stringMatching(/^Search .+ for “Name of the vessel below”/)]))
})

test('Save PDF As works when the PDF was reloaded while the menu was open, and says so when the PDF is gone', async () => {
  const page = await openPdf()
  const sentence = await pointOnThePdf(...SENTENCE)
  const openMenu = async (name: string) => {
    await captureNextMenu(name)
    await page.mouse.click(sentence.x, sentence.y, { button: 'right' })
    expect(await capturedMenuLabels(name)).toContain('Save PDF As…')
  }
  const shownViewer = () => app.evaluate((_electron, origin) => (globalThis as any).arcBrowser.activeTab().wc.mainFrame.frames.find((frame: Electron.WebFrameMain) => frame.origin === origin)?.frameToken, VIEWER)
  await openMenu('beforeReload')
  const viewerBefore = await shownViewer()
  await dispatch({ type: 'reload' })
  await expect.poll(shownViewer).not.toBe(viewerBefore)
  await pdfIsShown()
  const file = join(scratchFolder(), 'form.pdf')
  await chooseInNextSaveDialog(file)

  await chooseFromCapturedMenu('beforeReload', 'Save PDF As…')
  await expect.poll(() => existsSync(file) && readFileSync(file, 'latin1')).toBe(FORM_PDF)

  await openMenu('beforeLeaving')
  await dispatch({ type: 'open', url: `${base}/one`, where: 'current' })
  await expect((await pageWithUrl('/one')).locator('h1')).toHaveText('one')
  await chooseFromCapturedMenu('beforeLeaving', 'Save PDF As…')
  await expect((await toasts()).locator('.toast', { hasText: 'Couldn’t save the PDF' })).toBeVisible()
})

test('a PDF viewer YARC can’t talk to gets no message about a zoom, and its PDF is saved all the same', async () => {
  await openPdf()
  await runInPdfViewer(`Object.defineProperties(document.querySelector('pdf-viewer'), { viewport: { value: {} }, currentController: { value: {} } }); 1`)

  await dispatch({ type: 'zoom', delta: 1 })
  expect(await app.evaluate(() => !!(globalThis as any).arcBrowser.window.toasts)).toBe(false)

  const file = join(scratchFolder(), 'form.pdf')
  await chooseInNextSaveDialog(file)
  await dispatch({ type: 'command', id: 'savePage' })
  await expect.poll(() => existsSync(file) && readFileSync(file, 'latin1')).toBe(FORM_PDF)
})
