import { chmodSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AI_CHAT_MAX_THREADS_PER_SPACE, type AiChatEffort, type AiChatMessage, type AiChatProvider } from '../../shared/ai-chat.ts'
import type { ID } from '../../shared/types.ts'
import { writeFileAtomic, writeFileAtomicAsync } from './atomic-file.ts'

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

function cleanMessage(raw: unknown): AiChatMessage | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const entry = raw as Partial<AiChatMessage>
  if (typeof entry.id !== 'string' || (entry.role !== 'user' && entry.role !== 'assistant') || typeof entry.text !== 'string') return undefined
  return {
    ...entry,
    id: entry.id,
    role: entry.role,
    text: entry.text,
    createdAt: typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt) ? entry.createdAt : Date.now(),
    pending: false,
    tools: Array.isArray(entry.tools)
      ? entry.tools.map((tool) => (tool.status === 'running' ? { ...tool, status: 'error' as const } : tool))
      : undefined,
    blocks: Array.isArray(entry.blocks)
      ? entry.blocks.map((block) =>
          block.kind === 'tool' && block.tool.status === 'running' ? { ...block, tool: { ...block.tool, status: 'error' as const } } : block
        )
      : undefined
  }
}

/** Local-only AI chat history stored inside YARC's userData folder; never synced across devices. */
export class AiChatStore {
  private readonly file: string
  private saveTimer: ReturnType<typeof setTimeout> | undefined

  constructor(userDataDir: string) {
    this.file = join(userDataDir, 'ai-chat-history.json')
  }

  load(): StoredAiThread[] {
    if (!existsSync(this.file)) return []
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<HistoryFile>
      if (!Array.isArray(parsed.threads)) return []
      const threads: StoredAiThread[] = []
      for (const raw of parsed.threads) {
        if (!raw || typeof raw !== 'object') continue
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
    } catch {
      return []
    }
  }

  scheduleSave(threads: StoredAiThread[]): void {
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
    try {
      await writeFileAtomicAsync(this.file, this.buildPayload(threads))
      if (process.platform !== 'win32') chmodSync(this.file, 0o600)
    } catch {
      // Best-effort local persistence.
    }
  }

  flushSync(threads: StoredAiThread[]): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = undefined
    }
    try {
      writeFileAtomic(this.file, this.buildPayload(threads))
      if (process.platform !== 'win32') chmodSync(this.file, 0o600)
    } catch {
      // Best-effort local persistence on shutdown.
    }
  }
}
