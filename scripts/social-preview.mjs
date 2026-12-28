// Draws the picture a link to the repository shows when shared (1280x640), with Electron's own Chromium:
//
//   pnpm exec electron scripts/social-preview.mjs
//
// Writes docs/screenshots/social-preview.png, the file to upload by hand under GitHub's
// Settings > General > Social preview (GitHub has no API for it). The website shares yarc.app's own
// picture. Run it after docs/screenshots/banner.svg or split-view-still.webp changes, and commit the result.
import { app, BrowserWindow } from 'electron'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = join(import.meta.dirname, '..')
const size = { width: 1280, height: 640 }
const banner = readFileSync(join(root, 'docs/screenshots/banner.svg'), 'utf8').replace('width="1280" height="600"', 'preserveAspectRatio="xMinYMax slice"')
const screenshot = pathToFileURL(join(root, 'docs/screenshots/split-view-still.webp')).href
const README_FRAME = '56px'

const page = `<!doctype html>
<meta charset="utf-8">
<style>
  body { margin: 0; overflow: hidden; }
  svg { position: absolute; width: 100%; height: 100%; }
  svg > g { clip-path: none; }
  #fleet, #arc-boat, #captain, #old-flag, #gull, #gulls { display: none; }
  #words { transform: translateY(-10px) scale(.86); }
  #ship, #ship-reflection, #crew, #bow-wave { transform: translate(-222px, 236px) scale(.575); }
  img { position: absolute; left: 640px; top: 72px; width: 960px; border-radius: 12px; object-view-box: inset(${README_FRAME}); box-shadow: 0 24px 70px rgba(11, 10, 36, .6), 0 0 0 1.5px #d79a5c; }
</style>
${banner}
<img src="${screenshot}">
`

// One image pixel per CSS pixel, whatever the screen's scaling.
app.commandLine.appendSwitch('force-device-scale-factor', '1')
// Letters without the coloured edges that only fit one kind of screen.
app.commandLine.appendSwitch('disable-lcd-text')
app.commandLine.appendSwitch('force-prefers-reduced-motion')
// Not a top-level await: Electron's ready event waits for this module to finish loading.
app.whenReady().then(async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'yarc-social-')), 'preview.html')
  writeFileSync(file, page)
  const win = new BrowserWindow({ ...size, useContentSize: true, show: false, frame: false, webPreferences: { offscreen: true } })
  await win.loadFile(file)
  await win.webContents.executeJavaScript('Promise.all([...document.images].map((image) => image.decode())).then(() => true)')
  await new Promise((resolve) => setTimeout(resolve, 200)) // let the frame paint
  let image = await win.webContents.capturePage({ x: 0, y: 0, ...size })
  if (image.getSize().width !== size.width) image = image.resize({ ...size, quality: 'best' })
  const out = join(root, 'docs/screenshots/social-preview.png')
  writeFileSync(out, image.toPNG())
  console.log(out)
}).then(() => app.quit()).catch((error) => {
  console.error(error)
  app.exit(1)
})
