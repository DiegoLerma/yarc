import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeSync } from 'node:fs'
import { mkdir, open, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

const generations = new Map<string, number>()
let nextTempSequence = 0

function bumpGeneration(file: string): { key: string; generation: number } {
  const key = resolve(file)
  const generation = (generations.get(key) ?? 0) + 1
  generations.set(key, generation)
  return { key, generation }
}

/** A crash or power cut leaves the old or the new contents; readable only by this user. */
export function writeFileAtomic(file: string, data: string | Buffer): void {
  if (generations.has(resolve(file))) bumpGeneration(file)
  // Fixed temp name so repeated crash-time writes overwrite it instead of piling up copies.
  const tempFile = `${file}.tmp`
  const fd = openSync(tempFile, 'w', 0o600)
  try {
    writeSync(fd, typeof data === 'string' ? Buffer.from(data) : data)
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

/** Checks generation and renames on main so a quit-time flush can't be overwritten by an older async write. */
export async function writeFileAtomicAsync(file: string, data: string | Buffer): Promise<boolean> {
  const { key, generation } = bumpGeneration(file)
  const tempFile = `${file}.${process.pid}.${++nextTempSequence}.tmp`
  const bytes = typeof data === 'string' ? Buffer.from(data) : data
  let renamed = false
  try {
    await mkdir(dirname(file), { recursive: true })
    if (generations.get(key) !== generation) return false
    const handle = await open(tempFile, 'w', 0o600)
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
    if (!renamed) await rm(tempFile, { force: true }).catch(() => {})
  }
}
