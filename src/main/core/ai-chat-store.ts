import { chmodSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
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
import { pruneAbandonedTemps, readSavedFile, writeFileAtomic, writeFileAtomicAsync } from './atomic-file.ts'

export interface StoredAiThread {
  id: string
  spaceId: ID
  title: string
  updatedAt: number
  provider: AiChatProvider
  model: string
  effort: AiChatEffort
  messages: AiChatMessage[]
}

interface HistoryFile {
  version: 1
  threads: StoredAiThread[]
}

const EFFORTS = new Set<AiChatEffort>(['low', 'medium', 'high', 'xhigh', 'max'])
const TOOL_STATUSES = new Set<AiChatToolEvent['status']>(['running', 'done', 'interrupted', 'error'])

function cleanTool(raw: unknown): AiChatToolEvent | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const entry = raw as Partial<AiChatToolEvent>
  if (typeof entry.id !== 'string' || typeof entry.name !== 'string') return undefined
  const status = entry.status && TOOL_STATUSES.has(entry.status) ? entry.status : 'error'
  return {
    id: entry.id,
    name: entry.name,
    status: status === 'running' ? 'interrupted' : status,
    ...(typeof entry.input === 'string' ? { input: entry.input } : {}),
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
    ...(entry.interrupted === true ? { interrupted: true } : {}),
    ...(typeof entry.error === 'string' ? { error: entry.error } : {}),
    ...(blocks?.length ? { blocks } : {}),
    ...(cleanUsage(entry.usage) ? { usage: cleanUsage(entry.usage) } : {}),
    ...(cleanMentions(entry.mentions) ? { mentions: cleanMentions(entry.mentions) } : {}),
    ...(typeof entry.selectionPreview === 'string' ? { selectionPreview: entry.selectionPreview } : {}),
    ...(entry.sharedAccess === true ? { sharedAccess: true } : {})
  }
}

function pruneBackups(file: string): void {
  const dir = dirname(file)
  const prefix = `${basename(file)}.corrupt-`
  const backups = readdirSync(dir)
    .filter((name) => name.startsWith(prefix))
    .sort((first, second) => Number(second.slice(prefix.length)) - Number(first.slice(prefix.length)))
  for (const old of backups.slice(3)) rmSync(join(dir, old), { force: true })
}

/** Local-only AI chat history stored inside YARC's userData folder; never synced across devices. */
export class AiChatStore {
  private readonly file: string
  private saveTimer: ReturnType<typeof setTimeout> | undefined
  private unreadable = false
  private backedUpCorrupt = false
  private dirty = false

  constructor(userDataDir: string) {
    this.file = join(userDataDir, 'ai-chat-history.json')
  }

  private backupCorrupt(): void {
    try {
      renameSync(this.file, `${this.file}.corrupt-${Date.now()}`)
      pruneBackups(this.file)
      this.backedUpCorrupt = true
    } catch {
      // If the file cannot be moved aside, leave it untouched and refuse to overwrite it later.
      this.unreadable = true
    }
  }

  load(): StoredAiThread[] {
    pruneAbandonedTemps(this.file)
    let saved: string | undefined
    try {
      saved = readSavedFile(this.file)
    } catch (err) {
      this.unreadable = true
      console.warn('[ai-chat-store] could not read history file; preserving existing file:', err)
      return []
    }
    if (saved === undefined) return []
    let parsed: Partial<HistoryFile>
    try {
      parsed = JSON.parse(saved) as Partial<HistoryFile>
    } catch (err) {
      console.warn('[ai-chat-store] corrupt history JSON; keeping a backup and starting fresh:', err)
      this.backupCorrupt()
      return []
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.threads)) {
      console.warn('[ai-chat-store] unexpected history format; keeping a backup and starting fresh')
      this.backupCorrupt()
      return []
    }
    const threads: StoredAiThread[] = []
    for (const raw of parsed.threads) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
      const entry = raw as Partial<StoredAiThread>
      if (typeof entry.id !== 'string' || typeof entry.spaceId !== 'string' || !Array.isArray(entry.messages)) continue
      const messages = entry.messages.map(cleanMessage).filter((msg): msg is AiChatMessage => !!msg)
      if (!messages.length) continue
      threads.push({
        id: entry.id,
        spaceId: entry.spaceId,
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

  private buildPayload(threads: StoredAiThread[]): string {
    const perSpace = new Map<ID, StoredAiThread[]>()
    for (const thread of threads) {
      if (!thread.messages.length) continue
      const bucket = perSpace.get(thread.spaceId) ?? []
      bucket.push(thread)
      perSpace.set(thread.spaceId, bucket)
    }
    const kept: StoredAiThread[] = []
    for (const bucket of perSpace.values()) {
      bucket.sort((first, second) => second.updatedAt - first.updatedAt)
      kept.push(...bucket.slice(0, AI_CHAT_MAX_THREADS_PER_SPACE))
    }
    const payload: HistoryFile = { version: 1, threads: kept }
    return JSON.stringify(payload)
  }

  async flushNow(threads: StoredAiThread[]): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = undefined
    }
    if (this.unreadable) return
    try {
      const wrote = await writeFileAtomicAsync(this.file, this.buildPayload(threads))
      if (wrote) {
        if (process.platform !== 'win32') chmodSync(this.file, 0o600)
        this.backedUpCorrupt = false
        if (!this.saveTimer) this.dirty = false
      }
    } catch {
      // Best-effort local persistence.
    }
  }

  flushSync(threads: StoredAiThread[]): void {
    const hadPending = !!this.saveTimer
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = undefined
    }
    if (this.unreadable || (this.backedUpCorrupt && !this.dirty && !hadPending)) return
    try {
      writeFileAtomic(this.file, this.buildPayload(threads))
      if (process.platform !== 'win32') chmodSync(this.file, 0o600)
      this.backedUpCorrupt = false
      this.dirty = false
    } catch {
      // Best-effort local persistence on shutdown.
    }
  }
}
