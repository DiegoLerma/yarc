import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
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

export interface LinuxDefaultDeps {
  env?: NodeJS.ProcessEnv
  home?: string
  pid?: number
  execPath?: string
  exists?: (path: string) => boolean
  readFile?: (path: string) => string | undefined
  run?: (command: string, args: readonly string[], timeoutMs: number) => Promise<CommandResult>
  setProtocolClient: (scheme: string) => boolean
  isProtocolDefault?: () => boolean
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

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

function ownExecutable(env: NodeJS.ProcessEnv, execPath: string): string | undefined {
  const appImage = env.APPIMAGE?.trim()
  const appDir = env.APPDIR?.trim()
  if (appImage && appDir) {
    // Only trust APPIMAGE when this binary runs inside APPDIR, not when inherited from a parent AppImage.
    const normalizedDir = normalize(appDir)
    if (normalizedDir !== '/' && normalize(execPath).startsWith(`${normalizedDir}/`)) return normalize(appImage)
  }
  return execPath ? normalize(execPath) : undefined
}

function splitDesktopExec(raw: string): string[] {
  // Desktop Entry spec: unescape string sequences (\s, \t, \\) before splitting Exec arguments.
  const decoded = raw.replace(/\\([st\\])/g, (_match, code) => (code === 's' ? ' ' : code === 't' ? '\t' : '\\'))
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | '' = ''
  let hasToken = false
  for (let index = 0; index < decoded.length; index += 1) {
    const char = decoded[index]
    if (quote === "'") {
      if (char === "'") quote = ''
      else current += char
      continue
    }
    if (quote === '"') {
      if (char === '"') quote = ''
      else if (char === '\\' && index + 1 < decoded.length && '"\\$`'.includes(decoded[index + 1])) current += decoded[++index]
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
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
    const match = /^Exec\s*=\s*(.+)$/.exec(line)
    if (match) {
      execLine = match[1]
      break
    }
  }
  if (!execLine) return undefined

  const tokens = splitDesktopExec(execLine)
  let index = 0
  if (tokens[0] === 'env' || tokens[0] === '/usr/bin/env') {
    for (index = 1; index < tokens.length; index += 1) {
      const token = tokens[index]
      if (token === '--') {
        index += 1
        break
      }
      if (token === '-u' || token === '--unset' || token === '-C' || token === '--chdir') index += 1
      else if (!token.startsWith('-') && !token.includes('=')) break
    }
  }
  return tokens[index]
}

function resolveDesktopEntry(
  env: NodeJS.ProcessEnv,
  home: string,
  pid: number,
  execPath: string,
  exists: (path: string) => boolean,
  readFile: (path: string) => string | undefined
): string | undefined {
  const dirs = desktopEntryDirs(env, home)
  const gioPath = env.GIO_LAUNCHED_DESKTOP_FILE?.trim()
  if (gioPath) {
    const normalized = normalize(gioPath)
    const launched = basename(normalized)
    if (DESKTOP_ENTRY_NAME.test(launched) && dirs.some((dir) => join(dir, launched) === normalized) && exists(normalized)) {
      // Trust GIO_LAUNCHED_DESKTOP_FILE when its PID matches, or after a restart if its Exec still launches this binary.
      if (env.GIO_LAUNCHED_DESKTOP_FILE_PID === String(pid)) return launched
      const target = ownExecutable(env, execPath)
      const content = target ? readFile(normalized) : undefined
      const command = content ? desktopExecCommand(content) : undefined
      if (target && command && normalize(command) === target) return launched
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
  const home = deps.home ?? homedir()
  const pid = deps.pid ?? process.pid
  const execPath = deps.execPath ?? process.execPath
  const exists = deps.exists ?? existsSync
  const readFile = deps.readFile ?? readText
  const run = deps.run ?? ((command: string, args: readonly string[], timeoutMs: number) => runCommand(command, args, env, timeoutMs))

  const desktopName = resolveDesktopEntry(env, home, pid, execPath, exists, readFile)
  if (!desktopName) return 'no-desktop-entry'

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
  if (!httpOk || !httpsOk) return 'failed'
  return deps.isProtocolDefault ? (deps.isProtocolDefault() ? 'set' : 'failed') : 'set'
}
