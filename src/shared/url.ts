import type { SearchEngine } from './types'

/** Kagi's and Brave's `suggestUrl` are the ones their own /opensearch.xml gives to browsers. */
export const SEARCH_ENGINES: Record<SearchEngine, { name: string; url: string; suggestUrl: string }> = {
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s', suggestUrl: 'https://suggestqueries.google.com/complete/search?client=chrome&q=%s' },
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s', suggestUrl: 'https://duckduckgo.com/ac/?type=list&q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s', suggestUrl: 'https://api.bing.com/osjson.aspx?query=%s' },
  kagi: { name: 'Kagi', url: 'https://kagi.com/search?q=%s', suggestUrl: 'https://kagisuggest.com/api/autosuggest?q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s', suggestUrl: 'https://search.brave.com/api/suggest?q=%s' }
}

export function searchUrl(query: string, engine: SearchEngine): string {
  return SEARCH_ENGINES[engine].url.replace('%s', encodeURIComponent(query))
}

export const EXTENSION_STORES = /(^|\.)chromewebstore\.google\.com$|^chrome\.google\.com$|^microsoftedge\.microsoft\.com$/

export function originOf(url: string): string {
  return URL.parse(url)?.origin ?? ''
}

const TRACKING = /^(utm_\w+|fbclid|gclid|gclsrc|dclid|gbraid|wbraid|msclkid|mc_[ce]id|igsh(id)?|twclid|ttclid|li_fat_id|yclid|_hsenc|_hsmi|mkt_tok|srsltid|ref_src)$/i
const TRACKING_ON: [host: RegExp, key: RegExp][] = [
  [/(^|\.)(youtube\.com|youtu\.be|spotify\.com)$/, /^si$/],
  [/(^|\.)(x\.com|twitter\.com)$/, /^[st]$/]
]

export function withoutSignIn(address: string): string {
  const url = /^https?:/i.test(address) ? URL.parse(address) : null
  if (!url?.username && !url?.password) return address
  url.username = url.password = ''
  return url.href
}

/** Filters the raw query so the parameters that stay keep their exact encoding. */
export function withoutTracking(url: string): string {
  const u = URL.parse(url)
  if (!u) return url
  const onHost = TRACKING_ON.find(([host]) => host.test(u.hostname))?.[1]
  const params = u.search.slice(1).split('&')
  const kept = params.filter((p) => {
    const key = p.split('=')[0]
    return !TRACKING.test(key) && !onHost?.test(key)
  })
  if (kept.length === params.length) return url
  u.search = kept.join('&')
  return u.href
}

/** Chromium gives a page without a name its address as title, unescaped and without http://. */
export function isAddressAsTitle(title: string, url: string): boolean {
  return URL.parse(/^https?:\/\//.test(title) ? title : `http://${title}`)?.href === url
}

export function hostOf(url: string): string {
  return URL.parse(url)?.hostname.replace(/^www\./, '') ?? ''
}

const VIEW_SOURCE = 'view-source:'

/** The address a tab keeps once it navigated: Chromium reports a page's source by the page's own address. */
export function addressAfterNavigation(kept: string, reported: string): string {
  return kept.startsWith(VIEW_SOURCE) && !reported.startsWith(VIEW_SOURCE) ? VIEW_SOURCE + reported : reported
}

export const CHROME_WEB_STORE_ORIGIN = 'https://chromewebstore.google.com'
const CHROME_WEB_STORE_HOST = 'chromewebstore.google.com'
const TRANSLATE_WEB_STORE_HOST = 'chromewebstore-google-com.translate.goog'
const GOOGLE_TRANSLATE_HOST = /^translate\.google\.(?:com|co\.[a-z]{2}|com\.[a-z]{2}|[a-z]{2,3})$/i
const TRANSLATE_PROXY_PARAM = /^_x_tr_/i

function decodeQueryKey(rawKey: string): string {
  try {
    return decodeURIComponent(rawKey)
  } catch {
    return rawKey
  }
}

function cleanChromeWebStoreUrl(parsed: URL): string | undefined {
  // Never pass pathname as a relative URL to `new URL(path, base)`: a leading `//` or `/\` would change the host.
  const direct = new URL(CHROME_WEB_STORE_ORIGIN)
  direct.pathname = parsed.pathname
  direct.hash = parsed.hash
  const kept = parsed.search
    .slice(1)
    .split('&')
    .filter((entry) => entry.length > 0 && !TRANSLATE_PROXY_PARAM.test(decodeQueryKey(entry.split('=')[0])))
  if (kept.length > 0) direct.search = kept.join('&')
  return direct.origin === CHROME_WEB_STORE_ORIGIN ? direct.href : undefined
}

/** Google Search in non-English locales wraps Chrome Web Store links in translate.goog, where Chrome Web Store refuses extension installs. */
export function directChromeWebStoreUrl(url: string): string | undefined {
  const parsed = URL.parse(url)
  if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) return undefined
  if (parsed.username || parsed.password || parsed.port) return undefined
  const host = parsed.hostname.toLowerCase()
  if (host === TRANSLATE_WEB_STORE_HOST) return cleanChromeWebStoreUrl(parsed)
  if (GOOGLE_TRANSLATE_HOST.test(host) && parsed.pathname === '/translate') {
    const wrapped = parsed.searchParams.get('u')
    const target = wrapped ? URL.parse(wrapped) : null
    if (!target || (target.protocol !== 'https:' && target.protocol !== 'http:')) return undefined
    if (target.username || target.password || target.port) return undefined
    if (target.hostname.toLowerCase() !== CHROME_WEB_STORE_HOST) return undefined
    return cleanChromeWebStoreUrl(target)
  }
  return undefined
}
