// Not file://: the UI gets an origin the preload and IPC handlers check, and file:// tabs run without extra privileges.
import { app, ipcMain, protocol, type IpcMainEvent, type IpcMainInvokeEvent, type Session, type WebContents } from 'electron'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import type { FaviconCache } from './favicon-cache'
import { logError } from './log'

const SCHEME = 'yarc'
const ORIGIN = `${SCHEME}://ui`
const PRACTICE_PAGE = `${SCHEME}://practice/`

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' yarc://favicon data: blob: crx: https:",
  "connect-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ')

// Disallows remote images so assistant Markdown output cannot exfiltrate data via external image requests.
const AI_CHAT_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ')

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff'
}

function devServer(): string | undefined {
  return app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL || undefined
}

export function uiOrigin(): string {
  const dev = devServer()
  return dev ? new URL(dev).origin : ORIGIN
}

export function uiPageUrl(page: string, query?: Record<string, string>): string {
  const search = query ? `?${new URLSearchParams(query)}` : ''
  return `${devServer() ?? ORIGIN}/${page}.html${search}`
}

/** Before app ready. Electron keeps only the last call, so it repeats electron-chrome-extensions' crx:. */
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
    { scheme: 'crx', privileges: { bypassCSP: true } },
    // Electron gives the origin-private file system only to the standard schemes registered here.
    { scheme: 'chrome-extension', privileges: { standard: true } }
  ])
}

const rendererRoot = () => join(__dirname, '../renderer')

export function publicAsset(file: string): string {
  return join(devServer() ? join(__dirname, '../../src/renderer/public') : rendererRoot(), file)
}

const notFound = () => new Response('Not found', { status: 404 })

async function fileResponse(file: string): Promise<Response> {
  try {
    const body = await readFile(file)
    const headers: Record<string, string> = { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }
    if (extname(file) === '.html') headers['Content-Security-Policy'] = file.endsWith(`${sep}ai-chat.html`) ? AI_CHAT_CSP : CSP
    return new Response(body, { headers })
  } catch {
    return notFound()
  }
}

/** In the default session, the one UI views use; tabs' profile sessions don't have it. */
export function serveUi(favicons?: FaviconCache): void {
  const root = rendererRoot()
  protocol.handle(SCHEME, async (req) => {
    const url = new URL(req.url)
    if (url.host === 'favicon') {
      if (!favicons || url.search || url.hash) return notFound()
      const hit = await favicons.read(url.pathname.slice(1))
      if (!hit) return notFound()
      return new Response(new Uint8Array(hit.body), {
        headers: {
          'Content-Type': hit.mime,
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "sandbox; default-src 'none'",
          'Cache-Control': 'public, max-age=31536000, immutable'
        }
      })
    }
    const file = normalize(join(root, decodeURIComponent(url.pathname)))
    if (url.host !== 'ui' || !file.startsWith(root + sep)) return notFound()
    return fileResponse(file)
  })
}

/** The tour's practice tab is a real tab, so pin, split and Little Window work on it. In a profile's session: only the practice page and the files it loads, never yarc://ui/, and no preload. */
export function servePractice(ses: Session): void {
  const root = rendererRoot()
  const assets = join(root, 'assets') + sep
  ses.protocol.handle(SCHEME, async (req) => {
    const url = new URL(req.url)
    if (url.host !== 'practice') return notFound()
    if (url.pathname === '/') return fileResponse(join(root, 'practice.html'))
    if (/^\/harbour\/[a-z0-9-]+\.svg$/.test(url.pathname)) return fileResponse(join(root, url.pathname))
    const file = normalize(join(root, decodeURIComponent(url.pathname)))
    return file.startsWith(assets) ? fileResponse(file) : notFound()
  })
}

/** In development the practice page comes from the dev server, like the UI. `second`: the tab the split step drags. */
export function practiceUrl(second = false): string {
  const dev = devServer()
  const page = dev ? `${dev}/practice.html` : PRACTICE_PAGE
  return second ? `${page}?second` : page
}

export function isPracticeUrl(url: string): boolean {
  const dev = devServer()
  return url.startsWith(PRACTICE_PAGE) || (!!dev && url.startsWith(`${dev}/practice.html`))
}

export function fromUi(e: IpcMainInvokeEvent | IpcMainEvent): boolean {
  const frame = e.senderFrame
  if (!frame || frame !== e.sender.mainFrame) return false
  return frame.url.startsWith(`${uiOrigin()}/`)
}

export function handleUi<A extends unknown[], R>(channel: string, fn: (e: IpcMainInvokeEvent, ...args: A) => R): void {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!fromUi(e)) throw new Error(`${channel}: not from YARC's UI`)
    try {
      return await fn(e, ...(args as A))
    } catch (err) {
      // Otherwise it only reaches the sidebar's console, which a packaged build can't open.
      logError(`${channel}${actionType(args[0])}`, err)
      throw err
    }
  })
}

/** For messages without an answer; refused like handleUi's. */
export function onUi<A extends unknown[]>(channel: string, fn: (e: IpcMainEvent, ...args: A) => void): void {
  ipcMain.on(channel, (e, ...args) => {
    if (!fromUi(e)) return
    try {
      fn(e, ...(args as A))
    } catch (err) {
      logError(channel, err)
    }
  })
}

/** Never its URLs or text. */
function actionType(arg: unknown): string {
  const type = arg && typeof arg === 'object' && 'type' in arg ? arg.type : undefined
  return typeof type === 'string' ? ` ${type}` : ''
}

/** A web page loaded into a UI view would get window.arc. Main's own loadURL doesn't emit will-navigate. */
export function guardUi(wc: WebContents): void {
  wc.on('will-navigate', (e) => e.preventDefault())
  wc.on('will-frame-navigate', (e) => {
    if (!e.isMainFrame) e.preventDefault()
  })
  wc.on('will-attach-webview', (e) => e.preventDefault())
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
}
