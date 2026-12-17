import { app, nativeImage, powerMonitor } from 'electron'
import { join } from 'node:path'
import { dayIcon, msUntilNextSlot, slotForDate, type AppIconMode } from '../../shared/amatista-cycle'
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
  const root = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
    ? join(__dirname, '../../src/renderer/public')
    : join(__dirname, '../renderer')
  applyIcon(join(root, dayIcon(slotForDate(now))))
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
