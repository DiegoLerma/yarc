import { statSync } from 'node:fs'
import { basename } from 'node:path'
import { PAGES_FROM_DISK, permissionOrigin } from '../../shared/permissions.ts'

export interface FileUse {
  filePath: string
  isDirectory: boolean
  fileAccessType: 'readable' | 'writable'
}

interface SaveDialog {
  site: string
  wcId: number
  fileName: string
  askedAbout: Set<string>
}

const REFUSALS_BEFORE_QUIET = 3

export function siteForFiles(url: string): string {
  // A page that a site wrote itself has the site's origin.
  const address = url.replace(/^blob:/, '')
  return address.startsWith('file:') ? PAGES_FROM_DISK : permissionOrigin(address)
}

export class FileAccess {
  readonly allowedBySite = new Map<string, Set<string>>()
  private refusedBySite = new Map<string, string[]>()
  private saveDialogs = new Map<number, SaveDialog>()
  private lastSaveDialog = 0

  decided(site: string, use: FileUse): boolean | undefined {
    const writing = use.fileAccessType === 'writable'
    // Chromium only gives a page the files that the user chose or dropped on it.
    if (!writing && !use.isDirectory) return true
    const allowed = this.allowedBySite.get(site)
    if (allowed?.has(keyFor(use))) return true
    // For a page that renames a file, Electron also checks the folder around it.
    const neverGiven = writing && use.isDirectory && !allowed?.has(keyFor({ ...use, fileAccessType: 'readable' }))
    const refused = this.refusedBySite.get(site) ?? []
    if (neverGiven || refused.length >= REFUSALS_BEFORE_QUIET) return false
    // The save dialog empties a file that is chosen again: without the question, its contents would be gone without a word.
    const mayAskAgain = !use.isDirectory && isEmptyFile(use.filePath)
    return refused.includes(keyFor(use)) && !mayAskAgain ? false : undefined
  }

  note(site: string, use: FileUse, allow: boolean): void {
    if (allow) this.allowedBySite.set(site, (this.allowedBySite.get(site) ?? new Set<string>()).add(keyFor(use)))
    else this.refusedBySite.set(site, [...(this.refusedBySite.get(site) ?? []), keyFor(use)])
  }

  /** Electron tells which file was chosen only when somebody asks about it: YARC's script in the page does that next. */
  saveDialogClosed(site: string, wcId: number, fileName: string): number {
    this.saveDialogs.set(++this.lastSaveDialog, { site, wcId, fileName, askedAbout: new Set() })
    return this.lastSaveDialog
  }

  noticeAskedAbout(site: string, file: FileUse): boolean {
    if (file.isDirectory || file.fileAccessType === 'readable' || this.allowedBySite.get(site)?.has(keyFor(file))) return false
    const waiting = [...this.saveDialogs.values()].filter((dialog) => dialog.site === site && dialog.fileName === basename(file.filePath))
    for (const { askedAbout } of waiting) askedAbout.add(file.filePath)
    return waiting.length > 0
  }

  /** Not when the page asked about a second file of that name at that moment: nobody can tell which one was chosen. */
  allowChosen(dialogId: number, wcId: number, alreadyAllowed: boolean): boolean {
    const dialog = this.saveDialogs.get(dialogId)
    if (dialog?.wcId !== wcId) return false
    this.saveDialogs.delete(dialogId)
    if (alreadyAllowed) return true
    const [filePath, another] = dialog.askedAbout
    if (!filePath || another || !isEmptyFile(filePath)) return false
    this.note(dialog.site, { filePath, isDirectory: false, fileAccessType: 'writable' }, true)
    return true
  }

  pageLeft(wcId: number): void {
    for (const [id, dialog] of this.saveDialogs) if (dialog.wcId === wcId) this.saveDialogs.delete(id)
  }
}

const keyFor = ({ isDirectory, fileAccessType, filePath }: FileUse): string => `${isDirectory} ${fileAccessType} ${filePath}`

export function isEmptyFile(path: string): boolean {
  try {
    return statSync(path).size === 0
  } catch {
    return false
  }
}
