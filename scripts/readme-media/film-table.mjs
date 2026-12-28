// Runs in a hidden window, sent there as source text: it can use nothing from outside itself.
export function openTable({ width, height, scale, windowColour }) {
  const { ipcRenderer } = require('electron')
  const { spawn } = require('node:child_process')
  const canvas = new OffscreenCanvas(width, height)
  const paint = canvas.getContext('2d', { willReadFrequently: true })
  const pictures = new Map()
  let drawing = Promise.resolve()
  let shownAt = ''
  let pixels
  let kept
  let carriedPicture
  let film
  let filmEnded
  let drawn = 0
  const waiting = new Map()

  const WINDOW_CORNER = 8

  const box = (left, top, boxWidth, boxHeight, radius) => {
    const shape = new Path2D()
    shape.roundRect(left, top, boxWidth, boxHeight, radius)
    return shape
  }
  const HAND = [
    box(6.2, 0.8, 3.4, 13, 1.7),
    box(9.2, 6.2, 3.2, 8, 1.6),
    box(12, 7, 3.1, 8, 1.55),
    box(14.7, 8, 2.9, 7, 1.45),
    box(6.2, 9.5, 11.4, 10.5, [2, 2, 4.4, 5]),
    new Path2D('M6.6 16.6 L2.2 11.6 C1.2 10.3 2.9 8.6 4.2 9.7 L8 13.2 Z')
  ]
  const KNUCKLES = new Path2D('M9.5 11.5V14.6M12.3 11.8V14.6M15 12.2V14.6')
  const POINTERS = {
    arrow() {
      const arrow = new Path2D('M0 0V16.6L3.9 12.9L6.4 18.8L9.2 17.6L6.7 11.8H12Z')
      paint.lineJoin = 'round'
      paint.lineWidth = 2
      paint.strokeStyle = '#fff'
      paint.stroke(arrow)
      paint.shadowColor = 'transparent'
      paint.fillStyle = '#000'
      paint.fill(arrow)
    },
    hand() {
      paint.translate(-7.9, -0.8)
      paint.lineJoin = 'round'
      paint.lineWidth = 2
      paint.strokeStyle = '#000'
      for (const part of HAND) paint.stroke(part)
      paint.shadowColor = 'transparent'
      paint.fillStyle = '#fff'
      for (const part of HAND) paint.fill(part)
      paint.lineWidth = 0.9
      paint.lineCap = 'round'
      paint.stroke(KNUCKLES)
    },
    beam() {
      const beam = new Path2D('M-3 -8.5C-1.2 -8.5 0 -7.8 0 -6.5V6.5C0 7.8 -1.2 8.5 -3 8.5M3 -8.5C1.2 -8.5 0 -7.8 0 -6.5M0 6.5C0 7.8 1.2 8.5 3 8.5')
      paint.lineCap = 'round'
      for (const [line, colour] of [[3, '#fff'], [1.2, '#000']]) {
        paint.lineWidth = line
        paint.strokeStyle = colour
        paint.stroke(beam)
        paint.shadowColor = 'transparent'
      }
    },
    cross() {
      const cross = new Path2D('M-9 0H9M0 -9V9')
      for (const [line, colour] of [[3, '#fff'], [1.2, '#000']]) {
        paint.lineWidth = line
        paint.strokeStyle = colour
        paint.stroke(cross)
        paint.shadowColor = 'transparent'
      }
    }
  }

  const inWindow = (draw) => {
    paint.save()
    paint.scale(scale, scale)
    draw()
    paint.restore()
  }

  const drawPointer = ({ x, y, kind, size }) => {
    paint.translate(x, y)
    paint.scale(size, size)
    Object.assign(paint, { shadowColor: 'rgb(0 0 0 / 0.35)', shadowBlur: 3 * scale, shadowOffsetY: scale })
    POINTERS[kind]()
  }

  // Their size and spacing from macOS 26 on.
  const drawTrafficLights = ({ x, y }) => {
    for (const [index, colour] of ['#ff5f57', '#febc2e', '#28c840'].entries()) {
      paint.fillStyle = colour
      paint.fill(box(x + index * 23, y, 14, 14, 7))
    }
  }

  const drawCaptionButtons = ({ x, y }) => {
    paint.strokeStyle = '#f1eff6'
    paint.lineWidth = 1
    paint.stroke(new Path2D(`M${x + 18} ${y + 23.5}h10M${x + 64.5} ${y + 18.5}h9v9h-9zM${x + 110} ${y + 18}l10 10m0 -10l-10 10`))
  }

  const drawCarried = ({ x, y, width, height, picture }) => {
    paint.globalAlpha = 0.8
    Object.assign(paint, { shadowColor: 'rgb(0 0 0 / 0.25)', shadowBlur: 10 * scale, shadowOffsetY: 3 * scale })
    paint.drawImage(picture, x, y, width, height)
  }

  async function cutOut({ left, top, width, height, radius }, picture) {
    const piece = new OffscreenCanvas(width * scale, height * scale)
    const paintPiece = piece.getContext('2d')
    paintPiece.fillStyle = windowColour
    paintPiece.fill(box(0, 0, piece.width, piece.height, radius * scale))
    paintPiece.globalCompositeOperation = 'source-atop'
    paintPiece.drawImage(await picture, -left * scale, -top * scale)
    return piece
  }

  async function drawFrame({ layers, trafficLights, carried, pointer, shareOfKept }) {
    paint.fillStyle = windowColour
    paint.fillRect(0, 0, canvas.width, canvas.height)
    for (const { left, top, radius, window, shadow, buttons, picture } of layers) {
      const image = await picture
      const windowOutline = window && box(window.left * scale, window.top * scale, window.width * scale, window.height * scale, WINDOW_CORNER * scale)
      if (shadow) {
        paint.save()
        Object.assign(paint, { shadowColor: 'rgb(0 0 0 / 0.35)', shadowBlur: 24 * scale, shadowOffsetY: 8 * scale })
        paint.fill(windowOutline)
        paint.restore()
      }
      paint.save()
      if (window) paint.clip(windowOutline)
      if (radius) paint.clip(box(left * scale, top * scale, image.width, image.height, radius * scale))
      paint.drawImage(image, left * scale, top * scale)
      paint.restore()
      if (buttons) inWindow(() => (process.platform === 'darwin' ? drawTrafficLights : drawCaptionButtons)(buttons))
    }
    if (trafficLights) inWindow(() => drawTrafficLights(trafficLights))
    if (carried) inWindow(() => drawCarried({ ...carried, picture: carriedPicture }))
    if (pointer) inWindow(() => drawPointer(pointer))
    if (shareOfKept) {
      paint.globalAlpha = shareOfKept
      paint.drawImage(kept, 0, 0)
      paint.globalAlpha = 1
    }
    pixels = Buffer.from(paint.getImageData(0, 0, canvas.width, canvas.height).data.buffer)
  }

  ipcRenderer.on('carry', (_event, id, piece) => {
    const picture = pictures.get(id)
    drawing = drawing.then(async () => void (carriedPicture = await cutOut(piece, picture)))
  })

  ipcRenderer.on('keep', () => {
    drawing = drawing.then(async () => void (kept = await createImageBitmap(canvas)))
  })

  ipcRenderer.on('frame', (_event, { layers, trafficLights, carried, pointer, shareOfKept, onFilm }) => {
    for (const { id, png } of layers) if (png) pictures.set(id, createImageBitmap(new Blob([png]), { colorSpaceConversion: 'none' }))
    const looks = JSON.stringify([layers.map(({ png, ...layer }) => layer), trafficLights, carried, pointer, shareOfKept])
    const looksNew = looks !== shownAt || layers.some(({ png }) => png)
    shownAt = looks
    const placed = layers.map((layer) => ({ ...layer, picture: pictures.get(layer.id) }))
    drawing = drawing.then(async () => {
      if (looksNew) await drawFrame({ layers: placed, trafficLights, carried, pointer, shareOfKept })
      if (onFilm) await new Promise((resolve) => film.stdin.write(pixels, resolve))
      drawn++
      for (const [frame, resolve] of waiting) if (drawn >= frame) resolve(waiting.delete(frame))
    })
  })

  globalThis.table = {
    drawn: async (frame) => drawn >= frame || new Promise((resolve) => waiting.set(frame, resolve)),
    load(ffmpeg) {
      film = spawn('ffmpeg', ffmpeg, { stdio: ['pipe', 'ignore', 'inherit'] })
      filmEnded = new Promise((resolve) => film.once('close', resolve))
    },
    async develop() {
      film.stdin.end()
      const code = await filmEnded
      film = undefined
      if (code) throw new Error(`ffmpeg ended with ${code}`)
    },
    async still(file) {
      const { writeFileSync } = require('node:fs')
      writeFileSync(`${file}.png`, Buffer.from(await (await canvas.convertToBlob()).arrayBuffer()))
    }
  }
}
