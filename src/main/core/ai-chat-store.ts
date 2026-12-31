import { readdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import {
  AI_CHAT_MAX_THREADS_PER_SPACE,
  type AiChatBlock,
  type AiChatEffort,
  type AiChatMessage,
  type AiChatProvider,
  type AiChatToolEvent,
  type AiChatUsage
} from '../../shared/ai-chat.ts'
import type { ID } from '../../shared/types.ts'
import {
  pruneAbandonedTempsAsync,
  readSavedFileAsync,
  removeSavedFile,
  writeFileAtomic,
  writeFileAtomicAsync
} from './atomic-file.ts'

export interface StoredAiThread {
  id: string
  spaceId: ID
  profileId: ID
  title: string
  updatedAt: number
  provider: AiChatProvider
  model: string
  effort: AiChatEffort
  messages: AiChatMessage[]
}

export interface AiChatSpaceLink {
  toSpaceId: ID
  fromProfileId?: ID
  toProfileId?: ID
}

interface HistoryFile {
  version: 1
  threads: StoredAiThread[]
}

const EFFORTS = new Set<AiChatEffort>(['low', 'medium', 'high', 'xhigh', 'max'])
const TOOL_STATUSES = new Set<AiChatToolEvent['status']>(['running', 'done', 'interrupted', 'error'])
const fileQueues = new Map<string, Promise<unknown>>()

function enqueueFileOp<T>(file: string, task: () => Promise<T>): Promise<T> {
  const key = resolve(file)
  const prev = fileQueues.get(key) ?? Promise.resolve()
  const run = prev.catch(() => undefined).then(task)
  const tail = run
    .catch(() => undefined)
    .finally(() => {
      if (fileQueues.get(key) === tail) fileQueues.delete(key)
    })
  fileQueues.set(key, tail)
  return run
}

export function sanitizeAiChatToolInput(toolName: string, rawInput: string | undefined): string | undefined {
  if (rawInput === undefined) return undefined
  const cleanName = toolName.replace(/^mcp__yarc_assistant(?:_\d+)?__/, '')
  if (cleanName !== 'type') return rawInput
  try {
    const parsed = JSON.parse(rawInput)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const safe: Record<string, unknown> = {}
      const record = parsed as Record<string, unknown>
      if (typeof record.tab_id === 'string') safe.tab_id = record.tab_id
      if (typeof record.ref === 'string' || typeof record.ref === 'number') safe.ref = record.ref
      return Object.keys(safe).length ? JSON.stringify(safe) : undefined
    }
  } catch {
    // Truncated or malformed JSON for `type` could still contain partial typed text; drop it completely.
  }
  return undefined
}

function cleanTool(raw: unknown): AiChatToolEvent | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const entry = raw as Partial<AiChatToolEvent>
  if (typeof entry.id !== 'string' || typeof entry.name !== 'string') return undefined
  const status = entry.status && TOOL_STATUSES.has(entry.status) ? entry.status : 'error'
  const safeInput = typeof entry.input === 'string' ? sanitizeAiChatToolInput(entry.name, entry.input) : undefined
  return {
    id: entry.id,
    name: entry.name,
    status: status === 'running' ? 'interrupted' : status,
    ...(safeInput !== undefined ? { input: safeInput } : {}),
    ...(typeof entry.output === 'string' ? { output: entry.output } : {})
  }
}

function cleanBlock(raw: unknown): AiChatBlock | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const entry = raw as Partial<AiChatBlock>
  if (typeof entry.id !== 'string') return undefined
  if (entry.kind === 'text' || entry.kind === 'thinking') {
    if (typeof (entry as { text?: unknown }).text !== 'string') return undefined
    return { id: entry.id, kind: entry.kind, text: (entry as { text: string }).text }
  }
  if (entry.kind === 'tool') {
    const tool = cleanTool((entry as { tool?: unknown }).tool)
    return tool ? { id: entry.id, kind: 'tool', tool } : undefined
  }
  return undefined
}

function cleanUsage(raw: unknown): AiChatUsage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const entry = raw as Partial<AiChatUsage>
  const usage: AiChatUsage = {}
  if (typeof entry.model === 'string') usage.model = entry.model
  if (typeof entry.durationMs === 'number' && Number.isFinite(entry.durationMs)) usage.durationMs = entry.durationMs
  if (typeof entry.inputTokens === 'number' && Number.isFinite(entry.inputTokens)) usage.inputTokens = entry.inputTokens
  if (typeof entry.outputTokens === 'number' && Number.isFinite(entry.outputTokens)) usage.outputTokens = entry.outputTokens
  return Object.keys(usage).length ? usage : undefined
}

function cleanMentions(raw: unknown): AiChatMessage['mentions'] {
  if (!Array.isArray(raw)) return undefined
  const list: NonNullable<AiChatMessage['mentions']> = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const entry = item as { id?: unknown; title?: unknown; token?: unknown }
    if (typeof entry.id !== 'string' || typeof entry.title !== 'string') continue
    list.push({ id: entry.id, title: entry.title, ...(typeof entry.token === 'string' ? { token: entry.token } : {}) })
  }
  return list.length ? list : undefined
}

function cleanMessage(raw: unknown): AiChatMessage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const entry = raw as Partial<AiChatMessage>
  if (typeof entry.id !== 'string' || (entry.role !== 'user' && entry.role !== 'assistant') || typeof entry.text !== 'string') return undefined
  const blocks = Array.isArray(entry.blocks) ? entry.blocks.map(cleanBlock).filter((block): block is AiChatBlock => !!block) : undefined
  return {
    id: entry.id,
    role: entry.role,
    text: entry.text,
    createdAt: typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt) ? entry.createdAt : Date.now(),
    ...(entry.provider === 'claude' || entry.provider === 'codex' ? { provider: entry.provider } : {}),
    pending: false,
    ...(entry.interrupted === true || entry.pending === true ? { interrupted: true } : {}),
    ...(typeof entry.error === 'string' ? { error: entry.error } : {}),
    ...(blocks?.length ? { blocks } : {}),
    ...(cleanUsage(entry.usage) ? { usage: cleanUsage(entry.usage) } : {}),
    ...(cleanMentions(entry.mentions) ? { mentions: cleanMentions(entry.mentions) } : {}),
    ...(typeof entry.selectionPreview === 'string' ? { selectionPreview: entry.selectionPreview } : {}),
    ...(entry.sharedAccess === true ? { sharedAccess: true } : {})
  }
}

async function listCorruptBackups(file: string, strict = false): Promise<string[]> {
  const dir = dirname(file)
  const prefix = `${basename(file)}.corrupt-`
  try {
    return (await readdir(dir))
      .filter((name) => name.startsWith(prefix))
      .sort((first, second) => Number(second.slice(prefix.length)) - Number(first.slice(prefix.length)))
      .map((name) => join(dir, name))
  } catch (err) {
    if (!strict || ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) return []
    throw err
  }
}

async function pruneBackupsAsync(file: string, keep = 3, strict = false): Promise<void> {
  const backups = await listCorruptBackups(file, strict)
  await Promise.all(
    backups.slice(keep).map((backup) => (strict ? rm(backup, { force: true }) : rm(backup, { force: true }).catch(() => {})))
  )
}

function parseThreads(saved: string): StoredAiThread[] | undefined {
  let parsed: Partial<HistoryFile>
  try {
    parsed = JSON.parse(saved) as Partial<HistoryFile>
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.threads)) return undefined
  const threads: StoredAiThread[] = []
  for (const raw of parsed.threads) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const entry = raw as Partial<StoredAiThread>
    if (
      typeof entry.id !== 'string' ||
      typeof entry.spaceId !== 'string' ||
      typeof entry.profileId !== 'string' ||
      !entry.profileId ||
      !Array.isArray(entry.messages)
    ) {
      continue
    }
    const messages = entry.messages.map(cleanMessage).filter((msg): msg is AiChatMessage => !!msg)
    if (!messages.length) continue
    threads.push({
      id: entry.id,
      spaceId: entry.spaceId,
      profileId: entry.profileId,
      title: typeof entry.title === 'string' && entry.title.trim() ? entry.title.slice(0, 120) : 'Chat',
      updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : Date.now(),
      provider: entry.provider === 'codex' ? 'codex' : 'claude',
      model: typeof entry.model === 'string' ? entry.model : '',
      effort: entry.effort && EFFORTS.has(entry.effort) ? entry.effort : 'medium',
      messages
    })
  }
  return threads
}

function compactThreads(threads: readonly StoredAiThread[]): StoredAiThread[] {
  const perBucket = new Map<string, StoredAiThread[]>()
  for (const thread of threads) {
    if (!thread.messages.length) continue
    const bucketKey = `${thread.spaceId}:${thread.profileId}`
    const bucket = perBucket.get(bucketKey) ?? []
    bucket.push(thread)
    perBucket.set(bucketKey, bucket)
  }
  const kept: StoredAiThread[] = []
  for (const bucket of perBucket.values()) {
    bucket.sort((first, second) => second.updatedAt - first.updatedAt)
    kept.push(...bucket.slice(0, AI_CHAT_MAX_THREADS_PER_SPACE))
  }
  return kept
}

async function writeHistoryThreads(file: string, threads: readonly StoredAiThread[]): Promise<boolean> {
  const kept = compactThreads(threads)
  if (kept.length === 0) {
    removeSavedFile(file)
    return true
  }
  const payload: HistoryFile = { version: 1, threads: kept }
  return await writeFileAtomicAsync(file, JSON.stringify(payload))
}

export function pruneAiChatHistory(
  userDataDir: string,
  shouldRemove: (thread: StoredAiThread) => boolean,
  options?: { removeBackups?: boolean; strict?: boolean }
): Promise<void> {
  const file = join(userDataDir, 'ai-chat-history.json')
  return enqueueFileOp(file, async () => {
    if (options?.removeBackups) {
      await pruneAbandonedTempsAsync(file, !!options.strict)
      await pruneBackupsAsync(file, 0, !!options.strict)
    }
    let saved: string | undefined
    try {
      saved = await readSavedFileAsync(file)
    } catch (err) {
      if (options?.strict) throw err
      return
    }
    if (saved === undefined) return
    const parsed = parseThreads(saved)
    if (!parsed) {
      if (options?.removeBackups) {
        try {
          removeSavedFile(file)
        } catch (err) {
          if (options.strict) throw err
        }
      } else if (options?.strict) {
        throw new Error('AI chat history file is corrupt.')
      }
      return
    }
    const kept = compactThreads(parsed.filter((thread) => !shouldRemove(thread)))
    if (kept.length === parsed.length && !options?.removeBackups) return
    try {
      await writeHistoryThreads(file, kept)
    } catch (err) {
      if (options?.strict) throw err
    }
  })
}

export function remapAiChatHistorySpaces(userDataDir: string, links: Readonly<Record<ID, AiChatSpaceLink>>): Promise<void> {
  const file = join(userDataDir, 'ai-chat-history.json')
  return enqueueFileOp(file, async () => {
    let saved: string | undefined
    try {
      saved = await readSavedFileAsync(file)
    } catch {
      return
    }
    if (saved === undefined) return
    const parsed = parseThreads(saved)
    if (!parsed) return
    let changed = false
    const remapped = parsed.map((thread) => {
      const link = links[thread.spaceId]
      if (!link || !link.toSpaceId || link.toSpaceId === thread.spaceId) return thread
      changed = true
      const nextProfileId =
        link.fromProfileId && link.toProfileId && thread.profileId === link.fromProfileId ? link.toProfileId : thread.profileId
      return { ...thread, spaceId: link.toSpaceId, profileId: nextProfileId }
    })
    if (!changed) return
    try {
      await writeHistoryThreads(file, remapped)
    } catch {}
  })
}

export class AiChatStore {
  private readonly file: string
  private saveTimer: ReturnType<typeof setTimeout> | undefined
  private unreadable = false
  private backedUpCorrupt = false
  private dirty = false

  constructor(userDataDir: string) {
    this.file = join(userDataDir, 'ai-chat-history.json')
  }

  private async backupCorruptAsync(): Promise<void> {
    try {
      await rename(this.file, `${this.file}.corrupt-${Date.now()}`)
      await pruneBackupsAsync(this.file)
      this.backedUpCorrupt = true
    } catch {
      this.unreadable = true
    }
  }

  loadAsync(): Promise<StoredAiThread[]> {
    return enqueueFileOp(this.file, async () => {
      await pruneAbandonedTempsAsync(this.file)
      let saved: string | undefined
      try {
        saved = await readSavedFileAsync(this.file)
      } catch (err) {
        this.unreadable = true
        console.warn('[ai-chat-store] could not read history file; preserving existing file:', err)
        return []
      }
      if (saved === undefined) return []
      const parsed = parseThreads(saved)
      if (!parsed) {
        console.warn('[ai-chat-store] corrupt history file; keeping a backup and starting fresh')
        await this.backupCorruptAsync()
        return []
      }
      return parsed
    })
  }

  scheduleSave(threads: StoredAiThread[]): void {
    if (this.unreadable) return
    this.dirty = true
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      void this.flushNow(threads)
    }, 500)
    this.saveTimer.unref()
  }

  flushNow(threads: StoredAiThread[], options?: { removeBackups?: boolean; strict?: boolean }): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = undefined
    }
    return enqueueFileOp(this.file, async () => {
      if (options?.removeBackups) {
        await pruneAbandonedTempsAsync(this.file, !!options.strict)
        await pruneBackupsAsync(this.file, 0, !!options.strict)
      }
      if (this.unreadable) {
        if (options?.strict) throw new Error('AI chat history file could not be cleared.')
        return
      }
      const kept = compactThreads(threads)
      if (kept.length === 0 && this.backedUpCorrupt && !this.dirty && !options?.removeBackups) return
      try {
        const wrote = await writeHistoryThreads(this.file, kept)
        if (wrote) {
          this.backedUpCorrupt = false
          if (!this.saveTimer) this.dirty = false
        }
      } catch (err) {
        if (options?.strict) throw err
      }
    })
  }

  flushSync(threads: StoredAiThread[]): void {
    const hadPending = !!this.saveTimer
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = undefined
    }
    if (this.unreadable || (this.backedUpCorrupt && !this.dirty && !hadPending)) return
    const kept = compactThreads(threads)
    try {
      if (kept.length === 0) {
        removeSavedFile(this.file)
      } else {
        const payload: HistoryFile = { version: 1, threads: kept }
        writeFileAtomic(this.file, JSON.stringify(payload))
      }
      this.backedUpCorrupt = false
      this.dirty = false
    } catch {}
  }
}
