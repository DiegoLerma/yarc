export type AiChatEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface AiChatModelOption {
  id: string
  label: string
  hint?: string
  efforts?: AiChatEffort[]
}

export interface AiChatProviderInfo {
  id: 'claude'
  label: string
  available: boolean
  binaryPath?: string
  detail?: string
  isolation: 'verified'
  models: AiChatModelOption[]
  efforts: AiChatEffort[]
}

export interface AiChatToolEvent {
  id: string
  name: string
  status: 'running' | 'done' | 'error'
  input?: string
  output?: string
}

export interface AiChatUsage {
  model?: string
  durationMs?: number
  inputTokens?: number
  outputTokens?: number
}

export const CLAUDE_DEFAULT_MODELS: AiChatModelOption[] = [
  { id: 'opus', label: 'Claude Opus 5.6', hint: 'For complex work and everyday tasks' },
  { id: 'fable', label: 'Claude Fable 5.2', hint: 'For your toughest challenges' },
  { id: 'sonnet', label: 'Claude Sonnet 5.6', hint: 'Most efficient for simpler tasks' },
  { id: 'haiku', label: 'Claude Haiku 5.5', hint: 'Fastest for quick answers' }
]

export const CLAUDE_EFFORTS: AiChatEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']

export function isSafeAiChatModelId(model?: string): model is string {
  return typeof model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@/[\]-]{0,119}$/.test(model)
}

export function normalizeAiChatModel(model?: string, availableModels?: readonly AiChatModelOption[]): string {
  const catalog = availableModels?.length ? availableModels : CLAUDE_DEFAULT_MODELS
  if (model && isSafeAiChatModelId(model) && catalog.some((entry) => entry.id === model)) return model
  return catalog[0]?.id ?? CLAUDE_DEFAULT_MODELS[0].id
}

export function redactSecretToken(text: string, token?: string): string {
  let clean = text.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
  if (token) clean = clean.split(token).join('[redacted]')
  return clean
}

function splitStreamingRedaction(raw: string, token?: string): { safe: string; pending: string } {
  // Hold a trailing incomplete "Bearer ..." or token prefix until the next chunk arrives so secrets cannot leak across chunk boundaries.
  const openBearer = raw.match(/bearer\s+[A-Za-z0-9._~+/-]+=*$/i)
  if (openBearer) {
    return { safe: redactSecretToken(raw.slice(0, raw.length - openBearer[0].length), token), pending: 'Bearer x' }
  }
  const clean = redactSecretToken(raw, token)
  let hold = 0
  const bearerTail = clean.match(/bearer(?:\s+)?$/i)
  if (bearerTail) {
    hold = Math.max(hold, bearerTail[0].length)
  } else {
    const lower = clean.toLowerCase()
    for (let len = Math.min(5, lower.length); len >= 1; len--) {
      if ('bearer'.startsWith(lower.slice(lower.length - len))) {
        hold = Math.max(hold, len)
        break
      }
    }
  }
  if (token && token.length > 1) {
    const maxLen = Math.min(token.length - 1, clean.length)
    for (let len = maxLen; len >= 1; len--) {
      if (token.startsWith(clean.slice(clean.length - len))) {
        hold = Math.max(hold, len)
        break
      }
    }
  }
  if (hold > 0) {
    return { safe: clean.slice(0, clean.length - hold), pending: clean.slice(clean.length - hold) }
  }
  return { safe: clean, pending: '' }
}

export function redactStreamingText(raw: string, token?: string): string {
  return splitStreamingRedaction(raw, token).safe
}

export class BlockStreamRedactor {
  private readonly pending = new Map<string, string>()
  private readonly token?: string

  constructor(token?: string) {
    this.token = token
  }

  push(blockId: string, chunk: string): string {
    if (!chunk) return ''
    const { safe, pending } = splitStreamingRedaction((this.pending.get(blockId) ?? '') + chunk, this.token)
    if (pending) this.pending.set(blockId, pending)
    else this.pending.delete(blockId)
    return safe
  }

  flush(blockId: string): string {
    const rest = this.pending.get(blockId)
    if (!rest) return ''
    this.pending.delete(blockId)
    return redactSecretToken(rest, this.token)
  }

  flushAll(emit: (text: string, blockId: string) => void): void {
    for (const [blockId, rest] of [...this.pending]) {
      this.pending.delete(blockId)
      const clean = redactSecretToken(rest, this.token)
      if (clean) emit(clean, blockId)
    }
  }

  clear(): void {
    this.pending.clear()
  }
}

export function redactStderrTail(raw: string, truncated: boolean, token?: string): string {
  let text = raw
  if (truncated) {
    // Drop a potentially split first line so a token sliced by the ring buffer cannot survive redaction.
    const newline = text.indexOf('\n')
    text = newline >= 0 ? text.slice(newline + 1) : ''
  }
  return redactSecretToken(text, token)
}

export function redactToolEvent(tool: AiChatToolEvent, token?: string): AiChatToolEvent {
  return {
    ...tool,
    id: redactSecretToken(tool.id, token),
    name: redactSecretToken(tool.name, token),
    input: tool.input !== undefined ? redactSecretToken(tool.input, token) : undefined,
    output: tool.output !== undefined ? redactSecretToken(tool.output, token) : undefined
  }
}

export function redactUsage(usage: AiChatUsage | undefined, token?: string): AiChatUsage | undefined {
  if (!usage) return undefined
  return usage.model !== undefined ? { ...usage, model: redactSecretToken(usage.model, token) } : usage
}
