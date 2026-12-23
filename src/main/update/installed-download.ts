import { readdir } from 'node:fs/promises'
import type { NsisUpdater } from 'electron-updater'
import type { DownloadedUpdateHelper } from 'electron-updater/out/DownloadedUpdateHelper'
import { isNewer } from './release.ts'

/** By file name, not electron-updater's update-info.json: Windows refuses to delete an installer that is still closing, but deletes that record beside it. */
export function holdsOnlyInstalled(fileNames: string[], running: string): boolean {
  const versions = fileNames.flatMap((name) => /YARC-Setup-(\d.*)-[^-]+\.exe$/.exec(name)?.[1] ?? [])
  return versions.length > 0 && !versions.some((version) => isNewer(version, running))
}

/** electron-updater keeps an installed download until the next one, which is built from the installer's own copy one folder up, not from this. */
export async function removeInstalledDownload(updater: NsisUpdater, running: string): Promise<void> {
  const download: DownloadedUpdateHelper = await updater['getOrCreateDownloadHelper']()
  const fileNames = await readdir(download.cacheDirForPendingUpdate).catch(() => [])
  if (holdsOnlyInstalled(fileNames, running)) await download.clear()
}
