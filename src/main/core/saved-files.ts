import { execFile } from 'node:child_process'
import { existsSync, watch } from 'node:fs'
import { dirname, join } from 'node:path'
import { macQuarantine } from './downloads.ts'
import type { FileUse } from './file-access.ts'

const SWAP_FILE = '.crswap'
const QUIET_MS = 60_000
const BATCH_MS = 100

const watching = new Map<string, NodeJS.Timeout>()
const unmarked = new Set<string>()

// Chromium writes to "name.crswap" or "name.1.crswap" beside the file, which takes the file's place once the page is done.
export function fileSavedThrough(swapFile: string): string | undefined {
  if (existsSync(swapFile)) return undefined
  const path = swapFile.slice(0, -SWAP_FILE.length)
  return [path, path.replace(/\.\d+$/, '')].find((candidate) => existsSync(candidate))
}

function markSoon(path: string): void {
  if (!unmarked.size) setTimeout(markAll, BATCH_MS)
  unmarked.add(path)
}

function markAll(): void {
  execFile('xattr', ['-w', 'com.apple.quarantine', macQuarantine(), ...unmarked], (err) => err && console.warn('[saved files] quarantine failed', err.message))
  unmarked.clear()
}

/** So Gatekeeper checks what a site saves, as it does a download. On Windows Chromium marks these files itself. */
export function markWhatIsSaved({ filePath, isDirectory }: FileUse): void {
  if (process.platform !== 'darwin') return
  const folder = isDirectory ? filePath : dirname(filePath)
  const key = `${isDirectory} ${folder}`
  const known = watching.get(key)
  if (known) return void known.refresh()
  try {
    const watcher = watch(folder, { recursive: isDirectory }, (_event, name) => {
      const saved = name?.endsWith(SWAP_FILE) && fileSavedThrough(join(folder, name))
      if (saved) markSoon(saved)
    })
    watcher.on('error', (err) => console.warn('[saved files] watching failed', err.message))
    watcher.on('close', () => watching.delete(key))
    watching.set(key, setTimeout(() => watcher.close(), QUIET_MS))
  } catch (err) {
    console.warn('[saved files] watching failed', (err as Error).message)
  }
}
