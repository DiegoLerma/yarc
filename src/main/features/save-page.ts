// Keeping what a tab shows as a file. Loaded on first use, by savePage in page-actions.ts.
import { app, dialog, type BaseWindow, type WebContents, type WebFrameMain } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileNameFrom } from '../../shared/file-name'
import type { Browser } from '../browser'
import { pageAsPdf } from '../core/page-pdf'
import { copyPdfWithEdits, findPdfViewer, pdfMayHaveEdits } from '../core/page-scripts'
import { SAVING_WITHOUT_EDITS, type Question } from './questions'

const COULD_NOT_SAVE_PDF = 'Couldn’t save the PDF'

export interface PageToSave {
  downloads: Browser['downloads']
  wc: WebContents
  window: BaseWindow
  clickedFrame?: WebFrameMain | null
  ask(question: Question): Promise<boolean>
}

/** `shownPdf`: the PDF the tab shows, which may be gone by now. */
export type WayToSave = 'html' | 'pdf' | 'shownPdf'

/** Resolves to what there is to say about it. */
export async function save(page: PageToSave, as: WayToSave): Promise<string | undefined> {
  const viewer = findPdfViewer(page.wc, page.clickedFrame)
  if (viewer) return savePdf(page, viewer)
  if (as === 'shownPdf') return COULD_NOT_SAVE_PDF
  return as === 'pdf' ? savePageAsPdf(page) : saveWebPage(page)
}

async function chooseFile({ wc, window }: PageToSave, name: string, extension: string): Promise<string | undefined> {
  const { canceled, filePath } = await dialog.showSaveDialog(window, {
    defaultPath: join(app.getPath('downloads'), `${fileNameFrom(wc.getTitle())}.${extension}`),
    filters: [{ name, extensions: [extension] }]
  })
  return canceled ? undefined : filePath
}

async function saveWebPage(page: PageToSave): Promise<string | undefined> {
  const file = await chooseFile(page, 'Web Page, Complete', 'html')
  if (!file) return
  try {
    if (page.wc.isDestroyed()) throw new Error('The tab closed while the dialog was open')
    await page.wc.savePage(file, 'HTMLComplete')
    if (!existsSync(file)) throw new Error('Chromium says it saved the page, but didn’t')
  } catch {
    return 'Couldn’t save the page'
  }
}

async function savePageAsPdf(page: PageToSave): Promise<string | undefined> {
  const address = page.wc.getURL()
  // Made at once: the page may go on or close while the dialog is open.
  const making = pageAsPdf(page.wc).catch(() => undefined)
  const file = await chooseFile(page, 'PDF', 'pdf')
  if (!file) return
  const pdf = await making
  const problem = pdf ? await page.downloads.keep(file, address, pdf) : 'the page can’t be printed'
  return problem && `${COULD_NOT_SAVE_PDF}: ${problem}`
}

async function savePdf({ downloads, wc, ask }: PageToSave, viewer: WebFrameMain): Promise<string | undefined> {
  try {
    const address = viewer.parent?.url ?? wc.getURL()
    const copy = await copyPdfWithEdits(viewer).catch(() => undefined)
    if (copy === 'copying already') return 'Still copying the PDF…'
    const mayLoseEdits = !copy && (await pdfMayHaveEdits(viewer))
    if (mayLoseEdits && !(await ask(SAVING_WITHOUT_EDITS))) return
    downloads.saveAs(wc, copy?.url ?? address, copy?.name)
  } catch {
    return COULD_NOT_SAVE_PDF
  }
}
