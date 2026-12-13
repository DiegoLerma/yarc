import { redactSecretToken, type AiChatUsage } from '../../shared/ai-chat.ts'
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
      itemId?: string
      scopeUnknown?: boolean
      scopeInvalid?: boolean
      fileChangesFingerprint?: string
      grantRoot?: string
      threadId?: string
      turnId?: string
      mcpServer?: string
      requestedPermissions?: Record<string, unknown>
    }
  | { kind: 'unknownRequest'; id: number | string; method: string }
  | { kind: 'turnStarted'; threadId?: string; turnId: string }
  | { kind: 'agentDelta'; threadId?: string; turnId?: string; itemId: string; delta: string }
  | { kind: 'reasoningDelta'; threadId?: string; turnId?: string; itemId: string; delta: string }
  | { kind: 'tool'; threadId?: string; turnId?: string; toolId: string; toolName: string; toolStatus: 'running' | 'done' | 'error'; toolInput?: string; toolOutput?: string; fileChangesSummary?: string; fileChangesFingerprint?: string; isFileChange?: boolean }
  | { kind: 'fileChangePatchUpdated'; threadId?: string; turnId?: string; itemId: string; fileChangesSummary?: string; fileChangesFingerprint?: string }
  | { kind: 'agentCompleted'; threadId?: string; turnId?: string; itemId: string; text: string }
  | { kind: 'reasoningCompleted'; threadId?: string; turnId?: string; itemId: string; text: string }
  | { kind: 'tokenUsage'; threadId?: string; turnId?: string; usage: AiChatUsage }
  | { kind: 'turnCompleted'; threadId?: string; turnId: string; status: 'completed' | 'interrupted' | 'failed'; durationMs?: number; error?: string }
  | { kind: 'notice'; threadId?: string; turnId?: string; text: string }
  | { kind: 'error'; threadId?: string; turnId?: string; text: string }
  | { kind: 'ignore' }

export const CODEX_PANEL_MCP_NAME = 'yarc_panel'

const BROWSER_ONLY_DISABLED_FEATURES = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'computer_use', 'browser_use', 'multi_agent', 'view_image'] as const

/** Builds `codex app-server` CLI arguments ensuring user-controlled approvals and strict browser-only tool stripping. */
export function codexSpawnArgs(options: Pick<AiChatSpawnOptions, 'mode' | 'mcp'>): string[] {
  const args = ['app-server', '--stdio', '-c', 'approvals_reviewer="user"']
  if (options.mode === 'browser-only') {
    args.push('-c', 'web_search="disabled"', '-c', 'agents.enabled=false')
    for (const feature of BROWSER_ONLY_DISABLED_FEATURES) args.push('--disable', feature)
  }
  if (options.mcp) {
    args.push('-c', `mcp_servers.${CODEX_PANEL_MCP_NAME}.enabled=true`, '-c', `mcp_servers.${CODEX_PANEL_MCP_NAME}.url=${JSON.stringify(options.mcp.url)}`, '-c', `mcp_servers.${CODEX_PANEL_MCP_NAME}.bearer_token_env_var="YARC_MCP_TOKEN"`)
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

function formatFileChanges(changes: unknown[]): { summary: string; fingerprint: string; hasInvalid: boolean } {
  const parts: string[] = []
  const tuples: [string, string, string | null][] = []
  let hasInvalid = false
  for (const entry of changes) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      hasInvalid = true
      continue
    }
    const rec = entry as Record<string, unknown>
    const rawPath = typeof rec.path === 'string' && rec.path.trim() ? rec.path : undefined
    if (!rawPath) {
      hasInvalid = true
      continue
    }
    const rawKind = rec.kind
    let label = 'change'
    let movePath: string | null = null
    if (typeof rawKind === 'string' && rawKind.trim()) label = rawKind
    else if (rawKind && typeof rawKind === 'object') {
      const kindObj = rawKind as Record<string, unknown>
      label = typeof kindObj.type === 'string' && kindObj.type ? kindObj.type : 'change'
      if (typeof kindObj.move_path === 'string' && kindObj.move_path.trim()) movePath = kindObj.move_path
    }
    tuples.push([label, rawPath, movePath])
    parts.push(movePath ? `${label}: ${JSON.stringify(rawPath)} -> ${JSON.stringify(movePath)}` : `${label}: ${JSON.stringify(rawPath)}`)
  }
  return { summary: parts.join(', '), fingerprint: JSON.stringify(tuples), hasInvalid }
}

function summarizeCodexItem(
  item: Record<string, unknown>,
  isStarted: boolean,
  secretToken?: string
): { toolId: string; toolName: string; toolStatus: 'running' | 'done' | 'error'; toolInput?: string; toolOutput?: string; fileChangesSummary?: string; fileChangesFingerprint?: string; isFileChange?: boolean } | undefined {
  const clean = (value: string) => redactSecretToken(value, secretToken).slice(0, 320)
  const itemType = String(item.type ?? '')
  const toolId = String(item.id ?? 'codex-tool')
  const statusRaw = String(item.status ?? '')
  if (itemType === 'mcpToolCall' || itemType === 'mcp_tool_call') {
    const toolName = String(item.tool ?? item.name ?? 'mcp')
    const failed = statusRaw === 'failed' || !!item.error
    const toolStatus = isStarted ? 'running' : failed ? 'error' : 'done'
    const toolInput = item.arguments ? clean(JSON.stringify(item.arguments)) : undefined
    const errObj = item.error && typeof item.error === 'object' ? (item.error as Record<string, unknown>) : undefined
    const toolOutput = item.result ? clean(JSON.stringify(item.result)) : errObj?.message ? clean(String(errObj.message)) : item.error ? clean(String(item.error)) : undefined
    return { toolId, toolName, toolStatus, toolInput, toolOutput }
  }
  if (itemType === 'commandExecution' || itemType === 'command_execution') {
    const failed = statusRaw === 'failed' || statusRaw === 'declined' || (typeof item.exitCode === 'number' && item.exitCode !== 0)
    const toolStatus = isStarted ? 'running' : failed ? 'error' : 'done'
    const toolInput = typeof item.command === 'string' ? clean(item.command) : undefined
    const toolOutput = typeof item.aggregatedOutput === 'string' && item.aggregatedOutput ? clean(item.aggregatedOutput) : undefined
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
    const { summary: fullChanges, fingerprint, hasInvalid } = formatFileChanges(changes)
    return {
      toolId,
      toolName: 'Edit',
      toolStatus,
      toolInput: paths.length ? clean(paths.join(', ')) : undefined,
      fileChangesSummary: !hasInvalid && fullChanges ? redactSecretToken(fullChanges, secretToken) : undefined,
      fileChangesFingerprint: !hasInvalid && fullChanges ? fingerprint : undefined,
      isFileChange: true
    }
  }
  return undefined
}

function isEmptyPermValue(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return !value.trim()
  if (Array.isArray(value)) return value.length === 0 || value.some(isEmptyPermValue)
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    return (
      entries.length === 0 ||
      entries.some(([, val]) => val !== undefined && val !== null && val !== false && isEmptyPermValue(val)) ||
      entries.every(([, val]) => val === undefined || val === null || val === false)
    )
  }
  return false
}

function formatRequestedPermissions(permissions: Record<string, unknown>): { categories: string[]; details: string; hasUnknownEmpty: boolean } {
  const categories: string[] = []
  const details: string[] = []
  let hasUnknownEmpty = false
  const priority = (key: string): number => (key === 'network' ? 0 : key === 'fileSystem' || key === 'filesystem' ? 1 : 2)
  const ordered = Object.entries(permissions).sort(([left], [right]) => priority(left) - priority(right))
  for (const [key, value] of ordered) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'network') {
      if (value === true) { categories.push('network'); details.push('network') }
      else if (typeof value === 'object' && !Array.isArray(value)) {
        const net = value as Record<string, unknown>, entries = Object.entries(net)
        if (entries.length > 0 && entries.every(([k, v]) => k === 'enabled' && (v === false || v === null))) continue
        if (net.enabled === false || net.enabled === null || (net.enabled !== undefined && typeof net.enabled !== 'boolean') || isEmptyPermValue(net)) { hasUnknownEmpty = true; continue }
        categories.push('network')
        const extras = entries
          .filter(([subKey, subVal]) => subKey !== 'enabled' && subVal !== undefined && subVal !== null && subVal !== false)
          .map(([subKey, subVal]) => `${subKey}: ${Array.isArray(subVal) ? subVal.map((entry) => JSON.stringify(entry)).join(', ') : JSON.stringify(subVal)}`)
        details.push(extras.length ? `network (${extras.join('; ')})` : 'network')
      } else if (isEmptyPermValue(value)) hasUnknownEmpty = true
      else { categories.push('network'); details.push(`network: ${JSON.stringify(value)}`) }
      continue
    }
    if ((key === 'fileSystem' || key === 'filesystem') && typeof value === 'object' && !Array.isArray(value)) {
      const fsEntries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => (left === 'write' ? -1 : right === 'write' ? 1 : left === 'read' ? 1 : right === 'read' ? -1 : 0))
      if (!fsEntries.length) { hasUnknownEmpty = true; continue }
      for (const [subKey, subVal] of fsEntries) {
        if (subVal === undefined || subVal === null || subVal === false) continue
        if (Array.isArray(subVal)) {
          if (!subVal.length) { if (subKey !== 'read' && subKey !== 'write') hasUnknownEmpty = true; continue }
          if (subVal.some(isEmptyPermValue)) { hasUnknownEmpty = true; continue }
          categories.push(subKey)
          details.push(`${subKey}: ${subVal.map((entry) => JSON.stringify(entry)).join(', ')}`)
        } else if (isEmptyPermValue(subVal)) hasUnknownEmpty = true
        else { categories.push(subKey); details.push(`${subKey}: ${JSON.stringify(subVal)}`) }
      }
      continue
    }
    if (isEmptyPermValue(value)) { hasUnknownEmpty = true; continue }
    categories.push(key)
    details.push(`${key}: ${JSON.stringify(value)}`)
  }
  return { categories, details: details.join('; '), hasUnknownEmpty }
}

/** Parses one JSON-RPC 2.0 line from `codex app-server --stdio`. */
export function parseCodexAppServerLine(line: string, secretToken?: string): ParsedCodexRpc {
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch {
    return { kind: 'ignore' }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { kind: 'ignore' }
  const msg = raw as Record<string, unknown>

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
    const threadId = typeof params.threadId === 'string' && params.threadId ? params.threadId : undefined
    const turnId = typeof params.turnId === 'string' && params.turnId ? params.turnId : undefined
    const itemId = typeof params.itemId === 'string' && params.itemId ? params.itemId : undefined
    if (method === 'item/commandExecution/requestApproval') {
      const kind = typeof params.kind === 'string' && params.kind && params.kind !== 'command' ? params.kind : undefined
      const hasNetCtx = params.networkApprovalContext !== undefined && params.networkApprovalContext !== null
      const netCtx = hasNetCtx && typeof params.networkApprovalContext === 'object' && !Array.isArray(params.networkApprovalContext) ? (params.networkApprovalContext as Record<string, unknown>) : undefined
      const netHost = typeof netCtx?.host === 'string' && netCtx.host.trim() ? netCtx.host.trim() : undefined
      const netProto = typeof netCtx?.protocol === 'string' && netCtx.protocol.trim() ? netCtx.protocol.trim() : undefined
      const validArrayCmd = Array.isArray(params.command) && params.command.length > 0 && params.command.every((arg): arg is string => typeof arg === 'string') && params.command[0].trim().length > 0
      const cmd = typeof params.command === 'string' && params.command.trim()
        ? params.command.trim()
        : validArrayCmd
          ? `argv: ${JSON.stringify(params.command)}`
          : undefined
      const invalidCmd = params.command !== undefined && params.command !== null && !cmd
      const cwd = typeof params.cwd === 'string' && params.cwd.trim() ? JSON.stringify(params.cwd) : undefined
      let hasUnknownAction = params.commandActions !== undefined && params.commandActions !== null && !Array.isArray(params.commandActions)
      const actions: string[] = []
      if (Array.isArray(params.commandActions)) {
        for (const entry of params.commandActions) {
          const rec = entry && typeof entry === 'object' && !Array.isArray(entry) ? (entry as Record<string, unknown>) : undefined
          const target = rec && ((typeof rec.command === 'string' && rec.command.trim() && rec.command) || (typeof rec.path === 'string' && rec.path.trim() && JSON.stringify(rec.path)))
          if (!target) { hasUnknownAction = true; continue }
          const type = typeof rec.type === 'string' && rec.type.trim() ? rec.type.trim() : 'action'
          actions.push(`${type}: ${target}`)
        }
      }
      const hasAdditionalPerms = params.additionalPermissions !== undefined && params.additionalPermissions !== null
      const rawExtraPerms = hasAdditionalPerms && typeof params.additionalPermissions === 'object' && !Array.isArray(params.additionalPermissions)
        ? (params.additionalPermissions as Record<string, unknown>)
        : undefined
      const extraPerms = rawExtraPerms ? formatRequestedPermissions(rawExtraPerms) : undefined
      const invalidExtraPerms = hasAdditionalPerms && (!extraPerms || extraPerms.hasUnknownEmpty || extraPerms.categories.length === 0)
      const reason = typeof params.reason === 'string' && params.reason.trim() ? redactSecretToken(params.reason.trim(), secretToken).slice(0, 220) : undefined
      const scopeParts: string[] = []
      if (netHost) scopeParts.push(`network: ${netProto ? `${netProto}://` : ''}${netHost}`)
      if (extraPerms?.categories.length) scopeParts.push(`[${extraPerms.categories.join(', ')}] ${extraPerms.details}`)
      if (cmd) scopeParts.push(kind ? `[${kind}] ${cmd}` : cmd)
      else if (actions.length) scopeParts.push(actions.join('; '))
      if (cwd) scopeParts.push(`in ${cwd}`)
      const scopeUnknown = (!netHost && !cmd && !actions.length) || invalidCmd || hasUnknownAction || (hasNetCtx && !netHost) || invalidExtraPerms
      const scopeText = scopeParts.length ? redactSecretToken(scopeParts.join(' · '), secretToken) : ''
      const summary = scopeText && reason ? `${scopeText} — ${reason}` : scopeText || reason || 'Run local command'
      return { kind: 'serverRequest', id: msg.id as number | string, method, approvalKind: 'decision', toolName: 'Bash', summary, itemId, scopeUnknown, threadId, turnId }
    }
    if (method === 'item/fileChange/requestApproval') {
      const reason = typeof params.reason === 'string' && params.reason.trim() ? redactSecretToken(params.reason.trim(), secretToken).slice(0, 220) : undefined
      const grantRoot = typeof params.grantRoot === 'string' && params.grantRoot.trim() ? params.grantRoot : undefined
      const root = grantRoot ? `write: ${JSON.stringify(redactSecretToken(grantRoot, secretToken))}` : undefined
      const hasInlineChanges = params.changes !== undefined && params.changes !== null
      const formattedChanges = Array.isArray(params.changes) ? formatFileChanges(params.changes) : undefined
      const inlineChanges = formattedChanges?.summary ? redactSecretToken(formattedChanges.summary, secretToken) : ''
      const scopeInvalid = hasInlineChanges && (!formattedChanges || formattedChanges.hasInvalid || !inlineChanges)
      const scopeParts = [root, inlineChanges].filter(Boolean)
      const scopeUnknown = scopeParts.length === 0 || scopeInvalid
      const scopeText = scopeParts.join('; ')
      const summary = scopeText && reason ? `${scopeText} — ${reason}` : scopeText || reason || 'Modify local files'
      const fileChangesFingerprint = formattedChanges && !formattedChanges.hasInvalid && inlineChanges ? formattedChanges.fingerprint : undefined
      return { kind: 'serverRequest', id: msg.id as number | string, method, approvalKind: 'decision', toolName: 'Edit', summary, itemId, scopeUnknown, scopeInvalid, fileChangesFingerprint, grantRoot, threadId, turnId }
    }
    if (method === 'item/permissions/requestApproval') {
      const reason = typeof params.reason === 'string' && params.reason.trim() ? redactSecretToken(params.reason.trim(), secretToken).slice(0, 220) : undefined
      const cwd = typeof params.cwd === 'string' && params.cwd.trim() ? `in ${JSON.stringify(redactSecretToken(params.cwd, secretToken))}` : undefined
      const requestedPermissions = params.permissions && typeof params.permissions === 'object' && !Array.isArray(params.permissions)
        ? (params.permissions as Record<string, unknown>)
        : {}
      const { categories, details, hasUnknownEmpty } = formatRequestedPermissions(requestedPermissions)
      const cleanDetails = details ? redactSecretToken(details, secretToken) : ''
      const header = categories.length ? `[${categories.join(', ')}] ${cleanDetails}${cwd ? ` · ${cwd}` : ''}` : ''
      const summary = header && reason ? `${header} — ${reason}` : header || reason || 'Additional system permissions'
      const scopeUnknown = categories.length === 0 || hasUnknownEmpty
      return { kind: 'serverRequest', id: msg.id as number | string, method, approvalKind: 'permissions', toolName: 'Permissions', summary, itemId, scopeUnknown, threadId, turnId, requestedPermissions }
    }
    if (method === 'mcpServer/elicitation/request') {
      const serverName = typeof params.serverName === 'string' ? params.serverName : 'mcp'
      const message = typeof params.message === 'string' ? params.message : `Action on MCP server ${serverName}`
      const url = typeof params.url === 'string' && params.url.trim() ? ` (${params.url.trim()})` : ''
      return { kind: 'serverRequest', id: msg.id as number | string, method, approvalKind: 'elicitation', toolName: redactSecretToken(serverName, secretToken), summary: redactSecretToken(`${message}${url}`, secretToken), itemId, threadId, turnId, mcpServer: serverName }
    }
    return { kind: 'unknownRequest', id: msg.id as number | string, method }
  }

  if (!method) return { kind: 'ignore' }
  const params = msg.params && typeof msg.params === 'object' ? (msg.params as Record<string, unknown>) : {}
  const threadId = typeof params.threadId === 'string' && params.threadId ? params.threadId : undefined
  const turnId = typeof params.turnId === 'string' && params.turnId ? params.turnId : undefined

  if (method === 'turn/started') {
    const turn = params.turn && typeof params.turn === 'object' ? (params.turn as Record<string, unknown>) : undefined
    if (typeof turn?.id === 'string') return { kind: 'turnStarted', threadId, turnId: turn.id }
    return { kind: 'ignore' }
  }

  if (method === 'item/agentMessage/delta' && typeof params.delta === 'string' && params.delta) {
    return { kind: 'agentDelta', threadId, turnId, itemId: String(params.itemId ?? 'codex-msg'), delta: params.delta }
  }

  if ((method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') && typeof params.delta === 'string' && params.delta) {
    return { kind: 'reasoningDelta', threadId, turnId, itemId: String(params.itemId ?? 'codex-reason'), delta: params.delta }
  }

  if (method === 'item/fileChange/patchUpdated' && typeof params.itemId === 'string' && params.itemId) {
    const formatted = Array.isArray(params.changes) ? formatFileChanges(params.changes) : undefined
    const valid = !!formatted && !formatted.hasInvalid && !!formatted.summary
    return {
      kind: 'fileChangePatchUpdated',
      threadId,
      turnId,
      itemId: params.itemId,
      fileChangesSummary: valid ? redactSecretToken(formatted.summary, secretToken) : undefined,
      fileChangesFingerprint: valid ? formatted.fingerprint : undefined
    }
  }

  if (method === 'item/started' || method === 'item/completed') {
    const item = params.item && typeof params.item === 'object' ? (params.item as Record<string, unknown>) : undefined
    if (!item) return { kind: 'ignore' }
    const isStarted = method === 'item/started'
    const tool = summarizeCodexItem(item, isStarted, secretToken)
    if (tool) return { kind: 'tool', threadId, turnId, ...tool }
    if (!isStarted) {
      const itemType = String(item.type ?? '')
      const itemId = String(item.id ?? 'codex-item')
      if (itemType === 'agentMessage' && typeof item.text === 'string' && item.text) {
        return { kind: 'agentCompleted', threadId, turnId, itemId, text: item.text }
      }
      if (itemType === 'reasoning') {
        const parts = [...(Array.isArray(item.summary) ? item.summary : []), ...(Array.isArray(item.content) ? item.content : [])]
          .filter((entry): entry is string => typeof entry === 'string' && !!entry.trim())
        if (parts.length) return { kind: 'reasoningCompleted', threadId, turnId, itemId, text: parts.join('\n') }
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
      return { kind: 'tokenUsage', threadId, turnId, usage: { inputTokens, outputTokens } }
    }
    return { kind: 'ignore' }
  }

  if (method === 'turn/completed') {
    const turn = params.turn && typeof params.turn === 'object' && !Array.isArray(params.turn) ? (params.turn as Record<string, unknown>) : undefined
    const completedTurnId = typeof turn?.id === 'string' && turn.id ? turn.id : undefined
    const rawStatus = typeof turn?.status === 'string' ? turn.status : undefined
    if (!completedTurnId || (rawStatus !== 'completed' && rawStatus !== 'interrupted' && rawStatus !== 'failed')) return { kind: 'ignore' }
    const errObj = turn?.error && typeof turn.error === 'object' ? (turn.error as Record<string, unknown>) : undefined
    const error = typeof errObj?.message === 'string' ? errObj.message : undefined
    const durationMs = typeof turn?.durationMs === 'number' ? turn.durationMs : undefined
    return { kind: 'turnCompleted', threadId, turnId: completedTurnId, status: rawStatus, durationMs, error }
  }

  if (method === 'error') {
    const errObj = params.error && typeof params.error === 'object' ? (params.error as Record<string, unknown>) : undefined
    const text = typeof errObj?.message === 'string' ? errObj.message : typeof params.message === 'string' ? params.message : 'Codex returned an error.'
    if (params.willRetry === true) return { kind: 'notice', threadId, turnId, text }
    return { kind: 'error', threadId, turnId, text }
  }

  if (method === 'warning' && typeof params.message === 'string' && params.message) {
    return { kind: 'notice', threadId, turnId, text: params.message }
  }

  return { kind: 'ignore' }
}

export interface PendingCodexApproval {
  rpcId: number | string
  kind: CodexApprovalKind
  requestedPermissions?: Record<string, unknown>
  changeKey?: string
}

export function codexTurnStartParams(threadId: string, prompt: string, model: string, effort: string): Record<string, unknown> {
  const params: Record<string, unknown> = { threadId, effort, input: [{ type: 'text', text: prompt, text_elements: [] }] }
  if (model && model !== 'default') params.model = model
  return params
}

export function codexEnvFor(options: AiChatSpawnOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...options.env }
  if (options.mcp) env.YARC_MCP_TOKEN = options.mcp.token
  return env
}

export function codexApprovalPayload(entry: PendingCodexApproval, allow: boolean): object {
  const verdict = allow ? 'accept' : 'decline'
  if (entry.kind === 'elicitation') return { jsonrpc: '2.0', id: entry.rpcId, result: { action: verdict } }
  if (entry.kind === 'permissions') return { jsonrpc: '2.0', id: entry.rpcId, result: { permissions: allow ? (entry.requestedPermissions ?? {}) : {}, scope: 'turn' } }
  return { jsonrpc: '2.0', id: entry.rpcId, result: { decision: verdict } }
}

export function parseCodexConfigMcps(result?: Record<string, unknown>, error?: string): { names?: string[]; error?: string } {
  const config = result?.config && typeof result.config === 'object' && !Array.isArray(result.config) ? (result.config as Record<string, unknown>) : undefined
  if (error || !config) return { error: `Codex failed to verify MCP server isolation: ${error ?? 'missing config in response'}` }
  const rawMcps = config.mcp_servers
  if (rawMcps !== undefined && rawMcps !== null && (typeof rawMcps !== 'object' || Array.isArray(rawMcps))) {
    return { error: 'Codex failed to verify MCP server isolation: invalid mcp_servers config.' }
  }
  return { names: rawMcps ? Object.keys(rawMcps as Record<string, unknown>) : [] }
}

export function parseCodexMcpStatusPage(result?: Record<string, unknown>, error?: string): { names?: string[]; nextCursor?: string; error?: string } {
  const list = Array.isArray(result?.data) ? result.data : undefined
  if (error || !list) return { error: `Codex failed to verify MCP server list: ${error ?? 'missing server list in response'}` }
  const names: string[] = []
  for (const entry of list) {
    const name = entry && typeof entry === 'object' ? (entry as Record<string, unknown>).name : undefined
    if (typeof name !== 'string' || !name.trim()) return { error: 'Codex failed to verify MCP server list: malformed server entry.' }
    names.push(name)
  }
  const nextCursor = result?.nextCursor
  if (nextCursor !== undefined && nextCursor !== null && typeof nextCursor !== 'string') {
    return { error: 'Codex failed to verify MCP server list: invalid nextCursor.' }
  }
  return { names, nextCursor: typeof nextCursor === 'string' && nextCursor ? nextCursor : undefined }
}

export function cleanCodexStderrHint(stderrTail: string): string {
  const relevant = stderrTail
    .split('\n')
    .filter((line) => line.trim() && !/rmcp::transport::worker|AuthRequired/i.test(line))
  const joined = relevant.join('\n')
  if (/unexpected argument|unrecognized subcommand|unknown option/i.test(joined)) {
    return 'Your installed Codex CLI does not support a required option. Update Codex CLI and try again.'
  }
  if (/not logged in|codex login|api key|401 unauthorized/i.test(joined)) {
    return 'Sign in by running `codex login` in your terminal and try again.'
  }
  if (/rate.?limit|429|quota/i.test(joined)) {
    return 'Codex reached a temporary usage limit. Please try again in a moment.'
  }
  return relevant.slice(-2).join(' ')
}
