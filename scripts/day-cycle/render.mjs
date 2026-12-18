// pnpm exec electron scripts/day-cycle/render.mjs <directory of SVGs> | --check
import { app, BrowserWindow } from 'electron'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { frames, source } from './export.mjs'

const size = 256
const shipped = join(import.meta.dirname, '../../src/renderer/public/day-cycle')
app.commandLine.appendSwitch('force-device-scale-factor', '1')

// The sunset was drawn with Chromium like the static icon. Use an image so SVGs stay inert.
async function sunset(svg) {
  const win = new BrowserWindow({
    width: size, height: size, show: false, frame: false, transparent: true,
    webPreferences: { offscreen: true }
  })
  const src = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')
  await win.loadURL(`data:text/html,<style>body{margin:0}img{display:block}</style><img width="${size}" height="${size}" src="${src}">`)
  await win.webContents.executeJavaScript(`document.images[0].decode().then(() =>
    new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))`)
  const image = await win.webContents.capturePage()
  win.destroy()
  return image.toPNG()
}

async function render() {
  const [directory, ...extra] = process.argv.slice(2)
  if (!directory || extra.length) throw new Error('Expected a directory of SVGs or --check')
  const check = directory === '--check'
  if (check && !existsSync(shipped)) throw new Error('Checking requires the Day cycle PNGs in src/renderer/public/day-cycle/')
  const output = new Map()
  for (const frame of frames) {
    const svg = check ? source(frame) : readFileSync(join(directory, frame.name + '.svg'), 'utf8')
    let png
    try {
      png = frame.name === '1800'
        ? await sunset(svg)
        : execFileSync('rsvg-convert', ['--width', String(size), '--height', String(size)], { input: svg })
    } catch (error) {
      const message = error.code === 'ENOENT' ? 'Install rsvg-convert and put it on your PATH.' : error.message
      throw new Error(`${frame.name}.svg: ${message}`, { cause: error })
    }
    if (png.readUInt32BE(16) !== size || png.readUInt32BE(20) !== size) throw new Error(`Unexpected size at ${frame.name}`)
    output.set(frame.name + '.png', png)
  }

  if (check) {
    const changed = []
    for (const [name, png] of output) {
      if (!png.equals(readFileSync(join(shipped, name)))) changed.push(name)
    }
    if (changed.length) throw new Error(`Different PNGs: ${changed.join(', ')}`)
    console.log(`All ${output.size} PNGs match the Day cycle artwork.`)
  } else {
    for (const [name, png] of output) writeFileSync(join(directory, name), png)
    console.log(`Rendered ${output.size} PNGs in ${directory}`)
  }
}

app.whenReady().then(render).then(() => app.quit()).catch(error => {
  console.error(error.message)
  app.exit(1)
})
