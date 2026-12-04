import { dialog, Menu } from 'electron'
import { FILE_KINDS } from '../../shared/bend-formats'
import { withoutNetwork } from '../../shared/bend-network'
import type { BendEditing, BendExport, BendRow, BendsPanel, ZapPick } from '../../shared/bend-views'
import { ANY_HOST, bendParts, bendSites, EVERY_SITE, type Bend } from '../../shared/bends'
import type { OverlayMode } from '../../shared/types'
import type { Browser } from '../browser'
import { probeZaps } from '../core/page-bends'
import { zapTargetAt } from '../core/page-scripts'
import type { Bends } from './bends'

const RECOUNT_MS = 2000
const PAGES_COUNTED = 8
const FORMAT_NAMES: Record<BendExport, string> = { bend: 'Bend File', 'user.css': 'User Style', 'user.js': 'Userscript', rules: 'Hiding Rules' }

interface Counted {
  at: number
  counts: Record<string, number>
  found: Record<string, { x: number; y: number }>
}

const pageHost = (url: string): string => URL.parse(url)?.host.toLowerCase().replace(/^www\./, '') ?? ''

export class BendScreens {
  private readonly counted = new Map<string, Counted>()
  private readonly counting = new Set<string>()

  constructor(private readonly bends: Bends) {}

  private row(bend: Bend, browser: Browser): BendRow {
    const main = browser.main ?? browser
    return {
      id: bend.id,
      name: bend.name,
      by: bend.by,
      on: bend.on,
      sites: bendSites(bend),
      parts: bendParts(bend),
      spaces: bend.when.spaces.flatMap((id) => main.store.space(id)?.name ?? []),
      inThisSpace: !bend.when.spaces.length || bend.when.spaces.includes(browser.space.id),
      everySite: bend.sites.includes(EVERY_SITE),
      fromArc: !!bend.from?.arc,
      script: this.bends.scriptState(bend),
      lostZaps: this.bends.lostZaps(bend.id)
    }
  }

  private countZaps(browser: Browser, bends: Bend[]): Counted | undefined {
    const tab = browser.activeTab()
    const zaps = bends.flatMap((bend) => bend.zaps)
    if (!tab || tab.wc.isLoading() || !zaps.length) return undefined
    const key = [tab.wc.id, tab.wc.getURL(), ...zaps.map((zap) => zap.selector)].join('\n')
    const known = this.counted.get(key)
    if ((known && Date.now() - known.at < RECOUNT_MS) || this.counting.has(key)) return known
    this.counting.add(key)
    void probeZaps(tab.wc, { selectors: zaps.map((zap) => zap.selector), anchors: zaps.map((zap) => zap.anchors ?? null) }).then((probed) => {
      this.counting.delete(key)
      if (!probed) return
      const zoom = tab.wc.isDestroyed() ? 1 : tab.wc.getZoomFactor()
      const counts = Object.fromEntries(zaps.map((zap, index) => [zap.selector, probed.counts[index] ?? 0]))
      const found = Object.fromEntries(zaps.flatMap((zap, index) => (probed.found[index] ? [[zap.selector, { x: probed.found[index].x * zoom, y: probed.found[index].y * zoom }]] : [])))
      this.counted.delete(key)
      this.counted.set(key, { at: Date.now(), counts, found })
      for (const older of [...this.counted.keys()].slice(0, -PAGES_COUNTED)) this.counted.delete(older)
      if (!browser.incognito) this.bends.noteLost(bends, counts)
      browser.emitAll()
    })
    return known
  }

  private editing(browser: Browser, bend: Bend): BendEditing {
    const onPage = this.bends.forPage(browser)
    const counted = onPage.includes(bend) ? this.countZaps(browser, [bend]) : undefined
    return {
      bend,
      fresh: this.bends.isFresh(bend.id),
      script: this.bends.scriptState(bend),
      zapCounts: counted?.counts ?? {},
      lostFoundAt: counted?.found ?? {},
      lostSince: this.bends.local.lostSince[bend.id] ?? {},
      console: this.bends.consoleOf(bend.id),
      lastRun: this.bends.lastRunOf(bend.id),
      order: onPage.map((other) => ({ id: other.id, name: other.name, sites: bendSites(other) })),
      versions: this.bends.store.versions(bend.id),
      blockedHosts: bend.network.includes(ANY_HOST) ? [] : withoutNetwork(bend.css, bend.network).removed,
      editedOutside: this.bends.files.editedOutside(bend.id)
    }
  }

  panel(browser: Browser, mode: OverlayMode): BendsPanel | undefined {
    if (mode.kind === 'library') return { rows: this.bends.all().sort((one, other) => one.name.localeCompare(other.name)).map((bend) => this.row(bend, browser)) }
    if (mode.kind === 'bend-import') return { boosts: this.bends.boosts.panel() }
    if (mode.kind === 'bend-review') return { review: this.bends.files.review(browser) }
    if (mode.kind === 'bends') {
      const bends = this.bends.forPage(browser)
      this.countZaps(browser, bends.filter((bend) => bend.on))
      return { page: { site: pageHost(browser.activeTab()?.wc.getURL() ?? ''), rows: bends.map((bend) => this.row(bend, browser)) } }
    }
    const bend = mode.kind === 'bend-editor' ? this.bends.get(mode.bendId) : undefined
    return bend ? { editing: this.editing(browser, bend) } : undefined
  }

  async pick(browser: Browser, x: number, y: number, depth: number): Promise<ZapPick | undefined> {
    const tab = browser.activeTab()
    const mode = browser.window.overlayMode
    if (!tab || mode.kind !== 'bend-editor' || !mode.picking) return undefined
    const zoom = tab.wc.getZoomFactor()
    const target = await zapTargetAt(tab.wc, Number(x) / zoom, Number(y) / zoom, depth).catch(() => null)
    if (!target) return undefined
    const { box } = target
    return { ...target, box: { x: box.x * zoom, y: box.y * zoom, width: box.width * zoom, height: box.height * zoom } }
  }

  menu(browser: Browser, bend: Bend): void {
    const { bends } = this
    const remove = async () => {
      const window = browser.cur
      const { response } = await dialog.showMessageBox(browser.window.win, { type: 'question', message: `Delete “${bend.name}”?`, detail: 'Its styles, zaps, script and earlier versions go with it.', buttons: ['Delete', 'Cancel'], defaultId: 1, cancelId: 1 })
      if (response === 0) browser.resumeIn(window, () => bends.run(browser, { op: 'delete', id: bend.id }))
    }
    const exportable: BendExport[] = ['bend', 'user.css', ...(bend.script ? (['user.js'] as const) : []), ...(bend.zaps.length ? (['rules'] as const) : [])]
    const versions = bends.store.versions(bend.id)
    const saved = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    Menu.buildFromTemplate([
      { label: 'Edit…', click: () => bends.run(browser, { op: 'edit', id: bend.id }) },
      { label: bend.on ? 'Turn Off' : 'Turn On', click: () => bends.run(browser, { op: 'toggle', id: bend.id, on: !bend.on }) },
      { type: 'separator' },
      { label: 'Export', submenu: exportable.map((format) => ({ label: `As a ${FORMAT_NAMES[format]} (${FILE_KINDS[format]})…`, click: () => void bends.files.export(browser, bend, format) })) },
      { label: 'Open in Your Editor', submenu: [{ label: 'Styles', click: () => bends.files.openOutside(browser, bend, 'style') }, { label: 'Script', click: () => bends.files.openOutside(browser, bend, 'script') }] },
      { label: 'Go Back to an Earlier Version', enabled: versions.length > 0, submenu: versions.map((time) => ({ label: saved(time), click: () => bends.files.restore(bend.id, time) })) },
      { type: 'separator' },
      { label: 'Delete…', click: () => void remove() }
    ]).popup({ window: browser.window.win })
  }
}
