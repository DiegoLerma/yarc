import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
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
  configDir: string
  env: NodeJS.ProcessEnv
  mode: AiChatSecurityMode
  model: string
  effort: AiChatEffort
  systemPrompt?: string
  mcp?: { url: string; token: string }
}

export type AiChatTurnStatus = 'completed' | 'interrupted'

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

/** Expands PATH for GUI launches (e.g. macOS Finder) so both CLIs and `#!/usr/bin/env node` resolve reliably. */
export function extendedPath(basePath = process.env.PATH ?? '', home = homedir(), platform = process.platform): string {
  const dirs = basePath.split(delimiter).filter(Boolean)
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
        // Ignore unreadable nvm folder.
      }
    }
  }
  return dirs.join(delimiter)
}

function isExecutable(file: string, platform = process.platform): boolean {
  if (!existsSync(file)) return false
  if (platform === 'win32') return true
  try {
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
  for (const dir of pathValue.split(sep).filter(Boolean)) {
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
  private readonly configDir: string
  private readonly active = new Set<AiChatProcess>()

  constructor(userDataDir: string) {
    this.sandboxDir = join(userDataDir, 'ai-chat-sandbox')
    this.configDir = join(userDataDir, 'ai-chat-config')
    this.prepareDirs()
  }

  private prepareDirs(): void {
    mkdirSync(this.sandboxDir, { recursive: true, mode: 0o700 })
    mkdirSync(this.configDir, { recursive: true, mode: 0o700 })
  }

  private isMockMode(): boolean {
    return process.env.YARC_TEST === '1' && process.env.YARC_AI_CHAT_MOCK === '1'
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
      this.active.add(mock)
      return mock
    }
    this.prepareDirs()
    const pathValue = extendedPath()
    const binaryName = provider === 'claude' ? 'claude' : 'codex'
    const binary = findBinary(binaryName, pathValue)
    if (!binary) throw new Error(`${provider === 'claude' ? 'Claude Code' : 'Codex'} is not installed on this computer.`)

    const cwd = mkdtempSync(join(this.sandboxDir, 'run-'))
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: pathValue }
    const spawnOpts: AiChatSpawnOptions = { binary, cwd, configDir: this.configDir, env, ...options }
    const activeSet = this.active
    let inner: AiChatProcess | undefined
    let disposed = false
    let pendingSend: { prompt: string; turnOptions?: AiChatTurnOptions } | undefined
    const cleanupCwd = (): void => {
      try {
        rmSync(cwd, { recursive: true, force: true })
      } catch {}
    }
    const proxy: AiChatProcess = {
      send(prompt: string, turnOptions?: AiChatTurnOptions): void {
        if (disposed) return
        if (inner) return inner.send(prompt, turnOptions)
        pendingSend = { prompt, turnOptions }
      },
      cancel(): void {
        if (disposed) return
        pendingSend = undefined
        if (inner) return inner.cancel()
        events.onDone(undefined, 'interrupted')
      },
      answerPermission(id: string, allow: boolean): void {
        inner?.answerPermission(id, allow)
      },
      dispose(): void {
        disposed = true
        pendingSend = undefined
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
    void load
      .then((spawnAdapter) => {
        if (disposed) return
        inner = spawnAdapter(spawnOpts, wrappedEvents)
        if (pendingSend) {
          const queued = pendingSend
          pendingSend = undefined
          inner.send(queued.prompt, queued.turnOptions)
        }
      })
      .catch((err) => {
        if (disposed) return
        activeSet.delete(proxy)
        cleanupCwd()
        events.onExit(`Could not load AI adapter: ${err instanceof Error ? err.message : String(err)}`)
      })
    return proxy
  }

  disposeAll(): void {
    for (const proc of [...this.active]) proc.dispose()
    this.active.clear()
    try {
      rmSync(this.configDir, { recursive: true, force: true })
      rmSync(this.sandboxDir, { recursive: true, force: true })
    } catch {}
  }
}
