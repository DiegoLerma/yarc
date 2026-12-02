// On Linux every Playwright worker draws on a screen of its own, so the apps of other workers can't take its focus or move its pointer.
import { spawn } from 'node:child_process'

let display: Promise<string> | undefined

/** The X display this worker's apps use on Linux (Xvfb picks a free one); nothing elsewhere, where all apps share the desktop. */
export function screenOfThisWorker(): Promise<string | undefined> {
  if (process.platform !== 'linux') return Promise.resolve(undefined)
  display ??= new Promise((resolve, reject) => {
    const xvfb = spawn('Xvfb', ['-displayfd', '3', '-screen', '0', '1600x1000x24', '-nolisten', 'tcp'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] })
    xvfb.on('error', (error) => reject(new Error(`e2e tests on Linux need Xvfb (the xvfb package): ${error.message}`)))
    xvfb.stdio[3]!.once('data', (chunk: Buffer) => resolve(`:${chunk.toString().trim()}`))
    process.once('exit', () => xvfb.kill())
  })
  return display
}
