export type AiChatProvider = 'claude' | 'codex'
export type AiChatSecurityMode = 'browser-only' | 'full-access'
export type AiChatIsolationLevel = 'verified' | 'partial'
export type AiChatEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface AiChatModelOption {
  id: string
  label: string
  hint?: string
}

export interface AiChatProviderInfo {
  id: AiChatProvider
  label: string
  available: boolean
  /** Full resolved executable path that YARC will start for this CLI. */
  binaryPath?: string
  detail?: string
  isolation: AiChatIsolationLevel
  models: AiChatModelOption[]
  efforts: AiChatEffort[]
}

export interface AiChatToolEvent {
  id: string
  name: string
  status: 'running' | 'done' | 'error'
  input?: string
  output?: string
  screenshot?: string
}

export interface AiChatUsage {
  model?: string
  durationMs?: number
  inputTokens?: number
  outputTokens?: number
}

export interface AiChatPermissionRequest {
  id: string
  kind?: 'tool' | 'act-upgrade' | 'page-approval'
  provider: AiChatProvider
  toolName: string
  summary: string
  spaceName?: string
  site?: string
  sensitive?: boolean
}

export const PROVIDER_MODELS: Record<AiChatProvider, AiChatModelOption[]> = {
  claude: [
    { id: 'opus', label: 'Claude Opus 5.5', hint: 'Strongest reasoning and synthesis' },
    { id: 'sonnet', label: 'Claude Sonnet 5.5', hint: 'Balanced for everyday browsing' },
    { id: 'fable', label: 'Claude Fable 5.2', hint: 'Advanced reasoning' },
    { id: 'haiku', label: 'Claude Haiku 5.5', hint: 'Fast and lightweight' }
  ],
  codex: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', hint: 'Complex tasks' },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', hint: 'Fast and versatile' },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', hint: 'Steady and accurate' },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna', hint: 'Compact and fast' }
  ]
}

export const DEFAULT_PROVIDER_MODEL: Record<AiChatProvider, string> = {
  claude: 'opus',
  codex: 'gpt-6.2-sol'
}

export function normalizeAiChatModel(provider: AiChatProvider, model?: string): string {
  if (model && PROVIDER_MODELS[provider].some((entry) => entry.id === model)) return model
  return DEFAULT_PROVIDER_MODEL[provider]
}

export const PROVIDER_EFFORTS: Record<AiChatProvider, AiChatEffort[]> = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high', 'xhigh', 'max']
}

/** Strips Bearer headers and any literal ephemeral MCP token from diagnostics before surfacing them. */
export function redactSecretToken(text: string, token?: string): string {
  let clean = text.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
  if (token) clean = clean.split(token).join('[redacted]')
  return clean
}

/** Splits `raw` into a safely redacted prefix that cannot change with future chunks and a minimal trailing `pending` tail to hold until more input or flush. */
function splitStreamingRedaction(raw: string, token?: string): { safe: string; pending: string } {
  const openBearer = raw.match(/bearer\s+[A-Za-z0-9._~+/-]+=*$/i)
  if (openBearer) {
    return { safe: redactSecretToken(raw.slice(0, raw.length - openBearer[0].length), token), pending: 'Bearer x' }
  }
  const clean = redactSecretToken(raw, token)
  let hold = 0
  const bearerTail = clean.match(/bearer(?:\s+)?$/i)
  if (bearerTail) hold = Math.max(hold, bearerTail[0].length)
  else {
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
  return hold > 0 ? { safe: clean.slice(0, clean.length - hold), pending: clean.slice(clean.length - hold) } : { safe: clean, pending: '' }
}

/** Redacts incremental streaming text while holding back any trailing prefix that could complete a token or `Bearer` header in a later chunk. */
export function redactStreamingText(raw: string, token?: string): string {
  return splitStreamingRedaction(raw, token).safe
}

/** Per-block incremental secret redactor so tokens or `Bearer` headers split across streaming deltas never leak before block completion. */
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

/** Drops an incomplete head-truncated line before redacting so a token split across the buffer cap cannot leak its suffix. */
export function redactStderrTail(raw: string, truncated: boolean, token?: string): string {
  let text = raw
  if (truncated) {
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

export function redactPermissionRequest(request: AiChatPermissionRequest, token?: string): AiChatPermissionRequest {
  return {
    ...request,
    id: redactSecretToken(request.id, token),
    toolName: redactSecretToken(request.toolName, token),
    summary: redactSecretToken(request.summary, token)
  }
}

export function redactUsage(usage: AiChatUsage | undefined, token?: string): AiChatUsage | undefined {
  if (!usage) return undefined
  return usage.model !== undefined ? { ...usage, model: redactSecretToken(usage.model, token) } : usage
}
