// Measures the built app on a heavy profile, on this computer only (docs/development.md, "Measuring speed").
// `pnpm build`, then `node scripts/perf.mjs [--tabs=100] [--archive=1000] [--history=20000] [--favicon=700] [--launches=3] [--json]`.
// It fills a throwaway profile, starts the app with YARC_PERF (src/main/core/perf.ts) and prints what startup and a few everyday actions cost.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ElectronBlocker } from '@ghostery/adblocker-electron'
import { _electron } from '@playwright/test'

const ROOT = join(import.meta.dirname, '..')
const option = (name, fallback) => Number(process.argv.find((argument) => argument.startsWith(`--${name}=`))?.split('=')[1] ?? fallback)
const sizes = { tabs: option('tabs', 100), archive: option('archive', 1000), history: option('history', 20_000) }
const launches = option('launches', 3)
const jsonOutput = process.argv.includes('--json')
const TABS_TO_LOAD = 20
// Only this script's server answers, so nothing from the internet changes the numbers.
const OFFLINE = '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))
// Past the slow emit's one second, so what an action caused is counted with it.
const settle = () => sleep(1500)

const ASSET_COUNTS = { images: 40, scripts: 30, styles: 15, fetches: 15 }
const HEAVY_PAGE = (() => {
  const styles = Array.from({ length: ASSET_COUNTS.styles }, (_unused, index) => `<link rel="stylesheet" href="/asset/css-${index}.css">`).join('')
  const scripts = Array.from({ length: ASSET_COUNTS.scripts }, (_unused, index) => `<script src="/asset/js-${index}.js"></script>`).join('')
  const images = Array.from({ length: ASSET_COUNTS.images }, (_unused, index) => `<img src="/asset/img-${index}.svg">`).join('')
  const fetches = `<script>window.fetchesDone = Promise.all(Array.from({ length: ${ASSET_COUNTS.fetches} }, (_unused, index) => fetch('/asset/api-' + index).then((response) => response.text())))</script>`
  return `<!doctype html><head><title>Heavy page</title><link rel="icon" href="data:,">${styles}${scripts}</head><body>${images}${fetches}</body>`
})()

// A profile in daily use (measured 2026-12-04) keeps a favicon for about half its tabs, ~2.5 KB each as
// originally stored; `--favicon` is the padding that brings this icon to that size.
const icon = Buffer.concat([readFileSync(join(ROOT, 'build/icon-small.svg')), Buffer.from(`<!--${'x'.repeat(option('favicon', 700))}-->`)])
const server = createServer((request, response) => {
  if (request.url === '/icon.svg') return response.setHeader('content-type', 'image/svg+xml').end(icon)
  if (request.url?.startsWith('/heavy-page')) {
    response.setHeader('cache-control', 'no-store')
    return response.setHeader('content-type', 'text/html').end(HEAVY_PAGE)
  }
  if (request.url?.startsWith('/asset/')) {
    response.setHeader('cache-control', 'no-store')
    if (request.url.startsWith('/asset/img-')) return response.setHeader('content-type', 'image/svg+xml').end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>')
    if (request.url.startsWith('/asset/js-')) return response.setHeader('content-type', 'application/javascript').end('/* ok */')
    if (request.url.startsWith('/asset/css-')) return response.setHeader('content-type', 'text/css').end('body{}')
    return response.setHeader('content-type', 'application/json').end('{"ok":true}')
  }
  const name = encodeURIComponent(request.url ?? '')
  response.setHeader('content-type', 'text/html')
  response.end(`<!doctype html><title>Page ${name}</title><link rel="icon" href="/icon.svg"><h1>${name}</h1>${'<p>Some text on the page.</p>'.repeat(200)}`)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`

const userData = mkdtempSync(join(tmpdir(), 'yarc-perf-'))
// Fresh, so the app doesn't download the real filter lists.
mkdirSync(join(userData, 'adblock'))
writeFileSync(join(userData, 'adblock', 'lists.bin'), ElectronBlocker.parse('||doubleclick.net^').serialize())

async function launch() {
  const app = await _electron.launch({
    args: ['out/main/index.js', OFFLINE],
    cwd: ROOT,
    env: { ...process.env, YARC_USER_DATA: userData, YARC_TEST: '1', YARC_PERF: join(userData, 'perf.json') }
  })
  await app.firstWindow()
  while (!(await app.evaluate(() => !!globalThis.arcBrowser))) await sleep(50)
  return app
}

// Playwright's evaluate can interrupt main in the middle of synchronous code; from the event loop it runs between tasks, like an IPC message.
const inMain = (app, work, given) =>
  app.evaluate(
    async (electron, [source, argument]) => {
      await new Promise((resolve) => setImmediate(resolve))
      return (0, eval)(`(${source})`)(argument, electron)
    },
    [work.toString(), given]
  )

async function fillProfile() {
  const app = await launch()
  const filled = inMain(
    app,
    ({ base, favicon, tabs, archive, history }) => {
      const browser = globalThis.arcBrowser
      const space = browser.space
      const day = 864e5
      const topics = ['sailing', 'browsers', 'gardening', 'typography', 'cycling', 'astronomy', 'baking', 'chess']
      const iconOf = (number) => (number % 2 ? undefined : favicon)
      const added = Array.from({ length: tabs }, (_unused, number) => Object.assign(browser.tabs.newTab(`${base}/tab-${number}`, { activate: false }), { title: `Tab ${number}`, favicon: iconOf(number) }))
      const sixteenPagesAround = (url) => Array.from({ length: 16 }, (_unused, number) => ({ url: number === 10 ? url : `${url}/page-${number}?from=a-list-of-links`, title: `Page ${number} of a tab in daily use` }))
      for (const { id, url } of added) browser.wakeFrom(id, { entries: sixteenPagesAround(url), index: 10, url, profileId: space.profileId })
      for (let number = 0; number < archive; number++) browser.tabs.archive({ url: `${base}/archived-${number}`, title: `Archived page ${number}`, favicon: iconOf(number) }, space.id)
      browser.profiles.get(space.profileId).history.import(
        Array.from({ length: history }, (_unused, number) => ({
          url: `https://site-${number % 500}.test/article/${number}`,
          title: `Article ${number} about ${topics[number % topics.length]}`,
          time: Date.now() - (number % 300) * day - number
        }))
      )
      browser.activate(added[0].id)
      browser.store.flush()
    },
    { base, favicon: `data:image/svg+xml;base64,${icon.toString('base64')}`, ...sizes }
  )
  await filled.finally(() => app.close())
}

const report = (app) => inMain(app, () => globalThis.arcPerf.report())

async function started() {
  const app = await launch()
  let marks = {}
  while (!marks['first page loaded'] || !marks['sidebar loaded'] || !marks['window shown']) {
    await sleep(50)
    marks = (await report(app)).marks
  }
  return { app, marks }
}

// The sidebar and the overlay are the same site, so Chromium may give them one process.
const processCosts = (app) =>
  inMain(app, (_given, { app: electronApp }) => {
    const { ui, overlay } = globalThis.arcBrowser.window
    const sidebar = ui.getOSProcessId()
    const names = new Map([
      [overlay.webContents.getOSProcessId(), 'overlay'],
      [sidebar, sidebar === overlay.webContents.getOSProcessId() ? 'sidebar and overlay' : 'sidebar']
    ])
    const costs = {}
    for (const metric of electronApp.getAppMetrics()) {
      const name = names.get(metric.pid) ?? { Browser: 'main', Tab: 'other renderers', GPU: 'gpu' }[metric.type] ?? 'helpers'
      const cost = (costs[name] ??= { cpuSeconds: 0, megabytes: 0 })
      cost.cpuSeconds += metric.cpu.cumulativeCPUUsage ?? 0
      cost.megabytes += metric.memory.workingSetSize / 1024
    }
    return costs
  })

async function measured(app, work) {
  await inMain(app, () => globalThis.arcPerf.resetTallies())
  const before = await processCosts(app)
  await work()
  await settle()
  const after = await processCosts(app)
  const cpu = Object.fromEntries(Object.entries(after).map(([name, cost]) => [name, Math.round((cost.cpuSeconds - (before[name]?.cpuSeconds ?? 0)) * 1000)]))
  return { tallies: (await report(app)).tallies, cpu }
}

async function loadTabs(app) {
  const ids = await inMain(app, (count) => globalThis.arcBrowser.space.today.slice(0, count).map((tab) => tab.id), TABS_TO_LOAD)
  for (const id of ids) {
    await inMain(app, (tabId) => globalThis.arcBrowser.activate(tabId), id)
    while (await inMain(app, (tabId) => globalThis.arcBrowser.live.get(tabId)?.wc.isLoading() ?? true, id)) await sleep(20)
  }
  return ids
}

async function switchTabs(app, ids) {
  for (let turn = 0; turn < 50; turn++) {
    await inMain(app, (tabId) => globalThis.arcBrowser.activate(tabId), ids[turn % ids.length])
    await sleep(40)
  }
}

const SPACES_TO_SWITCH = [{ background: '' }, { background: 'sea' }, { background: 'harbour' }]

async function addSpaces(app, tabs) {
  await inMain(
    app,
    ({ base, spaces, tabs }) => {
      const browser = globalThis.arcBrowser
      for (const [position, look] of spaces.entries()) {
        browser.spaces.createSpace({ type: 'createSpace', name: `Space ${position}`, profileId: browser.space.profileId, ...look })
        for (let number = 0; number < tabs; number++) Object.assign(browser.tabs.newTab(`${base}/space-${position}-tab-${number}`, { activate: number === 0 }), { title: `Tab ${number}` })
      }
    },
    { base, spaces: SPACES_TO_SWITCH, tabs }
  )
}

async function switchSpaces(app, pause) {
  const ids = await inMain(app, () => globalThis.arcBrowser.state.spaces.map((space) => space.id))
  for (let turn = 0; turn < 50; turn++) {
    await inMain(app, (id) => globalThis.arcBrowser.spaces.switchSpace(id), ids[turn % ids.length])
    await sleep(pause)
  }
}

async function typeSearch(app, typed) {
  await inMain(app, () => globalThis.arcBrowser.dispatch({ type: 'overlay', mode: { kind: 'command', target: 'tab' } }))
  let bar
  while (!(bar = app.windows().find((page) => page.url().includes('overlay.html')))) await sleep(50)
  for (let length = 1; length <= typed.length; length++) await bar.evaluate((query) => window.arc.search(query), typed.slice(0, length))
  await inMain(app, () => globalThis.arcBrowser.dispatch({ type: 'overlay', mode: { kind: 'none' } }))
}

async function loadHeavyPage(app) {
  const id = await inMain(app, () => globalThis.arcBrowser.space.today[0].id)
  for (let turn = 0; turn < 5; turn++) {
    await inMain(
      app,
      async ({ tabId, url }) => {
        const live = globalThis.arcBrowser.live.get(tabId)
        await live.wc.loadURL(url)
        await live.wc.executeJavaScript('window.fetchesDone')
      },
      { tabId: id, url: `${base}/heavy-page?turn=${turn}` }
    )
  }
}

async function resizeWindow(app) {
  for (let turn = 0; turn < 20; turn++) {
    await inMain(app, (wide) => globalThis.arcBrowser.window.win.setSize(wide ? 1300 : 1100, 800), turn % 2 === 0)
    await sleep(40)
  }
}

async function switchTabsWithLibraryOpen(app, ids) {
  await inMain(app, () => globalThis.arcBrowser.dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'archive' } }))
  await sleep(60)
  for (let turn = 0; turn < 10; turn++) {
    await inMain(app, (tabId) => globalThis.arcBrowser.activate(tabId), ids[turn % ids.length])
    await sleep(40)
  }
  await inMain(app, () => globalThis.arcBrowser.dispatch({ type: 'overlay', mode: { kind: 'none' } }))
}

const rounded = (value) => Math.round(value * 10) / 10
const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]
const tallyTable = (tallies) => Object.fromEntries(Object.entries(tallies).map(([name, { count, total, max }]) => [name, { count, total: rounded(total), average: rounded(total / count), max: rounded(max) }]))

let app
try {
  await fillProfile()
  const startups = []
  for (let launched = 0; launched < launches; launched++) {
    await app?.close()
    const start = await started()
    app = start.app
    startups.push(start.marks)
  }
  const medians = Object.fromEntries(
    Object.keys(startups[0])
      .map((mark) => [mark, median(startups.map((marks) => marks[mark]))])
      .toSorted(([, earlier], [, later]) => earlier - later)
  )
  if (!jsonOutput) {
    console.log(`\nProfile: ${sizes.tabs} tabs, ${sizes.archive} archived tabs, ${sizes.history} history entries. Startup is the median of ${launches} launches.`)
    console.log('\nStartup (ms since the process started)')
    console.table(medians)
  }

  let loaded = []
  const scenarios = {
    [`Loading ${TABS_TO_LOAD} tabs`]: async () => (loaded = await loadTabs(app)),
    'Switching tabs 50 times': () => switchTabs(app, loaded),
    'Searching for each of 13 letters typed (main only, without drawing the results)': () => typeSearch(app, 'article about'),
    'Searching for a specific page across 12 letters typed (main only, without drawing the results)': () => typeSearch(app, 'article 4242'),
    'Resizing the window 20 times': () => resizeWindow(app),
    'Saving the state once (async, main thread)': () => inMain(app, () => globalThis.arcBrowser.store.flushAsync()),
    'Saving the state once (sync flush)': () => inMain(app, () => globalThis.arcBrowser.store.flush()),
    'Loading a page with 100 assets 5 times': () => loadHeavyPage(app),
    'Switching tabs 10 times with Library open': () => switchTabsWithLibraryOpen(app, loaded),
    [`Adding ${SPACES_TO_SWITCH.length} spaces of ${sizes.tabs / 2} tabs`]: () => addSpaces(app, sizes.tabs / 2),
    'Switching spaces 50 times, a moment apart': () => switchSpaces(app, 500),
    'Switching spaces 50 times in a row': () => switchSpaces(app, 40)
  }
  const scenarioResults = {}
  for (const [name, work] of Object.entries(scenarios)) {
    const { tallies, cpu } = await measured(app, work)
    const table = tallyTable(tallies)
    scenarioResults[name] = { cpuMs: cpu, tallies: table }
    if (!jsonOutput) {
      const cpuText = Object.entries(cpu)
        .map(([processName, milliseconds]) => `${processName} ${milliseconds}`)
        .join(', ')
      console.log(`\n${name}\nCPU ms: ${cpuText}`)
      console.table(table)
    }
  }
  const memory = Object.fromEntries(Object.entries(await processCosts(app)).map(([name, cost]) => [name, Math.round(cost.megabytes)]))
  if (jsonOutput) {
    console.log(JSON.stringify({ profile: { ...sizes, launches, tabsLoaded: TABS_TO_LOAD }, startupMs: medians, scenarios: scenarioResults, memoryMb: memory }, null, 2))
  } else {
    const memoryText = Object.entries(memory)
      .map(([processName, megabytes]) => `${processName} ${megabytes}`)
      .join(', ')
    console.log(`\nMemory with ${TABS_TO_LOAD} tabs loaded (MB): ${memoryText}`)
  }
  const sleptCount = await inMain(app, () => {
    const start = Date.now()
    globalThis.arcBrowser.tabs.unloadHiddenTabs({ now: start, underPressure: false })
    return globalThis.arcBrowser.tabs.unloadHiddenTabs({ now: start + 15 * 60_000, underPressure: true }).length
  })
  await settle()
  const afterSleep = Object.entries(await processCosts(app)).map(([name, cost]) => `${name} ${Math.round(cost.megabytes)}`)
  if (!jsonOutput) console.log(`Memory after pressure sleep (${sleptCount} slept, MB): ${afterSleep.join(', ')}`)
} finally {
  await app?.close()
  server.close()
  rmSync(userData, { recursive: true, force: true })
}
