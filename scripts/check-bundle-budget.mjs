import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const KiB = 1024

// Ceilings sit ~15% above the current build so unexpected bundle growth fails CI early.
export const DEFAULT_BUDGETS = {
  surfaces: {
    'index.html': { entryJs: 16 * KiB, js: 320 * KiB, css: 35 * KiB, total: 355 * KiB },
    'overlay.html': { entryJs: 190 * KiB, js: 521 * KiB, css: 139 * KiB, total: 660 * KiB }
  },
  files: {
    'preload/ui.js': 19 * KiB,
    'main/index.js': 925 * KiB
  }
}

function readAttributes(tag) {
  const attrs = {}
  for (const match of tag.matchAll(/([a-zA-Z0-9:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? ''
  }
  return attrs
}

function localAssetPath(raw) {
  if (!raw) return undefined
  const cleaned = raw.trim().split(/[?#]/, 1)[0]
  if (!cleaned || /^(?:https?:|data:|blob:|mailto:|javascript:|\/\/)/i.test(cleaned)) return undefined
  return cleaned
}

export function referencedAssets(html) {
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, '')
  const entryScripts = new Set()
  const modulePreloads = new Set()
  const stylesheets = new Set()

  for (const match of withoutComments.matchAll(/<script\b[^>]*>/gi)) {
    const attrs = readAttributes(match[0])
    const asset = localAssetPath(attrs.src)
    if (asset) entryScripts.add(asset)
  }

  for (const match of withoutComments.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = readAttributes(match[0])
    const rels = (attrs.rel ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const asset = localAssetPath(attrs.href)
    if (!asset) continue
    if (rels.includes('modulepreload')) modulePreloads.add(asset)
    else if (rels.includes('stylesheet')) stylesheets.add(asset)
  }

  const allJs = new Set([...entryScripts, ...modulePreloads])
  return {
    entryScripts: [...entryScripts],
    js: [...allJs],
    css: [...stylesheets]
  }
}

function resolveInside(rootDir, target) {
  const normalizedRoot = resolve(rootDir)
  const stripped = target.replace(/^\/+/, '')
  const resolvedPath = resolve(normalizedRoot, stripped)
  const rel = relative(normalizedRoot, resolvedPath)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Asset path escapes build directory: ${target}`)
  }
  return resolvedPath
}

function statAsset(rootDir, target) {
  const fullPath = resolveInside(rootDir, target)
  if (!existsSync(fullPath)) throw new Error(`Missing built asset: ${target}`)
  const stats = statSync(fullPath)
  if (!stats.isFile()) throw new Error(`Expected built file: ${target}`)
  return stats.size
}

export function measureSurface(rendererDir, htmlFile) {
  const htmlPath = resolveInside(rendererDir, htmlFile)
  if (!existsSync(htmlPath)) throw new Error(`Missing built HTML entry: ${htmlFile}`)
  const refs = referencedAssets(readFileSync(htmlPath, 'utf8'))
  if (refs.entryScripts.length === 0) throw new Error(`No entry script referenced by ${htmlFile}`)
  const sizes = new Map()
  for (const asset of new Set([...refs.js, ...refs.css])) sizes.set(asset, statAsset(rendererDir, asset))
  const sum = (list) => list.reduce((total, asset) => total + (sizes.get(asset) ?? 0), 0)
  const entryJsBytes = sum(refs.entryScripts)
  const jsBytes = sum(refs.js)
  const cssBytes = sum(refs.css)
  const totalBytes = jsBytes + cssBytes
  return { htmlFile, entryJsBytes, jsBytes, cssBytes, totalBytes, files: Object.fromEntries(sizes) }
}

export function checkBundleBudgets(outDir, budgets = DEFAULT_BUDGETS) {
  const rendererDir = join(outDir, 'renderer')
  const surfaces = []
  const files = []
  const failures = []

  for (const [htmlFile, limits] of Object.entries(budgets.surfaces ?? {})) {
    try {
      const measured = measureSurface(rendererDir, htmlFile)
      surfaces.push({ ...measured, limits })
      const checks = [
        ['entryJs', measured.entryJsBytes, limits.entryJs],
        ['js', measured.jsBytes, limits.js],
        ['css', measured.cssBytes, limits.css],
        ['total', measured.totalBytes, limits.total]
      ]
      for (const [metric, actual, limit] of checks) {
        if (limit !== undefined && actual > limit) {
          failures.push(`${htmlFile} ${metric}: ${formatKiB(actual)} exceeds budget ${formatKiB(limit)}`)
        }
      }
    } catch (err) {
      failures.push((err instanceof Error ? err.message : String(err)))
    }
  }

  for (const [filePath, limit] of Object.entries(budgets.files ?? {})) {
    try {
      const bytes = statAsset(outDir, filePath)
      files.push({ filePath, bytes, limit })
      if (bytes > limit) failures.push(`${filePath}: ${formatKiB(bytes)} exceeds budget ${formatKiB(limit)}`)
    } catch (err) {
      failures.push((err instanceof Error ? err.message : String(err)))
    }
  }

  return { ok: failures.length === 0, surfaces, files, failures }
}

function formatKiB(bytes) {
  return `${(bytes / KiB).toFixed(1)} KiB (${bytes} B)`
}

function isMainScript() {
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMainScript()) {
  const outDir = resolve(process.argv[2] ?? join(import.meta.dirname, '..', 'out'))
  const report = checkBundleBudgets(outDir)
  for (const surface of report.surfaces) {
    console.log(
      `${surface.htmlFile}: entryJs ${formatKiB(surface.entryJsBytes)} / ${formatKiB(surface.limits.entryJs)}, ` +
        `js ${formatKiB(surface.jsBytes)} / ${formatKiB(surface.limits.js)}, ` +
        `css ${formatKiB(surface.cssBytes)} / ${formatKiB(surface.limits.css)}, ` +
        `total ${formatKiB(surface.totalBytes)} / ${formatKiB(surface.limits.total)}`
    )
  }
  for (const entry of report.files) {
    console.log(`${entry.filePath}: ${formatKiB(entry.bytes)} / ${formatKiB(entry.limit)}`)
  }
  if (!report.ok) {
    console.error('\nBundle budget check failed:')
    for (const failure of report.failures) console.error(`- ${failure}`)
    process.exit(1)
  }
}
