import { execFile } from 'node:child_process'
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
import { spawnClaudeProcess, validateClaudeHelp } from './ai-chat-claude.ts'
import { claudeChildEnv, extendedPath } from './ai-chat-env.ts'
import {
  loadClaudeModelCache,
  probeClaudeModels,
  saveClaudeModelCache,
  type ClaudeModelCatalog,
  type ParsedModelCatalog
} from './ai-chat-models.ts'

export { claudeChildEnv, extendedPath, validateClaudeHelp }

export interface AiChatSpawnOptions {
  binary: string
  cwd: string
  env: NodeJS.ProcessEnv
  model: string
  effort: AiChatEffort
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

function runHelpCommand(binary: string, env: NodeJS.ProcessEnv): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(binary, ['--help'], { env, timeout: 8000, maxBuffer: 512 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, output: `${stdout ?? ''}\n${stderr ?? ''}` })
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

function readPathEnv(baseEnv: NodeJS.ProcessEnv, platform = process.platform): string {
  if (baseEnv.PATH !== undefined) return baseEnv.PATH
  if (platform === 'win32') {
    for (const [key, value] of Object.entries(baseEnv)) {
      if (value !== undefined && key.toUpperCase() === 'PATH') return value
    }
  }
  return ''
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
  private readonly sandboxDir: string
  private readonly modelsCacheFile: string
  private readonly active = new Set<AiChatProcess>()
  private readonly activeProbes = new Set<() => void>()
  private readonly announcedBinaries = new Set<string>()
  private readonly verifiedCapabilities = new Map<string, Promise<string | undefined>>()
  private modelsCache: ClaudeModelCatalog | undefined

  constructor(userDataDir: string) {
    this.sandboxDir = join(userDataDir, 'ai-chat-sandbox')
    this.modelsCacheFile = join(userDataDir, 'ai-chat-models-cache.json')
    this.prepareDirs()
  }

  private prepareDirs(): void {
    mkdirSync(this.sandboxDir, { recursive: true, mode: 0o700 })
  }

  private verifyCapabilities(binary: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
    const key = binarySignature(binary)
    const cached = this.verifiedCapabilities.get(key)
    if (cached) return cached
    const check = (async (): Promise<string | undefined> => {
      const res = await runHelpCommand(binary, env)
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

  detectClaude(baseEnv: NodeJS.ProcessEnv = process.env): { info: AiChatProviderInfo; binary?: string } {
    const pathValue = extendedPath(readPathEnv(baseEnv))
    const binary = findBinary('claude', pathValue)
    const disk = loadClaudeModelCache(this.modelsCacheFile)
    if (disk && (!this.modelsCache || disk.fetchedAt >= this.modelsCache.fetchedAt)) {
      this.modelsCache = disk
    }
    const live = this.modelsCache
    return {
      binary,
      info: {
        id: 'claude',
        label: 'Claude Code',
        available: !!binary,
        binaryPath: binary ? displayBinaryPath(binary) : undefined,
        isolation: 'verified',
        detail: binary ? undefined : 'Install Claude Code (`claude`) to use it in YARC.',
        models: live?.models.length ? live.models : CLAUDE_DEFAULT_MODELS,
        efforts: live?.efforts?.length ? live.efforts : CLAUDE_EFFORTS
      }
    }
  }

  async probeClaudeCatalog(binaryOverride?: string, baseEnv: NodeJS.ProcessEnv = process.env): Promise<ParsedModelCatalog | undefined> {
    this.prepareDirs()
    const pathValue = extendedPath(readPathEnv(baseEnv))
    const binary = binaryOverride ?? findBinary('claude', pathValue)
    if (!binary) return undefined
    const env = claudeChildEnv(baseEnv, pathValue)
    const capabilityError = await this.verifyCapabilities(binary, env)
    if (capabilityError) return undefined
    const cwd = mkdtempSync(join(this.sandboxDir, 'probe-'))
    const handle = probeClaudeModels(binary, env, cwd)
    this.activeProbes.add(handle.cancel)
    try {
      const parsed = await handle.promise
      if (parsed?.models.length) {
        this.modelsCache = { models: parsed.models, efforts: parsed.efforts, fetchedAt: Date.now() }
        saveClaudeModelCache(this.modelsCacheFile, this.modelsCache)
      }
      return parsed
    } finally {
      this.activeProbes.delete(handle.cancel)
      try {
        rmSync(cwd, { recursive: true, force: true })
      } catch {
        // Best-effort cleanup of the temporary probe folder.
      }
    }
  }

  spawn(
    options: { model: string; effort: AiChatEffort; instructions?: string; mcp?: { url: string; token: string }; binary?: string },
    events: AiChatAdapterEvents,
    baseEnv: NodeJS.ProcessEnv = process.env
  ): AiChatProcess {
    this.prepareDirs()
    const pathValue = extendedPath(readPathEnv(baseEnv))
    const binary = options.binary ?? findBinary('claude', pathValue)
    if (!binary) throw new Error('Claude Code is not installed on this computer.')

    if (!this.announcedBinaries.has(binary)) {
      this.announcedBinaries.add(binary)
      events.onNotice?.(`Starting Claude Code (${displayBinaryPath(binary)})…`)
    }

    const cwd = mkdtempSync(join(this.sandboxDir, 'run-'))
    const env = claudeChildEnv(baseEnv, pathValue)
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
        // Best-effort cleanup of the ephemeral sandbox folder.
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
    void this.verifyCapabilities(binary, env)
      .then((capabilityError) => {
        if (disposed) return
        if (capabilityError) return failStartup(capabilityError)
        inner = spawnClaudeProcess(spawnOpts, wrappedEvents)
        for (const queued of pendingSends.splice(0)) {
          if (disposed) break
          inner.send(queued)
        }
      })
      .catch((err) => failStartup(err instanceof Error ? err.message : String(err)))
    return proxy
  }

  disposeAll(): void {
    for (const cancel of [...this.activeProbes]) cancel()
    this.activeProbes.clear()
    for (const proc of [...this.active]) proc.dispose()
    this.active.clear()
    try {
      rmSync(this.sandboxDir, { recursive: true, force: true })
    } catch {
      // Best-effort cleanup on shutdown.
    }
  }
}
