import { readdirSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { writeFileAtomic } from '../core/atomic-file.ts'

/** electron-chrome-web-store updates such an extension in place and then deletes the folder it was loaded from. */
const WEB_STORE_UPDATE_URL = 'https://clients2.google.com/service/update2/crx'

export class UnpackedFolders {
  private file: string
  private all: string[]

  constructor(file: string) {
    this.file = file
    try {
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'))
      this.all = Array.isArray(saved) ? saved.filter((folder) => typeof folder === 'string') : []
    } catch {
      this.all = []
    }
  }

  list(): readonly string[] {
    return this.all
  }

  has(folder: string): boolean {
    return this.all.includes(resolve(folder))
  }

  add(folder: string): void {
    if (!this.has(folder)) this.save([...this.all, resolve(folder)])
  }

  forget(folder: string): void {
    if (this.has(folder)) this.save(this.all.filter((kept) => kept !== resolve(folder)))
  }

  private save(folders: string[]): void {
    writeFileAtomic(this.file, JSON.stringify(folders))
    this.all = folders
  }
}

export async function unpackedProblem(folder: string): Promise<string | undefined> {
  let manifest: unknown
  try {
    manifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'))
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'the folder has no manifest.json' : 'its manifest.json isn’t valid JSON'
  }
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) return 'its manifest.json isn’t an extension’s manifest'
  if ((manifest as { update_url?: unknown }).update_url === WEB_STORE_UPDATE_URL) return 'it comes from the Chrome Web Store, so install it from there'
  return undefined
}

export function foldersIn(folder: string): string[] {
  try {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? entry.name : []))
  } catch {
    return []
  }
}

export function isInside(parent: string, folder: string): boolean {
  const path = relative(resolve(parent), resolve(folder))
  return path !== '' && !path.startsWith('..') && !isAbsolute(path)
}
