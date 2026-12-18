import { app, nativeImage, powerMonitor } from 'electron'
import { join } from 'node:path'
import { dayIcon, msUntilNextSlot, slotForDate, type AppIconMode } from '../../shared/day-cycle'
import { publicAsset } from './ui-origin'
import { setUiIcon } from './ui-view'

let timer: NodeJS.Timeout | undefined
let shown: string | undefined

function applyIcon(file: string): void {
  if (shown === file) return
  try {
    const image = nativeImage.createFromPath(file)
    if (image.isEmpty()) return
    if (process.platform === 'darwin') app.dock?.setIcon(image)
    else setUiIcon(image)
    shown = file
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
  } else if (timer) {
    clearTimeout(timer)
    timer = undefined
    powerMonitor.off('resume', followClock)
    powerMonitor.off('unlock-screen', followClock)
    applyIcon(join(__dirname, '../../build', process.platform === 'darwin' ? 'icon-mac.png' : 'icon.png'))
  }
}
