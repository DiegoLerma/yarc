import type { WebContents } from 'electron'

/** Reduced Chrome UA: sites and bot checks reject "Electron/", and AI Studio rejects unrecognized tokens like "YARC" too. */
export function browserUserAgent(fallback: string): string {
  return fallback
    .replace(/\(KHTML, like Gecko\) .*?Chrome\/(\d+)\.\S+/, '(KHTML, like Gecko) Chrome/$1.0.0.0')
    .replace(/ Electron\/\S+/, '')
}

export const yarcAgent = (ua: string) => (ua.includes(' YARC ') ? ua : ua.replace(/(Chrome\/\S+)/, '$1 YARC'))

/** Google's sign-in rejects a bare Chrome UA without Chrome's platform layer, and accepts an extra product token. */
const GOOGLE_SIGNIN_ORIGINS = new Set(['https://accounts.google.com', 'https://accounts.youtube.com'])

export function googleSignInAgent(url: string, ua: string): string | undefined {
  const target = URL.parse(url)
  return target?.protocol === 'https:' && GOOGLE_SIGNIN_ORIGINS.has(target.origin) ? yarcAgent(ua) : undefined
}

/** eBay's bot check refuses search when Electron omits Chrome's client hints on main-frame navigations. */
const EBAY_DOMAINS = ['ebay.com', 'ebay.ca', 'ebay.co.uk', 'ebay.com.au', 'ebay.de', 'ebay.fr', 'ebay.it', 'ebay.es', 'ebay.nl', 'ebay.be', 'ebay.at', 'ebay.ch', 'ebay.ie', 'ebay.pl']

const GOOGLE_SIGNIN_URLS = [...GOOGLE_SIGNIN_ORIGINS].map((origin) => `${origin}/*`)
const CLIENT_HINT_URLS = EBAY_DOMAINS.flatMap((domain) => [`*://${domain}/*`, `*://*.${domain}/*`])
export const IDENTITY_URLS = [...GOOGLE_SIGNIN_URLS, ...CLIENT_HINT_URLS]

function wantsClientHints(url: string): boolean {
  const host = URL.parse(url)?.hostname
  if (!host) return false
  return EBAY_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))
}

export function userAgentFor(url: string, ua: string): string {
  return googleSignInAgent(url, ua) ?? ua
}

/** A page's own requests (API calls, reCAPTCHA, embedded sign-in fetches) keep the page's UA; only a page load follows its URL. */
export function requestAgentFor(url: string, ua: string, requestAgent: string | undefined, mainFrame: boolean): string {
  if (mainFrame || !requestAgent) return userAgentFor(url, ua)
  return requestAgent
}

const rendererOpenedWindows = new WeakSet<WebContents>()
const pendingInitialLoads = new WeakMap<WebContents, NodeJS.Immediate>()
const postRedirects = new WeakMap<WebContents, string>()

function loadWithIdentity(wc: WebContents, url: string, ua: string): void {
  markIdentityOverridden(wc)
  void wc.loadURL(url, { userAgent: ua }).catch(() => {})
}

/** Once loadURL has run on a webContents, Chromium honours setUserAgent on later navigations without a reload. */
export function markIdentityOverridden(wc: WebContents): void {
  const pending = pendingInitialLoads.get(wc)
  if (pending) {
    clearImmediate(pending)
    pendingInitialLoads.delete(wc)
  }
  rendererOpenedWindows.delete(wc)
}

/** Remember a 307/308 non-GET redirect so will-redirect leaves its POST body intact instead of reloading as GET. */
export function preservePostRedirect(wc: WebContents, url: string): void {
  postRedirects.set(wc, url)
}

/** Chromium ignores setUserAgent on renderer-opened windows until loadURL marks them; reload only GET navigations so form POSTs keep their body. */
export function overrideRendererOpenedGet(wc: WebContents, url: string, fallback: string, method: string): void {
  if (method !== 'GET' || !rendererOpenedWindows.has(wc) || pendingInitialLoads.has(wc)) return
  const ua = userAgentFor(url, fallback)
  if (ua === fallback) return
  pendingInitialLoads.set(
    wc,
    setImmediate(() => {
      pendingInitialLoads.delete(wc)
      if (rendererOpenedWindows.has(wc) && !wc.isDestroyed()) loadWithIdentity(wc, url, ua)
    })
  )
}

/** Chromium crashes if the UA changes during a redirect, and ignores setUserAgent on renderer-opened windows until loadURL marks them. */
export function reloadRedirectsAcrossIdentity(wc: WebContents, forceInitialOverride = false): void {
  if (forceInitialOverride) rendererOpenedWindows.add(wc)
  wc.on('will-redirect', (redirect) => {
    if (!redirect.isMainFrame || redirect.defaultPrevented) return
    if (postRedirects.get(wc) === redirect.url) {
      postRedirects.delete(wc)
      return
    }
    const fallback = wc.session.getUserAgent()
    const ua = userAgentFor(redirect.url, fallback)
    const needsInitial = rendererOpenedWindows.has(wc) && ua !== fallback
    if (wc.getUserAgent() === ua && !needsInitial) return
    redirect.preventDefault()
    loadWithIdentity(wc, redirect.url, ua)
  })
}

const GREASE_CHARACTERS = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_']
const GREASE_VERSIONS = ['8', '99', '24']
const PLATFORM_NAMES: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }

/** Chromium's brand list for a major version: a made-up "GREASE" brand, first for even versions and last for odd ones (checked against Chrome 156, 157 and 158). */
export function chromeBrands(major: number): string {
  const grease = `"Not${GREASE_CHARACTERS[major % 11]}A${GREASE_CHARACTERS[(major + 1) % 11]}Brand";v="${GREASE_VERSIONS[major % 3]}"`
  const chromium = `"Chromium";v="${major}"`
  return major % 2 === 0 ? `${grease}, ${chromium}` : `${chromium}, ${grease}`
}

/** Supply Chromium's client hints only on sites that require them on main-frame navigations. */
export function clientHintsFor(url: string, chromeVersion: string, platform: string): Record<string, string> {
  if (!wantsClientHints(url)) return {}
  return { 'sec-ch-ua': chromeBrands(Number.parseInt(chromeVersion, 10)), 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': `"${PLATFORM_NAMES[platform] ?? platform}"` }
}
