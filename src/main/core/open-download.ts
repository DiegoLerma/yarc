import { dialog, shell, type BaseWindow } from 'electron'
import type { DownloadItemInfo } from '../../shared/types'
import { hostOf } from '../../shared/url'
import { isDangerous } from './dangerous-files'

export async function openDownload({ filename, path, url }: DownloadItemInfo, win: BaseWindow): Promise<void> {
  if (isDangerous(filename)) {
    const from = hostOf(url)
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      title: 'YARC',
      noLink: true,
      message: `Open “${filename}”?`,
      detail: `This kind of file can run programs on your computer${from ? `. It came from ${from}` : ''}. Only open it if you trust where it came from.`,
      buttons: ['Cancel', 'Open'],
      defaultId: 0,
      cancelId: 0
    })
    if (response !== 1) return
  }
  void shell.openPath(path)
}
