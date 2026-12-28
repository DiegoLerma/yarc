// Choosing a file in the save dialog is the user's yes to saving it, but Electron doesn't tell main which file that was. So the dialog is opened from here, a world the page can't reach, and main hears of the file before the page gets it.
import { contextBridge, ipcRenderer } from 'electron'
import { PAGE_IPC } from '../shared/ipc'

interface SaveDialogOptions {
  excludeAcceptAllOption?: boolean
  id?: string
  startIn?: string | FileSystemHandle
  suggestedName?: string
  types?: { description?: string; accept?: Record<string, string | string[]> }[]
}

declare global {
  interface Window {
    showSaveFilePicker(options?: SaveDialogOptions): Promise<FileSystemFileHandle>
  }
  interface FileSystemFileHandle {
    queryPermission(use: { mode: 'readwrite' }): Promise<PermissionState>
  }
}

// Serialized into the page's world: it can't use anything of this file, and the page can change whatever it does use.
function openDialogsOver(line: Element): void {
  // An app may give a reactive object, or one with functions in it: the browser reads only these members of it, and no message takes the rest.
  const readTypes = (accept: Record<string, string | string[]>) => Object.fromEntries(Object.entries(accept).map(([type, endings]) => [type, typeof endings === 'string' ? endings : [...endings]]))
  const readOptions = ({ excludeAcceptAllOption, id, startIn, suggestedName, types }: SaveDialogOptions): SaveDialogOptions => ({
    excludeAcceptAllOption,
    id,
    startIn,
    suggestedName,
    types: types && [...types].map(({ description, accept }) => ({ description, accept: accept && readTypes(accept) }))
  })
  window.showSaveFilePicker = new Proxy(window.showSaveFilePicker, {
    apply(openDialog, opener, given) {
      let options = given[0]
      try {
        options = structuredClone(options && typeof options === 'object' ? readOptions(options) : options)
      } catch {
        return Reflect.apply(openDialog, opener, given)
      }
      return new Promise((resolve, reject) => {
        const { port1, port2 } = new MessageChannel()
        port1.onmessage = ({ data: { file, name, message } }) => (file ? resolve(file) : reject(name === 'TypeError' ? new TypeError(message) : new DOMException(message, name)))
        line.dispatchEvent(new MessageEvent('open', { data: options, ports: [port2] }))
      })
    }
  })
}

// Main learns the path from Electron's own check of what is asked here.
async function tellMain(file: FileSystemFileHandle): Promise<boolean> {
  const dialog: unknown = await ipcRenderer.invoke(PAGE_IPC.saveDialogClosed, file.name)
  const permission = await file.queryPermission({ mode: 'readwrite' })
  return ipcRenderer.invoke(PAGE_IPC.chosenFileAskedAbout, dialog, permission)
}

async function openDialog({ data: options, ports: [page] }: MessageEvent): Promise<void> {
  try {
    const file = await window.showSaveFilePicker(options)
    if (!(await tellMain(file))) await tellMain(file)
    page.postMessage({ file })
  } catch (error) {
    const { name, message } = error as Error
    page.postMessage({ name, message })
  }
}

// DevTools runs the preloads of the page it shows too, in its own world, and an http: page has no save dialog.
if (process.contextIsolated && 'showSaveFilePicker' in window) {
  const line = document.createElement('i')
  line.addEventListener('open', (event) => void openDialog(event as MessageEvent))
  contextBridge.executeInMainWorld({ func: openDialogsOver, args: [line] })
}
