// Draws the picture a link to the repository shows when shared (1280x640), with Electron's own Chromium:
//
//   pnpm exec electron scripts/social-preview.mjs
//
// Writes docs/screenshots/social-preview.png, the file to upload by hand under GitHub's
// Settings > General > Social preview (GitHub has no API for it). The website shares yarc.app's own
// picture. Run it after the icon or docs/screenshots/split-view.png changes, and commit the result.
import { app, BrowserWindow } from 'electron'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = join(import.meta.dirname, '..')
const size = { width: 1280, height: 640 }
const icon = readFileSync(join(root, 'build/icon.svg'), 'utf8')
const screenshot = pathToFileURL(join(root, 'docs/screenshots/split-view.png')).href
const stars = [[610, 44, 1.6], [560, 250, 1.2], [470, 70, 1.3], [330, 40, 1.2], [1180, 30, 1.5], [900, 26, 1.2], [760, 40, 1.4], [596, 380, 1.2]]

const page = `<!doctype html>
<meta charset="utf-8">
<style>
  * { margin: 0; box-sizing: border-box; }
  body { width: ${size.width}px; height: ${size.height}px; overflow: hidden; position: relative; background: #0d0b21; color: #f4f3f8;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; }
  .sea { position: absolute; inset: 568px 0 0; background: linear-gradient(#2531a6, #161052); border-top: 1px solid rgba(255, 190, 50, .35); }
  .star { position: absolute; border-radius: 50%; background: #f4f3f8; opacity: .55; }
  .words { position: absolute; left: 72px; top: 84px; width: 540px; }
  .tile { width: 112px; height: 112px; border-radius: 25px; background: #fff8ec; display: grid; place-items: center; }
  .tile svg { width: 88px; height: 88px; }
  h1 { margin-top: 30px; font-size: 104px; line-height: 1; font-weight: 800; letter-spacing: 1px; }
  h2 { margin-top: 22px; font-size: 36px; line-height: 1.25; font-weight: 650; }
  h2 b { color: #ffbe32; font-weight: inherit; }
  p { margin-top: 26px; font-size: 23px; line-height: 1.5; color: #cfcbe6; }
  .window { position: absolute; left: 640px; top: 72px; width: 960px; border-radius: 14px; box-shadow: 0 24px 70px rgba(0, 0, 0, .55), 0 0 0 1px rgba(255, 255, 255, .14); }
</style>
<div class="sea"></div>
${stars.map(([x, y, radius]) => `<i class="star" style="left:${x}px;top:${y}px;width:${radius * 2}px;height:${radius * 2}px"></i>`).join('')}
<div class="words">
  <div class="tile">${icon}</div>
  <h1>YARC</h1>
  <h2>The open-source <b>Arc browser</b> alternative</h2>
  <p>Sidebar · Spaces · Command bar · Split view<br>Free · Nothing collected · macOS, Windows, Linux</p>
</div>
<img class="window" src="${screenshot}">
`

// One image pixel per CSS pixel, whatever the screen's scaling.
app.commandLine.appendSwitch('force-device-scale-factor', '1')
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
