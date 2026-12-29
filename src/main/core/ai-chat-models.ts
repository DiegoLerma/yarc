import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { isSafeAiChatModelId, type AiChatEffort, type AiChatModelOption, type AiChatProvider } from '../../shared/ai-chat.ts'
import { terminateChild } from './ai-chat-claude.ts'
import { claudeBaseArgs } from './ai-chat-claude-protocol.ts'
import { CODEX_REQUIRED_DISABLE_FEATURES, codexBaseArgs } from './ai-chat-codex-protocol.ts'

export interface ProviderModelCatalog {
  models: AiChatModelOption[]
  efforts?: AiChatEffort[]
  fetchedAt: number
}

export type ModelCatalogCache = Partial<Record<AiChatProvider, ProviderModelCatalog>>

export interface ParsedModelCatalog {
  models: AiChatModelOption[]
  efforts?: AiChatEffort[]
}

export interface ModelProbeHandle {
  promise: Promise<ParsedModelCatalog | undefined>
  cancel: () => void
}

const VALID_EFFORTS: readonly AiChatEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const DEFAULT_PROBE_TIMEOUT_MS = 10_000
const MAX_CODEX_MODEL_PAGES = 5

function isValidEffort(value: unknown): value is AiChatEffort {
  return typeof value === 'string' && (VALID_EFFORTS as readonly string[]).includes(value)
}

function normalizeEfforts(values: unknown): AiChatEffort[] | undefined {
  if (!Array.isArray(values)) return undefined
  const seen = new Set<AiChatEffort>()
  for (const raw of values) {
    const candidate = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).reasoningEffort : raw
    if (isValidEffort(candidate)) seen.add(candidate)
  }
  if (!seen.size) return undefined
  return VALID_EFFORTS.filter((level) => seen.has(level))
}

function unionEfforts(models: AiChatModelOption[]): AiChatEffort[] | undefined {
  const seen = new Set<AiChatEffort>()
  for (const model of models) {
    for (const effort of model.efforts ?? []) seen.add(effort)
  }
  if (!seen.size) return undefined
  return VALID_EFFORTS.filter((level) => seen.has(level))
}

function formatClaudeSlug(slug: string): string | undefined {
  const match = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2})(?=$|[-[]))?/i.exec(slug.trim())
  if (!match) return undefined
  const family = match[1].charAt(0).toUpperCase() + match[1].slice(1).toLowerCase()
  const version = match[3] ? `${match[2]}.${match[3]}` : match[2]
  return `Claude ${family} ${version}`
}

function cleanClaudeHint(description: string | undefined, label: string): string | undefined {
  if (!description) return undefined
  const shortLabel = label.replace(/^Claude\s+/i, '').trim().toLowerCase()
  const parts = description
    .split(/\s*·\s*/)
    .map((part) => part.trim())
    .filter((part) => part && !/^\$\d/.test(part))
  if (parts.length > 1 && parts[0].toLowerCase() === shortLabel) parts.shift()
  const joined = parts.join(' · ').trim()
  return joined ? joined.slice(0, 140) : undefined
}

function formatClaudeLabel(value: string, displayName: string | undefined, resolvedModel: string | undefined): string {
  const cleanDisplay = displayName?.trim()
  const fromSlug = resolvedModel ? formatClaudeSlug(resolvedModel) : formatClaudeSlug(value)
  if (fromSlug) {
    // Keep meaningful qualifiers like "(1M context)" while dropping generic "(recommended)".
    const qual = cleanDisplay ? /\(([^)]+)\)/.exec(cleanDisplay)?.[1]?.trim() : undefined
    if (qual && !/^recommended$/i.test(qual) && !fromSlug.toLowerCase().includes(qual.toLowerCase())) {
      return `${fromSlug} (${qual})`
    }
    return fromSlug
  }
  if (cleanDisplay && !/^default\b/i.test(cleanDisplay)) return cleanDisplay
  if (resolvedModel?.trim()) return resolvedModel.trim()
  return cleanDisplay || value
}

export function parseClaudeInitModels(rawModels: unknown): ParsedModelCatalog | undefined {
  if (!Array.isArray(rawModels)) return undefined
  const validEntries: { entry: Record<string, unknown>; value: string; resolved?: string }[] = []
  for (const item of rawModels) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const entry = item as Record<string, unknown>
    const value = typeof entry.value === 'string' ? entry.value.trim() : ''
    if (!value || !isSafeAiChatModelId(value)) continue
    const resolved = typeof entry.resolvedModel === 'string' ? entry.resolvedModel.trim() : undefined
    validEntries.push({ entry, value, resolved })
  }

  const concreteResolved = new Set<string>()
  for (const { value, resolved } of validEntries) {
    if (value !== 'default' && resolved) concreteResolved.add(resolved)
  }

  const seenIds = new Set<string>()
  const models: AiChatModelOption[] = []
  for (const { entry, value, resolved } of validEntries) {
    if (seenIds.has(value)) continue
    if (value === 'default' && resolved && concreteResolved.has(resolved)) continue
    seenIds.add(value)
    const displayName = typeof entry.displayName === 'string' ? entry.displayName.trim() : undefined
    const description = typeof entry.description === 'string' ? entry.description.trim() : undefined
    const label = formatClaudeLabel(value, displayName, resolved)
    const hint = cleanClaudeHint(description, label)
    const efforts = entry.supportsEffort === false ? [] : normalizeEfforts(entry.supportedEffortLevels)
    const option: AiChatModelOption = { id: value, label }
    if (hint) option.hint = hint
    if (efforts !== undefined) option.efforts = efforts
    models.push(option)
  }
  if (!models.length) return undefined
  return { models, efforts: unionEfforts(models) }
}

export function parseCodexModelList(rawData: unknown): ParsedModelCatalog | undefined {
  if (!Array.isArray(rawData)) return undefined
  const validEntries: { entry: Record<string, unknown>; id: string }[] = []
  for (const item of rawData) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const entry = item as Record<string, unknown>
    if (entry.hidden === true) continue
    const rawModel = typeof entry.model === 'string' ? entry.model.trim() : ''
    const rawId = typeof entry.id === 'string' ? entry.id.trim() : ''
    const id = rawModel || rawId
    if (!id || !isSafeAiChatModelId(id)) continue
    validEntries.push({ entry, id })
  }

  const ordered = [
    ...validEntries.filter(({ entry }) => entry.isDefault === true),
    ...validEntries.filter(({ entry }) => entry.isDefault !== true)
  ]

  const seenIds = new Set<string>()
  const models: AiChatModelOption[] = []
  for (const { entry, id } of ordered) {
    if (seenIds.has(id)) continue
    seenIds.add(id)
    const displayName = typeof entry.displayName === 'string' ? entry.displayName.trim() : ''
    const description = typeof entry.description === 'string' ? entry.description.trim() : ''
    const option: AiChatModelOption = { id, label: displayName || id }
    if (description) option.hint = description.slice(0, 140)
    if (Array.isArray(entry.supportedReasoningEfforts) && entry.supportedReasoningEfforts.length === 0) {
      option.efforts = []
    } else {
      const efforts = normalizeEfforts(entry.supportedReasoningEfforts)
      if (efforts) option.efforts = efforts
    }
    models.push(option)
  }
  if (!models.length) return undefined
  return { models, efforts: unionEfforts(models) }
}

function sanitizeCachedOption(raw: unknown): AiChatModelOption | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  const id = typeof obj.id === 'string' ? obj.id.trim() : ''
  const label = typeof obj.label === 'string' ? obj.label.trim() : ''
  if (!id || !isSafeAiChatModelId(id) || !label) return undefined
  const option: AiChatModelOption = { id, label }
  if (typeof obj.hint === 'string' && obj.hint.trim()) option.hint = obj.hint.trim().slice(0, 140)
  if (Array.isArray(obj.efforts) && obj.efforts.length === 0) {
    option.efforts = []
  } else {
    const efforts = normalizeEfforts(obj.efforts)
    if (efforts) option.efforts = efforts
  }
  return option
}

function sanitizeCachedProvider(raw: unknown): ProviderModelCatalog | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const entry = raw as Record<string, unknown>
  const models = Array.isArray(entry.models)
    ? entry.models.map(sanitizeCachedOption).filter((item): item is AiChatModelOption => !!item)
    : []
  if (!models.length) return undefined
  const efforts = normalizeEfforts(entry.efforts) ?? unionEfforts(models)
  const fetchedAt = typeof entry.fetchedAt === 'number' && Number.isFinite(entry.fetchedAt) ? entry.fetchedAt : 0
  return efforts ? { models, efforts, fetchedAt } : { models, fetchedAt }
}

export function loadModelCatalogCache(file: string): ModelCatalogCache {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const record = parsed as Record<string, unknown>
    const out: ModelCatalogCache = {}
    for (const provider of ['claude', 'codex'] as const) {
      const catalog = sanitizeCachedProvider(record[provider])
      if (catalog) out[provider] = catalog
    }
    return out
  } catch {
    return {}
  }
}

export function saveModelCatalogCache(file: string, cache: ModelCatalogCache): void {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(tmp, JSON.stringify(cache, null, 2), { mode: 0o600 })
    renameSync(tmp, file)
  } catch {
    try {
      rmSync(tmp, { force: true })
    } catch {
      // Best-effort cleanup of partial temp file.
    }
  }
}

// Queries Claude Code's `initialize` control response under `--restricted` without running a model turn or user hooks.
export function probeClaudeModels(
  binary: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS
): ModelProbeHandle {
  const args = claudeBaseArgs()
  let child: ChildProcessWithoutNullStreams
  try {
    child = spawn(binary, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  } catch {
    return { promise: Promise.resolve(undefined), cancel: () => {} }
  }
  // Drain stderr so verbose CLI diagnostics cannot fill the pipe and stall initialization.
  child.stderr.resume()

  let settled = false
  let lineParts: string[] = []
  const decoder = new StringDecoder('utf8')
  let resolvePromise!: (value: ParsedModelCatalog | undefined) => void
  const promise = new Promise<ParsedModelCatalog | undefined>((resolve) => {
    resolvePromise = resolve
  })

  const finish = (result: ParsedModelCatalog | undefined): void => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    terminateChild(child, 1000)
    resolvePromise(result)
  }

  const timer = setTimeout(() => finish(undefined), timeoutMs)
  timer.unref()

  const processLine = (line: string): void => {
    if (settled) return
    let msg: Record<string, unknown>
    try {
      const parsed = JSON.parse(line) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      msg = parsed as Record<string, unknown>
    } catch {
      return
    }
    if (msg.type !== 'control_response') return
    const outer = msg.response && typeof msg.response === 'object' ? (msg.response as Record<string, unknown>) : undefined
    if (outer?.request_id !== 'yarc-models-init') return
    const inner = outer.response && typeof outer.response === 'object' ? (outer.response as Record<string, unknown>) : undefined
    finish(parseClaudeInitModels(inner?.models))
  }

  child.stdout.on('data', (chunk: Buffer) => {
    const text = decoder.write(chunk)
    if (!text) return
    let start = 0
    let newline = text.indexOf('\n')
    while (newline >= 0) {
      const piece = text.slice(start, newline)
      const line = (lineParts.length ? `${lineParts.join('')}${piece}` : piece).trim()
      lineParts = []
      start = newline + 1
      if (line) processLine(line)
      if (settled) break
      newline = text.indexOf('\n', start)
    }
    if (settled) lineParts = []
    else if (start < text.length) lineParts.push(start === 0 ? text : text.slice(start))
  })
  child.stdout.on('end', () => {
    const tailText = decoder.end()
    if (tailText) lineParts.push(tailText)
    const tail = lineParts.join('').trim()
    lineParts = []
    if (tail) processLine(tail)
  })
  child.stdin.on('error', () => finish(undefined))
  child.on('error', () => finish(undefined))
  child.on('close', () => finish(undefined))

  try {
    child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: 'yarc-models-init', request: { subtype: 'initialize' } })}\n`)
  } catch {
    finish(undefined)
  }

  return { promise, cancel: () => finish(undefined) }
}

// Queries Codex app-server's `model/list` under the restricted browser-only flags without opening a thread or running user hooks.
export function probeCodexModels(
  binary: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  disabledFeatures: readonly string[] = CODEX_REQUIRED_DISABLE_FEATURES,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS
): ModelProbeHandle {
  const args = codexBaseArgs(disabledFeatures)
  let child: ChildProcessWithoutNullStreams
  try {
    child = spawn(binary, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  } catch {
    return { promise: Promise.resolve(undefined), cancel: () => {} }
  }
  // Drain stderr so verbose CLI diagnostics cannot fill the pipe and stall initialization.
  child.stderr.resume()

  let settled = false
  let lineParts: string[] = []
  const decoder = new StringDecoder('utf8')
  let nextReqId = 2
  let activeListId = 0
  let pages = 0
  const collected: unknown[] = []
  let resolvePromise!: (value: ParsedModelCatalog | undefined) => void
  const promise = new Promise<ParsedModelCatalog | undefined>((resolve) => {
    resolvePromise = resolve
  })

  const finish = (result: ParsedModelCatalog | undefined): void => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    terminateChild(child, 1000)
    resolvePromise(result)
  }

  const writeRpc = (payload: object): void => {
    if (settled || child.stdin.destroyed || !child.stdin.writable) return
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`)
    } catch {
      finish(undefined)
    }
  }

  const requestPage = (cursor?: string): void => {
    pages++
    activeListId = nextReqId++
    writeRpc({ jsonrpc: '2.0', id: activeListId, method: 'model/list', params: cursor ? { cursor } : {} })
  }

  const timer = setTimeout(() => finish(undefined), timeoutMs)
  timer.unref()

  const processLine = (line: string): void => {
    if (settled) return
    let msg: Record<string, unknown>
    try {
      const parsed = JSON.parse(line) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      msg = parsed as Record<string, unknown>
    } catch {
      return
    }
    if (msg.id === 1 && !msg.method) {
      if (msg.error) return finish(undefined)
      writeRpc({ jsonrpc: '2.0', method: 'initialized' })
      requestPage()
      return
    }
    if (activeListId && msg.id === activeListId && !msg.method) {
      if (msg.error) return finish(collected.length ? parseCodexModelList(collected) : undefined)
      const result = msg.result && typeof msg.result === 'object' ? (msg.result as Record<string, unknown>) : undefined
      if (Array.isArray(result?.data)) collected.push(...result.data)
      const nextCursor = typeof result?.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined
      if (nextCursor && pages < MAX_CODEX_MODEL_PAGES) requestPage(nextCursor)
      else finish(parseCodexModelList(collected))
    }
  }

  child.stdout.on('data', (chunk: Buffer) => {
    const text = decoder.write(chunk)
    if (!text) return
    let start = 0
    let newline = text.indexOf('\n')
    while (newline >= 0) {
      const piece = text.slice(start, newline)
      const line = (lineParts.length ? `${lineParts.join('')}${piece}` : piece).trim()
      lineParts = []
      start = newline + 1
      if (line) processLine(line)
      if (settled) break
      newline = text.indexOf('\n', start)
    }
    if (settled) lineParts = []
    else if (start < text.length) lineParts.push(start === 0 ? text : text.slice(start))
  })
  child.stdout.on('end', () => {
    const tailText = decoder.end()
    if (tailText) lineParts.push(tailText)
    const tail = lineParts.join('').trim()
    lineParts = []
    if (tail) processLine(tail)
  })
  child.stdin.on('error', () => finish(undefined))
  child.on('error', () => finish(undefined))
  child.on('close', () => finish(collected.length ? parseCodexModelList(collected) : undefined))

  writeRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'yarc', version: '1.0.0' }, capabilities: null } })

  return { promise, cancel: () => finish(undefined) }
}
