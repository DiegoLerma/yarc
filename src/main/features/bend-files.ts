import { app, dialog } from 'electron'
import { lstat, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { parse as parseHost } from 'tldts-experimental'
import { bendFromFile, bendToFile, FILE_KINDS, fileKind, fromArcExtension, fromHidingRules, fromUserCss, fromUserJs, toHidingRules, toUserCss, toUserJs } from '../../shared/bend-formats'
import { withoutNetwork } from '../../shared/bend-network'
import type { BendExport, BendFile, BendReview, SpaceChoice } from '../../shared/bend-views'
import { bendParts, bendSites, EVERY_SITE, lineCount, NOTHING_YET, type Bend } from '../../shared/bends'
import type { Browser } from '../browser'
import { openForEditing } from '../core/external-links'
import { newId } from '../core/store'
import type { Bends } from './bends'
import { textFilesInZip } from './zip-files'

const LARGEST_FILE = 2_000_000
// UTF-8 takes at most three bytes for each of the characters `LARGEST_FILE` counts.
const LARGEST_FILE_BYTES = 3 * LARGEST_FILE
const MOST_WAITING = 20
const EDITOR_GONE_AFTER_MS = 30 * 60_000

const plural = (amount: number, one: string): string => `${amount} ${one}${amount === 1 ? '' : 's'}`
const inWords = (parts: string[]): string => (parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`)
const withoutId = (bend: Bend): string => JSON.stringify({ ...bend, id: '' })

// A shared file for a bare suffix such as "com" or "co.uk" would cover every site under it.
function coversAWholeSuffix(site: string): boolean {
  const host = site.split('/')[0].split(':')[0]
  const parsed = parseHost(host)
  return site !== EVERY_SITE && host !== 'localhost' && !parsed.isIp && parsed.domain === null
}

const isZip = (path: string): boolean => /\.zip$/i.test(path)
const isArcBoostFolder = (path: string): boolean => /^(manifest|boost\.config)\.json$/i.test(basename(path))

function bendsIn(file: string, text: string): (Bend | undefined)[] {
  const kind = fileKind(file)
  const name = file.replace(/(\.user)?\.[a-z]+$/i, '')
  if (!kind || text.length > LARGEST_FILE) return []
  return kind === 'bend' ? [bendFromFile(text, newId())] : kind === 'user.css' ? fromUserCss(text, newId, name) : kind === 'user.js' ? [fromUserJs(text, newId(), name)] : fromHidingRules(text, newId).bends
}

async function filesOfFolder(folder: string): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  const depth = (path: string) => path.split(/[\\/]/).length
  const paths = (await readdir(folder, { recursive: true }).catch(() => []))
    .filter((path) => /\.(json|css|js)$/i.test(path))
    .sort((one, other) => depth(one) - depth(other))
    .slice(0, 100)
  let total = 0
  for (const path of paths) {
    const full = join(folder, path)
    // lstat, so a link inside the folder can't bring in a file from outside it.
    const bytes = await lstat(full).then((found) => (found.isFile() ? found.size : -1), () => -1)
    if (bytes < 0 || (total += bytes) > LARGEST_FILE_BYTES) continue
    files.set(relative(folder, full).replaceAll('\\', '/'), await readFile(full, 'utf8').catch(() => ''))
  }
  return files
}

async function readBends(path: string): Promise<Bend[]> {
  const file = basename(path)
  const bytes = await stat(path).then((found) => found.size, () => 0)
  if (bytes > LARGEST_FILE_BYTES) return []
  const name = file.replace(/\.zip$/i, '')
  const read = isZip(path)
    ? [fromArcExtension(textFilesInZip(await readFile(path).catch(() => Buffer.alloc(0)), LARGEST_FILE_BYTES), newId(), name)]
    : isArcBoostFolder(path)
      ? [fromArcExtension(await filesOfFolder(dirname(path)), newId(), basename(dirname(path)))]
      : bendsIn(file, await readFile(path, 'utf8').catch(() => ''))
  return read.flatMap((bend) => {
    const sites = bend?.sites.filter((site) => !coversAWholeSuffix(site)) ?? []
    return bend && sites.length === bend.sites.length && bendParts(bend) !== NOTHING_YET ? [bend] : []
  })
}

export class BendFiles {
  private waiting: { bend: Bend; file: string }[] = []
  private readonly outside = new Map<string, NodeJS.Timeout>()

  constructor(private readonly bends: Bends) {}

  // A page may download files as often as it likes, so an unasked one only gets a line saying where to add it.
  async reviewFile(browser: Browser, path: string, unasked = false): Promise<void> {
    const file = basename(path)
    if (unasked) return browser.toast(`Downloaded ${file}. To add it, choose Import… in Library › Bends.`)
    const read = await readBends(path)
    if (!read.length) return browser.toast(`${file} holds no Bend YARC can add`)
    const alreadyWaiting = new Set(this.waiting.map(({ bend }) => withoutId(bend)))
    const fresh = read.filter((bend) => !alreadyWaiting.has(withoutId(bend))).slice(0, MOST_WAITING - this.waiting.length)
    this.waiting.push(...fresh.map((bend) => ({ bend, file })))
    if (this.waiting.length) browser.setOverlay({ kind: 'bend-review' })
  }

  // Most zips aren't Boosts, so one says nothing unless it holds one.
  async reviewDownload(browser: Browser, path: string, unasked: boolean): Promise<void> {
    if (!isZip(path)) return this.reviewFile(browser, path, unasked)
    if ((await readBends(path)).length) await this.reviewFile(browser, path, unasked)
  }

  review(browser: Browser): BendReview | undefined {
    const first = this.waiting[0]
    if (!first) return undefined
    const { bend, file } = first
    const { look } = bend
    const changes = [(look.wash || look.appearance || look.brightness || look.contrast) && 'colours', look.font && 'the font', look.zoom && 'the text size', look.case && 'letter case'].filter((part): part is string => !!part)
    const zapped = bend.zaps.length === 1 ? '1 thing' : `${bend.zaps.length} things`
    const styles = lineCount(bend.css)
    const host = bend.sites[0] === EVERY_SITE ? '' : (bend.sites[0] ?? '').split('/')[0]
    const visits = host ? browser.profiles.get(browser.spaceOfActiveTab().profileId).history.recent(1, 0, host) : []
    return {
      id: bend.id,
      name: bend.name,
      by: bend.by,
      site: bendSites(bend),
      sites: bend.sites,
      file,
      does: [changes.length ? `Changes ${inWords(changes)}` : '', bend.zaps.length ? `Hides, blurs or dims ${zapped} on the page` : '', styles ? `Adds ${plural(styles, 'line')} of styles` : ''].filter(Boolean),
      zaps: bend.zaps,
      css: bend.css,
      script: bend.script?.code ?? '',
      blockedHosts: withoutNetwork(bend.css, []).removed,
      lastVisit: visits[0]?.time,
      moreInFile: this.waiting.length - 1
    }
  }

  // Another file may have joined the queue since; a yes is only ever for what the sheet showed.
  answer(browser: Browser, id: string, add: boolean, spaces: SpaceChoice): void {
    if (this.waiting[0]?.bend.id !== id) return browser.emitSoon()
    const { bend } = this.waiting.shift()!
    if (add) {
      this.bends.put({ ...bend, order: this.bends.nextOrder(), when: { ...bend.when, spaces: spaces === 'this' ? [browser.spaceOfActiveTab().id] : [] } })
      browser.toast(bend.script ? `Added ${bend.name}. Its script is off until you turn it on.` : `Added ${bend.name}`)
    }
    if (this.waiting.length) return browser.emitSoon()
    browser.setOverlay(add ? { kind: 'library', tab: 'bends' } : { kind: 'none' })
  }

  sheetClosed(): void {
    this.waiting = []
  }

  async exportTo(path: string, id: string, format: BendExport): Promise<void> {
    const bend = this.bends.get(id)
    if (!bend) return
    const write: Record<BendExport, (bend: Bend) => string> = { bend: bendToFile, 'user.css': toUserCss, 'user.js': toUserJs, rules: toHidingRules }
    await writeFile(path, (write[format] ?? bendToFile)(bend))
  }

  async export(browser: Browser, bend: Bend, format: BendExport): Promise<void> {
    const name = bend.name.replace(/[^\w .-]+/g, ' ').trim() || 'Bend'
    const { canceled, filePath } = await dialog.showSaveDialog(browser.window.win, { defaultPath: join(app.getPath('downloads'), `${name}${FILE_KINDS[format]}`) })
    if (canceled || !filePath) return
    await this.exportTo(filePath, bend.id, format).then(
      () => browser.toast(`Saved ${basename(filePath)}`),
      (error: Error) => browser.toast(`Couldn’t save it: ${error.message}`)
    )
  }

  async choose(browser: Browser): Promise<void> {
    const { canceled, filePaths } = await dialog.showOpenDialog(browser.window.win, { title: 'Add a Bend from a file', filters: [{ name: 'Bends, Arc Boosts, user styles, userscripts and hiding rules', extensions: ['bend', 'zip', 'json', 'css', 'js', 'txt'] }], properties: ['openFile'] })
    if (!canceled && filePaths[0]) await this.reviewFile(browser, filePaths[0])
  }

  editedOutside(id: string): boolean {
    return this.outside.has(id)
  }

  openOutside(browser: Browser, bend: Bend, part: BendFile): void {
    this.bends.saveNow(bend.id)
    const file = this.bends.store.ensureFile(bend.id, part)
    this.bends.store.watch(bend.id, () => this.takeFiles(bend.id))
    this.keepWatching(bend.id)
    void openForEditing(file).then(({ shownInFolder, problem }) => {
      if (problem) browser.toast(`Couldn’t open it: ${problem}`)
      else if (shownInFolder) browser.toast('Shown in its folder: open it with your editor, and YARC applies each save')
    })
    browser.emitSoon()
  }

  private keepWatching(id: string): void {
    clearTimeout(this.outside.get(id))
    this.outside.set(id, setTimeout(() => this.stopWatching(id), EDITOR_GONE_AFTER_MS))
  }

  stopWatching(id: string): void {
    if (!this.outside.has(id)) return
    clearTimeout(this.outside.get(id))
    this.outside.delete(id)
    this.bends.store.unwatch(id)
    this.bends.browser.emitAll()
  }

  // The other part may hold an edit made here that isn't written yet.
  private takeFiles(id: string): void {
    const bend = this.bends.get(id)
    const outside = this.bends.store.changedOutside(id)
    if (!bend || !outside || (outside.css === undefined && outside.code === undefined)) return
    this.keepWatching(id)
    const css = outside.css ?? bend.css
    const code = outside.code ?? bend.script?.code ?? ''
    const script = code.trim() ? { runAt: 'ready' as const, on: true, ...bend.script, code } : null
    if (css !== bend.css || script?.code !== bend.script?.code) this.bends.save({ id, css, script })
  }

  restore(id: string, version: number): void {
    const bend = this.bends.get(id)
    const kept = this.bends.store.version(id, version)
    if (bend && kept) this.bends.replace({ ...kept, order: bend.order })
  }
}
