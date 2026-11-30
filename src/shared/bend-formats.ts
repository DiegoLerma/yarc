import { bendSites, cleanSite, EVERY_SITE, lookCss, MOST_ZAPS, validBend, validSelector, zapCss, type Bend, type RunAt } from './bends.ts'

export const FILE_KINDS = { bend: '.bend', 'user.css': '.user.css', 'user.js': '.user.js', rules: '.txt' } as const
export type FileKind = keyof typeof FILE_KINDS

const MAX_BENDS_FROM_RULES = 50
const NOT_CSS = /:(has-text|contains|xpath|matches-css|matches-path|upward|remove|style|watch-attr|min-text-length|others)\(|^\+js\(/
const RUN_AT_NAMES: Record<RunAt, string> = { start: 'document-start', ready: 'document-end', idle: 'document-idle' }

export function bendToFile(bend: Bend): string {
  const { id, name, by, sites, look, zaps, css, script } = bend
  const when = { appearance: bend.when.appearance, frames: bend.when.frames }
  return `${JSON.stringify({ bend: 1, id, name, by, sites, when, look, zaps, css, ...(script ? { script } : {}) }, null, 2)}\n`
}

export function bendFromFile(text: string, id: string): Bend | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return undefined
  }
  const read = validBend(raw && typeof raw === 'object' ? { ...raw, id } : undefined)
  return read && { ...read, on: true, when: { ...read.when, spaces: [], incognito: false }, from: undefined, network: [], order: 0 }
}

const metadata = (text: string, key: string): string[] => [...text.matchAll(new RegExp(`^[ \\t/*\\uFEFF]*@${key}[ \\t]+(.+?)[ \\t]*$`, 'gm'))].map((match) => match[1].trim())

function shared(id: string, name: string, by: string, sites: string[], parts: Partial<Bend>): Bend | undefined {
  return validBend({ bend: 1, id, name, by, on: true, sites: sites.length ? sites : [EVERY_SITE], network: [], ...parts })
}

function siteOfPattern(pattern: string): string {
  const site = cleanSite(pattern.replace(/^\*:\/\//, 'https://').replace(/^(https?:\/\/)?\*\./, '$1').replace(/\/?\*+$/, ''))
  return /^[a-z0-9.-]+(:\d+)?(\/.*)?$/.test(site) ? site : ''
}

const docBlock = (sites: readonly string[]): string =>
  sites.map((site) => (site.includes('/') ? `url-prefix("https://${site}")` : `domain("${site}")`)).join(', ')

export function toUserCss(bend: Bend): string {
  const css = [zapCss(bend.zaps), lookCss({ font: bend.look.font, case: bend.look.case }), bend.css].filter((part) => part.trim()).join('\n')
  const everywhere = bend.sites.includes(EVERY_SITE) || !bend.sites.length
  const body = everywhere ? css : `@-moz-document ${docBlock(bend.sites)} {\n${css}\n}`
  const header = ['/* ==UserStyle==', `@name        ${bend.name}`, '@namespace   yarc', '@version     1.0.0', ...(bend.by ? [`@author      ${bend.by}`] : []), '==/UserStyle== */']
  return `${header.join('\n')}\n\n${body}\n`
}

function blockEnd(css: string, open: number): number {
  let depth = 0
  for (let at = open; at < css.length; at++) {
    if (css.startsWith('/*', at)) at = Math.max(at, css.indexOf('*/', at + 2) + 1 || css.length)
    else if (css[at] === '"' || css[at] === "'") {
      const quote = css[at]
      for (at++; at < css.length && css[at] !== quote; at++) if (css[at] === '\\') at++
    } else if (css[at] === '{') depth++
    else if (css[at] === '}' && --depth === 0) return at
  }
  return css.length
}

const DOCUMENT_CONDITION = /(domain|url-prefix|url)\(\s*["']?([^"')]+)["']?\s*\)/g

function sitesOfBlock(conditions: string): string[] | undefined {
  const unread = conditions.replace(DOCUMENT_CONDITION, '').replace(/[\s,]/g, '')
  const sites = [...conditions.matchAll(DOCUMENT_CONDITION)].map(([, kind, target]) => (kind === 'domain' ? cleanSite(target) : siteOfPattern(target)))
  return unread || !sites.length || sites.some((site) => !site) ? undefined : [...new Set(sites)]
}

// In the style's order, so later rules still win.
export function fromUserCss(text: string, newId: () => string, fallbackName: string): Bend[] {
  const chunks: { sites: string[]; bodies: string[] }[] = []
  const add = (sites: string[], body: string) => {
    if (!body.trim()) return
    const last = chunks[chunks.length - 1]
    if (last?.sites.join() === sites.join()) last.bodies.push(body.trim())
    else chunks.push({ sites, bodies: [body.trim()] })
  }
  const addOutside = (body: string) => add([EVERY_SITE], body.replace(/\/\*\s*==UserStyle==[\s\S]*?==\/UserStyle==\s*\*\//, ''))
  let at = 0
  for (const match of text.matchAll(/@-moz-document\s+([^{]+)\{/g)) {
    if (match.index < at) continue
    const open = match.index + match[0].length - 1
    const close = blockEnd(text, open)
    const sites = sitesOfBlock(match[1])
    addOutside(text.slice(at, match.index))
    if (sites) add(sites, text.slice(open + 1, close))
    at = close + 1
  }
  addOutside(text.slice(at))
  const name = metadata(text, 'name')[0] ?? fallbackName
  const by = metadata(text, 'author')[0] ?? ''
  return chunks.flatMap(({ sites, bodies }) => shared(newId(), chunks.length > 1 ? `${name} (${bendSites({ sites })})` : name, by, sites, { css: bodies.join('\n\n') }) ?? [])
}

export function toUserJs(bend: Bend): string {
  const matches = bend.sites.includes(EVERY_SITE) || !bend.sites.length ? ['*://*/*'] : bend.sites.flatMap((site) => (site.includes('/') ? [`*://${site}/*`] : [`*://${site}/*`, `*://*.${site}/*`]))
  const header = ['// ==UserScript==', `// @name        ${bend.name}`, '// @namespace   yarc', ...(bend.by ? [`// @author      ${bend.by}`] : []), ...matches.map((match) => `// @match       ${match}`), `// @run-at      ${RUN_AT_NAMES[bend.script?.runAt ?? 'ready']}`, '// ==/UserScript==']
  return `${header.join('\n')}\n\n${bend.script?.code ?? ''}\n`
}

const EVERY_PAGE = /^(\*|<all_urls>|(\*|https?|http\*):\/\/\*\/\*)$/

const siteOfMatch = (pattern: string): string => (EVERY_PAGE.test(pattern) ? EVERY_SITE : siteOfPattern(pattern).replace(/^.*\*.*$/, ''))

// A script with pages it must stay off (`@exclude`, `@exclude-match`) can't be kept off them, so it isn't taken.
export function fromUserJs(text: string, id: string, fallbackName: string): Bend | undefined {
  const sites = [...metadata(text, 'match'), ...metadata(text, 'include')].map(siteOfMatch)
  if (sites.includes('') || metadata(text, 'exclude').length || metadata(text, 'exclude-match').length) return undefined
  const named = metadata(text, 'run-at')[0]
  const runAt = (Object.keys(RUN_AT_NAMES) as RunAt[]).find((when) => RUN_AT_NAMES[when] === named) ?? 'ready'
  return shared(id, metadata(text, 'name')[0] ?? fallbackName, metadata(text, 'author')[0] ?? '', [...new Set(sites)], { script: { code: text, runAt, on: true } })
}

interface ContentScript {
  matches?: unknown
  css?: unknown
  js?: unknown
  run_at?: unknown
  exclude_matches?: unknown
  include_globs?: unknown
  exclude_globs?: unknown
}

const EXTENSION_RUN_AT: Record<string, RunAt> = { document_start: 'start', document_end: 'ready', document_idle: 'idle' }
const listOf = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [])

function jsonObject(text: string | undefined): Record<string, unknown> {
  try {
    const read: unknown = JSON.parse(text ?? '')
    return read && typeof read === 'object' ? (read as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function pathInside(folder: string, path: string): string | undefined {
  const parts: string[] = []
  for (const part of path.replaceAll('\\', '/').split('/')) {
    if (part === '..' && !parts.pop()) return undefined
    if (part && part !== '.' && part !== '..') parts.push(part)
  }
  return folder + parts.join('/')
}

// Arc's Boosts before 2023, still passed around as zips: a small extension of a manifest, `content.js`, `styles.css` and `boost.config.json`.
export function fromArcExtension(files: ReadonlyMap<string, string>, id: string, fallbackName: string): Bend | undefined {
  const manifestPath = [...files.keys()]
    .filter((path) => /(^|\/)manifest\.json$/.test(path) && !path.startsWith('__MACOSX/'))
    .sort((one, other) => one.split('/').length - other.split('/').length)[0]
  if (manifestPath === undefined) return undefined
  const folder = manifestPath.slice(0, -'manifest.json'.length)
  const manifest = jsonObject(files.get(manifestPath))
  const config = jsonObject(files.get(`${folder}boost.config.json`))
  const scripts = (Array.isArray(manifest.content_scripts) ? manifest.content_scripts : []).filter((entry): entry is ContentScript => !!entry && typeof entry === 'object')
  const patterns = new Set(scripts.map((entry) => listOf(entry.matches).join()))
  const leavesPagesOut = scripts.some((entry) => [entry.exclude_matches, entry.include_globs, entry.exclude_globs].some((list) => listOf(list).length))
  if (patterns.size !== 1 || leavesPagesOut) return undefined
  const sites = listOf(scripts[0].matches).map(siteOfMatch)
  if (!sites.length || sites.includes('')) return undefined
  const contents = (kind: 'css' | 'js') => scripts.flatMap((entry) => listOf(entry[kind]).map((path) => files.get(pathInside(folder, path) ?? '') ?? '')).filter((text) => text.trim()).join('\n\n')
  const code = contents('js')
  const runAt = EXTENSION_RUN_AT[String(scripts[0].run_at)] ?? 'idle'
  const name = [config.name, manifest.name].find((value): value is string => typeof value === 'string' && !!value.trim() && !value.startsWith('__MSG_')) ?? fallbackName
  return shared(id, name, '', [...new Set(sites)], { css: contents('css'), ...(code ? { script: { code, runAt, on: true } } : {}) })
}

export function toHidingRules(bend: Bend): string {
  const hosts = bend.sites.includes(EVERY_SITE) || !bend.sites.length ? [''] : [...new Set(bend.sites.map((site) => site.split('/')[0]))]
  return `! ${bend.name}\n${bend.zaps.flatMap((zap) => hosts.map((host) => `${host}##${zap.selector}`)).join('\n')}\n`
}

export function fromHidingRules(text: string, newId: () => string): { bends: Bend[]; skipped: number } {
  const bySite = new Map<string, Set<string>>()
  let skipped = 0
  for (const line of text.split(/\r?\n/).map((raw) => raw.trim())) {
    if (!line || line.startsWith('!') || line.startsWith('[')) continue
    const split = line.indexOf('##')
    const selector = split < 0 ? undefined : validSelector(line.slice(split + 2))
    const named = split < 0 ? [] : line.slice(0, split).split(',').map((site) => site.trim()).filter(Boolean)
    if (!selector || NOT_CSS.test(selector) || named.some((site) => site.startsWith('~'))) {
      skipped++
      continue
    }
    for (const site of named.length ? named.map(cleanSite) : [EVERY_SITE]) {
      const selectors = bySite.get(site) ?? new Set<string>()
      const room = selectors.has(selector) || (selectors.size < MOST_ZAPS && (bySite.has(site) || bySite.size < MAX_BENDS_FROM_RULES))
      if (!room) skipped++
      else bySite.set(site, selectors.add(selector))
    }
  }
  const bends = [...bySite].flatMap(([site, selectors]) => shared(newId(), site === EVERY_SITE ? 'Hidden on every site' : site, '', [site], { zaps: [...selectors].map((selector) => ({ selector, mode: 'hide' })) }) ?? [])
  return { bends, skipped }
}

export function fileKind(name: string): FileKind | undefined {
  const lower = name.toLowerCase()
  if (lower.endsWith('.bend') || lower.endsWith('.bend.json')) return 'bend'
  if (lower.endsWith('.css')) return 'user.css'
  if (lower.endsWith('.js')) return 'user.js'
  return lower.endsWith('.txt') ? 'rules' : undefined
}
