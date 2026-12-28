/** One of Chrome's match patterns as a host permission uses it: the path has to be there, but every path matches. */
interface HostPattern {
  schemes: readonly string[]
  /** Empty for every host. */
  host: string
  subdomains: boolean
  port: string
}

const WEB_SCHEMES = ['http', 'https', 'ws', 'wss']
const EVERY_SITE: HostPattern = { schemes: WEB_SCHEMES, host: '', subdomains: true, port: '*' }
const SHAPE = /^(\*|https?|wss?):\/\/(\*\.)?(\*|\[[\da-f:.]+\]|[^/:*[\]]+)(?::(\d+|\*))?\//i
const DEFAULT_PORTS: Record<string, string> = { http: '80', ws: '80', https: '443', wss: '443' }

const alreadyParsed = new Map<string, HostPattern | undefined>()

function readPattern(pattern: string): HostPattern | undefined {
  if (!alreadyParsed.has(pattern)) alreadyParsed.set(pattern, parsePattern(pattern))
  return alreadyParsed.get(pattern)
}

function parsePattern(pattern: string): HostPattern | undefined {
  if (pattern === '<all_urls>') return EVERY_SITE
  const [, scheme, subdomains, host, port = '*'] = SHAPE.exec(pattern) ?? []
  if (!scheme || (subdomains && host === '*')) return undefined
  const schemes = scheme === '*' ? WEB_SCHEMES : [scheme.toLowerCase()]
  if (host === '*') return { ...EVERY_SITE, schemes, port }
  const spelled = /^[a-z\d.-]+$/.test(host) ? host : URL.parse(`http://${host}/`)?.hostname
  return spelled ? { schemes, host: withoutLastDot(spelled), subdomains: !!subdomains, port } : undefined
}

const withoutLastDot = (host: string): string => host.replace(/\.$/, '')
const isIpAddress = (host: string): boolean => /^[\d.]+$|^\[/.test(host)

function hostMatches({ host, subdomains }: HostPattern, name: string): boolean {
  return !host || name === host || (subdomains && !isIpAddress(name) && name.endsWith(`.${host}`))
}

export function patternMatches(pattern: string, address: URL): boolean {
  const wanted = readPattern(pattern)
  const scheme = address.protocol.slice(0, -1)
  if (!wanted?.schemes.includes(scheme) || !hostMatches(wanted, withoutLastDot(address.hostname))) return false
  return wanted.port === '*' || wanted.port === (address.port || DEFAULT_PORTS[scheme])
}

function covers(outer: HostPattern, inner: HostPattern): boolean {
  if (!inner.schemes.every((scheme) => outer.schemes.includes(scheme))) return false
  if (outer.port !== '*' && outer.port !== inner.port) return false
  return !outer.host || (!!inner.host && hostMatches(outer, inner.host) && (outer.subdomains || !inner.subdomains))
}

export function patternCovers(wide: string, narrow: string): boolean {
  const outer = readPattern(wide)
  const inner = readPattern(narrow)
  return !!outer && !!inner && covers(outer, inner)
}

/** Websockets aren't pages: http and https together are all sites. A pattern that can't be read wants every page, as patternInWords says. */
export function patternsCoverPages(patterns: string[], wanted: string): boolean {
  if (patterns.includes(wanted)) return true
  const inner = readPattern(wanted) ?? EVERY_SITE
  const outers = patterns.flatMap((pattern) => readPattern(pattern) ?? [])
  const pages = inner.schemes.filter((scheme) => !scheme.startsWith('ws'))
  return (pages.length ? pages : inner.schemes).every((scheme) => outers.some((outer) => covers(outer, { ...inner, schemes: [scheme] })))
}

export function patternInWords(pattern: string): string {
  const { host, subdomains, port } = readPattern(pattern) ?? EVERY_SITE
  if (!host) return 'all sites'
  const site = port === '*' ? host : `${host}:${port}`
  if (!subdomains) return site
  return host.includes('.') ? `all ${site} sites` : `all .${site} sites`
}
