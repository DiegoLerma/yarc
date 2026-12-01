import { app, dialog } from 'electron'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Browser } from '../browser'
import { installedExtensions } from './installed-extensions'
import { bendFiles, bookmarksHtml, extensionsHtml, historyCsv } from './export-files'

const READ_ME = `Everything YARC keeps for you, ready for another browser.

Bookmarks.html: every space's pinned tabs, folders and open tabs, and your favorites. Any browser imports it as a bookmarks HTML file; YARC brings your spaces back from it.
History.csv: every visit, newest first. Browsers don't import history from a file, so open it in a spreadsheet or keep it.
Extensions.html: each extension's page in the Chrome Web Store. Open it in the new browser and install them again.
Bends: each Bend's styles as a user style (.user.css, for Stylus) and its script as a userscript (.user.js, for Tampermonkey or Violentmonkey).

Not in here: passwords (YARC doesn't keep any; take them from your password manager) and logins (sign in again). A canvas exports as a picture from its own menu.
`

export async function exportEverything(browser: Browser): Promise<void> {
  const owner = browser.main ?? browser
  const defaultPath = join(app.getPath('downloads'), `YARC export ${new Date().toISOString().slice(0, 10)}`)
  const { canceled, filePath: folder } = await dialog.showSaveDialog(browser.window.win, { title: 'Export everything into a new folder', defaultPath, buttonLabel: 'Export' })
  if (canceled || !folder) return
  try {
    const { profiles } = owner.state
    const visits = profiles.flatMap((profile) => owner.profiles.history(profile.id).recent(-1).map((visit) => ({ ...visit, profile: profile.name })))
    const extensions = Object.fromEntries(await Promise.all(profiles.map(async (profile) => [profile.id, await installedExtensions(join(owner.profiles.dir(profile.id), 'Extensions'))] as const)))
    const bends = bendFiles(owner.bends.all())
    await mkdir(bends.length ? join(folder, 'Bends') : folder, { recursive: true })
    await Promise.all([
      writeFile(join(folder, 'Read me.txt'), READ_ME),
      writeFile(join(folder, 'Bookmarks.html'), bookmarksHtml(owner.state)),
      writeFile(join(folder, 'History.csv'), historyCsv(visits)),
      writeFile(join(folder, 'Extensions.html'), extensionsHtml(profiles, extensions)),
      ...bends.map((file) => writeFile(join(folder, 'Bends', file.name), file.content))
    ])
    browser.toast(`Exported everything to ${basename(folder)}`)
  } catch (err) {
    browser.toast(`Export failed: ${(err as Error).message}`)
  }
}
