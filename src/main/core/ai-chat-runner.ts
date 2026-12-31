import { execFile, type ChildProcess } from 'node:child_process'
import { accessSync, constants, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { access, readdir, realpath, rm, stat } from 'node:fs/promises'
import { basename, join, posix, win32 } from 'node:path'
import {
  CLAUDE_DEFAULT_MODELS,
  CLAUDE_EFFORTS,
  CODEX_DEFAULT_MODELS,
  CODEX_EFFORTS,
  type AiChatEffort,
  type AiChatProvider,
  type AiChatProviderInfo,
  type AiChatToolEvent,
  type AiChatUsage
} from '../../shared/ai-chat.ts'
import { spawnClaudeProcess } from './ai-chat-claude.ts'
import { validateClaudeHelp } from './ai-chat-claude-protocol.ts'
import { spawnCodexProcess } from './ai-chat-codex.ts'
import {
  codexNewerVersionNotice,
  isCodexVersionNewer,
  parseCodexVersion,
  resolveCodexDisabledFeatures,
  validateCodexHelp
} from './ai-chat-codex-protocol.ts'
import { claudeChildEnv, cliHelpEnv, codexChildEnv, extendedPath, extendedPathAsync } from './ai-chat-env.ts'
import {
  loadModelCatalogCache,
  loadModelCatalogCacheAsync,
  probeClaudeModels,
  probeCodexModels,
  saveModelCatalogCache,
  type ModelCatalogCache,
  type ParsedModelCatalog
} from './ai-chat-models.ts'

export interface AiChatSpawnOptions {
  binary: string
  cwd: string
  env: NodeJS.ProcessEnv
  model: string
  effort?: AiChatEffort
  instructions?: string
  mcp?: { url: string; token: string }
  disabledFeatures?: readonly string[]
}

export type AiChatTurnStatus = 'completed' | 'interrupted'

export interface AiChatAdapterEvents {
  onDelta: (text: string, blockId?: string) => void
  onThinking: (text: string, blockId?: string) => void
  onTool: (tool: AiChatToolEvent) => void
  onNotice?: (message: string) => void
  onDone: (usage?: AiChatUsage, status?: AiChatTurnStatus) => void
  onError: (message: string) => void
  onExit: (message?: string) => void
}

export interface AiChatProcess {
  send(prompt: string): void
  cancel(): void
  dispose(): void
}

const HELP_TIMEOUT_MS = 8000

function runCliCheck(
  binary: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs = HELP_TIMEOUT_MS
): { promise: Promise<{ ok: boolean; output: string }>; cancel: () => void } {
  let settled = false
  let resolvePromise!: (value: { ok: boolean; output: string }) => void
  const promise = new Promise<{ ok: boolean; output: string }>((resolve) => {
    resolvePromise = resolve
  })
  let child: ChildProcess | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const finish = (result: { ok: boolean; output: string }): void => {
    if (settled) return
    settled = true
    if (timer) clearTimeout(timer)
    resolvePromise(result)
  }
  const stop = (): void => {
    finish({ ok: false, output: '' })
    try {
      // Escalate straight to SIGKILL so a binary ignoring SIGTERM cannot hang pre-flight verification.
      if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    } catch {}
  }
  try {
    child = execFile(
      binary,
      args,
      { env, killSignal: 'SIGKILL', maxBuffer: 512 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        finish({ ok: !err, output: `${stdout ?? ''}\n${stderr ?? ''}` })
      }
    )
    child.stdin?.end()
  } catch {
    finish({ ok: false, output: '' })
    return { promise, cancel: () => {} }
  }
  timer = setTimeout(stop, timeoutMs)
  timer.unref()
  return { promise, cancel: stop }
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

function readEnvValue(baseEnv: NodeJS.ProcessEnv, name: string, platform = process.platform): string | undefined {
  if (baseEnv[name] !== undefined) return baseEnv[name]
  if (platform === 'win32') {
    const upper = name.toUpperCase()
    for (const [key, value] of Object.entries(baseEnv)) {
      if (value !== undefined && key.toUpperCase() === upper) return value
    }
  }
  return undefined
}

function resolveSearchPath(baseEnv: NodeJS.ProcessEnv, platform = process.platform): string {
  const rawPath = readEnvValue(baseEnv, 'PATH', platform) ?? ''
  const home = platform === 'win32' ? readEnvValue(baseEnv, 'USERPROFILE', platform) ?? readEnvValue(baseEnv, 'HOME', platform) : readEnvValue(baseEnv, 'HOME', platform)
  const localAppData = readEnvValue(baseEnv, 'LOCALAPPDATA', platform)
  return extendedPath(rawPath, home, platform, localAppData)
}

function resolveSearchPathAsync(baseEnv: NodeJS.ProcessEnv, platform = process.platform): Promise<string> {
  const rawPath = readEnvValue(baseEnv, 'PATH', platform) ?? ''
  const home = platform === 'win32' ? readEnvValue(baseEnv, 'USERPROFILE', platform) ?? readEnvValue(baseEnv, 'HOME', platform) : readEnvValue(baseEnv, 'HOME', platform)
  const localAppData = readEnvValue(baseEnv, 'LOCALAPPDATA', platform)
  return extendedPathAsync(rawPath, home, platform, localAppData)
}

async function isExecutableAsync(file: string, platform = process.platform): Promise<boolean> {
  try {
    if (!(await stat(file)).isFile()) return false
    if (platform === 'win32') return true
    await access(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function findBinaryAsync(name: string, pathValue: string, platform = process.platform): Promise<string | undefined> {
  const sep = platform === 'win32' ? ';' : ':'
  const isAbs = platform === 'win32' ? win32.isAbsolute : posix.isAbsolute
  const candidate = platform === 'win32' ? `${name}.exe` : name
  for (const dir of pathValue.split(sep).filter((entry) => !!entry && entry !== '.' && entry !== './' && isAbs(entry))) {
    const full = join(dir, candidate)
    if (await isExecutableAsync(full, platform)) return full
  }
  return undefined
}

async function displayBinaryPathAsync(binary: string): Promise<string> {
  try {
    const resolved = await realpath(binary)
    return resolved !== binary ? `${binary} -> ${resolved}` : binary
  } catch {
    return binary
  }
}

export function findBinary(name: string, pathValue: string, platform = process.platform): string | undefined {
  // On Windows, accept only native `.exe` binaries so YARC never launches `.cmd` shims through a shell.
  const sep = platform === 'win32' ? ';' : ':'
  const isAbs = platform === 'win32' ? win32.isAbsolute : posix.isAbsolute
  const candidate = platform === 'win32' ? `${name}.exe` : name
  for (const dir of pathValue.split(sep).filter((entry) => !!entry && entry !== '.' && entry !== './' && isAbs(entry))) {
    const full = join(dir, candidate)
    if (isExecutable(full, platform)) return full
  }
  return undefined
}

function binarySignature(binary: string): string {
  try {
    const resolved = realpathSync(binary)
    const info = statSync(resolved)
    return `${resolved}:${info.mtimeMs}:${info.size}`
  } catch {
    return binary
  }
}

function displayBinaryPath(binary: string): string {
  try {
    const resolved = realpathSync(binary)
    return resolved !== binary ? `${binary} -> ${resolved}` : binary
  } catch {
    return binary
  }
}

interface CapabilityCheckResult {
  error?: string
  disabledFeatures?: readonly string[]
  newerCodexVersion?: string
}

export class AiChatRunner {
  private readonly workDir: string
  private readonly modelsCacheFile: string
  private readonly active = new Set<AiChatProcess>()
  private readonly activeTasks = new Set<() => void>()
  private readonly liveWorkDirs = new Set<string>()
  private readonly announcedBinaries = new Set<string>()
  private readonly warnedNewerCodex = new Set<string>()
  private readonly codexVersionNotices = new Map<string, string>()
  private readonly verifiedCapabilities = new Map<string, Promise<CapabilityCheckResult>>()
  private modelsCache: ModelCatalogCache = {}
  private disposed = false

  constructor(userDataDir: string) {
    this.workDir = join(userDataDir, 'ai-chat-work')
    this.modelsCacheFile = join(userDataDir, 'ai-chat-models-cache.json')
    void this.pruneStaleWorkDirs()
  }

  private async pruneStaleWorkDirs(): Promise<void> {
    try {
      const entries = await readdir(this.workDir)
      await Promise.all(
        entries
          .filter((name) => !this.liveWorkDirs.has(name))
          .map((name) => rm(join(this.workDir, name), { recursive: true, force: true }).catch(() => {}))
      )
    } catch {}
  }

  private prepareDirs(): void {
    mkdirSync(this.workDir, { recursive: true, mode: 0o700 })
  }

  private runTrackedCheck(binary: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ ok: boolean; output: string }> {
    const handle = runCliCheck(binary, args, env)
    this.activeTasks.add(handle.cancel)
    return handle.promise.finally(() => {
      this.activeTasks.delete(handle.cancel)
    })
  }

  private verifyCapabilities(provider: AiChatProvider, binary: string, env: NodeJS.ProcessEnv): Promise<CapabilityCheckResult> {
    if (this.disposed) return Promise.resolve({ error: 'AI runner has shut down.' })
    const codexHome = provider === 'codex' ? (readEnvValue(env, 'CODEX_HOME') ?? '') : ''
    const key = `${provider}:${binarySignature(binary)}:${codexHome}`
    const cached = this.verifiedCapabilities.get(key)
    if (cached) return cached
    const check = (async (): Promise<CapabilityCheckResult> => {
      if (provider === 'claude') {
        const res = await this.runTrackedCheck(binary, ['--help'], env)
        if (!res.ok) {
          return { error: `Could not verify Claude Code CLI flags (${displayBinaryPath(binary)}). Update Claude Code and try again.` }
        }
        const missing = validateClaudeHelp(res.output)
        if (missing.length) {
          return {
            error: `Claude Code (${displayBinaryPath(binary)}) does not support required isolation flags (${missing.join(', ')}). Update Claude Code before running in YARC.`
          }
        }
        return {}
      }

      const helpRes = await this.runTrackedCheck(binary, ['app-server', '--help'], env)
      if (!helpRes.ok) {
        return { error: `Could not verify Codex CLI flags (${displayBinaryPath(binary)}). Update Codex and try again.` }
      }
      const missingFlags = validateCodexHelp(helpRes.output)
      if (missingFlags.length) {
        return {
          error: `Codex (${displayBinaryPath(binary)}) does not support required isolation flags (${missingFlags.join(', ')}). Update Codex before running in YARC.`
        }
      }
      const featuresRes = await this.runTrackedCheck(binary, ['features', 'list'], env)
      if (!featuresRes.ok) {
        return { error: `Could not verify Codex isolation features (${displayBinaryPath(binary)}). Update Codex and try again.` }
      }
      const resolved = resolveCodexDisabledFeatures(featuresRes.output)
      if (resolved.missing?.length) {
        return {
          error: `Codex (${displayBinaryPath(binary)}) does not support required isolation features (${resolved.missing.join(', ')}). Update Codex before running in YARC.`
        }
      }
      const versionRes = await this.runTrackedCheck(binary, ['--version'], env)
      const parsedVersion = versionRes.ok ? parseCodexVersion(versionRes.output) : undefined
      const newerCodexVersion = parsedVersion && isCodexVersionNewer(parsedVersion) ? parsedVersion : undefined
      const binSig = binarySignature(binary)
      if (newerCodexVersion) this.codexVersionNotices.set(binSig, codexNewerVersionNotice(newerCodexVersion))
      else this.codexVersionNotices.delete(binSig)
      return { disabledFeatures: resolved.disabled, newerCodexVersion }
    })().then((result) => {
      // Only keep passing checks cached so an in-place upgrade takes effect without restarting YARC.
      if (result.error) this.verifiedCapabilities.delete(key)
      return result
    })
    this.verifiedCapabilities.set(key, check)
    return check
  }

  private mergeDiskCache(disk: ModelCatalogCache): void {
    for (const provider of ['claude', 'codex'] as const) {
      const entry = disk[provider]
      const current = this.modelsCache[provider]
      if (entry && (!current || entry.fetchedAt >= current.fetchedAt)) {
        this.modelsCache[provider] = entry
      }
    }
  }

  private refreshDiskCache(): void {
    this.mergeDiskCache(loadModelCatalogCache(this.modelsCacheFile))
  }

  private buildProviderInfo(
    provider: AiChatProvider,
    binary: string | undefined,
    binaryPath: string | undefined,
    platform: NodeJS.Platform
  ): AiChatProviderInfo {
    const live = this.modelsCache[provider]
    const isClaude = provider === 'claude'
    const installHint = isClaude
      ? platform === 'win32'
        ? 'Install the native Claude Code executable (`claude.exe`); npm `.cmd` wrappers are not supported.'
        : 'Install Claude Code (`claude`) to use it in YARC.'
      : platform === 'win32'
        ? 'Install the native Codex executable (`codex.exe`); npm `.cmd` wrappers are not supported.'
        : 'Install Codex (`codex`) to use it in YARC.'
    return {
      id: provider,
      label: isClaude ? 'Claude Code' : 'Codex',
      available: !!binary,
      binaryPath,
      detail: binary ? undefined : installHint,
      versionNotice: provider === 'codex' && binary ? this.codexVersionNotices.get(binarySignature(binary)) : undefined,
      models: live?.models.length ? live.models : isClaude ? CLAUDE_DEFAULT_MODELS : CODEX_DEFAULT_MODELS,
      efforts: live?.efforts?.length ? live.efforts : isClaude ? CLAUDE_EFFORTS : CODEX_EFFORTS
    }
  }

  detectProvider(
    provider: AiChatProvider,
    baseEnv: NodeJS.ProcessEnv = process.env,
    platform = process.platform
  ): { info: AiChatProviderInfo; binary?: string } {
    const pathValue = resolveSearchPath(baseEnv, platform)
    const binary = findBinary(provider, pathValue, platform)
    this.refreshDiskCache()
    return { binary, info: this.buildProviderInfo(provider, binary, binary ? displayBinaryPath(binary) : undefined, platform) }
  }

  async detectProvidersAsync(
    baseEnv: NodeJS.ProcessEnv = process.env,
    platform = process.platform
  ): Promise<{ providers: AiChatProviderInfo[]; binaries: Partial<Record<AiChatProvider, string>> }> {
    const [pathValue, disk] = await Promise.all([resolveSearchPathAsync(baseEnv, platform), loadModelCatalogCacheAsync(this.modelsCacheFile)])
    this.mergeDiskCache(disk)
    const [claudeBin, codexBin] = await Promise.all([findBinaryAsync('claude', pathValue, platform), findBinaryAsync('codex', pathValue, platform)])
    const [claudePath, codexPath] = await Promise.all([
      claudeBin ? displayBinaryPathAsync(claudeBin) : undefined,
      codexBin ? displayBinaryPathAsync(codexBin) : undefined
    ])
    return {
      providers: [this.buildProviderInfo('claude', claudeBin, claudePath, platform), this.buildProviderInfo('codex', codexBin, codexPath, platform)],
      binaries: { ...(claudeBin ? { claude: claudeBin } : {}), ...(codexBin ? { codex: codexBin } : {}) }
    }
  }

  versionNotice(provider: AiChatProvider, binary?: string): string | undefined {
    if (provider !== 'codex' || !binary) return undefined
    return this.codexVersionNotices.get(binarySignature(binary))
  }

  detectProviders(baseEnv: NodeJS.ProcessEnv = process.env, platform = process.platform): AiChatProviderInfo[] {
    return [this.detectProvider('claude', baseEnv, platform).info, this.detectProvider('codex', baseEnv, platform).info]
  }

  async probeCatalog(
    provider: AiChatProvider,
    binaryOverride?: string,
    baseEnv: NodeJS.ProcessEnv = process.env
  ): Promise<ParsedModelCatalog | undefined> {
    if (this.disposed) return undefined
    this.prepareDirs()
    const pathValue = resolveSearchPath(baseEnv)
    const binary = binaryOverride ?? findBinary(provider, pathValue)
    if (!binary) return undefined

    let cancelled = false
    let cancelHandle: (() => void) | undefined
    const cancel = (): void => {
      cancelled = true
      cancelHandle?.()
    }
    this.activeTasks.add(cancel)
    let cwd: string | undefined
    try {
      const check = await this.verifyCapabilities(provider, binary, cliHelpEnv(baseEnv, pathValue, process.platform, provider))
      if (check.error || cancelled || this.disposed) return undefined
      cwd = mkdtempSync(join(this.workDir, 'probe-'))
      this.liveWorkDirs.add(basename(cwd))
      const handle =
        provider === 'claude'
          ? probeClaudeModels(binary, claudeChildEnv(baseEnv, pathValue), cwd)
          : probeCodexModels(binary, codexChildEnv(baseEnv, pathValue), cwd, check.disabledFeatures)
      cancelHandle = handle.cancel
      const parsed = await handle.promise
      if (cancelled || this.disposed) return undefined
      if (parsed?.models.length) {
        this.refreshDiskCache()
        this.modelsCache[provider] = { models: parsed.models, efforts: parsed.efforts, fetchedAt: Date.now() }
        saveModelCatalogCache(this.modelsCacheFile, this.modelsCache)
      }
      return parsed
    } finally {
      this.activeTasks.delete(cancel)
      if (cwd) {
        this.liveWorkDirs.delete(basename(cwd))
        try {
          rmSync(cwd, { recursive: true, force: true })
        } catch {}
      }
    }
  }

  spawn(
    options: {
      provider?: AiChatProvider
      model: string
      effort?: AiChatEffort
      instructions?: string
      mcp?: { url: string; token: string }
      binary?: string
    },
    events: AiChatAdapterEvents,
    baseEnv: NodeJS.ProcessEnv = process.env
  ): AiChatProcess {
    if (this.disposed) throw new Error('AI runner has shut down.')
    const provider: AiChatProvider = options.provider ?? 'claude'
    const label = provider === 'claude' ? 'Claude Code' : 'Codex'
    this.prepareDirs()
    const pathValue = resolveSearchPath(baseEnv)
    const binary = options.binary ?? findBinary(provider, pathValue)
    if (!binary) throw new Error(`${label} is not installed on this computer.`)

    const announceKey = `${provider}:${binary}`
    if (!this.announcedBinaries.has(announceKey)) {
      this.announcedBinaries.add(announceKey)
      events.onNotice?.(`Starting ${label} (${displayBinaryPath(binary)})…`)
    }

    const cwd = mkdtempSync(join(this.workDir, 'run-'))
    const cwdName = basename(cwd)
    this.liveWorkDirs.add(cwdName)
    const env = provider === 'claude' ? claudeChildEnv(baseEnv, pathValue) : codexChildEnv(baseEnv, pathValue)
    const helpEnv = cliHelpEnv(baseEnv, pathValue, process.platform, provider)
    const activeSet = this.active
    let inner: AiChatProcess | undefined
    let disposed = false
    const pendingSends: string[] = []
    const cleanupCwd = (): void => {
      this.liveWorkDirs.delete(cwdName)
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
      send(prompt: string): void {
        if (disposed) return
        if (inner) return inner.send(prompt)
        pendingSends.push(prompt)
      },
      cancel(): void {
        if (disposed) return
        pendingSends.length = 0
        if (inner) return inner.cancel()
        disposed = true
        activeSet.delete(proxy)
        cleanupCwd()
        events.onDone(undefined, 'interrupted')
        events.onExit()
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
    void this.verifyCapabilities(provider, binary, helpEnv)
      .then((check) => {
        if (disposed || this.disposed) return
        if (check.error) return failStartup(check.error)
        if (provider === 'codex' && check.newerCodexVersion) {
          const warnKey = `${binarySignature(binary)}:${check.newerCodexVersion}`
          if (!this.warnedNewerCodex.has(warnKey)) {
            this.warnedNewerCodex.add(warnKey)
            events.onNotice?.(codexNewerVersionNotice(check.newerCodexVersion))
          }
        }
        const spawnOpts: AiChatSpawnOptions = {
          binary,
          cwd,
          env,
          model: options.model,
          effort: options.effort,
          instructions: options.instructions,
          mcp: options.mcp,
          disabledFeatures: check.disabledFeatures
        }
        inner = provider === 'claude' ? spawnClaudeProcess(spawnOpts, wrappedEvents) : spawnCodexProcess(spawnOpts, wrappedEvents)
        for (const queued of pendingSends.splice(0)) {
          if (disposed || this.disposed) break
          inner.send(queued)
        }
      })
      .catch((err) => failStartup(err instanceof Error ? err.message : String(err)))
    return proxy
  }

  disposeAll(): void {
    this.disposed = true
    for (const cancel of [...this.activeTasks]) cancel()
    this.activeTasks.clear()
    for (const proc of [...this.active]) proc.dispose()
    this.active.clear()
    try {
      rmSync(this.workDir, { recursive: true, force: true })
    } catch {}
  }
}
