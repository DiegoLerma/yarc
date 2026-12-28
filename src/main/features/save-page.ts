// Keeping what a tab shows as a file. Loaded on first use, by savePage in page-actions.ts.
import { app, dialog, type BaseWindow, type WebContents, type WebFrameMain } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileNameFrom } from '../../shared/file-name'
import type { Browser } from '../browser'
import { pageAsPdf } from '../core/page-pdf'
import { copyPdfWithEdits, findPdfViewer, isPdf, pdfMayHaveEdits } from '../core/page-scripts'
import { SAVING_WITHOUT_EDITS, type Question } from './questions'

const COULD_NOT_SAVE_PDF = 'Couldn’t save the PDF'
const STILL_OPENING = 'You can save this PDF once all of it has opened'
const KINDS_OF_FORM = ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain']

export interface PageToSave {
  downloads: Browser['downloads']
  wc: WebContents
  window: BaseWindow
  sentFormTo?: string
  clickedFrame?: WebFrameMain | null
  backToPage(): Promise<void>
  ask(question: Question): Promise<boolean>
}

/** `shownPdf`: the PDF the tab shows, which may be gone by now. */
export type WayToSave = 'html' | 'pdf' | 'shownPdf'

/** Resolves to what there is to say about it. */
export async function save(page: PageToSave, as: WayToSave): Promise<string | undefined> {
  const viewer = findPdfViewer(page.wc, page.clickedFrame)
  if (viewer) return savePdf(page, viewer)
  if (as === 'shownPdf') return COULD_NOT_SAVE_PDF
  if (cameFromForm(page, page.wc.getURL()) && (await isPdf(page.wc).catch(() => false))) return STILL_OPENING
  return as === 'pdf' ? savePageAsPdf(page) : saveWebPage(page)
}

/** Its address gives another page. Electron doesn't tell, but Chromium keeps the form, and its kind, to be able to send it again: behind the address of the page or frame that answers it. */
function cameFromForm({ wc: { navigationHistory }, sentFormTo }: PageToSave, address: string): boolean {
  const kept = Buffer.from(navigationHistory.getEntryAtIndex(navigationHistory.getActiveIndex())?.pageState ?? '', 'base64').toString('utf16le')
  const keptFromAddress = kept.slice(Math.max(0, kept.indexOf(address)))
  return address === sentFormTo || KINDS_OF_FORM.some((kind) => keptFromAddress.includes(kind))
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
    await page.backToPage()
    await page.wc.savePage(file, 'HTMLComplete')
    if (!existsSync(file)) throw new Error('Chromium says it saved the page, but didn’t')
  } catch {
    return 'Couldn’t save the page'
  }
}

async function savePageAsPdf(page: PageToSave): Promise<string | undefined> {
  const address = page.wc.getURL()
  const { session } = page.wc
  // Made at once: the page may go on or close while the dialog is open.
  const making = pageAsPdf(page.wc).catch(() => undefined)
  const file = await chooseFile(page, 'PDF', 'pdf')
  if (!file) return
  const pdf = await making
  const problem = pdf ? await page.downloads.keep(file, address, session, pdf) : 'the page can’t be printed'
  return problem && `${COULD_NOT_SAVE_PDF}: ${problem}`
}

async function savePdf(page: PageToSave, viewer: WebFrameMain): Promise<string | undefined> {
  const { downloads, wc, ask } = page
  try {
    const address = viewer.parent?.url ?? wc.getURL()
    const fromForm = cameFromForm(page, address)
    const answer = await copyPdfWithEdits(viewer).catch(() => undefined)
    if (answer === 'copying already') return 'Still copying the PDF…'
    const copy = typeof answer === 'object' ? answer : undefined
    if (!copy && fromForm) return answer === 'still opening' ? STILL_OPENING : COULD_NOT_SAVE_PDF
    const mayLoseEdits = !copy && (await pdfMayHaveEdits(viewer))
    if (mayLoseEdits && !(await ask(SAVING_WITHOUT_EDITS))) return
    downloads.saveAs(wc, copy?.url ?? address, copy?.name)
  } catch {
    return COULD_NOT_SAVE_PDF
  }
}
