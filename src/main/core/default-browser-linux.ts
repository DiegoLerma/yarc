import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path/posix'

export type DefaultBrowserResult = 'set' | 'prompted' | 'settings-opened' | 'no-desktop-entry' | 'failed'
export type CommandOutcome = 'ok' | 'missing' | 'failed'

export const LINUX_WEB_MIMES = [
  'text/html',
  'application/xhtml+xml',
  'x-scheme-handler/http',
  'x-scheme-handler/https',
  'x-scheme-handler/about',
  'x-scheme-handler/unknown'
] as const

const DESKTOP_ENTRY_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.desktop$/
// xdg-settings sleeps 4s per missing MimeType (up to 5 types) when patching a local .desktop file.
const XDG_TIMEOUT_MS = 25_000

export interface LinuxDefaultDeps {
  env?: NodeJS.ProcessEnv
  home?: string
  pid?: number
  exists?: (path: string) => boolean
  run?: (command: string, args: readonly string[]) => Promise<CommandOutcome>
  setProtocolClient: (scheme: string) => boolean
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

function hasDesktopEntry(desktopName: string, env: NodeJS.ProcessEnv, home: string, exists: (path: string) => boolean): boolean {
  if (!DESKTOP_ENTRY_NAME.test(desktopName)) return false
  return desktopEntryDirs(env, home).some((dir) => exists(join(dir, desktopName)))
}

function resolveDesktopEntry(env: NodeJS.ProcessEnv, home: string, pid: number, exists: (path: string) => boolean): string | undefined {
  const candidates: string[] = []
  // Only trust GIO_LAUNCHED_DESKTOP_FILE when its PID matches this process, not a parent launcher or terminal.
  if (env.GIO_LAUNCHED_DESKTOP_FILE && env.GIO_LAUNCHED_DESKTOP_FILE_PID === String(pid)) {
    const launched = basename(env.GIO_LAUNCHED_DESKTOP_FILE.trim())
    if (DESKTOP_ENTRY_NAME.test(launched)) candidates.push(launched)
  }
  const chromeDesktop = env.CHROME_DESKTOP?.trim()
  if (chromeDesktop && DESKTOP_ENTRY_NAME.test(chromeDesktop) && !candidates.includes(chromeDesktop)) candidates.push(chromeDesktop)
  return candidates.find((candidate) => hasDesktopEntry(candidate, env, home, exists))
}

function runCommand(command: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<CommandOutcome> {
  return new Promise((resolve) => {
    execFile(command, [...args], { env, timeout: XDG_TIMEOUT_MS }, (error) => {
      if (!error) return resolve('ok')
      resolve((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'failed')
    })
  })
}

export async function registerDefaultBrowserLinux(deps: LinuxDefaultDeps): Promise<Extract<DefaultBrowserResult, 'set' | 'no-desktop-entry' | 'failed'>> {
  const env = deps.env ?? process.env
  const home = deps.home ?? homedir()
  const pid = deps.pid ?? process.pid
  const exists = deps.exists ?? existsSync
  const run = deps.run ?? ((command: string, args: readonly string[]) => runCommand(command, args, env))

  const desktopName = resolveDesktopEntry(env, home, pid, exists)
  if (!desktopName) return 'no-desktop-entry'

  // xdg-settings updates KDE/XFCE-specific config too, but skips http/https there and fails when $BROWSER is set; always follow with xdg-mime.
  await run('xdg-settings', ['set', 'default-web-browser', desktopName])
  const mimeOutcome = await run('xdg-mime', ['default', desktopName, ...LINUX_WEB_MIMES])
  if (mimeOutcome === 'ok') return 'set'
  if (mimeOutcome === 'failed') return 'failed'

  const httpOk = deps.setProtocolClient('http')
  const httpsOk = deps.setProtocolClient('https')
  return httpOk && httpsOk ? 'set' : 'failed'
}
