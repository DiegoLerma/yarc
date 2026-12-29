import { execFile, type ChildProcess } from 'node:child_process'
import { accessSync, constants, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { join, posix, win32 } from 'node:path'
import {
  CLAUDE_DEFAULT_MODELS,
  CLAUDE_EFFORTS,
  type AiChatEffort,
  type AiChatProviderInfo,
  type AiChatToolEvent,
  type AiChatUsage
} from '../../shared/ai-chat.ts'
import { spawnClaudeProcess } from './ai-chat-claude.ts'
import { validateClaudeHelp } from './ai-chat-claude-protocol.ts'
import { claudeChildEnv, claudeHelpEnv, extendedPath } from './ai-chat-env.ts'
import {
  loadClaudeModelCache,
  probeClaudeModels,
  saveClaudeModelCache,
  type ClaudeModelCatalog,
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

function runHelpCommand(
  binary: string,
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
    } catch {
      // Already exited.
    }
  }
  try {
    child = execFile(
      binary,
      ['--help'],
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

export class AiChatRunner {
  private readonly workDir: string
  private readonly modelsCacheFile: string
  private readonly active = new Set<AiChatProcess>()
  private readonly activeTasks = new Set<() => void>()
  private readonly announcedBinaries = new Set<string>()
  private readonly verifiedCapabilities = new Map<string, Promise<string | undefined>>()
  private modelsCache: ClaudeModelCatalog | undefined
  private disposed = false

  constructor(userDataDir: string) {
    this.workDir = join(userDataDir, 'ai-chat-work')
    this.modelsCacheFile = join(userDataDir, 'ai-chat-models-cache.json')
    try {
      // Remove orphaned temporary `run-*`/`probe-*` directories left behind if an earlier run crashed.
      rmSync(this.workDir, { recursive: true, force: true })
    } catch {
      // Best-effort startup cleanup.
    }
    this.prepareDirs()
  }

  private prepareDirs(): void {
    mkdirSync(this.workDir, { recursive: true, mode: 0o700 })
  }

  private verifyCapabilities(binary: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
    if (this.disposed) return Promise.resolve('AI runner has shut down.')
    const key = binarySignature(binary)
    const cached = this.verifiedCapabilities.get(key)
    if (cached) return cached
    const check = (async (): Promise<string | undefined> => {
      const handle = runHelpCommand(binary, env)
      this.activeTasks.add(handle.cancel)
      let res: { ok: boolean; output: string }
      try {
        res = await handle.promise
      } finally {
        this.activeTasks.delete(handle.cancel)
      }
      if (!res.ok) {
        return `Could not verify Claude Code CLI flags (${displayBinaryPath(binary)}). Update Claude Code and try again.`
      }
      const missing = validateClaudeHelp(res.output)
      if (missing.length) {
        return `Claude Code (${displayBinaryPath(binary)}) does not support required isolation flags (${missing.join(', ')}). Update Claude Code before running in YARC.`
      }
      return undefined
    })().then((error) => {
      // Only keep passing checks cached so an in-place upgrade takes effect without restarting YARC.
      if (error) this.verifiedCapabilities.delete(key)
      return error
    })
    this.verifiedCapabilities.set(key, check)
    return check
  }

  detectClaude(baseEnv: NodeJS.ProcessEnv = process.env, platform = process.platform): { info: AiChatProviderInfo; binary?: string } {
    const pathValue = resolveSearchPath(baseEnv, platform)
    const binary = findBinary('claude', pathValue, platform)
    const disk = loadClaudeModelCache(this.modelsCacheFile)
    if (disk && (!this.modelsCache || disk.fetchedAt >= this.modelsCache.fetchedAt)) {
      this.modelsCache = disk
    }
    const live = this.modelsCache
    const installHint =
      platform === 'win32'
        ? 'Install the native Claude Code executable (`claude.exe`); npm `.cmd` wrappers are not supported.'
        : 'Install Claude Code (`claude`) to use it in YARC.'
    return {
      binary,
      info: {
        id: 'claude',
        label: 'Claude Code',
        available: !!binary,
        binaryPath: binary ? displayBinaryPath(binary) : undefined,
        detail: binary ? undefined : installHint,
        models: live?.models.length ? live.models : CLAUDE_DEFAULT_MODELS,
        efforts: live?.efforts?.length ? live.efforts : CLAUDE_EFFORTS
      }
    }
  }

  async probeClaudeCatalog(binaryOverride?: string, baseEnv: NodeJS.ProcessEnv = process.env): Promise<ParsedModelCatalog | undefined> {
    if (this.disposed) return undefined
    this.prepareDirs()
    const pathValue = resolveSearchPath(baseEnv)
    const binary = binaryOverride ?? findBinary('claude', pathValue)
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
      const capabilityError = await this.verifyCapabilities(binary, claudeHelpEnv(baseEnv, pathValue))
      if (capabilityError || cancelled || this.disposed) return undefined
      cwd = mkdtempSync(join(this.workDir, 'probe-'))
      const handle = probeClaudeModels(binary, claudeChildEnv(baseEnv, pathValue), cwd)
      cancelHandle = handle.cancel
      const parsed = await handle.promise
      if (cancelled || this.disposed) return undefined
      if (parsed?.models.length) {
        this.modelsCache = { models: parsed.models, efforts: parsed.efforts, fetchedAt: Date.now() }
        saveClaudeModelCache(this.modelsCacheFile, this.modelsCache)
      }
      return parsed
    } finally {
      this.activeTasks.delete(cancel)
      if (cwd) {
        try {
          rmSync(cwd, { recursive: true, force: true })
        } catch {
          // Best-effort cleanup of the temporary probe folder.
        }
      }
    }
  }

  spawn(
    options: { model: string; effort?: AiChatEffort; instructions?: string; mcp?: { url: string; token: string }; binary?: string },
    events: AiChatAdapterEvents,
    baseEnv: NodeJS.ProcessEnv = process.env
  ): AiChatProcess {
    if (this.disposed) throw new Error('AI runner has shut down.')
    this.prepareDirs()
    const pathValue = resolveSearchPath(baseEnv)
    const binary = options.binary ?? findBinary('claude', pathValue)
    if (!binary) throw new Error('Claude Code is not installed on this computer.')

    if (!this.announcedBinaries.has(binary)) {
      this.announcedBinaries.add(binary)
      events.onNotice?.(`Starting Claude Code (${displayBinaryPath(binary)})…`)
    }

    const cwd = mkdtempSync(join(this.workDir, 'run-'))
    const env = claudeChildEnv(baseEnv, pathValue)
    const helpEnv = claudeHelpEnv(baseEnv, pathValue)
    const spawnOpts: AiChatSpawnOptions = {
      binary,
      cwd,
      env,
      model: options.model,
      effort: options.effort,
      instructions: options.instructions,
      mcp: options.mcp
    }
    const activeSet = this.active
    let inner: AiChatProcess | undefined
    let disposed = false
    const pendingSends: string[] = []
    const cleanupCwd = (): void => {
      try {
        rmSync(cwd, { recursive: true, force: true })
      } catch {
        // Best-effort cleanup of the ephemeral working folder.
      }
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
        events.onDone(undefined, 'interrupted')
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
    void this.verifyCapabilities(binary, helpEnv)
      .then((capabilityError) => {
        if (disposed || this.disposed) return
        if (capabilityError) return failStartup(capabilityError)
        inner = spawnClaudeProcess(spawnOpts, wrappedEvents)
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
    } catch {
      // Best-effort cleanup on shutdown.
    }
  }
}
