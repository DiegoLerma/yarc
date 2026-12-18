import type { AiChatUsage } from '../../shared/ai-chat.ts'
import type { AiChatSpawnOptions } from './ai-chat-runner.ts'

export type CodexApprovalKind = 'decision' | 'elicitation' | 'permissions'

export type ParsedCodexRpc =
  | { kind: 'response'; id: number | string; result?: Record<string, unknown>; error?: string }
  | {
      kind: 'serverRequest'
      id: number | string
      method: string
      approvalKind: CodexApprovalKind
      toolName: string
      summary: string
      mcpServer?: string
      requestedPermissions?: Record<string, unknown>
    }
  | { kind: 'unknownRequest'; id: number | string; method: string }
  | { kind: 'turnStarted'; turnId: string }
  | { kind: 'agentDelta'; itemId: string; delta: string }
  | { kind: 'reasoningDelta'; itemId: string; delta: string }
  | { kind: 'tool'; toolId: string; toolName: string; toolStatus: 'running' | 'done' | 'error'; toolInput?: string; toolOutput?: string }
  | { kind: 'agentCompleted'; itemId: string; text: string }
  | { kind: 'reasoningCompleted'; itemId: string; text: string }
  | { kind: 'tokenUsage'; usage: AiChatUsage }
  | { kind: 'turnCompleted'; status: 'completed' | 'interrupted' | 'failed'; durationMs?: number; error?: string }
  | { kind: 'notice'; text: string }
  | { kind: 'error'; text: string }
  | { kind: 'ignore' }

export const CODEX_PANEL_MCP_NAME = 'yarc_panel'

const BROWSER_ONLY_DISABLED_FEATURES = [
  'shell_tool',
  'unified_exec',
  'apps',
  'plugins',
  'computer_use',
  'browser_use',
  'multi_agent',
  'view_image'
] as const

/** Builds `codex app-server` CLI arguments ensuring user-controlled approvals and strict browser-only tool stripping. */
export function codexSpawnArgs(options: Pick<AiChatSpawnOptions, 'mode' | 'mcp'>): string[] {
  const args = ['app-server', '--stdio', '-c', 'approvals_reviewer="user"']
  if (options.mode === 'browser-only') {
    args.push('-c', 'web_search="disabled"')
    for (const feature of BROWSER_ONLY_DISABLED_FEATURES) args.push('--disable', feature)
  }
  if (options.mcp) {
    args.push(
      '-c',
      `mcp_servers.${CODEX_PANEL_MCP_NAME}.enabled=true`,
      '-c',
      `mcp_servers.${CODEX_PANEL_MCP_NAME}.url=${JSON.stringify(options.mcp.url)}`,
      '-c',
      `mcp_servers.${CODEX_PANEL_MCP_NAME}.bearer_token_env_var="YARC_MCP_TOKEN"`
    )
  }
  return args
}

/** Builds `thread/start` params for `codex app-server`, disabling every inherited MCP server (including any user-configured `yarc`) in browser-only mode. */
export function codexThreadStartParams(
  options: Pick<AiChatSpawnOptions, 'cwd' | 'mode' | 'model' | 'systemPrompt' | 'mcp'>,
  inheritedMcpNames: string[] = []
): Record<string, unknown> {
  const params: Record<string, unknown> = {
    cwd: options.cwd,
    sandbox: options.mode === 'browser-only' ? 'read-only' : 'workspace-write',
    approvalPolicy: 'untrusted',
    approvalsReviewer: 'user',
    ephemeral: true
  }
  if (options.mode === 'browser-only') {
    const hasPanelMcp = !!options.mcp
    const disabledMcps: Record<string, boolean> = {}
    for (const name of inheritedMcpNames) {
      if (name && (!hasPanelMcp || name !== CODEX_PANEL_MCP_NAME)) disabledMcps[`mcp_servers.${name}.enabled`] = false
    }
    if (Object.keys(disabledMcps).length) params.config = disabledMcps
  }
  if (options.systemPrompt) params.developerInstructions = options.systemPrompt
  if (options.model && options.model !== 'default') params.model = options.model
  return params
}

function summarizeCodexItem(
  item: Record<string, unknown>,
  isStarted: boolean
): { toolId: string; toolName: string; toolStatus: 'running' | 'done' | 'error'; toolInput?: string; toolOutput?: string } | undefined {
  const itemType = String(item.type ?? '')
  const toolId = String(item.id ?? 'codex-tool')
  const statusRaw = String(item.status ?? '')
  if (itemType === 'mcpToolCall' || itemType === 'mcp_tool_call') {
    const toolName = String(item.tool ?? item.name ?? 'mcp')
    const failed = statusRaw === 'failed' || !!item.error
    const toolStatus = isStarted ? 'running' : failed ? 'error' : 'done'
    const toolInput = item.arguments ? JSON.stringify(item.arguments).slice(0, 320) : undefined
    const errObj = item.error && typeof item.error === 'object' ? (item.error as Record<string, unknown>) : undefined
    const toolOutput = item.result
      ? JSON.stringify(item.result).slice(0, 320)
      : errObj?.message
        ? String(errObj.message).slice(0, 320)
        : item.error
          ? String(item.error).slice(0, 320)
          : undefined
    return { toolId, toolName, toolStatus, toolInput, toolOutput }
  }
  if (itemType === 'commandExecution' || itemType === 'command_execution') {
    const failed = statusRaw === 'failed' || statusRaw === 'declined' || (typeof item.exitCode === 'number' && item.exitCode !== 0)
    const toolStatus = isStarted ? 'running' : failed ? 'error' : 'done'
    const toolInput = typeof item.command === 'string' ? item.command.slice(0, 320) : undefined
    const toolOutput = typeof item.aggregatedOutput === 'string' && item.aggregatedOutput ? item.aggregatedOutput.slice(0, 320) : undefined
    return { toolId, toolName: 'Bash', toolStatus, toolInput, toolOutput }
  }
  if (itemType === 'fileChange' || itemType === 'file_change') {
    const failed = statusRaw === 'failed' || statusRaw === 'declined'
    const toolStatus = isStarted ? 'running' : failed ? 'error' : 'done'
    const changes = Array.isArray(item.changes) ? item.changes : []
    const paths = changes
      .map((entry) => (entry && typeof entry === 'object' ? String((entry as Record<string, unknown>).path ?? '') : ''))
      .filter(Boolean)
      .slice(0, 5)
    return { toolId, toolName: 'Edit', toolStatus, toolInput: paths.length ? paths.join(', ') : undefined }
  }
  return undefined
}

/** Parses one JSON-RPC 2.0 line from `codex app-server --stdio`. */
export function parseCodexAppServerLine(line: string): ParsedCodexRpc {
  let msg: Record<string, unknown>
  try {
    msg = JSON.parse(line) as Record<string, unknown>
  } catch {
    return { kind: 'ignore' }
  }

  const hasId = typeof msg.id === 'number' || typeof msg.id === 'string'
  const method = typeof msg.method === 'string' ? msg.method : undefined

  if (hasId && !method) {
    const errObj = msg.error && typeof msg.error === 'object' ? (msg.error as Record<string, unknown>) : undefined
    const error = errObj ? String(errObj.message ?? 'Codex app-server returned an error.') : undefined
    const result = msg.result && typeof msg.result === 'object' ? (msg.result as Record<string, unknown>) : undefined
    return { kind: 'response', id: msg.id as number | string, result, error }
  }

  if (hasId && method) {
    const params = msg.params && typeof msg.params === 'object' ? (msg.params as Record<string, unknown>) : {}
    if (method === 'item/commandExecution/requestApproval') {
      const cmd = typeof params.command === 'string' ? params.command : Array.isArray(params.command) ? params.command.join(' ') : 'Run local command'
      return { kind: 'serverRequest', id: msg.id as number | string, method, approvalKind: 'decision', toolName: 'Bash', summary: cmd.slice(0, 220) }
    }
    if (method === 'item/fileChange/requestApproval') {
      const reason = typeof params.reason === 'string' ? params.reason : 'Modify local files'
      return { kind: 'serverRequest', id: msg.id as number | string, method, approvalKind: 'decision', toolName: 'Edit', summary: reason.slice(0, 220) }
    }
    if (method === 'item/permissions/requestApproval') {
      const reason = typeof params.reason === 'string' ? params.reason : 'Additional system permissions'
      const requestedPermissions = params.permissions && typeof params.permissions === 'object' ? (params.permissions as Record<string, unknown>) : {}
      return {
        kind: 'serverRequest',
        id: msg.id as number | string,
        method,
        approvalKind: 'permissions',
        toolName: 'Permissions',
        summary: reason.slice(0, 220),
        requestedPermissions
      }
    }
    if (method === 'mcpServer/elicitation/request') {
      const serverName = typeof params.serverName === 'string' ? params.serverName : 'mcp'
      const message = typeof params.message === 'string' ? params.message : `Action on MCP server ${serverName}`
      return {
        kind: 'serverRequest',
        id: msg.id as number | string,
        method,
        approvalKind: 'elicitation',
        toolName: serverName,
        summary: message.slice(0, 220),
        mcpServer: serverName
      }
    }
    return { kind: 'unknownRequest', id: msg.id as number | string, method }
  }

  if (!method) return { kind: 'ignore' }
  const params = msg.params && typeof msg.params === 'object' ? (msg.params as Record<string, unknown>) : {}

  if (method === 'turn/started') {
    const turn = params.turn && typeof params.turn === 'object' ? (params.turn as Record<string, unknown>) : undefined
    if (typeof turn?.id === 'string') return { kind: 'turnStarted', turnId: turn.id }
    return { kind: 'ignore' }
  }

  if (method === 'item/agentMessage/delta' && typeof params.delta === 'string' && params.delta) {
    return { kind: 'agentDelta', itemId: String(params.itemId ?? 'codex-msg'), delta: params.delta }
  }

  if ((method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') && typeof params.delta === 'string' && params.delta) {
    return { kind: 'reasoningDelta', itemId: String(params.itemId ?? 'codex-reason'), delta: params.delta }
  }

  if (method === 'item/started' || method === 'item/completed') {
    const item = params.item && typeof params.item === 'object' ? (params.item as Record<string, unknown>) : undefined
    if (!item) return { kind: 'ignore' }
    const isStarted = method === 'item/started'
    const tool = summarizeCodexItem(item, isStarted)
    if (tool) return { kind: 'tool', ...tool }
    if (!isStarted) {
      const itemType = String(item.type ?? '')
      const itemId = String(item.id ?? 'codex-item')
      if (itemType === 'agentMessage' && typeof item.text === 'string' && item.text) {
        return { kind: 'agentCompleted', itemId, text: item.text }
      }
      if (itemType === 'reasoning') {
        const parts = [...(Array.isArray(item.summary) ? item.summary : []), ...(Array.isArray(item.content) ? item.content : [])]
          .filter((entry): entry is string => typeof entry === 'string' && !!entry.trim())
        if (parts.length) return { kind: 'reasoningCompleted', itemId, text: parts.join('\n') }
      }
    }
    return { kind: 'ignore' }
  }

  if (method === 'thread/tokenUsage/updated') {
    const tokenUsage = params.tokenUsage && typeof params.tokenUsage === 'object' ? (params.tokenUsage as Record<string, unknown>) : undefined
    const last = tokenUsage?.last && typeof tokenUsage.last === 'object' ? (tokenUsage.last as Record<string, unknown>) : undefined
    const total = tokenUsage?.total && typeof tokenUsage.total === 'object' ? (tokenUsage.total as Record<string, unknown>) : undefined
    const source = last ?? total
    if (source) {
      const inputTokens = typeof source.inputTokens === 'number' ? source.inputTokens : undefined
      const outputTokens = typeof source.outputTokens === 'number' ? source.outputTokens : undefined
      return { kind: 'tokenUsage', usage: { inputTokens, outputTokens } }
    }
    return { kind: 'ignore' }
  }

  if (method === 'turn/completed') {
    const turn = params.turn && typeof params.turn === 'object' ? (params.turn as Record<string, unknown>) : {}
    const rawStatus = String(turn.status ?? 'completed')
    const status = rawStatus === 'interrupted' ? 'interrupted' : rawStatus === 'failed' ? 'failed' : 'completed'
    const errObj = turn.error && typeof turn.error === 'object' ? (turn.error as Record<string, unknown>) : undefined
    const error = typeof errObj?.message === 'string' ? errObj.message : undefined
    const durationMs = typeof turn.durationMs === 'number' ? turn.durationMs : undefined
    return { kind: 'turnCompleted', status, durationMs, error }
  }

  if (method === 'error') {
    const errObj = params.error && typeof params.error === 'object' ? (params.error as Record<string, unknown>) : undefined
    const text = typeof errObj?.message === 'string' ? errObj.message : typeof params.message === 'string' ? params.message : 'Codex returned an error.'
    if (params.willRetry === true) return { kind: 'notice', text }
    return { kind: 'error', text }
  }

  if (method === 'warning' && typeof params.message === 'string' && params.message) {
    return { kind: 'notice', text: params.message }
  }

  return { kind: 'ignore' }
}
