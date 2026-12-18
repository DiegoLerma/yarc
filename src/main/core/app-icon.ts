import { app, nativeImage, powerMonitor } from 'electron'
import { execFile } from 'node:child_process'
import { utimes } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { dayIcon, msUntilNextSlot, slotForDate, type AppIconMode } from '../../shared/day-cycle'
import { PERSONAL_DESKTOP, syncLinuxDesktopIcon } from './app-icon-files'
import { publicAsset } from './ui-origin'
import { setUiIcon } from './ui-view'

let timer: NodeJS.Timeout | undefined
let shown: string | undefined

function syncPersonalLinuxLauncher(file: string): void {
  if (process.platform !== 'linux' || !app.isPackaged || process.env.CHROME_DESKTOP !== PERSONAL_DESKTOP || process.env.YARC_TEST) return
  try {
    const dataHome = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
    if (!syncLinuxDesktopIcon(dataHome, file)) return
    execFile('gtk-update-icon-cache', ['-f', '-t', join(dataHome, 'icons', 'hicolor')], { timeout: 5000 }, (err) => {
      if (err) console.warn('[app-icon] could not refresh the icon theme', err)
      const apps = join(dataHome, 'applications')
      const changedAt = new Date()
      utimes(join(apps, PERSONAL_DESKTOP), changedAt, changedAt, (error) => {
        if (error) return console.warn('[app-icon] could not notify desktop', error)
        execFile('update-desktop-database', [apps], { timeout: 5000 }, (failure) => {
          if (failure) console.warn('[app-icon] could not refresh the launcher', failure)
        })
      })
    })
  } catch (err) {
    console.warn('[app-icon] could not update Linux desktop icon', err)
  }
}

function applyIcon(file: string): void {
  if (shown === file) return
  try {
    const image = nativeImage.createFromPath(file)
    if (image.isEmpty()) return
    if (process.platform === 'darwin') app.dock?.setIcon(image)
    else setUiIcon(image)
    shown = file
    syncPersonalLinuxLauncher(file)
  } catch (error) {
    console.warn('Could not update the app icon', error)
  }
}

function followClock(): void {
  clearTimeout(timer)
  const now = new Date()
  timer = setTimeout(followClock, msUntilNextSlot(now)).unref()
  applyIcon(publicAsset(dayIcon(slotForDate(now))))
}

export function setAppIcon(mode: AppIconMode): void {
  if (mode === 'dynamic') {
    if (timer) return
    powerMonitor.on('resume', followClock)
    powerMonitor.on('unlock-screen', followClock)
    followClock()
  } else {
    if (timer) {
      clearTimeout(timer)
      timer = undefined
      powerMonitor.off('resume', followClock)
      powerMonitor.off('unlock-screen', followClock)
    }
    applyIcon(join(__dirname, '../../build', process.platform === 'darwin' ? 'icon-mac.png' : 'icon.png'))
  }
}
