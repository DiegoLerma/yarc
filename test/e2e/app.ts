// Shared by every e2e spec: the local web server, the built app and helpers to drive it. Run `pnpm build` first; `pnpm test:e2e` does.
// The rules these tests follow are in docs/testing.md.
import { ElectronBlocker } from '@ghostery/adblocker-electron'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Action } from '../../src/shared/actions'
import type { AppState } from '../../src/shared/types'
import { CORNER, screenOfThisWorker } from './screen'

export let app: ElectronApplication
export let base = ''
/** The same pages as `base` over https, with a certificate no browser trusts. */
export let selfSignedSite = ''
export let userData = ''
/** Every path the server was asked for during this test, in order. */
export const hits: string[] = []
let server: Server
let secureServer: Server
let feedPosts: string[] = []
const downloads = new Map<string, string>()
interface DownloadInHalves {
  name: string
  body: string
  waiting: ServerResponse[]
  rest?: 'sent' | 'cut'
}
const downloadsInHalves = new Map<string, DownloadInHalves>()
const launchedApps: ElectronApplication[] = []
const profileFolders: string[] = []

/** Saved under the last part of `path`. */
export const serveDownload = (path: string, body: string) => downloads.set(`/${path}`, body)

/** A download whose second half waits until the test sends it, or cuts every connection that asks for it. */
export function serveDownloadInHalves(name: string, body: string): { sendTheRest: () => void; cutTheConnection: () => void } {
  const download: DownloadInHalves = { name, body, waiting: [] }
  downloadsInHalves.set(`/${name}`, download)
  const finishAll = (rest: 'sent' | 'cut') => () => {
    download.rest = rest
    for (const res of download.waiting.splice(0)) finishDownload(download, res)
  }
  return { sendTheRest: finishAll('sent'), cutTheConnection: finishAll('cut') }
}

function sendFirstHalf(download: DownloadInHalves, res: ServerResponse): void {
  const { name, body } = download
  res.writeHead(200, { 'content-disposition': `attachment; filename="${name}"`, 'content-length': body.length })
  res.write(body.slice(0, body.length / 2), () => (download.rest ? finishDownload(download, res) : download.waiting.push(res)))
}

function finishDownload({ body, rest }: DownloadInHalves, res: ServerResponse): void {
  if (rest === 'sent') res.end(body.slice(body.length / 2))
  else res.destroy()
}

/** The posts /feed.xml lists from now on. */
export const serveFeed = (posts: string[]) => {
  feedPosts = posts
}

/** `base` under another name: the same server, but another site to the browser. */
export const otherSite = () => base.replace('127.0.0.1', 'localhost')
/** The same server again, by a name from the internet instead of one of this computer's own. */
export const publicSite = (host = 'shop.test') => base.replace('127.0.0.1', host)

const page = (name: string) =>
  `<!doctype html><title>Page ${name}</title><h1>${name}</h1>` +
  `<a id="blank" href="/child-of-${name}" target="_blank">open child</a>` +
  `<a id="same" href="/next-${name}">same tab</a><p>findme findme findme</p>`

/** A video that plays by itself: a canvas animation, with a quiet tone where the machine has audio. */
const VIDEO_PAGE = `<!doctype html><title>Video page</title><video id="v" style="width:640px;height:360px"></video><script>
const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 360; const paint = canvas.getContext('2d')
;(function draw(time) { paint.fillStyle = 'hsl(' + ((time / 20) % 360) + ' 60% 40%)'; paint.fillRect(0, 0, 640, 360); requestAnimationFrame(draw) })(0)
const tracks = canvas.captureStream(30).getVideoTracks()
try { const audio = new AudioContext(); const tone = audio.createOscillator(); const stream = audio.createMediaStreamDestination(); const gain = audio.createGain(); gain.gain.value = 0.01; tone.connect(gain).connect(stream); tone.start(); tracks.push(...stream.stream.getAudioTracks()) } catch {}
const video = document.getElementById('v'); video.srcObject = new MediaStream(tracks); video.play()
</script>`

/** A minute of orange, with a sound track of silence. */
const CLIP = readFileSync(join('test', 'e2e', 'clip.webm'))

/** `happened`: every start and stop of its video, in order. */
const CLIP_PAGE = `<!doctype html><title>Clip</title><video src="/clip.webm" autoplay style="width:640px;height:360px"></video><script>
const video = document.querySelector('video'); const happened = []; for (const name of ['play', 'pause']) video.addEventListener(name, () => happened.push(name))
</script>`

/** `happened` here also has the reason when the site's play() fails for its other video, which never gets any data. */
const CLIP_BESIDE_ONE_STILL_LOADING = `<!doctype html><title>Two clips</title><video src="/never-loads"></video><video src="/clip.webm" autoplay></video><script>
const happened = []; const [loading, playing] = document.querySelectorAll('video')
loading.play().catch(({ name }) => happened.push(name)); for (const name of ['play', 'pause']) playing.addEventListener(name, () => happened.push(name))
</script>`

// The note copies every letter into defaultValue, as React does.
const WRITING_PAGE = `<!doctype html><title>Writing</title><div role="textbox" aria-label="Reply" contenteditable style="min-height:60px"></div>
<textarea aria-label="Note" oninput="this.defaultValue = this.value"></textarea><input type="search" aria-label="Search"><input type="password" aria-label="Password">`

/** Every link opens a tab of its own, as on many sites that make invoices; under `/waits` that tab says so first and then starts the file by itself. */
const invoicesPage = (under = '') => `<!doctype html><title>Invoices</title>${['january', 'february', 'march', 'april', 'may', 'june'].map((month) => `<p><a target="_blank" href="${under}/${month}/invoice.pdf">${month}</a></p>`).join('')}`
const invoiceStarts = (address: string) => `<!doctype html><title>Your invoice is on its way</title><script>onload = () => setTimeout(() => location.assign('${address}'))</script>`

/** Saves four photos at once by itself, and two more by going to their addresses. */
const ALBUM_PAGE = `<!doctype html><title>Album</title><h1>Harbour</h1><script>
for (const photo of [1, 2, 3, 4]) { const link = document.createElement('a'); link.href = '/photo-' + photo + '.jpg'; link.download = ''; link.click() }
for (const photo of [5, 6]) setTimeout(() => location.assign('/photo-' + photo + '.jpg'), (photo - 4) * 400)
</script>`

const TINY_PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex')

export const FORM_PDF = `%PDF-1.7
1 0 obj <</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[6 0 R]/DR<</Font<</F1 5 0 R>>>>/DA(/F1 12 Tf 0 g)/NeedAppearances true>>>> endobj
2 0 obj <</Type/Pages/Kids[3 0 R]/Count 1>> endobj
3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>/Annots[6 0 R]>> endobj
4 0 obj <</Length 55>>
stream
BT /F1 24 Tf 40 790 Td (Name of the vessel below) Tj ET
endstream
endobj
5 0 obj <</Type/Font/Subtype/Type1/BaseFont/Helvetica>> endobj
6 0 obj <</Type/Annot/Subtype/Widget/FT/Tx/T(vessel)/V()/Rect[20 20 575 760]/F 4/P 3 0 R/DA(/F1 12 Tf 0 g)>> endobj
trailer <</Size 7/Root 1 0 R>>
%%EOF`

/** The viewer hands over a PDF this large in more than one piece. Random, because it saves anything else much smaller. */
const largeFormPdf = () => {
  const [start, end] = FORM_PDF.replace('/Catalog', '/Catalog/Metadata 7 0 R').split(/(?=trailer)/)
  const filling = randomBytes(17e6)
  return Buffer.concat([Buffer.from(`${start}7 0 obj <</Length ${filling.length}>>\nstream\n`), filling, Buffer.from(`\nendstream\nendobj\n${end}`)])
}

/** How long /slow-redirect-elsewhere waits before it redirects: longer than the agent's own wait for a page. */
export const SLOW_REDIRECT_MS = 11_000

async function startServer(): Promise<void> {
  const selfSigned = (part: string) => readFileSync(join('test', 'e2e', `self-signed-site.${part}.pem`))
  server = createServer(answer).on('connect', (request, connection) => {
    hits.push(request.url ?? '')
    connection.destroy()
  })
  secureServer = createSecureServer({ key: selfSigned('key'), cert: selfSigned('cert') }, answer)
  await Promise.all([server, secureServer].map((listener) => new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  selfSignedSite = `https://127.0.0.1:${(secureServer.address() as AddressInfo).port}`
}

export const downloadsEndAtTheTestServer = () => ({ NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: base })

function answer(req: IncomingMessage, res: ServerResponse): unknown {
    hits.push(req.url ?? '')
    if (req.url === '/never-loads') return
    if (req.url === '/hangs-once' && hits.filter((hit) => hit === '/hangs-once').length === 1) return
    if (req.url === '/hangs-on-wake') {
      res.setHeader('cache-control', 'no-store')
      if (hits.filter((hit) => hit === '/hangs-on-wake').length === 2) return
    }
    if (req.url === '/no-icon') return void res.writeHead(404).end()
    const signIn = `Basic ${Buffer.from('bob:se cret').toString('base64')}`
    if (req.url === '/for-bob' && req.headers.authorization !== signIn) return void res.writeHead(401, { 'www-authenticate': 'Basic realm="Staging"' }).end()
    if (req.url === '/down-once' && hits.filter((hit) => hit === '/down-once').length === 1) return void req.socket.destroy()
    if (req.url === '/down-on-wake') {
      res.setHeader('cache-control', 'no-store')
      const count = hits.filter((hit) => hit === '/down-on-wake').length
      if (count === 2 || count === 3) return void req.socket.destroy()
    }
    if (req.url === '/truncated-on-wake') {
      res.setHeader('cache-control', 'no-store')
      if (hits.filter((hit) => hit === '/truncated-on-wake').length === 2) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': '5000' })
        return void res.write('<!doctype html><title>cut', () => req.socket.destroy())
      }
    }
    if (req.url === '/redirect-on-wake') {
      res.setHeader('cache-control', 'no-store')
      if (hits.filter((hit) => hit === '/redirect-on-wake').length > 1) return void res.writeHead(302, { Location: `${base}/wake-redirected` }).end()
    }
    const redirectElsewhere = () => res.writeHead(302, { Location: `${otherSite()}/agent-redirected` }).end()
    if (req.url === '/agent-slow-page') return void setTimeout(() => res.end('<!doctype html><title>slow</title><p>agent-slow-page'), 3000)
    if (req.url === '/redirect-elsewhere') return redirectElsewhere()
    if (req.url === '/slow-redirect-elsewhere') return void setTimeout(redirectElsewhere, SLOW_REDIRECT_MS)
    if (req.url?.startsWith('/oauth-redirect?')) {
      const target = new URL(req.url, base).searchParams.get('to') ?? ''
      return void res.writeHead(302, { Location: target }).end()
    }
    if (req.url === '/feed.xml') {
      res.setHeader('content-type', 'application/rss+xml')
      return res.end(`<rss><channel>${feedPosts.map((post) => `<item><title>Post ${post}</title><link>${base}/post-${post}</link></item>`).join('')}</channel></rss>`)
    }
    const inHalves = downloadsInHalves.get(req.url ?? '')
    if (inHalves) return sendFirstHalf(inHalves, res)
    const offered = downloads.get(req.url ?? '')
    if (offered !== undefined) {
      res.setHeader('content-disposition', `attachment; filename="${req.url!.split('/').at(-1)}"`)
      return res.end(offered)
    }
    const emptyAnswer = /^\/empty-(\d+)$/.exec(req.url ?? '')
    if (emptyAnswer) return void res.writeHead(Number(emptyAnswer[1])).end()
    if (req.url === '/favicon.png') {
      res.setHeader('content-type', 'image/png')
      return res.end(TINY_PNG)
    }
    if (req.url === '/form.pdf' || req.url === '/large-form.pdf' || (req.url === '/made-for-you' && req.method === 'POST')) {
      res.writeHead(200, { 'content-type': 'application/pdf', 'cache-control': 'no-store' })
      return res.end(req.url === '/large-form.pdf' ? largeFormPdf() : FORM_PDF)
    }
    if (req.url === '/clip.webm') return res.writeHead(200, { 'content-type': 'video/webm' }).end(CLIP)
    if (req.url === '/report.txt') {
      res.setHeader('content-disposition', 'attachment; filename="report.txt"')
      return res.end('quarterly numbers')
    }
    res.setHeader('content-type', 'text/html')
    if (req.url === '/own-404') res.statusCode = 404
    if (req.url === '/news') {
      res.setHeader('cache-control', 'no-cache')
      return res.end(page(`edition ${hits.filter((hit) => hit === '/news').length}`))
    }
    if (req.url?.startsWith('/tall-')) {
      const name = req.url.slice(1)
      return res.end(`<!doctype html><title>Page ${name}</title><body style="height:4000px"><h1>${name}</h1><a id="next" href="/tall-next">next</a><div style="margin-top:2400px">bottom</div></body>`)
    }
    if (req.url === '/invoices') return res.end(invoicesPage())
    if (req.url === '/invoices-that-start-by-themselves') return res.end(invoicesPage('/waits'))
    if (req.url?.startsWith('/waits/')) return res.end(invoiceStarts(req.url.slice('/waits'.length)))
    if (req.url === '/album') return res.end(ALBUM_PAGE)
    if (req.url === '/with-favicon') return res.end('<!doctype html><title>With favicon</title><link rel="icon" href="/favicon.png"><h1>with-favicon</h1>')
    if (req.url === '/without-favicon') return res.end('<!doctype html><title>Without favicon</title><link rel="icon" href="/no-icon"><h1>without-favicon</h1>')
    if (req.url === '/with-an-ad') return res.end('<!doctype html><title>With an ad</title><img src="/advert.png"><img src="/favicon.png">')
    if (req.url?.startsWith('/writing')) return res.end(WRITING_PAGE)
    if (req.url === '/clip') return res.end(CLIP_PAGE)
    if (req.url === '/clip-beside-one-still-loading') return res.end(CLIP_BESIDE_ONE_STILL_LOADING)
    if (req.url === '/clip-of-another-site') return res.end(`<!doctype html><title>Embedded clip</title><iframe src="${otherSite()}/clip" allow="autoplay" width="660" height="380"></iframe>`)
    if (req.url === '/comments-of-another-site') return res.end(`<!doctype html><title>Comments</title><iframe src="${otherSite()}/writing" width="600" height="300"></iframe>`)
    if (req.url === '/with-frames') return res.end(`<!doctype html><title>Frames</title><h1>frames</h1><iframe id="other-site" src="${otherSite()}/framed"></iframe><iframe id="own-site" src="/framed"></iframe>`)
    if (req.url === '/agent-new-tab')
      return res.end(
        `<!doctype html><title>New tab</title><a href="${otherSite()}/agent-new-tab-landed" target="_blank">elsewhere</a><form method="post" action="${otherSite()}/agent-new-tab-posted" target="_blank"><input name="q" aria-label="Query"></form>`
      )
    if (req.url === '/blog') return res.end('<!doctype html><title>Blog</title><link rel="alternate" type="application/rss+xml" href="/feed.xml">')
    if (req.url === '/streaming-unstyled') {
      res.setHeader('content-type', 'text/html')
      res.write('<!doctype html><title>Streaming</title><body>' + '<p>still loading</p>'.repeat(50))
      return
    }
    if (req.url === '/still-loading') return res.end('<!doctype html><title>Still loading</title><script>window.seenByPage = window.scriptlets ?? 0</script><img src="/never-loads">')
    if (req.url === '/dnr-page') return res.end('<!doctype html><title>dnr</title><script src="/dnr-static.js"></script><script src="/dnr-dynamic.js"></script><script src="/dnr-redirect.js"></script><script src="/dnr-kept.js"></script>')
    res.end(req.url === '/video-page' ? VIDEO_PAGE : page((req.url ?? '/').slice(1) || 'home'))
}

function newUserData(): string {
  const dir = mkdtempSync(join(tmpdir(), 'yarc-e2e-'))
  profileFolders.push(dir)
  // Fresh, so the app doesn't download the real filter lists. The name is AdBlock's cache file in browser.ts.
  mkdirSync(join(dir, 'adblock'))
  writeFileSync(join(dir, 'adblock', 'lists.bin'), ElectronBlocker.parse("||doubleclick.net^\n||googlesyndication.com^\n/adblock-csp$csp=script-src 'self'\n/advert.png").serialize())
  // Fresh as well, so the list of AI-written sites isn't downloaded. The name is AiHints' list file in browser.ts.
  mkdirSync(join(dir, 'ai-hints'))
  writeFileSync(join(dir, 'ai-hints', 'sites.txt'), '# Reading file ./src/main.json\n*://*.127.0.0.1/written-by-ai/*\n')
  return dir
}

// Pages and search suggestions from the internet make results differ from run to run, and Chromium's spell-check dictionary download
// has crashed the app while saving (SpellcheckHunspellDictionary, Linux CI). Only the test's own server answers.
const OFFLINE = '--host-resolver-rules=MAP *shop.test 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'

/** `startWithin`: how long starting may take, for the warm-up; tests keep Playwright's defaults and 10 s for the window. */
async function launch(env: Record<string, string> = {}, profileFolder = userData, startWithin?: number, extraArgs: string[] = []): Promise<ElectronApplication> {
  // YARC_EXE runs the suite against a packaged app (e.g. release/win-unpacked/YARC.exe).
  const exe = process.env.YARC_EXE
  const screen = await screenOfThisWorker()
  const { WAYLAND_DISPLAY: _onlyX, ...parentEnv } = process.env
  const launched = await electron.launch({
    ...(exe ? { executablePath: exe, args: [OFFLINE, ...extraArgs] } : { args: ['out/main/index.js', OFFLINE, ...extraArgs] }),
    // Playwright otherwise adds --no-sandbox on Linux, and service-worker preloads (extension APIs) don't run without the sandbox.
    chromiumSandbox: true,
    timeout: startWithin,
    env: { ...(screen ? { ...parentEnv, DISPLAY: screen } : process.env), YARC_USER_DATA: profileFolder, YARC_TEST: '1', ...env }
  })
  runEvaluateOnTheEventLoop(launched)
  launchedApps.push(launched)
  keepOutputOf(launched)
  await launched.firstWindow({ timeout: startWithin })
  await expect.poll(() => launched.evaluate(() => !!(globalThis as { arcBrowser?: unknown }).arcBrowser), { timeout: startWithin ?? 10_000 }).toBe(true)
  // The window shows on ready-to-show, and Chromium then sends a mouse move at the real cursor, which can end a test's drag or hover.
  await expect.poll(() => launched.evaluate(() => (globalThis as any).arcBrowser.window.win.isVisible()), { message: 'the window has shown', timeout: startWithin ?? 10_000 }).toBe(true)
  return launched
}

// Playwright runs evaluate through Node's inspector, which can interrupt main in the middle of synchronous code: a test's
// dispatch then ran inside a save that was half done. Starting from the event loop, it runs between tasks like a real IPC message does.
function runEvaluateOnTheEventLoop(launched: ElectronApplication): void {
  const evaluate = launched.evaluate.bind(launched) as (code: unknown, arg: unknown) => Promise<unknown>
  ;(launched as { evaluate: unknown }).evaluate = (code: (...args: unknown[]) => unknown, arg?: unknown) =>
    evaluate(
      async (electron: unknown, [source, given]: [string, unknown]) => {
        await new Promise((resolve) => setImmediate(resolve))
        return (0, eval)(`(${source})`)(electron, given)
      },
      [code.toString(), arg]
    )
}

const KEPT_OUTPUT_LINES = 300
let appOutput: string[] = []

function keepOutputOf(launched: ElectronApplication): void {
  const keep = (text: string) => {
    appOutput.push(...text.trimEnd().split('\n'))
    appOutput = appOutput.slice(-KEPT_OUTPUT_LINES)
  }
  const appProcess = launched.process()
  appProcess.stdout?.on('data', (chunk: Buffer) => keep(chunk.toString()))
  appProcess.stderr?.on('data', (chunk: Buffer) => keep(chunk.toString()))
  appProcess.on('exit', (code, signal) => keep(`[app exited: code ${code}, signal ${signal}]`))
}

/** What a failed test left on screen: the panel, the window's focus and the tabs, for a failure that happens once in hundreds of runs. */
async function whereTheAppIs(): Promise<string> {
  const asked = app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const snapshot = browser.snapshot()
    const current = snapshot.spaces.find((candidate: { id: string }) => candidate.id === snapshot.activeSpaceId)
    const tab = (item: { id: string; url?: string; title?: string }) => ({ id: item.id, url: item.url, title: snapshot.live[item.id]?.title ?? item.title, loading: snapshot.live[item.id]?.loading })
    return JSON.stringify(
      {
        overlay: browser.window.overlayMode,
        windowFocused: browser.window.win.isFocused(),
        windows: browser.wins.length,
        activeItemId: current?.activeItemId,
        today: current?.today.map(tab),
        pinned: current?.pinned.map(tab)
      },
      null,
      2
    )
  })
  return Promise.race([asked, new Promise<string>((_resolve, reject) => setTimeout(() => reject(new Error('no answer in 5 s')), 5000))])
}

/** Playwright's global setup. The first launches on a fresh CI machine read Electron and its libraries from disk: four at once took over 10 s to show a window (Ubuntu CI), so one launch goes first. */
export async function warmUp(): Promise<void> {
  const launched = await launch({}, newUserData(), 60_000)
  if (await screenOfThisWorker()) expect(await launched.evaluate(({ screen }) => screen.getCursorScreenPoint()), 'the pointer lies out of the way of the windows').toEqual(CORNER)
  await closeEverything()
}

/** As the computer shutting down ends it, so YARC doesn't ask about a download the test left running. */
const shutDown = (launched: ElectronApplication) =>
  launched
    .evaluate(({ powerMonitor }) => powerMonitor.emit('shutdown'))
    .catch(() => undefined)
    .then(() => launched.close())
    .catch(() => undefined)

async function closeEverything(): Promise<void> {
  await Promise.all(launchedApps.splice(0).map(shutDown))
  // Windows can hold a file in a just-closed profile for a moment; a folder left behind in the temp dir harms nothing.
  for (const dir of profileFolders.splice(0))
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    } catch {}
}

function appLog(): string {
  const file = join(userData, 'logs', 'main.log')
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : ''
}

/** Gives every test in the calling spec file a new app on a new profile; the file shares one web server. */
export function useApp(env: Record<string, string> = {}): void {
  test.beforeAll(startServer)
  test.beforeEach(async () => {
    hits.length = 0
    feedPosts = []
    downloads.clear()
    downloadsInHalves.clear()
    appOutput = []
    userData = newUserData()
    app = await launch(env)
  })
  // Playwright reports any error from the app's main process as a navigation, so a failure shows what the app itself said.
  test.afterEach(async ({}, testInfo) => {
    if (testInfo.status !== testInfo.expectedStatus) {
      const where = await whereTheAppIs().catch((error: Error) => `the app didn't answer: ${error.message}`)
      const logged = appLog()
      // The console report cuts an attachment at 300 characters, and the console is all CI shows.
      console.error(`\n── ${testInfo.title}: what the app printed ──\n${appOutput.join('\n')}\n── what the app logged ──\n${logged}\n── where the app was ──\n${where}\n`)
      await testInfo.attach('app log', { body: logged, contentType: 'text/plain' })
      await testInfo.attach('app output', { body: appOutput.join('\n'), contentType: 'text/plain' })
      await testInfo.attach('app state', { body: where, contentType: 'text/plain' })
    }
    await closeEverything()
  })
  test.afterAll(() => {
    for (const listener of [server, secureServer]) {
      listener?.closeAllConnections()
      listener?.close()
    }
  })
}

/** A second YARC with its own profile, as on another computer. It is closed after the test. */
export const launchAnotherComputer = (env: Record<string, string> = {}): Promise<ElectronApplication> => launch(env, newUserData())

/** Quits and starts the app again on the same profile. */
export async function restart(env: Record<string, string> = {}, extraArgs: string[] = []): Promise<void> {
  await app.close()
  app = await launch(env, userData, undefined, extraArgs)
}

/** A folder holding an unpacked extension's files; objects are written as JSON. */
export function extensionDir(files: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'yarc-ext-'))
  profileFolders.push(dir)
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content))
  return dir
}

/** A new empty folder that is removed after the test. */
export function scratchFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'yarc-scratch-'))
  profileFolders.push(dir)
  return dir
}

export const state = (): Promise<AppState> => app.evaluate(() => (globalThis as any).arcBrowser.snapshot())
/** Runs an action in main and waits until main has handled it. What follows from it later (a page loading, a file written) still needs a wait. */
export const dispatch = (action: Action) => app.evaluate((_electron, sent) => (globalThis as any).arcBrowser.dispatch(sent), action)
export const space = async () => {
  const current = await state()
  return current.spaces.find((candidate) => candidate.id === current.activeSpaceId)!
}

export const activeTabId = async (): Promise<string> => (await space()).activeItemId!

// Chromium sends a mouse move at the real cursor when a window shows or its views change, even with mouse events ignored.
// Keep the window above or below the cursor (a corner of 1024×768 can still be under it).
export async function moveWindowOffThePointer(): Promise<void> {
  const height = await app.evaluate(({ screen }) => {
    const cursor = screen.getCursorScreenPoint()
    const area = screen.getDisplayNearestPoint(cursor).workArea
    const [above, below] = [cursor.y - area.y, area.y + area.height - cursor.y - 1]
    const windowHeight = Math.min(520, Math.max(above, below))
    ;(globalThis as any).arcBrowser.window.win.setBounds({ x: area.x, y: above > below ? cursor.y - windowHeight : cursor.y + 1, width: 800, height: windowHeight })
    return windowHeight
  })
  await expect.poll(async () => (await state()).layout.content.height, { message: 'the window has moved' }).toBeLessThan(height)
}

/** Opens `base + path` in a new tab, waits until it has loaded, and gives the tab's id. */
export async function openTab(path: string): Promise<string> {
  await dispatch({ type: 'open', url: path.includes(':') ? path : `${base}${path}`, where: 'tab' })
  const id = await activeTabId()
  await expect.poll(async () => (await state()).live[id]?.loading, { message: `${path} finished loading` }).toBe(false)
  return id
}

/** Opens a second main window and, once it is in front, selects the tab `id` in it: a window that comes to the front takes back the pages it shares. */
export async function selectInNewWindow(id: string): Promise<void> {
  await app.evaluate(() => (globalThis as any).arcBrowser.openNewWindow())
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow() === (globalThis as any).arcBrowser.wins[1].main.win)).toBe(true)
  await app.evaluate((_electron, tabId) => {
    const browser = (globalThis as any).arcBrowser
    browser.inWin(browser.wins[1], () => browser.activate(tabId))
  }, id)
}

/** Runs `code` in the main frame of the tab in front, from main, and gives its result. */
export const inActiveTab = <T>(code: string): Promise<T> => app.evaluate((_electron, source) => (globalThis as any).arcBrowser.activeTab().wc.mainFrame.executeJavaScript(source), code)

export const overlayKind = (): Promise<string> => app.evaluate(() => (globalThis as any).arcBrowser.window.overlayMode.kind)
export const closeOverlay = () => dispatch({ type: 'overlay', mode: { kind: 'none' } })

export const sidebar = () => pageWithUrl('index.html')
export const overlay = () => pageWithUrl('overlay.html')
export const toasts = () => pageWithUrl('toast.html')

export async function openCommandBar(): Promise<Page> {
  await closeOverlay()
  const bar = await overlay()
  // Until the overlay hears the last bar closed, that bar stays on the page and takes what is typed.
  await expect(bar.locator('.command')).toHaveCount(0)
  await dispatch({ type: 'overlay', mode: { kind: 'command', target: 'tab' } })
  await expect(bar.locator('.command input')).toHaveValue('')
  return bar
}

/** The next native menu YARC pops up is kept in main as `globalThis[name]` instead of shown. */
export const captureNextMenu = (name: string) =>
  app.evaluate(({ Menu }, name) => {
    const popup = Menu.prototype.popup
    Menu.prototype.popup = function (this: Electron.Menu) {
      ;(globalThis as any)[name] = this
      Menu.prototype.popup = popup
    }
  }, name)

/** The labels of the menu `captureNextMenu(name)` kept, once it has popped up. */
export async function capturedMenuLabels(name: string): Promise<string[]> {
  const labels = () => app.evaluate((_electron, name) => (globalThis as any)[name]?.items.map((item: Electron.MenuItem) => item.label) ?? [], name)
  await expect.poll(async () => (await labels()).length, { message: `the ${name} menu popped up` }).toBeGreaterThan(0)
  return labels()
}

/** Clicks the item with `label` in the menu `captureNextMenu(name)` kept. */
export const chooseFromCapturedMenu = (name: string, label: string) =>
  app.evaluate((_electron, [name, wanted]) => (globalThis as any)[name].items.find((item: Electron.MenuItem) => item.label === wanted).click(), [name, label] as const)

/** The save dialog answers `path` at once, as if the user picked it. */
export const answerSaveDialogWith = (path: string) =>
  app.evaluate(({ dialog }, chosen) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: chosen })) as typeof dialog.showSaveDialog
  }, path)

/** The open dialog answers `path` at once, as if the user picked it. */
export const answerOpenDialogWith = (path: string) =>
  app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [chosen] })) as typeof dialog.showOpenDialog
  }, path)

/** The card YARC asks a question with, over the window. */
export const question = async () => (await pageWithUrl('question.html')).getByRole('alertdialog')

/** Presses the button of this name on the question YARC is asking, and waits until the card is gone. */
export async function answerQuestion(button: string): Promise<void> {
  const card = await question()
  await card.getByRole('button', { name: button }).click()
  await expect(card).toHaveCount(0)
}

/** Downloads go to a new folder, which is given back. */
export async function downloadsGoToNewFolder(): Promise<string> {
  const folder = scratchFolder()
  await app.evaluate(({ app }, dir) => app.setPath('downloads', dir), folder)
  return folder
}

export async function pageWithUrl(fragment: string): Promise<Page> {
  let found: Page | undefined
  await expect
    .poll(
      () => {
        found = app.windows().find((window) => window.url().includes(fragment))
        return !!found
      },
      { message: `a page whose address has ${fragment}`, timeout: 15_000 }
    )
    .toBe(true)
  return found!
}

/** Playwright lists a closed page for a moment longer, and `pageWithUrl` would take it for the one that comes in its place. */
export const pageHasClosed = (page: Page) => expect.poll(() => page.isClosed(), 'the old page has closed').toBe(true)

// Playwright's synthetic keys skip Electron's before-input-event, so send real input events.
export const pressInActiveTab = (keyCode: string, modifiers: string[]) =>
  app.evaluate((_electron, [key, held]) => (globalThis as any).arcBrowser.activeTab().wc.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: held }), [
    keyCode,
    modifiers
  ] as const)
/** Presses the key where the keyboard is; false when nothing in YARC has it. */
export const pressInFocusedView = (keyCode: string, modifiers: string[] = []) =>
  app.evaluate(({ webContents }, [key, held]) => {
    const focused = webContents.getFocusedWebContents()
    if (!focused) return false
    focused.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: held as any })
    focused.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers: held as any })
    return true
  }, [keyCode, modifiers] as const)

export async function compose(page: Page, text: string): Promise<void> {
  const devTools = await page.context().newCDPSession(page)
  await devTools.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
}

export const finishComposing = (page: Page, text: string) => page.keyboard.insertText(text)

export const mod = process.platform === 'darwin' ? 'meta' : 'control'
