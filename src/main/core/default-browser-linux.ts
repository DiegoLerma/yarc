import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

export type DefaultBrowserResult = 'set' | 'prompted' | 'settings-opened' | 'no-desktop-entry' | 'failed'

export const LINUX_WEB_MIMES = [
  'text/html',
  'application/xhtml+xml',
  'x-scheme-handler/http',
  'x-scheme-handler/https',
  'x-scheme-handler/about',
  'x-scheme-handler/unknown'
] as const

const DESKTOP_ENTRY_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.desktop$/
// xdg-settings sleeps 4s per missing MimeType when patching a local .desktop file.
const XDG_TIMEOUT_MS = 20_000

export interface LinuxDefaultDeps {
  env?: NodeJS.ProcessEnv
  home?: string
  pid?: number
  exists?: (path: string) => boolean
  run?: (command: string, args: readonly string[]) => Promise<boolean>
  setProtocolClient: (scheme: string) => boolean
}

export function desktopEntryDirs(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string[] {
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

export function hasDesktopEntry(
  desktopName: string,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  exists: (path: string) => boolean = existsSync
): boolean {
  if (!DESKTOP_ENTRY_NAME.test(desktopName)) return false
  const dash = desktopName.indexOf('-')
  return desktopEntryDirs(env, home).some((dir) => {
    if (exists(join(dir, desktopName))) return true
    return dash > 0 && exists(join(dir, desktopName.slice(0, dash), desktopName.slice(dash + 1)))
  })
}

export function resolveDesktopEntry(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  pid: number = process.pid,
  exists: (path: string) => boolean = existsSync
): string | undefined {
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

function runCommand(command: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(command, [...args], { env, timeout: XDG_TIMEOUT_MS }, (error) => resolve(!error))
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

  // Electron's setAsDefaultProtocolClient only writes http/https on Linux; xdg-settings also sets text/html, about and unknown.
  if (await run('xdg-settings', ['set', 'default-web-browser', desktopName])) {
    await run('xdg-mime', ['default', desktopName, 'application/xhtml+xml'])
    return 'set'
  }

  // Fallback for generic/tiling desktops where xdg-settings refuses (e.g. $BROWSER is set) or is absent.
  if (await run('xdg-mime', ['default', desktopName, ...LINUX_WEB_MIMES])) return 'set'

  const httpOk = deps.setProtocolClient('http')
  const httpsOk = deps.setProtocolClient('https')
  return httpOk && httpsOk ? 'set' : 'failed'
}

export function defaultBrowserToast(result: DefaultBrowserResult, isPackaged: boolean): string | undefined {
  if (result === 'set') return 'YARC is now your default browser'
  if (result === 'prompted') return undefined
  if (result === 'settings-opened') return isPackaged ? undefined : 'Install YARC first, then pick it in Default apps'
  if (result === 'no-desktop-entry') {
    return isPackaged ? 'Add a desktop launcher for YARC first, then pick it in Default apps' : 'Install YARC first, then pick it in Default apps'
  }
  return isPackaged ? 'Couldn’t set YARC as default — pick it in Default apps' : 'Install YARC first, then pick it in Default apps'
}
