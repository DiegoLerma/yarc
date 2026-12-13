import { redactSecretToken, type AiChatSecurityMode, type AiChatUsage } from '../../shared/ai-chat.ts'

export const CLAUDE_PANEL_MCP_NAME = 'yarc_panel'

export function isAllowedYarcTool(name: string): boolean {
  return name.startsWith(`mcp__${CLAUDE_PANEL_MCP_NAME}__`)
}

export function unexpectedInitTools(tools: unknown, mode: AiChatSecurityMode, hasMcp = true): string[] {
  if (mode !== 'browser-only') return []
  if (!Array.isArray(tools)) return ['<missing-tool-list>']
  const unexpected: string[] = []
  for (const entry of tools) {
    if (typeof entry !== 'string') unexpected.push(String(entry))
    else if (!hasMcp || !isAllowedYarcTool(entry)) unexpected.push(entry)
  }
  return unexpected
}

export interface ParsedClaudeLine {
  kind:
    | 'init'
    | 'messageStart'
    | 'delta'
    | 'thinking'
    | 'toolStart'
    | 'toolInputDelta'
    | 'toolStop'
    | 'toolResult'
    | 'assistantSnapshot'
    | 'controlRequest'
    | 'notice'
    | 'done'
    | 'ignore'
  sessionId?: string
  tools?: unknown
  model?: string
  text?: string
  index?: number
  toolId?: string
  toolName?: string
  toolInput?: string
  toolOutput?: string
  isError?: boolean
  subtype?: string
  requestId?: string
  toolUseId?: string
  input?: Record<string, unknown>
  usage?: AiChatUsage
  error?: string
  snapshotBlocks?: { kind: 'text' | 'thinking' | 'tool_use'; text?: string; toolId?: string; toolName?: string; toolInput?: string }[]
}

function summarizeToolResult(content: unknown, secretToken?: string): string | undefined {
  if (typeof content === 'string') return redactSecretToken(content, secretToken).slice(0, 320)
  if (Array.isArray(content)) {
    const texts = content
      .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).text === 'string')
      .map((entry) => String(entry.text))
    if (texts.length) return redactSecretToken(texts.join('\n'), secretToken).slice(0, 320)
  }
  return undefined
}

/** One `user` message can carry multiple parallel `tool_result` blocks, so one NDJSON line maps to an array of events. */
export function parseClaudeStreamEvents(line: string, secretToken?: string): ParsedClaudeLine[] {
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch {
    return []
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
  const msg = raw as Record<string, unknown>

  if (msg.type === 'system' && msg.subtype === 'init') {
    return [
      {
        kind: 'init',
        sessionId: typeof msg.session_id === 'string' ? msg.session_id : undefined,
        tools: msg.tools,
        model: typeof msg.model === 'string' ? msg.model : undefined
      }
    ]
  }

  if (msg.type === 'rate_limit_event') {
    const info = msg.rate_limit_info && typeof msg.rate_limit_info === 'object' ? (msg.rate_limit_info as Record<string, unknown>) : undefined
    const status = typeof info?.status === 'string' ? info.status : undefined
    if (status && status !== 'allowed') {
      return [{ kind: 'notice', text: 'Claude Code reached a temporary usage limit; waiting for availability…' }]
    }
    return []
  }

  if (msg.type === 'stream_event' && msg.event && typeof msg.event === 'object') {
    const streamEvent = msg.event as Record<string, unknown>
    const index = typeof streamEvent.index === 'number' ? streamEvent.index : undefined
    if (streamEvent.type === 'message_start') return [{ kind: 'messageStart' }]
    if (streamEvent.type === 'content_block_start' && streamEvent.content_block && typeof streamEvent.content_block === 'object') {
      const block = streamEvent.content_block as Record<string, unknown>
      if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        return [{ kind: 'toolStart', toolId: block.id, toolName: block.name, index }]
      }
      return []
    }
    if (streamEvent.type === 'content_block_stop' && index !== undefined) return [{ kind: 'toolStop', index }]
    if (streamEvent.type === 'content_block_delta' && streamEvent.delta && typeof streamEvent.delta === 'object') {
      const delta = streamEvent.delta as Record<string, unknown>
      if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
        return [{ kind: 'delta', text: delta.text, index }]
      }
      if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
        return [{ kind: 'thinking', text: delta.thinking, index }]
      }
      if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string' && delta.partial_json) {
        return [{ kind: 'toolInputDelta', text: delta.partial_json, index }]
      }
    }
    return []
  }

  if (msg.type === 'assistant' && msg.message && typeof msg.message === 'object') {
    const content = (msg.message as Record<string, unknown>).content
    if (!Array.isArray(content)) return []
    const snapshotBlocks: NonNullable<ParsedClaudeLine['snapshotBlocks']> = []
    for (const raw of content) {
      if (!raw || typeof raw !== 'object') continue
      const block = raw as Record<string, unknown>
      if (block.type === 'text' && typeof block.text === 'string' && block.text) {
        snapshotBlocks.push({ kind: 'text', text: block.text })
      } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
        snapshotBlocks.push({ kind: 'thinking', text: block.thinking })
      } else if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        const toolInput = block.input && typeof block.input === 'object' ? redactSecretToken(JSON.stringify(block.input), secretToken).slice(0, 320) : undefined
        snapshotBlocks.push({ kind: 'tool_use', toolId: block.id, toolName: block.name, toolInput })
      }
    }
    return snapshotBlocks.length ? [{ kind: 'assistantSnapshot', snapshotBlocks }] : []
  }

  if (msg.type === 'user' && msg.message && typeof msg.message === 'object') {
    const content = (msg.message as Record<string, unknown>).content
    if (!Array.isArray(content)) return []
    const results: ParsedClaudeLine[] = []
    for (const entry of content) {
      if (!entry || typeof entry !== 'object') continue
      const resultBlock = entry as Record<string, unknown>
      if (resultBlock.type === 'tool_result' && typeof resultBlock.tool_use_id === 'string') {
        results.push({
          kind: 'toolResult',
          toolId: resultBlock.tool_use_id,
          isError: !!resultBlock.is_error,
          toolOutput: summarizeToolResult(resultBlock.content, secretToken)
        })
      }
    }
    return results
  }

  if (msg.type === 'control_request' && typeof msg.request_id === 'string' && msg.request_id) {
    const request = msg.request && typeof msg.request === 'object' && !Array.isArray(msg.request) ? (msg.request as Record<string, unknown>) : undefined
    const isToolPerm = request?.subtype === 'can_use_tool' && typeof request.tool_name === 'string' && !!request.tool_name.trim()
    return [
      {
        kind: 'controlRequest',
        requestId: msg.request_id,
        toolUseId: isToolPerm && typeof request.tool_use_id === 'string' && request.tool_use_id ? request.tool_use_id : undefined,
        toolName: isToolPerm ? (request.tool_name as string) : undefined,
        input: isToolPerm && request.input && typeof request.input === 'object' && !Array.isArray(request.input) ? (request.input as Record<string, unknown>) : {}
      }
    ]
  }

  if (msg.type === 'result') {
    const rawUsage = msg.usage && typeof msg.usage === 'object' ? (msg.usage as Record<string, unknown>) : undefined
    const usage: AiChatUsage = {
      durationMs: typeof msg.duration_ms === 'number' ? msg.duration_ms : undefined,
      inputTokens: typeof rawUsage?.input_tokens === 'number' ? rawUsage.input_tokens : undefined,
      outputTokens: typeof rawUsage?.output_tokens === 'number' ? rawUsage.output_tokens : undefined
    }
    const subtype = typeof msg.subtype === 'string' ? msg.subtype : undefined
    const errText = msg.is_error ? (typeof msg.result === 'string' ? msg.result : 'Claude Code returned an error.') : undefined
    return [{ kind: 'done', text: typeof msg.result === 'string' ? msg.result : undefined, isError: !!msg.is_error, subtype, error: errText, usage }]
  }

  return []
}
