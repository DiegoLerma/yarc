// Renders the layers that build/installer-window.nsh puts together while it installs an update:
// the harbour's from build/installer-voyage/harbour.svg, the ship's from the pictures in the README.
// Run it after changing any of those, and commit the results:
//
//   pnpm exec electron scripts/render-installer-voyage.mjs
import { app, BrowserWindow } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const voyage = join(root, 'build', 'installer-voyage')

/** Twice the window's size at 100%, which is sharp on a 200% screen. */
const SCALE = 2
/** The window's own coordinates: left, top, width, height. */
const WHOLE = [0, 0, 440, 324]
/** The ship at full size, on the README pictures' scale. Both pictures' masts and hulls line up in it. */
const SHIP = [440, 50, 222, 126]
const SHIP_SCALE = SCALE * 1.55

const layers = [
  ...['sky-night', 'sky-dawn', 'sky-day', 'land-night', 'land-dawn', 'land-day'].map((name) => ({ name, file: 'harbour.svg', box: WHOLE, scale: SCALE })),
  { name: 'sun', file: 'harbour.svg', box: [26, 0, 140, 140], scale: SCALE },
  // The night picture's ship is smaller, with its mast's foot at 340.3,68.4 instead of 531.7,137.8.
  { name: 'ship-night', file: 'moving.svg', groups: ['ship-shadow', 'wake', 'ship'], box: SHIP, scale: SHIP_SCALE, transform: 'translate(531.7 137.8) scale(1.36) translate(-340.3 -68.4)' },
  { name: 'ship-day', file: 'first-light.svg', groups: ['ship'], box: SHIP, scale: SHIP_SCALE },
]

const read = (file) => readFileSync(file === 'harbour.svg' ? join(voyage, file) : join(root, 'docs/screenshots/readme', file), 'utf8')

/** Runs in the page: the given groups of an SVG as a PNG with a see-through background. */
async function draw({ svg, groups, box: [x, y, w, h], scale, transform }) {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  const out = doc.documentElement
  const shared = [...doc.querySelectorAll('style, defs')]
  const wanted = groups.map((id) => doc.getElementById(id))
  const holder = doc.createElementNS('http://www.w3.org/2000/svg', 'g')
  if (transform) holder.setAttribute('transform', transform)
  holder.append(...wanted)
  out.replaceChildren(...shared, holder)
  out.setAttribute('viewBox', `${x} ${y} ${w} ${h}`)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(w * scale)
  canvas.height = Math.round(h * scale)
  out.setAttribute('width', canvas.width)
  out.setAttribute('height', canvas.height)
  const image = new Image()
  image.src = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(doc)], { type: 'image/svg+xml' }))
  await image.decode()
  canvas.getContext('2d').drawImage(image, 0, 0)
  return canvas.toDataURL('image/png').split(',')[1]
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false })
  await win.loadURL('about:blank')
  for (const { name, file, groups = [name], ...rest } of layers) {
    const png = await win.webContents.executeJavaScript(`(${draw})(${JSON.stringify({ svg: read(file), groups, ...rest })})`)
    writeFileSync(join(voyage, `${name}.png`), Buffer.from(png, 'base64'))
  }
  app.quit()
})
