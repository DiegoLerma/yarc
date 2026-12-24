// On Linux every Playwright worker draws on a screen of its own, so the apps of other workers can't take its focus or move its pointer.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { connect, type Socket } from 'node:net'

export const CORNER = { x: 1599, y: 999 }

let display: Promise<string> | undefined

/** The X display this worker's apps use on Linux (Xvfb picks a free one); nothing elsewhere, where all apps share the desktop. */
export function screenOfThisWorker(): Promise<string | undefined> {
  if (process.platform !== 'linux') return Promise.resolve(undefined)
  display ??= new Promise((resolve, reject) => {
    // -noreset: Xvfb otherwise starts over when an app quits, with the pointer back in the middle.
    const xvfb = spawn('Xvfb', ['-displayfd', '3', '-screen', '0', '1600x1000x24', '-nolisten', 'tcp', '-noreset'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] })
    xvfb.on('error', (error) => reject(new Error(`e2e tests on Linux need Xvfb (the xvfb package): ${error.message}`)))
    xvfb.stdio[3]!.once('data', (chunk: Buffer) => {
      const screen = chunk.toString().trim()
      movePointerToCorner(screen).then(() => resolve(`:${screen}`), reject)
    })
    process.once('exit', () => xvfb.kill())
  })
  return display
}

// Xvfb can send the eight-byte header separately. It gives the rest of the reply's length in four-byte units.
async function readWelcome(server: Socket): Promise<Buffer> {
  let welcome = Buffer.alloc(0)
  for await (const chunk of server.iterator({ destroyOnReturn: false })) {
    welcome = Buffer.concat([welcome, chunk])
    if (welcome.length >= 8 && welcome.length >= 8 + 4 * welcome.readUInt16LE(6)) return welcome
  }
  throw new Error('Xvfb closed the connection before sending its full reply')
}

// The pointer starts in the middle of the screen, where it hovers whatever row or button a window shows there. Written in X11's own protocol, as CI's machines have no tool for it.
async function movePointerToCorner(screen: string): Promise<void> {
  const server = connect(`/tmp/.X11-unix/X${screen}`)
  server.write(Buffer.from([0x6c, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0]))
  const welcome = await readWelcome(server)
  const vendorLength = Math.ceil(welcome.readUInt16LE(24) / 4) * 4
  const pixelFormats = welcome.readUInt8(29)
  const rootWindow = welcome.readUInt32LE(40 + vendorLength + 8 * pixelFormats)
  const warpPointer = Buffer.alloc(24)
  warpPointer.writeUInt8(41, 0)
  warpPointer.writeUInt16LE(6, 2)
  warpPointer.writeUInt32LE(rootWindow, 8)
  warpPointer.writeInt16LE(CORNER.x, 20)
  warpPointer.writeInt16LE(CORNER.y, 22)
  server.end(warpPointer).resume()
  await once(server, 'close')
}
