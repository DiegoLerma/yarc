// Shared by every e2e spec: the local web server, the built app and helpers to drive it. Run `pnpm build` first; `pnpm test:e2e` does.
// The rules these tests follow are in docs/testing.md.
import { ElectronBlocker } from '@ghostery/adblocker-electron'
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Action } from '../../src/shared/actions'
import type { AppState } from '../../src/shared/types'
import { ARTICLES } from './articles'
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
const downloads = new Map<string, string | Buffer>()
interface DownloadInHalves {
  name: string
  body: string | Buffer
  /** The ETag of a site that can go on from any byte. */
  version?: string
  resumedFrom: number[]
  waiting: ServerResponse[]
  rest?: 'sent' | 'cut'
}
const downloadsInHalves = new Map<string, DownloadInHalves>()
let newestAddress = 0
let restOfNextPdf: Promise<void> | undefined
const launchedApps: ElectronApplication[] = []
const profileFolders: string[] = []

/** Saved under the last part of `path`. */
export const serveDownload = (path: string, body: string | Buffer) => downloads.set(`/${path}`, body)

/** A download whose second half waits until the test sends it, or cuts every connection that asks for it. With a `version` the site can go on with the file, and then sends all that is missing. `/latest/<name>` sends on to an address that is good until somebody asks for the next. */
export function serveDownloadInHalves(name: string, body: string | Buffer, version?: string): { sendTheRest: () => void; cutTheConnection: () => void; resumedFrom: number[] } {
  const download: DownloadInHalves = { name, body, version, resumedFrom: [], waiting: [] }
  downloadsInHalves.set(`/${name}`, download)
  const finishAll = (rest: 'sent' | 'cut') => () => {
    download.rest = rest
    for (const res of download.waiting.splice(0)) finishDownload(download, res)
  }
  return { sendTheRest: finishAll('sent'), cutTheConnection: finishAll('cut'), resumedFrom: download.resumedFrom }
}

function sendFirstHalf(download: DownloadInHalves, req: IncomingMessage, res: ServerResponse): void {
  const { name, body, version, resumedFrom } = download
  res.setHeader('content-disposition', `attachment; filename="${name}"`)
  if (version) res.setHeader('etag', version)
  const from = Number(/^bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
  if (from && version && req.headers['if-range'] === version) {
    resumedFrom.push(from)
    res.writeHead(206, { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}`, 'content-length': body.length - from })
    return void res.end(body.slice(from))
  }
  res.writeHead(200, { 'content-length': body.length })
  res.write(body.slice(0, body.length / 2), () => (download.rest ? finishDownload(download, res) : download.waiting.push(res)))
}

function finishDownload({ body, rest }: DownloadInHalves, res: ServerResponse): void {
  if (rest === 'sent') res.end(body.slice(body.length / 2))
  else res.destroy()
}

/** The next PDF shown comes in only halfway, until the test sends the rest. */
export function nextPdfStopsHalfway(): () => void {
  let sendTheRest = () => {}
  restOfNextPdf = new Promise((resolve) => (sendTheRest = resolve))
  return sendTheRest
}

function sendPdf(pdf: Buffer, res: ServerResponse): void {
  const rest = restOfNextPdf
  restOfNextPdf = undefined
  res.writeHead(200, { 'content-type': 'application/pdf', 'cache-control': 'no-store' })
  if (!rest) return void res.end(pdf)
  res.write(pdf.subarray(0, pdf.length / 2))
  void rest.then(() => res.end(pdf.subarray(pdf.length / 2)))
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

const CLIP_WITHOUT_PICTURES = CLIP.subarray(0, CLIP.indexOf(Buffer.from('1f43b675', 'hex')))

/** Its video has the end some sites give a live stream: decades away. */
const ENDS_IN_DECADES_PAGE = `<!doctype html><title>Camera</title><video autoplay muted style="width:640px;height:360px"></video><script>
const source = new MediaSource(); const video = document.querySelector('video'); video.src = URL.createObjectURL(source)
source.addEventListener('sourceopen', async () => {
  const buffer = source.addSourceBuffer('video/webm; codecs="vp8,opus"')
  source.duration = 2 ** 30
  buffer.appendBuffer(await (await fetch('/clip-without-pictures.webm')).arrayBuffer())
})
</script>`

// The note copies every letter into defaultValue, as React does.
const WRITING_PAGE = `<!doctype html><title>Writing</title><div role="textbox" aria-label="Reply" contenteditable style="min-height:60px"></div>
<textarea aria-label="Note" oninput="this.defaultValue = this.value"></textarea><input type="search" aria-label="Search"><input type="password" aria-label="Password">`

/** Embedded by /agent-form-of-another-site, far enough down that the page has to scroll to it, and drawn smaller than it is laid out. */
const FORM_IN_A_FRAME = `<!doctype html><title>Join</title><h2>Join the list</h2><form method="post" action="/agent-frame-posted">
<input name="email" aria-label="Email"><input type="password" aria-label="Password" value="kept-out">
<button type="button" onclick="this.textContent = 'Added'">Add me</button><button>Join</button></form>`

/** Offers notifications the way WhatsApp Web does: only to somebody who has never answered. */
const CHAT_PAGE = `<!doctype html><title>Chat</title><button hidden>Turn on notifications</button><script>
const offer = document.querySelector('button'); offer.hidden = Notification.permission !== 'default'
offer.onclick = async () => { offer.hidden = await Notification.requestPermission() === 'granted' }
</script>`

/** Answers every page of its site itself, as an app that works offline does. */
const WORKS_OFFLINE = `addEventListener('activate', (event) => event.waitUntil(clients.claim()))
addEventListener('fetch', (event) => event.request.mode === 'navigate' && event.respondWith(new Response('<title>From the worker</title>', { headers: { 'content-type': 'text/html' } })))`

const INVOICE_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june']

/** Every link opens a tab of its own, as on many sites that make invoices; under `/waits` that tab says so first and then starts the file by itself. */
const invoicesPage = (under = '') => `<!doctype html><title>Invoices</title>${INVOICE_MONTHS.map((month) => `<p><a target="_blank" href="${under}/${month}/invoice.pdf">${month}</a></p>`).join('')}`
const invoiceStarts = (address: string) => `<!doctype html><title>Your invoice is on its way</title><script>onload = () => setTimeout(() => location.assign('${address}'))</script>`

/** Saves four photos at once by itself, and two more by going to their addresses. */
const ALBUM_PAGE = `<!doctype html><title>Album</title><h1>Harbour</h1><script>
for (const photo of [1, 2, 3, 4, 5]) { const link = document.createElement('a'); link.href = '/photo-' + photo + '.jpg'; link.download = ''; link.click() }
setTimeout(() => location.assign('/photo-6.jpg'), 400)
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
    const latest = /^\/latest(\/.+)$/.exec(req.url ?? '')
    if (latest) return void res.writeHead(302, { location: `${latest[1]}?address=${++newestAddress}` }).end()
    const [path, address] = (req.url ?? '').split('?address=')
    if (address && Number(address) !== newestAddress) return void res.writeHead(403).end()
    const inHalves = downloadsInHalves.get(path)
    if (inHalves) return sendFirstHalf(inHalves, req, res)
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
    if (req.url === '/form.pdf' || (req.url === '/made-for-you' && req.method === 'POST')) return sendPdf(Buffer.from(FORM_PDF), res)
    if (req.url === '/large-form.pdf') return sendPdf(largeFormPdf(), res)
    if (req.url === '/clip.webm') {
      // Chromium only lets a video jump to another moment when the server sends parts of the file.
      const from = Number(/bytes=(\d+)/.exec(req.headers.range ?? '')?.[1] ?? 0)
      return res.writeHead(206, { 'content-type': 'video/webm', 'accept-ranges': 'bytes', 'content-range': `bytes ${from}-${CLIP.length - 1}/${CLIP.length}` }).end(CLIP.subarray(from))
    }
    if (req.url === '/clip-sent-whole.webm') return res.writeHead(200, { 'content-type': 'video/webm' }).end(CLIP)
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
    if (req.url === '/works-offline.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(WORKS_OFFLINE)
    if (req.url === '/invoices') return res.end(invoicesPage())
    if (req.url === '/invoices-that-start-by-themselves') return res.end(invoicesPage('/waits'))
    const waitingMonth = INVOICE_MONTHS.find((month) => req.url === `/waits/${month}/invoice.pdf`)
    if (waitingMonth) return res.end(invoiceStarts(`/${waitingMonth}/invoice.pdf`))
    if (req.url === '/chat') return res.end(CHAT_PAGE)
    if (req.url === '/album') return res.end(ALBUM_PAGE)
    if (req.url === '/with-favicon') return res.end('<!doctype html><title>With favicon</title><link rel="icon" href="/favicon.png"><h1>with-favicon</h1>')
    if (req.url === '/without-favicon') return res.end('<!doctype html><title>Without favicon</title><link rel="icon" href="/no-icon"><h1>without-favicon</h1>')
    if (req.url === '/with-an-ad') return res.end('<!doctype html><title>With an ad</title><img src="/advert.png"><img src="/favicon.png">')
    if (req.url?.startsWith('/writing')) return res.end(WRITING_PAGE)
    if (req.url === '/members') return res.end(`<!doctype html><title>Members</title><h1>${req.headers.cookie?.includes('signed-in=yes') ? 'Welcome back' : 'Please sign in'}</h1>`)
    if (req.url === '/clip') return res.end(CLIP_PAGE)
    if (req.url === '/clip-beside-one-still-loading') return res.end(CLIP_BESIDE_ONE_STILL_LOADING)
    if (req.url === '/clip-without-pictures.webm') return res.end(CLIP_WITHOUT_PICTURES)
    if (req.url === '/ends-in-decades') return res.end(ENDS_IN_DECADES_PAGE)
    if (req.url === '/sound') return res.end('<!doctype html><title>Sound</title><audio src="/clip.webm" controls></audio>')
    if (req.url === '/artwork.png') return res.writeHead(200, { 'content-type': 'image/png' }).end(TINY_PNG)
    if (req.url === '/clip-of-another-site') return res.end(`<!doctype html><title>Embedded clip</title><iframe src="${otherSite()}/clip" allow="autoplay" width="660" height="380"></iframe>`)
    const [, article, asked] = /^\/article\/([\w-]+)(\?[\w=]+)?$/.exec(req.url ?? '') ?? []
    if (asked === '?strict') res.setHeader('content-security-policy', "default-src 'self'; style-src 'none'; require-trusted-types-for 'script'")
    if (article) return res.end(ARTICLES[article])
    if (req.url === '/comments-of-another-site') return res.end(`<!doctype html><title>Comments</title><iframe src="${otherSite()}/writing" width="600" height="300"></iframe>`)
    if (req.url === '/with-frames') return res.end(`<!doctype html><title>Frames</title><h1>frames</h1><iframe id="other-site" src="${otherSite()}/framed"></iframe><iframe id="own-site" src="/framed"></iframe>`)
    if (req.url === '/page-with-a-pdf') return res.end('<!doctype html><title>Your order</title><iframe src="/form.pdf" width="600" height="400"></iframe>')
    if (req.url === '/agent-form-of-another-site')
      return res.end(`<!doctype html><title>Sign up</title><h1>Sign up</h1><iframe role="presentation" src="${otherSite()}/agent-coupon-in-a-frame" width="300" height="60"></iframe>
<div style="height:1500px"></div><iframe title="Sign-up form" src="${otherSite()}/agent-form-in-a-frame" width="500" height="300" style="transform: scale(0.7); transform-origin: 0 0"></iframe>`)
    if (req.url === '/agent-form-in-a-frame') return res.end(FORM_IN_A_FRAME)
    if (req.url === '/agent-coupon-in-a-frame') return res.end('<!doctype html><title>Coupon</title><input aria-label="Coupon">')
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
  // Isolate AI chat CLI discovery and credentials so e2e tests never invoke a developer's real Claude or Codex binary.
  mkdirSync(join(dir, 'cli-home'))
  mkdirSync(join(dir, 'cli-bin'))
  if (process.platform !== 'win32') {
    for (const cli of ['claude', 'codex']) {
      const shim = join(dir, 'cli-bin', cli)
      writeFileSync(shim, '#!/bin/sh\nexit 1\n')
      chmodSync(shim, 0o755)
    }
  }
  return dir
}

const STRIP_CLI_ENV = /^(?:ANTHROPIC_|CLAUDE_CODE_|CLAUDE_CONFIG_DIR$|OPENAI_|CODEX_|AZURE_OPENAI_)/i

// Pages and search suggestions from the internet make results differ from run to run, and Chromium's spell-check dictionary download
// has crashed the app while saving (SpellcheckHunspellDictionary, Linux CI). Only the test's own server answers.
const OFFLINE = '--host-resolver-rules=MAP *shop.test 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'

/** `startWithin`: how long starting may take, for the warm-up; tests keep Playwright's defaults and 10 s for the window. */
async function launch(env: Record<string, string> = {}, profileFolder = userData, startWithin?: number, extraArgs: string[] = []): Promise<ElectronApplication> {
  // YARC_EXE runs the suite against a packaged app (e.g. release/win-unpacked/YARC.exe).
  const exe = process.env.YARC_EXE
  const screen = await screenOfThisWorker()
  const baseEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || key === 'WAYLAND_DISPLAY' || STRIP_CLI_ENV.test(key)) continue
    baseEnv[key] = value
  }
  const cliHome = join(profileFolder, 'cli-home')
  const cliBin = join(profileFolder, 'cli-bin')
  const hasExplicitPath = Object.keys(env).some((key) => (process.platform === 'win32' ? key.toUpperCase() === 'PATH' : key === 'PATH'))
  let isolatedPath: string | undefined = baseEnv.PATH
  if (!hasExplicitPath) {
    if (process.platform !== 'win32' && existsSync(cliBin)) {
      isolatedPath = `${cliBin}:${baseEnv.PATH ?? ''}`
    } else if (process.platform === 'win32') {
      const pathKey = Object.keys(baseEnv).find((key) => key.toUpperCase() === 'PATH')
      if (pathKey) {
        baseEnv[pathKey] = baseEnv[pathKey]
          .split(';')
          .filter((dir) => dir && !existsSync(join(dir, 'claude.exe')) && !existsSync(join(dir, 'codex.exe')))
          .join(';')
        isolatedPath = undefined
      }
    }
  }
  const launched = await electron.launch({
    ...(exe ? { executablePath: exe, args: [OFFLINE, ...extraArgs] } : { args: ['out/main/index.js', OFFLINE, ...extraArgs] }),
    // Playwright otherwise adds --no-sandbox on Linux, and service-worker preloads (extension APIs) don't run without the sandbox.
    chromiumSandbox: true,
    timeout: startWithin,
    env: {
      ...baseEnv,
      ...(screen ? { DISPLAY: screen } : {}),
      ...(isolatedPath !== undefined ? { PATH: isolatedPath } : {}),
      CLAUDE_CONFIG_DIR: cliHome,
      CODEX_HOME: cliHome,
      YARC_USER_DATA: profileFolder,
      YARC_TEST: '1',
      ...env
    }
  })
  runEvaluateOnTheEventLoop(launched)
  launchedApps.push(launched)
  keepOutputOf(launched)
  await launched.firstWindow({ timeout: startWithin })
  await expect.poll(() => launched.evaluate(() => !!(globalThis as { arcBrowser?: unknown }).arcBrowser), { timeout: startWithin ?? 10_000 }).toBe(true)
  // The window shows on ready-to-show, and Chromium then sends a mouse move at the real cursor, which can end a test's drag or hover.
  await expect.poll(() => launched.evaluate(() => (globalThis as any).arcBrowser.window.win.isVisible()), { message: 'the window has shown', timeout: startWithin ?? 10_000 }).toBe(true)
  // Windows Server, where CI runs, has animations switched off.
  await launched.evaluate(({ systemPreferences }) => {
    const settings = systemPreferences.getAnimationSettings()
    systemPreferences.getAnimationSettings = () => ({ ...settings, prefersReducedMotion: false })
  })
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

/** What a failed test left on screen: the panel, the window's focus, the tabs and the downloads, for a failure that happens once in hundreds of runs. */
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
        pinned: current?.pinned.map(tab),
        downloads: browser.downloads.all().map(({ filename, state, failure }: { filename: string; state: string; failure?: string }) => ({ filename, state, failure }))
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
    restOfNextPdf = undefined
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

/** After YARC was quit or stopped, on the same profile. */
export async function startAgain(): Promise<void> {
  app = await launch({}, userData)
}

/** A folder holding an unpacked extension's files; objects are written as JSON. */
export function extensionDir(files: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'yarc-ext-'))
  profileFolders.push(dir)
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content))
  return dir
}

/** Encrypted as YARC did until December 2026, in base64; undefined where it saved without encryption: on macOS, and on Linux without a keyring. */
export const encryptedTheOldWay = (text: string): Promise<string | undefined> =>
  app.evaluate(({ safeStorage }, given) => (process.platform === 'darwin' || !safeStorage.isEncryptionAvailable() ? undefined : safeStorage.encryptString(given).toString('base64')), text)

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

/** From outside: on the Linux runner neither forcefullyCrashRenderer nor chrome://crash took the page down. */
export const endProcess = (id: string) =>
  app.evaluate((_electron, tabId) => void process.kill((globalThis as any).arcBrowser.live.get(tabId).wc.getOSProcessId(), 'SIGKILL'), id)

/** Runs `code` in the main frame of the tab in front, from main, and gives its result. */
export const inActiveTab = <T>(code: string): Promise<T> =>
  app.evaluate((_electron, source) => {
    const { wc } = (globalThis as any).arcBrowser.activeTab()
    return new Promise<T>((resolve, reject) => {
      // Electron never answers for a page that made way for the next one meanwhile, and a poll would wait for that answer until its time is up.
      const pageIsGone = () => resolve(undefined as T)
      wc.once('did-navigate', pageIsGone)
      wc.mainFrame
        .executeJavaScript(source)
        .then(resolve, reject)
        .finally(() => wc.off('did-navigate', pageIsGone))
    })
  }, code)

export const askForFullScreen = (selector: string) =>
  app.evaluate((_electron, asked) => void (globalThis as any).arcBrowser.activeTab().wc.executeJavaScript(`void document.querySelector('${asked}').requestFullscreen()`, true), selector)

/** Not compared with the screen: below a Mac's notch, a full-screen window is less high than that. */
export async function fillsWindow(page: Page): Promise<boolean> {
  const { inFullScreen, width, height } = await page.evaluate(() => ({ inFullScreen: !!document.fullscreenElement, width: innerWidth, height: innerHeight }))
  const view = await app.evaluate(() => (globalThis as any).arcBrowser.cur.fullscreenTab?.view.getBounds())
  return inFullScreen && width === view?.width && height === view?.height
}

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

const onlyNewWindowLeft = async () =>
  (await state()).windows.length === 1 && (await app.evaluate(() => (globalThis as any).arcBrowser.wins.length)) === 1 && app.windows().filter((page) => page.url().includes('index.html')).length === 1

/** On Windows and Linux, YARC opens the window again for this: the address in the sidebar comes with window buttons of its own. */
export async function moveAddressTo(place: 'sidebar' | 'toolbar'): Promise<void> {
  const replaced = process.platform === 'darwin' ? [] : [await sidebar(), await overlay()]
  await dispatch({ type: 'settings', patch: { addressInSidebar: place === 'sidebar' } })
  for (const page of replaced) await pageHasClosed(page)
  await expect.poll(onlyNewWindowLeft, 'the window was opened again in its place, not beside it').toBe(true)
}

// Playwright's synthetic keys skip Electron's before-input-event, so send real input events.
export const pressInActiveTab = (keyCode: string, modifiers: string[]) =>
  app.evaluate((_electron, [key, held]) => (globalThis as any).arcBrowser.activeTab().wc.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: held }), [
    keyCode,
    modifiers
  ] as const)
/** Chromium gives a window's menu its keys only while that window is in front, and other apps share the desktop. */
export const bringToFront = () =>
  expect
    .poll(() =>
      app.evaluate(() => {
        const { win } = (globalThis as any).arcBrowser.window
        win.focus()
        return win.isFocused()
      })
    )
    .toBe(true)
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

/** What a real paste into a field does, without touching the machine's clipboard. A field puts a space where the text has a new line. */
export const paste = (field: Locator, text: string, { thenEnterAtOnce = false } = {}) =>
  field.evaluate((input, { text, thenEnterAtOnce }) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', text)
    input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData }))
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text.replaceAll('\n', ' '))
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: text }))
    if (thenEnterAtOnce) input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }))
  }, { text, thenEnterAtOnce })

/** Every search engine suggests `suggestion` from now on. */
export const searchEnginesSuggest = (suggestion: string) =>
  app.evaluate(({ session }, suggestion) => {
    const asked: string[] = ((globalThis as any).suggestionsAskedFrom = [])
    session.defaultSession.protocol.handle('https', (request) => {
      asked.push(request.url)
      return Response.json(['', [suggestion]])
    })
  }, suggestion)
export const suggestionsAskedFrom = (): Promise<string[]> => app.evaluate(() => (globalThis as any).suggestionsAskedFrom)

export const mod = process.platform === 'darwin' ? 'meta' : 'control'
