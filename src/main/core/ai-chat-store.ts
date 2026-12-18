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
      return parsed.threads
        .filter((entry): entry is StoredAiThread => !!entry && typeof entry.id === 'string' && typeof entry.spaceId === 'string' && Array.isArray(entry.messages))
        .map((entry) => ({
          ...entry,
          messages: entry.messages.map((message) => ({
            ...message,
            pending: false,
            tools: message.tools?.map((tool) => (tool.status === 'running' ? { ...tool, status: 'error' as const } : tool)),
            blocks: message.blocks?.map((block) =>
              block.kind === 'tool' && block.tool.status === 'running' ? { ...block, tool: { ...block.tool, status: 'error' as const } } : block
            )
          }))
        }))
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
