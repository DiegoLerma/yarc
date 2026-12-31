// Windows' own signature (Authenticode) changes an installer after electron-builder described it,
// so what installed copies read before they update is written again: latest.yml (hash and size)
// and each installer's blockmap (which parts of it an update downloads).
//
//   node --experimental-strip-types scripts/windows-update-files.mts <folder>
//     For every YARC-Setup-*.exe in the folder, next to latest.yml (the release workflow does this).
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

interface Described {
  sha512: string
  size: number
}

const PE_OFFSET_FIELD = 0x3c
const OPTIONAL_HEADER_AFTER_PE = 24
const PE32_PLUS = 0x20b
const CERTIFICATE_TABLE_SIZE_IN_PE32 = 96 + 4 * 8 + 4
const CERTIFICATE_TABLE_SIZE_IN_PE32_PLUS = 112 + 4 * 8 + 4

export function hasCertificateTable(installer: Buffer): boolean {
  const optionalHeader = installer.readUInt32LE(PE_OFFSET_FIELD) + OPTIONAL_HEADER_AFTER_PE
  const sizeField = installer.readUInt16LE(optionalHeader) === PE32_PLUS ? CERTIFICATE_TABLE_SIZE_IN_PE32_PLUS : CERTIFICATE_TABLE_SIZE_IN_PE32
  return installer.readUInt32LE(optionalHeader + sizeField) > 0
}

export function withInstaller(latestYml: string, name: string, installer: Described): string {
  const entry = latestYml.split(/(?=^ {2}- url: )/m).find((part) => part.startsWith(`  - url: ${name}\n`))
  const oldSha512 = entry?.match(/^ {4}sha512: (\S+)$/m)?.[1]
  if (!entry || !oldSha512 || !/^ {4}size: \d+$/m.test(entry)) throw new Error(`latest.yml doesn't describe ${name}`)
  const described = entry.replace(/^( {4}size: )\d+$/m, `$1${installer.size}`)
  // Also the copy at the end of the file, for the installer that "path" names.
  return latestYml.replace(entry, described).replaceAll(oldSha512, installer.sha512)
}

// Not exported by electron-builder, and the content-defined chunking isn't something to write again here.
function electronBuilderBlockmap(): (file: string, compression: 'gzip', blockmapFile: string) => Promise<Described> {
  const fromElectronBuilder = createRequire(createRequire(import.meta.url).resolve('electron-builder'))
  return fromElectronBuilder('app-builder-lib/out/targets/blockmap/blockmap').buildBlockMap
}

export async function describeSignedInstallers(folder: string): Promise<string[]> {
  const names = readdirSync(folder).filter((name) => /^YARC-Setup-.*\.exe$/.test(name))
  if (names.length === 0) throw new Error(`No installers in ${folder}`)
  const buildBlockmap = electronBuilderBlockmap()
  const latestFile = path.join(folder, 'latest.yml')
  let latestYml = readFileSync(latestFile, 'utf8')
  for (const name of names) {
    const file = path.join(folder, name)
    const installer = readFileSync(file)
    if (!hasCertificateTable(installer)) throw new Error(`${name} has no Authenticode signature`)
    await buildBlockmap(file, 'gzip', `${file}.blockmap`)
    latestYml = withInstaller(latestYml, name, { sha512: createHash('sha512').update(installer).digest('base64'), size: installer.length })
  }
  writeFileSync(latestFile, latestYml)
  return names
}

if (import.meta.main) {
  const folder = process.argv[2]
  if (!folder) throw new Error('Usage: windows-update-files.mts <folder>')
  for (const name of await describeSignedInstallers(folder)) console.log(`Described ${name}`)
}
