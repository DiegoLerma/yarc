import type { IpcMainInvokeEvent, Session, WebContents } from 'electron'
import { join } from 'node:path'
import { PAGE_IPC } from '../../shared/ipc'
import { siteForFiles } from './file-access'
import { handlePage } from './page-ipc'

const PRELOAD = join(__dirname, '../preload/save-dialog.js')

export interface SaveDialogHost {
  closed(page: WebContents, site: string, fileName: string): number
  chosenFileAskedAbout(page: WebContents, dialog: number, alreadyAllowed: boolean): boolean
}

const hosts = new WeakMap<Session, SaveDialogHost>()
let listening = false

const pageHost = ({ sender, senderFrame }: IpcMainInvokeEvent): SaveDialogHost | undefined => (senderFrame === sender.mainFrame ? hosts.get(sender.session) : undefined)

export function hearOfSaveDialogs(ses: Session, host: SaveDialogHost): void {
  hosts.set(ses, host)
  ses.registerPreloadScript({ type: 'frame', filePath: PRELOAD })
  if (listening) return
  listening = true
  handlePage(PAGE_IPC.saveDialogClosed, (event, fileName) => pageHost(event)?.closed(event.sender, siteForFiles(event.senderFrame!.origin), String(fileName)))
  handlePage(PAGE_IPC.chosenFileAskedAbout, (event, dialog, permission) => pageHost(event)?.chosenFileAskedAbout(event.sender, Number(dialog), permission === 'granted'))
}
