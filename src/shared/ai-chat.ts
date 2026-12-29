export type AiChatProvider = 'claude' | 'codex'

export type AiChatEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface AiChatModelOption {
  id: string
  label: string
  hint?: string
  efforts?: AiChatEffort[]
}

export interface AiChatProviderInfo {
  id: AiChatProvider
  label: string
  available: boolean
  binaryPath?: string
  detail?: string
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
  { id: 'opus', label: 'Claude Opus', hint: 'For complex work and everyday tasks' },
  { id: 'sonnet', label: 'Claude Sonnet', hint: 'Most efficient for simpler tasks' },
  { id: 'haiku', label: 'Claude Haiku', hint: 'Fastest for quick answers' }
]

export const CLAUDE_EFFORTS: AiChatEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']

export const CODEX_DEFAULT_MODELS: AiChatModelOption[] = [
  { id: 'default', label: 'Codex Default', hint: 'Uses your Codex CLI default model' }
]

export const CODEX_EFFORTS: AiChatEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']

export function isSafeAiChatModelId(model?: string): model is string {
  return typeof model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@/[\]-]{0,119}$/.test(model)
}

export function validateLocalYarcMcpUrl(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('Invalid local MCP server URL.')
  }
  const port = Number(parsed.port)
  if (
    parsed.protocol !== 'http:' ||
    parsed.hostname !== '127.0.0.1' ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    parsed.pathname !== '/mcp' ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('MCP server URL must be a local YARC endpoint (http://127.0.0.1:<port>/mcp).')
  }
  return parsed.href
}

export function redactSecretToken(text: string, token?: string): string {
  return token ? text.split(token).join('[redacted]') : text
}

function splitStreamingRedaction(raw: string, token?: string): { safe: string; pending: string } {
  if (!token) return { safe: raw, pending: '' }
  const clean = redactSecretToken(raw, token)
  // Hold a trailing prefix of the ephemeral token until the next chunk arrives so a split token cannot leak.
  let hold = 0
  if (token.length > 1) {
    const maxLen = Math.min(token.length - 1, clean.length)
    for (let len = maxLen; len >= 1; len--) {
      if (token.startsWith(clean.slice(clean.length - len))) {
        hold = len
        break
      }
    }
  }
  if (hold > 0) {
    return { safe: clean.slice(0, clean.length - hold), pending: clean.slice(clean.length - hold) }
  }
  return { safe: clean, pending: '' }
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
