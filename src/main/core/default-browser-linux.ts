import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, normalize } from 'node:path/posix'

export type DefaultBrowserResult = 'set' | 'prompted' | 'settings-opened' | 'no-desktop-entry' | 'failed'
export type CommandOutcome = 'ok' | 'missing' | 'failed'
export interface CommandResult {
  outcome: CommandOutcome
  stdout: string
}

export const LINUX_WEB_MIMES = [
  'text/html',
  'application/xhtml+xml',
  'x-scheme-handler/http',
  'x-scheme-handler/https',
  'x-scheme-handler/about',
  'x-scheme-handler/unknown'
] as const

const DESKTOP_ENTRY_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.desktop$/
// xdg-settings sleeps 4s per missing MimeType (at most 2 on older YARC launchers) when patching a local .desktop file.
const XDG_SETTINGS_TIMEOUT_MS = 12_000
const XDG_MIME_TIMEOUT_MS = 5_000

export interface LinuxDesktopLookup {
  env?: NodeJS.ProcessEnv
  home?: string
  pid?: number
  execPath?: string
  exists?: (path: string) => boolean
  readDir?: (path: string) => readonly string[]
  readFile?: (path: string) => string | undefined
  realPath?: (path: string) => string
}

export interface LinuxDefaultDeps extends LinuxDesktopLookup {
  desktopName?: string
  run?: (command: string, args: readonly string[], timeoutMs: number) => Promise<CommandResult>
  setProtocolClient: (scheme: string) => boolean
  isProtocolDefault: () => boolean
}

function desktopEntryDirs(env: NodeJS.ProcessEnv, home: string): string[] {
  const dataHome = env.XDG_DATA_HOME?.trim() || join(home, '.local', 'share')
  const dataDirs = (env.XDG_DATA_DIRS?.trim() || '/usr/local/share:/usr/share')
    .split(':')
    .map((dir) => dir.trim())
    .filter(Boolean)
  const seen = new Set<string>()
  const dirs: string[] = []
  for (const base of [dataHome, ...dataDirs]) {
    const appDir = join(base, 'applications')
    if (seen.has(appDir)) continue
    seen.add(appDir)
    dirs.push(appDir)
  }
  return dirs
}

function listDir(path: string): string[] {
  try {
    return readdirSync(path).sort()
  } catch {
    return []
  }
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

function canonicalPath(path: string): string {
  try {
    return normalize(realpathSync(path))
  } catch {
    return normalize(path)
  }
}

function ownAppImage(env: NodeJS.ProcessEnv, execPath: string): string | undefined {
  const appImage = env.APPIMAGE?.trim()
  const appDir = env.APPDIR?.trim()
  if (!appImage || !appDir) return undefined
  // Only trust APPIMAGE when this binary runs inside APPDIR, not when inherited from a parent AppImage.
  const normalizedDir = normalize(appDir)
  if (normalizedDir === '/' || !normalize(execPath).startsWith(`${normalizedDir}/`)) return undefined
  return appImage
}

function splitDesktopExec(raw: string): string[] {
  // Desktop Entry spec: unescape string sequences (\s, \t, \\) before splitting Exec arguments.
  const decoded = raw.replace(/\\([st\\])/g, (_match, code) => (code === 's' ? ' ' : code === 't' ? '\t' : '\\'))
  const tokens: string[] = []
  let current = ''
  let inQuotes = false
  let hasToken = false
  for (let index = 0; index < decoded.length; index += 1) {
    const char = decoded[index]
    if (inQuotes) {
      if (char === '"') inQuotes = false
      else if (char === '\\' && index + 1 < decoded.length && '"\\$`'.includes(decoded[index + 1])) current += decoded[++index]
      else current += char
      continue
    }
    if (char === '"') {
      inQuotes = true
      hasToken = true
    } else if (char === ' ' || char === '\t') {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
    } else {
      current += char === '\\' && index + 1 < decoded.length ? decoded[++index] : char
      hasToken = true
    }
  }
  if (hasToken) tokens.push(current)
  return tokens
}

function desktopExecCommand(content: string): string | undefined {
  let inDesktopEntry = false
  let execLine: string | undefined
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('[')) {
      if (inDesktopEntry) break
      inDesktopEntry = line === '[Desktop Entry]'
      continue
    }
    if (!inDesktopEntry) continue
    if (/^Hidden\s*=\s*true$/i.test(line)) return undefined
    const match = /^Exec\s*=\s*(.+)$/.exec(line)
    if (match) execLine ??= match[1]
  }
  if (!execLine) return undefined

  const tokens = splitDesktopExec(execLine)
  let index = 0
  if (tokens[0] === 'env' || tokens[0] === '/usr/bin/env') {
    index = 1
    while (index < tokens.length && tokens[index].includes('=')) index += 1
  }
  return tokens[index]
}

export function resolveLinuxDesktopEntry(options: LinuxDesktopLookup = {}): string | undefined {
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  const pid = options.pid ?? process.pid
  const execPath = options.execPath ?? process.execPath
  const exists = options.exists ?? existsSync
  const readDir = options.readDir ?? listDir
  const readFile = options.readFile ?? readText
  const realPath = options.realPath ?? canonicalPath
  const dirs = desktopEntryDirs(env, home)

  // Fast path on GTK/GNOME launchers: trust GIO_LAUNCHED_DESKTOP_FILE only when its PID matches this process.
  const gioPath = env.GIO_LAUNCHED_DESKTOP_FILE?.trim()
  if (gioPath && env.GIO_LAUNCHED_DESKTOP_FILE_PID === String(pid)) {
    const normalized = normalize(gioPath)
    const launched = basename(normalized)
    if (DESKTOP_ENTRY_NAME.test(launched) && dirs.some((dir) => join(dir, launched) === normalized) && exists(normalized)) {
      return launched
    }
  }

  // Only scan XDG launchers for AppImages (e.g. AppImageLauncher on KDE/terminal/restart); non-AppImage installs use CHROME_DESKTOP.
  const appImage = ownAppImage(env, execPath)
  if (appImage) {
    const target = realPath(appImage)
    const seenNames = new Set<string>()
    for (const dir of dirs) {
      for (const entry of readDir(dir)) {
        if (!DESKTOP_ENTRY_NAME.test(entry) || seenNames.has(entry)) continue
        seenNames.add(entry)
        const content = readFile(join(dir, entry))
        const command = content ? desktopExecCommand(content) : undefined
        if (command && realPath(command) === target) return entry
      }
    }
  }

  const chromeDesktop = env.CHROME_DESKTOP?.trim()
  if (chromeDesktop && DESKTOP_ENTRY_NAME.test(chromeDesktop) && dirs.some((dir) => exists(join(dir, chromeDesktop)))) {
    return chromeDesktop
  }
  return undefined
}

function runCommand(command: string, args: readonly string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(command, [...args], { env, timeout: timeoutMs }, (error, stdout) => {
      if (!error) return resolve({ outcome: 'ok', stdout })
      const outcome = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'failed'
      resolve({ outcome, stdout: '' })
    })
  })
}

export async function registerDefaultBrowserLinux(deps: LinuxDefaultDeps): Promise<Extract<DefaultBrowserResult, 'set' | 'no-desktop-entry' | 'failed'>> {
  const env = deps.env ?? process.env
  const run = deps.run ?? ((command: string, args: readonly string[], timeoutMs: number) => runCommand(command, args, env, timeoutMs))

  const desktopName = deps.desktopName ?? resolveLinuxDesktopEntry(deps)
  if (!desktopName || !DESKTOP_ENTRY_NAME.test(desktopName)) return 'no-desktop-entry'

  // xdg-settings updates KDE/XFCE-specific config too, but skips http/https there and fails when $BROWSER is set; always follow with xdg-mime.
  await run('xdg-settings', ['set', 'default-web-browser', desktopName], XDG_SETTINGS_TIMEOUT_MS)
  const mimeResult = await run('xdg-mime', ['default', desktopName, ...LINUX_WEB_MIMES], XDG_MIME_TIMEOUT_MS)
  if (mimeResult.outcome === 'ok') {
    const query = await run('xdg-mime', ['query', 'default', 'x-scheme-handler/https'], XDG_MIME_TIMEOUT_MS)
    return query.outcome === 'ok' && query.stdout.trim() === desktopName ? 'set' : 'failed'
  }
  if (mimeResult.outcome === 'failed') return 'failed'

  const httpOk = deps.setProtocolClient('http')
  const httpsOk = deps.setProtocolClient('https')
  return httpOk && httpsOk && deps.isProtocolDefault() ? 'set' : 'failed'
}
