import { isSafeAiChatModelId, redactSecretToken, type AiChatEffort, type AiChatUsage } from '../../shared/ai-chat.ts'

export const CLAUDE_MCP_SERVER_NAME = 'yarc_assistant'

export const CLAUDE_REQUIRED_FLAGS = [
  '-p',
  '--verbose',
  '--input-format',
  '--output-format',
  '--include-partial-messages',
  '--no-session-persistence',
  '--restricted',
  '--tools',
  '--strict-mcp-config',
  '--disable-slash-commands',
  '--permission-mode',
  '--permission-prompts',
  '--effort',
  '--mcp-config',
  '--allowedTools',
  '--model',
  '--append-system-prompt'
] as const

// Collect only flags declared at the left margin of an option row (never incidental mentions in descriptions).
function declaredHelpFlags(helpText: string): Set<string> {
  const found = new Set<string>()
  for (const line of helpText.split(/\r?\n/)) {
    const match = /^ {1,4}((?:--?[A-Za-z][A-Za-z0-9-]*)(?:,\s*--?[A-Za-z][A-Za-z0-9-]*)*)(?=\s|$)/.exec(line)
    if (!match) continue
    for (const token of match[1].split(',')) found.add(token.trim())
  }
  return found
}

export function validateClaudeHelp(helpText: string): string[] {
  const declared = declaredHelpFlags(helpText)
  return CLAUDE_REQUIRED_FLAGS.filter((flag) => !declared.has(flag))
}

export function isAllowedYarcTool(name: string): boolean {
  return name.startsWith(`mcp__${CLAUDE_MCP_SERVER_NAME}__`)
}

export function claudeBaseArgs(): string[] {
  return [
    '-p',
    '--verbose',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--restricted',
    '--tools',
    '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-session-persistence'
  ]
}

// Pass only an env-var reference in `--mcp-config` so the ephemeral MCP token stays in memory and never touches disk or argv.
export function claudeMcpConfig(url: string): string {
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
  return JSON.stringify({
    mcpServers: {
      [CLAUDE_MCP_SERVER_NAME]: {
        type: 'http',
        url: parsed.href,
        headers: { Authorization: 'Bearer ${YARC_MCP_TOKEN}' }
      }
    }
  })
}

export function claudeControlDenyResponse(requestId: string): object {
  return {
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: requestId,
      response: { behavior: 'deny', message: 'Denied by YARC browser-only security policy.' }
    }
  }
}

export function claudeArgs(options: { effort?: AiChatEffort; model: string; instructions?: string }, inlineMcpConfig?: string): string[] {
  const args: string[] = [
    ...claudeBaseArgs(),
    '--include-partial-messages',
    '--permission-mode',
    'manual',
    '--permission-prompts',
    'none'
  ]
  if (options.effort) {
    args.push('--effort', options.effort)
  }
  if (inlineMcpConfig) {
    args.push('--mcp-config', inlineMcpConfig, '--allowedTools', `mcp__${CLAUDE_MCP_SERVER_NAME}__*`)
  }
  if (options.model && options.model !== 'default') {
    if (!isSafeAiChatModelId(options.model)) throw new Error('Invalid Claude model identifier.')
    args.push('--model', options.model)
  }
  if (options.instructions) {
    args.push('--append-system-prompt', options.instructions)
  }
  return args
}

export function translateClaudeError(message: string): string | undefined {
  if (/unknown option|unrecognized option/i.test(message)) {
    return 'Your installed Claude Code CLI does not support a required flag. Update Claude Code and try again.'
  }
  if (/not logged in|please run \/login|claude auth login|failed to authenticate|authentication[_\s-]?(?:error|failed)|invalid\s+api\s+key|\b401\b/i.test(message)) {
    return 'Sign in with `claude auth login` (or configure your API key or cloud provider) in your terminal and try again.'
  }
  if (/rate.?limit|overloaded|\b429\b/i.test(message)) {
    return 'Claude Code reached a temporary usage limit. Please try again in a moment.'
  }
  return undefined
}

export function claudeExitHint(cleanStderr: string, code: number | null, signal: NodeJS.Signals | null = null): string | undefined {
  if (code === 0 && !signal) return undefined
  const fallback = signal ? `Claude Code was terminated by signal ${signal}.` : `Claude Code exited unexpectedly (code ${code ?? 'unknown'}).`
  return translateClaudeError(cleanStderr) ?? (cleanStderr.trim().split('\n').slice(-2).join(' ') || fallback)
}

export function unexpectedInitTools(tools: unknown, hasMcp = true): string[] {
  if (!Array.isArray(tools)) return ['<missing-tool-list>']
  const unexpected: string[] = []
  for (const entry of tools) {
    if (typeof entry !== 'string') unexpected.push('<non-string-tool>')
    else if (!hasMcp || !isAllowedYarcTool(entry)) unexpected.push(entry)
  }
  return unexpected
}

export function initIsolationError(
  tools: unknown,
  mcpServers: { name: string; status: string }[] | undefined,
  hasMcp: boolean
): string | undefined {
  const forbidden = unexpectedInitTools(tools, hasMcp)
  if (forbidden.length) {
    return `Isolation check failed: Claude loaded unexpected tools (${forbidden.slice(0, 4).join(', ')}).`
  }
  if (hasMcp) {
    const panelServer = mcpServers?.find((entry) => entry.name === CLAUDE_MCP_SERVER_NAME)
    if (panelServer?.status !== 'connected' || (Array.isArray(tools) && tools.length === 0)) {
      return 'Could not connect Claude Code to YARC’s browser tools.'
    }
  }
  return undefined
}

export interface ParsedClaudeLine {
  kind:
    | 'init'
    | 'messageStart'
    | 'delta'
    | 'thinking'
    | 'toolStart'
    | 'toolResult'
    | 'assistantSnapshot'
    | 'controlRequest'
    | 'notice'
    | 'done'
  tools?: unknown
  mcpServers?: { name: string; status: string }[]
  model?: string
  text?: string
  index?: number
  toolId?: string
  toolName?: string
  toolOutput?: string
  isError?: boolean
  requestId?: string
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

// One `user` message carries all parallel `tool_result` blocks, so a single NDJSON line can yield multiple events.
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
    const mcpServers = Array.isArray(msg.mcp_servers)
      ? msg.mcp_servers
          .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object' && !Array.isArray(entry))
          .filter((entry) => typeof entry.name === 'string' && typeof entry.status === 'string')
          .map((entry) => ({ name: entry.name as string, status: entry.status as string }))
      : undefined
    return [
      {
        kind: 'init',
        tools: msg.tools,
        mcpServers,
        model: typeof msg.model === 'string' ? msg.model : undefined
      }
    ]
  }

  if (msg.type === 'rate_limit_event') {
    const info = msg.rate_limit_info && typeof msg.rate_limit_info === 'object' ? (msg.rate_limit_info as Record<string, unknown>) : undefined
    if (info?.status === 'rejected') {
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
    if (streamEvent.type === 'content_block_delta' && streamEvent.delta && typeof streamEvent.delta === 'object') {
      const delta = streamEvent.delta as Record<string, unknown>
      if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
        return [{ kind: 'delta', text: delta.text, index }]
      }
      if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
        return [{ kind: 'thinking', text: delta.thinking, index }]
      }
    }
    return []
  }

  if (msg.type === 'assistant' && msg.message && typeof msg.message === 'object') {
    const content = (msg.message as Record<string, unknown>).content
    if (!Array.isArray(content)) return []
    const snapshotBlocks: NonNullable<ParsedClaudeLine['snapshotBlocks']> = []
    for (const rawBlock of content) {
      if (!rawBlock || typeof rawBlock !== 'object') continue
      const block = rawBlock as Record<string, unknown>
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
    return [{ kind: 'controlRequest', requestId: msg.request_id }]
  }

  if (msg.type === 'result') {
    const rawUsage = msg.usage && typeof msg.usage === 'object' ? (msg.usage as Record<string, unknown>) : undefined
    const usage: AiChatUsage = {
      durationMs: typeof msg.duration_ms === 'number' ? msg.duration_ms : undefined,
      inputTokens: typeof rawUsage?.input_tokens === 'number' ? rawUsage.input_tokens : undefined,
      outputTokens: typeof rawUsage?.output_tokens === 'number' ? rawUsage.output_tokens : undefined
    }
    const subtype = typeof msg.subtype === 'string' ? msg.subtype : undefined
    const isError = !!msg.is_error || !!subtype?.startsWith('error_')
    const resultText = typeof msg.result === 'string' && msg.result.trim() ? msg.result : undefined
    const firstListError = Array.isArray(msg.errors)
      ? msg.errors
          .map((entry) => {
            if (typeof entry === 'string') return entry.trim()
            if (entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).message === 'string') {
              return String((entry as Record<string, unknown>).message).trim()
            }
            return ''
          })
          .find(Boolean)
      : undefined
    const errText = isError ? resultText ?? firstListError ?? 'Claude Code returned an error.' : undefined
    return [{ kind: 'done', text: resultText, isError, error: errText, usage }]
  }

  return []
}
