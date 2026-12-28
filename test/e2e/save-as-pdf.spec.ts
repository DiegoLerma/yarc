import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, capturedMenuLabels, captureNextMenu, chooseFromCapturedMenu, dispatch, openTab, overlay, pageWithUrl, restart, scratchFolder, state, toasts, useApp } from './app'

useApp()

/** The system's save dialog answers `path`; the name it was opened with is kept. */
const chooseInSaveDialog = (path: string) =>
  app.evaluate(({ dialog }, chosen) => {
    dialog.showSaveDialog = (async (_window: unknown, { defaultPath }: Electron.SaveDialogOptions) => {
      Object.assign(globalThis, { offeredPath: defaultPath })
      return { canceled: false, filePath: chosen }
    }) as typeof dialog.showSaveDialog
  }, path)
const nameInDialog = async () => String(await app.evaluate(() => (globalThis as any).offeredPath)).split(/[\\/]/).pop()

const computerIsIn = (country: string) =>
  app.evaluate(({ app }, code) => {
    app.getLocaleCountryCode = () => code
  }, country)

const downloads = async () => (await state()).downloads.map(({ filename, state }) => [filename, state])
const said = async () => (await (await toasts()).locator('.toast').allTextContents()).join()
const paperInMillimetres = (pdf: string) =>
  /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/
    .exec(readFileSync(pdf, 'latin1'))
    ?.slice(1)
    .map((points) => Math.round((Number(points) / 72) * 25.4))

test('a page is saved as a PDF on the paper people use where you live, and is among your downloads', async () => {
  await openTab('/one')
  await computerIsIn('US')
  const american = join(scratchFolder(), 'one.pdf')
  await chooseInSaveDialog(american)

  await dispatch({ type: 'command', id: 'savePagePdf' })

  await expect.poll(downloads).toEqual([['one.pdf', 'completed']])
  expect(await nameInDialog()).toBe('Page one.pdf')
  await expect.poll(said).toContain('Saved one.pdf')
  expect(paperInMillimetres(american), 'Letter').toEqual([216, 279])

  await computerIsIn('NL')
  const dutch = join(scratchFolder(), 'een.pdf')
  await chooseInSaveDialog(dutch)
  await captureNextMenu('pageMenu')
  await (await pageWithUrl('/one')).click('h1', { button: 'right' })
  const labels = await capturedMenuLabels('pageMenu')
  expect(labels.slice(labels.indexOf('Save Page As…'))).toEqual(expect.arrayContaining(['Save as PDF…', 'Print…']))
  await chooseFromCapturedMenu('pageMenu', 'Save as PDF…')

  await expect.poll(downloads).toEqual([['een.pdf', 'completed'], ['one.pdf', 'completed']])
  expect(paperInMillimetres(dutch), 'A4').toEqual([210, 297])
})

test('a page that asks for its own paper gets it', async () => {
  await openTab('/one')
  await (await pageWithUrl('/one')).addStyleTag({ content: '@page { size: 100mm 50mm }' })
  const ticket = join(scratchFolder(), 'ticket.pdf')
  await chooseInSaveDialog(ticket)

  await dispatch({ type: 'command', id: 'savePagePdf' })

  await expect.poll(downloads).toEqual([['ticket.pdf', 'completed']])
  expect(paperInMillimetres(ticket)).toEqual([100, 50])
})

test('a PDF that can’t be saved in the place you chose says so, and isn’t among your downloads', async () => {
  await openTab('/one')
  const folder = scratchFolder()
  const taken = join(folder, 'taken.pdf')
  mkdirSync(taken)
  await chooseInSaveDialog(taken)

  await dispatch({ type: 'command', id: 'savePagePdf' })
  await expect.poll(said).toContain('Couldn’t save the PDF')

  await chooseInSaveDialog(join(folder, 'missing', 'one.pdf'))
  await dispatch({ type: 'command', id: 'savePagePdf' })
  await expect.poll(said).toContain('Couldn’t save the PDF: YARC can’t save files in that folder')
  expect(await downloads()).toEqual([])
})

test('a page saved as a PDF is still among your downloads after a restart', async () => {
  await openTab('/one')
  await chooseInSaveDialog(join(scratchFolder(), 'kept.pdf'))
  await dispatch({ type: 'command', id: 'savePagePdf' })
  await expect.poll(downloads).toEqual([['kept.pdf', 'completed']])

  await restart()

  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'downloads' } })
  const row = (await overlay()).locator('.lib-row', { hasText: 'kept.pdf' })
  await expect(row.getByRole('button', { name: 'Open kept.pdf' })).toBeVisible()
})
