import { closeSync, existsSync, fsyncSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs'
import { mkdir, open, readdir, readFile, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

const READ_ATTEMPTS = 10
const READ_AGAIN_MS = 100

const generations = new Map<string, number>()
let nextTempSequence = 0

function bumpGeneration(file: string): { key: string; generation: number } {
  const key = resolve(file)
  const generation = (generations.get(key) ?? 0) + 1
  generations.set(key, generation)
  return { key, generation }
}

/** Virus scanners and backups on Windows hold a file for a moment. One that stays unreadable throws, so that nothing is saved over it. */
export function readSavedFile(file: string): string | undefined {
  for (let attempt = 1; ; attempt++) {
    try {
      return readFileSync(file, 'utf8')
    } catch (err) {
      if (['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) return undefined
      if (attempt === READ_ATTEMPTS) throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, READ_AGAIN_MS)
    }
  }
}

/** A crash or power cut leaves the old or the new contents; readable only by this user. */
export function writeFileAtomic(file: string, data: string | Buffer): void {
  if (generations.has(resolve(file))) bumpGeneration(file)
  const tempFile = `${file}.tmp`
  const fd = openSync(tempFile, 'w', 0o600)
  try {
    writeAll(fd, typeof data === 'string' ? Buffer.from(data) : data)
    fsyncSync(fd)
  } catch (err) {
    closeSync(fd)
    rmSync(tempFile, { force: true })
    throw err
  }
  closeSync(fd)
  try {
    renameSync(tempFile, file)
  } catch (err) {
    rmSync(tempFile, { force: true })
    throw err
  }
}

/** writeSync may write only part of the buffer (a full disk, a file-size limit) without throwing. */
function writeAll(fd: number, bytes: Buffer): void {
  for (let written = 0; written < bytes.length; ) {
    const progress = writeSync(fd, bytes, written)
    if (progress === 0) throw new Error('the disk took no more bytes')
    written += progress
  }
}

/** Quit runs writeFileAtomic synchronously while this may still be awaiting the disk. */
export async function writeFileAtomicAsync(file: string, data: string | Buffer): Promise<boolean> {
  const { key, generation } = bumpGeneration(file)
  const tempFile = `${file}.${process.pid}.${++nextTempSequence}.tmp`
  const bytes = typeof data === 'string' ? Buffer.from(data) : data
  let createdTemp = false
  let renamed = false
  try {
    await mkdir(dirname(file), { recursive: true })
    if (generations.get(key) !== generation) return false
    const handle = await open(tempFile, 'w', 0o600)
    createdTemp = true
    try {
      await handle.writeFile(bytes)
      if (generations.get(key) !== generation) return false
      await handle.sync()
    } finally {
      await handle.close()
    }
    if (generations.get(key) !== generation) return false
    renameSync(tempFile, file)
    renamed = true
    return true
  } finally {
    if (createdTemp && !renamed) await rm(tempFile, { force: true }).catch((err) => console.warn('[atomic-file] could not remove temp file', err))
  }
}

/** Also stops a writeFileAtomicAsync on its way, which would bring the file back. */
export function removeSavedFile(file: string): void {
  bumpGeneration(file)
  rmSync(file, { force: true })
}

/** Async counterpart to `readSavedFile` for startup paths that stay off the main event loop. */
export async function readSavedFileAsync(file: string): Promise<string | undefined> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await readFile(file, 'utf8')
    } catch (err) {
      if (['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) return undefined
      if (attempt === READ_ATTEMPTS) throw err
      await new Promise((resolveWait) => setTimeout(resolveWait, READ_AGAIN_MS))
    }
  }
}

/** An abrupt exit during an async save leaves `<file>.<pid>.<n>.tmp` behind. */
export async function pruneAbandonedTempsAsync(file: string, strict = false): Promise<void> {
  const dir = dirname(file)
  const prefix = `${basename(file)}.`
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (err) {
    if (!strict || ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) return
    throw err
  }
  await Promise.all(
    names
      .filter((name) => name.startsWith(prefix) && name.endsWith('.tmp'))
      .map((name) => (strict ? rm(join(dir, name), { force: true }) : rm(join(dir, name), { force: true }).catch(() => {})))
  )
}

/** An abrupt exit during an async save leaves `<file>.<pid>.<n>.tmp` behind. */
export function pruneAbandonedTemps(file: string): void {
  const dir = dirname(file)
  if (!existsSync(dir)) return
  const prefix = `${basename(file)}.`
  try {
    for (const name of readdirSync(dir)) {
      if (name.startsWith(prefix) && name.endsWith('.tmp')) rmSync(join(dir, name), { force: true })
    }
  } catch (err) {
    console.warn('[atomic-file] could not remove old temp file', err)
  }
}
