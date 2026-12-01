import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ExtensionInfo } from '../../shared/types'

interface Manifest {
  name?: string
  default_locale?: string
}

/** Read from the profile's Extensions folder (`<id>/<version>/manifest.json`), so listing them starts none. */
export async function installedExtensions(folder: string): Promise<ExtensionInfo[]> {
  const ids = await readdir(folder).catch(() => [])
  const found = await Promise.all(ids.map(async (id) => ({ id, name: await nameIn(join(folder, id)) })))
  return found.filter((extension): extension is ExtensionInfo => extension.name !== undefined)
}

async function nameIn(folder: string): Promise<string | undefined> {
  for (const version of await readdir(folder).catch(() => [])) {
    const name = await nameFromManifest(join(folder, version)).catch(() => undefined)
    if (name) return name
  }
  return undefined
}

async function nameFromManifest(folder: string): Promise<string | undefined> {
  const manifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8')) as Manifest
  const key = /^__MSG_(\w+)__$/.exec(manifest.name ?? '')?.[1]?.toLowerCase()
  if (!key) return manifest.name
  const file = join(folder, '_locales', manifest.default_locale ?? 'en', 'messages.json')
  const messages = JSON.parse(await readFile(file, 'utf8')) as Record<string, { message?: string }>
  return Object.entries(messages).find(([name]) => name.toLowerCase() === key)?.[1].message ?? manifest.name
}
