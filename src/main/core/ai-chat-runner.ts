import { execFile } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import {
  PROVIDER_EFFORTS,
  PROVIDER_MODELS,
  type AiChatEffort,
  type AiChatPermissionRequest,
  type AiChatProvider,
  type AiChatProviderInfo,
  type AiChatSecurityMode,
  type AiChatToolEvent,
  type AiChatUsage
} from '../../shared/ai-chat.ts'

export interface AiChatSpawnOptions {
  binary: string
  cwd: string
  configDir?: string
  env: NodeJS.ProcessEnv
  mode: AiChatSecurityMode
  model: string
  effort: AiChatEffort
  systemPrompt?: string
  mcp?: { url: string; token: string }
}

export type AiChatTurnStatus = 'completed' | 'interrupted'

/** Per-turn overrides are applied live by Codex; Claude Code pins model and effort at spawn time, so callers restart Claude on change. */
export interface AiChatTurnOptions {
  model?: string
  effort?: AiChatEffort
}

export interface AiChatAdapterEvents {
  onDelta: (text: string, blockId?: string) => void
  onThinking: (text: string, blockId?: string) => void
  onTool: (tool: AiChatToolEvent) => void
  onPermission: (request: AiChatPermissionRequest) => void
  onNotice?: (message: string) => void
  onDone: (usage?: AiChatUsage, status?: AiChatTurnStatus) => void
  onError: (message: string) => void
  onExit: (message?: string) => void
}

export interface AiChatProcess {
  send(prompt: string, turnOptions?: AiChatTurnOptions): void
  cancel(): void
  answerPermission(id: string, allow: boolean): void
  dispose(): void
}

/**
 * Desktop launches (macOS Finder, Linux launchers, Windows shortcuts) often inherit a stripped PATH.
 * Some fallback directories are user-writable (same trust boundary as the user's shell PATH), so YARC surfaces the resolved executable path on first start and in provider info.
 */
export function extendedPath(basePath = process.env.PATH ?? '', home = homedir(), platform = process.platform): string {
  const sep = platform === 'win32' ? ';' : ':'
  const isAbs = platform === 'win32' ? win32.isAbsolute : posix.isAbsolute
  const dirs = basePath
    .split(sep)
    .filter((entry) => !!entry && entry !== '.' && entry !== './' && isAbs(entry))
  const add = (dir: string): void => {
    if (dir && !dirs.includes(dir) && existsSync(dir)) dirs.push(dir)
  }
  if (platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA
    if (localApp) {
      add(join(localApp, 'Programs', 'claude'))
      add(join(localApp, 'Microsoft', 'WinGet', 'Links'))
    }
    add(join(home, '.local', 'bin'))
    add(join(home, 'AppData', 'Roaming', 'npm'))
  } else {
    add(join(home, '.local', 'bin'))
    add('/opt/homebrew/bin')
    add('/usr/local/bin')
    add(join(home, '.volta', 'bin'))
    add(join(home, '.asdf', 'shims'))
    add(join(home, '.bun', 'bin'))
    const nvmDir = join(home, '.nvm', 'versions', 'node')
    if (existsSync(nvmDir)) {
      try {
        for (const version of readdirSync(nvmDir).sort().reverse()) add(join(nvmDir, version, 'bin'))
      } catch {
        // An unreadable nvm folder should not block other PATH locations.
      }
    }
  }
  return dirs.join(sep)
}

const COMMON_ENV_ALLOWLIST = new Set([
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TERM',
  'NO_COLOR',
  'COLORTERM',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_STATE_HOME',
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'all_proxy',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  'REQUESTS_CA_BUNDLE'
])

const WINDOWS_ENV_ALLOWLIST = new Set([
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'NUMBER_OF_PROCESSORS',
  'OS',
  'PROCESSOR_ARCHITECTURE'
])

const PROVIDER_ENV_ALLOWLIST: Record<AiChatProvider, ReadonlySet<string>> = {
  claude: new Set(['CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN']),
  codex: new Set(['CODEX_HOME', 'OPENAI_API_KEY', 'OPENAI_BASE_URL'])
}

/** Child CLIs get an allowlisted environment so unrelated secrets and loader overrides never leak across processes. */
export function childEnvFor(
  provider: AiChatProvider,
  baseEnv: NodeJS.ProcessEnv = process.env,
  pathValue?: string,
  platform = process.platform
): NodeJS.ProcessEnv {
  const providerAllowed = PROVIDER_ENV_ALLOWLIST[provider]
  const rawPath = baseEnv.PATH ?? (platform === 'win32' ? Object.entries(baseEnv).find(([envKey]) => envKey.toUpperCase() === 'PATH')?.[1] : undefined) ?? ''
  const resolvedPath = pathValue ?? extendedPath(rawPath, homedir(), platform)
  const out: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue
    const upper = key.toUpperCase()
    if (upper === 'PATH') continue
    if (platform === 'win32') {
      if (COMMON_ENV_ALLOWLIST.has(upper) || COMMON_ENV_ALLOWLIST.has(key) || WINDOWS_ENV_ALLOWLIST.has(upper) || providerAllowed.has(upper)) {
        out[key] = value
      }
    } else if (COMMON_ENV_ALLOWLIST.has(key) || providerAllowed.has(key)) {
      out[key] = value
    }
  }
  out.PATH = resolvedPath
  return out
}

const CLAUDE_BASE_FLAGS = [
  '--input-format',
  '--output-format',
  '--include-partial-messages',
  '--permission-prompts',
  '--no-session-persistence',
  '--effort',
  '--mcp-config'
] as const

const hasFlag = (helpText: string, flag: string): boolean => new RegExp(`(?:^|[\\s,])${flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[\\s,=])`, 'm').test(helpText)

export function validateClaudeHelp(helpText: string, mode: AiChatSecurityMode): string[] {
  const required: string[] = [...CLAUDE_BASE_FLAGS]
  if (mode === 'browser-only') required.push('--tools', '--strict-mcp-config')
  else required.push('--permission-mode')
  return required.filter((flag) => !hasFlag(helpText, flag))
}

export function validateCodexHelp(rootHelp: string, appServerHelp: string, mode: AiChatSecurityMode): string[] {
  const missing: string[] = []
  const combined = `${rootHelp}\n${appServerHelp}`
  if (!/\bapp-server\b/.test(combined)) missing.push('app-server')
  if (!hasFlag(appServerHelp, '--stdio')) missing.push('--stdio')
  if (!/(?:^|[\s,])(?:-c|--config)(?=$|[\s,=])/m.test(combined)) missing.push('--config')
  if (mode === 'browser-only' && !hasFlag(combined, '--disable')) missing.push('--disable')
  return missing
}

function runHelpCommand(binary: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(binary, args, { env, timeout: 8000, maxBuffer: 512 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      const output = `${stdout ?? ''}\n${stderr ?? ''}`
      resolve({ ok: !err, output })
    })
  })
}

function isExecutable(file: string, platform = process.platform): boolean {
  try {
    if (!statSync(file).isFile()) return false
    if (platform === 'win32') return true
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

const CODEX_WIN_ARCHES: Record<string, [string, string]> = {
  x64: ['@openai/codex-win32-x64', 'x86_64-pc-windows-msvc'],
  arm64: ['@openai/codex-win32-arm64', 'aarch64-pc-windows-msvc']
}

function findCodexWindowsBinary(dir: string, arch: string): string | undefined {
  if (!existsSync(join(dir, 'codex.cmd'))) return undefined
  const entries = arch === 'arm64' ? [CODEX_WIN_ARCHES.arm64, CODEX_WIN_ARCHES.x64] : CODEX_WIN_ARCHES[arch] ? [CODEX_WIN_ARCHES[arch]] : Object.values(CODEX_WIN_ARCHES)
  for (const [pkg, triple] of entries) {
    const pkgParts = pkg.split('/')
    const hoisted = join(dir, 'node_modules', ...pkgParts, 'vendor', triple, 'codex', 'codex.exe')
    if (isExecutable(hoisted, 'win32')) return hoisted
    const nested = join(dir, 'node_modules', '@openai', 'codex', 'node_modules', ...pkgParts, 'vendor', triple, 'codex', 'codex.exe')
    if (isExecutable(nested, 'win32')) return nested
  }
  return undefined
}

export function findBinary(name: string, pathValue: string, platform = process.platform, arch = process.arch): string | undefined {
  // On Windows, accept only native `.exe` binaries (never `.cmd` shims, which require a shell to execute).
  const sep = platform === 'win32' ? ';' : ':'
  const candidates = platform === 'win32' ? [`${name}.exe`] : [name]
  for (const dir of pathValue.split(sep).filter((entry) => !!entry && entry !== '.' && entry !== './')) {
    for (const candidate of candidates) {
      const full = join(dir, candidate)
      if (isExecutable(full, platform)) return full
    }
    if (platform === 'win32' && name === 'codex') {
      const native = findCodexWindowsBinary(dir, arch)
      if (native) return native
    }
  }
  return undefined
}

function displayBinaryPath(binary: string): string {
  try {
    const resolved = realpathSync(binary)
    return resolved !== binary ? `${binary} -> ${resolved}` : binary
  } catch {
    return binary
  }
}

function createMockProcess(provider: AiChatProvider, initialModel: string, initialEffort: AiChatEffort, events: AiChatAdapterEvents): AiChatProcess {
  let timer: ReturnType<typeof setTimeout> | undefined
  const label = provider === 'claude' ? 'Claude Code' : 'Codex'
  return {
    send(prompt: string, turnOptions?: AiChatTurnOptions): void {
      const model = turnOptions?.model ?? initialModel
      const effort = turnOptions?.effort ?? initialEffort
      const preview = prompt.replace(/\s+/g, ' ').slice(0, 120)
      timer = setTimeout(() => {
        events.onThinking(`Analyzing request with model ${model} and ${effort} reasoning…`, 'mock-think')
        events.onTool({ id: 'mock-read', name: 'mcp__yarc_panel__read_page', status: 'running', input: '{"mode":"text"}' })
        timer = setTimeout(() => {
          events.onTool({ id: 'mock-read', name: 'mcp__yarc_panel__read_page', status: 'done', output: 'Page content read successfully.' })
          events.onDelta(`[Simulated ${label} · ${model} · ${effort}]\n\n`, 'mock-text')
          events.onDelta(`- Request received: ${preview}\n- Summary verified without errors.`, 'mock-text')
          events.onDone({ model, durationMs: 85, inputTokens: 120, outputTokens: 48 }, 'completed')
        }, 40)
      }, 30)
    },
    cancel(): void {
      if (timer) clearTimeout(timer)
      events.onDone(undefined, 'interrupted')
    },
    answerPermission(): void {
      // No-op in mock mode.
    },
    dispose(): void {
      if (timer) clearTimeout(timer)
    }
  }
}

export class AiChatRunner {
  private readonly sandboxDir: string
  private readonly active = new Set<AiChatProcess>()
  private readonly announcedBinaries = new Set<string>()
  private readonly verifiedCapabilities = new Map<string, Promise<string | undefined>>()

  constructor(userDataDir: string) {
    this.sandboxDir = join(userDataDir, 'ai-chat-sandbox')
    this.prepareDirs()
  }

  private prepareDirs(): void {
    mkdirSync(this.sandboxDir, { recursive: true, mode: 0o700 })
  }

  private isMockMode(): boolean {
    return process.env.YARC_TEST === '1' && process.env.YARC_AI_CHAT_MOCK === '1'
  }

  private verifyCapabilities(provider: AiChatProvider, binary: string, mode: AiChatSecurityMode, env: NodeJS.ProcessEnv): Promise<string | undefined> {
    const cacheKey = `${provider}:${mode}:${binary}`
    const cached = this.verifiedCapabilities.get(cacheKey)
    if (cached) return cached
    const label = provider === 'claude' ? 'Claude Code' : 'Codex'
    const check = (async (): Promise<string | undefined> => {
      if (provider === 'claude') {
        const res = await runHelpCommand(binary, ['--help'], env)
        if (!res.ok) return `Could not verify ${label} CLI flags (${binary}). Update ${label} and try again.`
        const missing = validateClaudeHelp(res.output, mode)
        if (missing.length) {
          return `${label} (${binary}) does not support required isolation flags (${missing.join(', ')}). Update ${label} before running in YARC.`
        }
        return undefined
      }
      const [rootRes, appServerRes] = await Promise.all([
        runHelpCommand(binary, ['--help'], env),
        runHelpCommand(binary, ['app-server', '--help'], env)
      ])
      if (!rootRes.ok || !appServerRes.ok) return `Could not verify ${label} app-server flags (${binary}). Update ${label} and try again.`
      const missing = validateCodexHelp(rootRes.output, appServerRes.output, mode)
      if (missing.length) {
        return `${label} (${binary}) does not support required isolation options (${missing.join(', ')}). Update ${label} before running in YARC.`
      }
      return undefined
    })()
    this.verifiedCapabilities.set(cacheKey, check)
    void check.then((err) => {
      // Do not cache transient failures permanently so upgrading the CLI works without restarting YARC.
      if (err) this.verifiedCapabilities.delete(cacheKey)
    })
    return check
  }

  detectProviders(): { info: AiChatProviderInfo[]; binaries: Partial<Record<AiChatProvider, string>> } {
    const mock = this.isMockMode()
    const pathValue = mock ? '' : extendedPath()
    const claudeBin = mock ? 'mock-claude' : findBinary('claude', pathValue)
    const codexBin = mock ? 'mock-codex' : findBinary('codex', pathValue)
    const make = (
      id: AiChatProvider,
      label: string,
      bin: string | undefined,
      isolation: 'verified' | 'partial',
      hint: string
    ): AiChatProviderInfo => ({
      id,
      label,
      available: !!bin,
      binaryPath: mock ? undefined : bin,
      isolation,
      detail: bin ? undefined : hint,
      models: PROVIDER_MODELS[id],
      efforts: PROVIDER_EFFORTS[id]
    })
    return {
      binaries: { claude: claudeBin, codex: codexBin },
      info: [
        make('claude', 'Claude Code', claudeBin, 'verified', 'Install Claude Code (`claude`) to use it in YARC.'),
        make('codex', 'Codex', codexBin, 'partial', 'Install Codex CLI (`codex`) to use it in YARC.')
      ]
    }
  }

  spawn(
    provider: AiChatProvider,
    options: { mode: AiChatSecurityMode; model: string; effort: AiChatEffort; systemPrompt?: string; mcp?: { url: string; token: string } },
    events: AiChatAdapterEvents
  ): AiChatProcess {
    if (this.isMockMode()) {
      const mock = createMockProcess(provider, options.model, options.effort, events)
      const wrappedMock: AiChatProcess = {
        ...mock,
        dispose: () => {
          this.active.delete(wrappedMock)
          mock.dispose()
        }
      }
      this.active.add(wrappedMock)
      return wrappedMock
    }
    this.prepareDirs()
    const pathValue = extendedPath()
    const binaryName = provider === 'claude' ? 'claude' : 'codex'
    const label = provider === 'claude' ? 'Claude Code' : 'Codex'
    const binary = findBinary(binaryName, pathValue)
    if (!binary) throw new Error(`${label} is not installed on this computer.`)

    const announceKey = `${provider}:${binary}`
    if (!this.announcedBinaries.has(announceKey)) {
      this.announcedBinaries.add(announceKey)
      events.onNotice?.(`Starting ${label} (${displayBinaryPath(binary)})…`)
    }

    const cwd = mkdtempSync(join(this.sandboxDir, 'run-'))
    const env = childEnvFor(provider, process.env, pathValue)
    const spawnOpts: AiChatSpawnOptions = { binary, cwd, env, ...options }
    const activeSet = this.active
    let inner: AiChatProcess | undefined
    let disposed = false
    const pendingSends: { prompt: string; turnOptions?: AiChatTurnOptions }[] = []
    const cleanupCwd = (): void => {
      try {
        rmSync(cwd, { recursive: true, force: true })
      } catch {}
    }
    const failStartup = (message: string): void => {
      if (disposed) return
      disposed = true
      pendingSends.length = 0
      activeSet.delete(proxy)
      inner?.dispose()
      cleanupCwd()
      events.onExit(message)
    }
    const proxy: AiChatProcess = {
      send(prompt: string, turnOptions?: AiChatTurnOptions): void {
        if (disposed) return
        if (inner) return inner.send(prompt, turnOptions)
        pendingSends.push({ prompt, turnOptions })
      },
      cancel(): void {
        if (disposed) return
        pendingSends.length = 0
        if (inner) return inner.cancel()
        events.onDone(undefined, 'interrupted')
      },
      answerPermission(id: string, allow: boolean): void {
        inner?.answerPermission(id, allow)
      },
      dispose(): void {
        disposed = true
        pendingSends.length = 0
        activeSet.delete(proxy)
        inner?.dispose()
        cleanupCwd()
      }
    }
    const wrappedEvents: AiChatAdapterEvents = {
      ...events,
      onExit: (message) => {
        activeSet.delete(proxy)
        cleanupCwd()
        events.onExit(message)
      }
    }
    activeSet.add(proxy)
    const load = provider === 'claude' ? import('./ai-chat-claude.ts').then((mod) => mod.spawnClaudeProcess) : import('./ai-chat-codex.ts').then((mod) => mod.spawnCodexProcess)
    void Promise.all([this.verifyCapabilities(provider, binary, options.mode, env), load])
      .then(([capabilityError, spawnAdapter]) => {
        if (disposed) return
        if (capabilityError) return failStartup(capabilityError)
        inner = spawnAdapter(spawnOpts, wrappedEvents)
        for (const queued of pendingSends.splice(0)) {
          if (disposed) break
          inner.send(queued.prompt, queued.turnOptions)
        }
      })
      .catch((err) => failStartup(`Could not load AI adapter: ${err instanceof Error ? err.message : String(err)}`))
    return proxy
  }

  disposeAll(): void {
    for (const proc of [...this.active]) proc.dispose()
    this.active.clear()
    try {
      rmSync(this.sandboxDir, { recursive: true, force: true })
    } catch {}
  }
}
