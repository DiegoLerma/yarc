import { shell } from 'electron'
import { logFile } from './log'

export function showLogFile(): void {
  const file = logFile()
  if (file) shell.showItemInFolder(file)
}
