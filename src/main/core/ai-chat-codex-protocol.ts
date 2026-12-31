import { isSafeAiChatModelId, redactSecretToken, validateLocalYarcMcpUrl } from '../../shared/ai-chat.ts'

export const CODEX_MCP_SERVER_NAME = 'yarc_assistant'

export const CODEX_LAST_TESTED_VERSION = '0.180.0'

export const CODEX_REQUIRED_FLAGS = ['-c', '--disable', '--stdio'] as const

export function parseCodexVersion(output: string): string | undefined {
  const match = /\b(\d+\.\d+\.\d+)\b/.exec(output)
  return match?.[1]
}

export function isCodexVersionNewer(installed: string, tested = CODEX_LAST_TESTED_VERSION): boolean {
  const left = installed.split('.').map(Number)
  const right = tested.split('.').map(Number)
  if (left.length !== 3 || right.length !== 3 || left.some(Number.isNaN) || right.some(Number.isNaN)) return false
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index] > right[index]
  }
  return false
}

export function codexNewerVersionNotice(installedVersion: string): string {
  return `Codex ${installedVersion} is newer than the version YARC was tested with (${CODEX_LAST_TESTED_VERSION}). Newer default-on features may not be disabled yet; YARC’s read-only sandbox and denied approvals still apply.`
}

export const CODEX_REQUIRED_DISABLE_FEATURES = ['shell_tool', 'unified_exec', 'hooks'] as const

// Disables every non-browser Codex feature recognized by the installed CLI (intersected with `codex features list` at pre-flight).
export const CODEX_DISABLE_FEATURES = [
  'shell_tool',
  'shell_snapshot',
  'shell_snapshot_v2',
  'unified_exec',
  'incremental_exec_tools',
  'apps',
  'plugins',
  'remote_plugin',
  'plugin_sharing',
  'computer_use',
  'browser_use',
  'browser_use_external',
  'browser_use_full_cdp_access',
  'browser_annotation_api',
  'in_app_browser',
  'in_app_local_automation',
  'in_app_chat',
  'in_app_dictation',
  'in_app_updates',
  'in_app_voice',
  'multi_agent',
  'multi_agent_v2',
  'view_image',
  'hooks',
  'memories',
  'external_agent_memory_import',
  'image_generation',
  'sleep_tool',
  'goals',
  'pets',
  'pets_creation',
  'daemon_auto_start',
  'guardian_approval',
  'skill_mcp_dependency_install',
  'tool_suggest'
] as const

// Clap indents short options by 2 spaces (`  -c, --config`) and long-only options by 6 spaces (`      --stdio`), while prose wraps at 10+.
function declaredCodexHelpFlags(helpText: string): Set<string> {
  const found = new Set<string>()
  for (const line of helpText.split(/\r?\n/)) {
    const match = /^ {1,6}((?:--?[A-Za-z][A-Za-z0-9-]*)(?:,\s*--?[A-Za-z][A-Za-z0-9-]*)*)(?=\s|$)/.exec(line)
    if (!match) continue
    for (const token of match[1].split(',')) found.add(token.trim())
  }
  return found
}

export function validateCodexHelp(helpText: string): string[] {
  const declared = declaredCodexHelpFlags(helpText)
  return CODEX_REQUIRED_FLAGS.filter((flag) => !declared.has(flag))
}

export function parseCodexFeatures(featuresOutput: string): Set<string> {
  const available = new Set<string>()
  for (const line of featuresOutput.split(/\r?\n/)) {
    const match = /^([a-z0-9][a-z0-9_.-]*)\s+(.+?)\s+(true|false)\s*$/i.exec(line.trim())
    if (!match) continue
    const [, name, stage] = match
    if (stage.trim().toLowerCase() === 'removed') continue
    available.add(name)
  }
  return available
}

export function resolveCodexDisabledFeatures(featuresOutput: string): { disabled?: string[]; missing?: string[] } {
  const available = parseCodexFeatures(featuresOutput)
  const missing = CODEX_REQUIRED_DISABLE_FEATURES.filter((feature) => !available.has(feature))
  if (missing.length) return { missing }
  return { disabled: CODEX_DISABLE_FEATURES.filter((feature) => available.has(feature)) }
}

export function codexBaseArgs(disabledFeatures: readonly string[] = CODEX_REQUIRED_DISABLE_FEATURES): string[] {
  const args = [
    'app-server',
    '--stdio',
    '-c',
    'approvals_reviewer="user"',
    '-c',
    'web_search="disabled"',
    '-c',
    'agents.enabled=false',
    '-c',
    'notify=[]',
    '-c',
    'project_root_markers=[]',
    '-c',
    'skills.include_instructions=false'
  ]
  for (const feature of disabledFeatures) {
    args.push('--disable', feature)
  }
  return args
}

// Pick a server key that does not collide with any inherited `[mcp_servers.<name>]` entry in the user's `config.toml`.
export function pickCodexMcpServerName(inheritedMcpNames: readonly string[]): string {
  const inherited = new Set(inheritedMcpNames)
  if (!inherited.has(CODEX_MCP_SERVER_NAME)) return CODEX_MCP_SERVER_NAME
  let suffix = 1
  while (inherited.has(`${CODEX_MCP_SERVER_NAME}_${suffix}`)) suffix++
  return `${CODEX_MCP_SERVER_NAME}_${suffix}`
}

export function codexThreadStartParams(
  options: { cwd: string; model: string; instructions?: string; mcpUrl?: string; mcpServerName?: string },
  inheritedMcpNames: readonly string[] = []
): Record<string, unknown> {
  const params: Record<string, unknown> = {
    cwd: options.cwd,
    sandbox: 'read-only',
    approvalPolicy: 'untrusted',
    approvalsReviewer: 'user',
    ephemeral: true
  }
  // Null-prototype map ensures inherited server names like `__proto__` serialize as own keys instead of mutating the prototype.
  const mcpServers: Record<string, Record<string, unknown>> = Object.create(null)
  for (const name of inheritedMcpNames) {
    if (!name) continue
    mcpServers[name] = { enabled: false, required: false }
  }
  if (options.mcpUrl) {
    const serverName = options.mcpServerName ?? pickCodexMcpServerName(inheritedMcpNames)
    if (Object.hasOwn(mcpServers, serverName)) {
      throw new Error(`MCP server name collision: ${serverName}.`)
    }
    const href = validateLocalYarcMcpUrl(options.mcpUrl)
    // Pass only an env-var name for the bearer token so the ephemeral MCP secret stays in memory and never enters argv or disk.
    mcpServers[serverName] = {
      url: href,
      bearer_token_env_var: 'YARC_MCP_TOKEN',
      enabled: true
    }
  }
  if (Object.keys(mcpServers).length) params.config = { mcp_servers: mcpServers }
  if (options.instructions) params.developerInstructions = options.instructions
  if (options.model && options.model !== 'default') {
    if (!isSafeAiChatModelId(options.model)) throw new Error('Invalid Codex model identifier.')
    params.model = options.model
  }
  return params
}

export function codexThreadIsolationError(result: Record<string, unknown> | undefined): string | undefined {
  if (!result) return 'Codex app-server returned an empty thread response.'
  const thread = result.thread && typeof result.thread === 'object' && !Array.isArray(result.thread) ? (result.thread as Record<string, unknown>) : undefined
  if (typeof thread?.id !== 'string' || !thread.id) return 'Codex app-server failed to open thread: missing thread.id.'
  if (thread.ephemeral !== true) {
    return 'Isolation check failed: Codex did not confirm an ephemeral thread.'
  }

  const sandbox = result.sandbox && typeof result.sandbox === 'object' && !Array.isArray(result.sandbox)
    ? (result.sandbox as Record<string, unknown>)
    : undefined
  if (!sandbox || sandbox.type !== 'readOnly' || sandbox.networkAccess !== false) {
    return 'Isolation check failed: Codex did not confirm a read-only no-network sandbox.'
  }
  if (result.approvalPolicy !== 'untrusted') {
    return 'Isolation check failed: Codex did not confirm untrusted approval policy.'
  }
  if (result.approvalsReviewer !== 'user') {
    return 'Isolation check failed: Codex did not confirm user-controlled approval review.'
  }
  return undefined
}

export function translateCodexError(message: string): string | undefined {
  if (/unknown option|unrecognized option|unknown feature flag/i.test(message)) {
    return 'Your installed Codex CLI does not support a required flag. Update Codex and try again.'
  }
  if (/not logged in|codex login|missing bearer|invalid\s+api\s+key|failed to authenticate|authentication[_\s-]?(?:error|failed)|\b401\b/i.test(message)) {
    return 'Sign in with `codex login` (or configure OPENAI_API_KEY) in your terminal and try again.'
  }
  if (/rate.?limit|usage limit|quota exceeded|overloaded|\b429\b/i.test(message)) {
    return 'Codex reached a temporary usage limit. Please try again in a moment.'
  }
  return undefined
}

export function codexExitHint(cleanStderr: string, code: number | null, signal: NodeJS.Signals | null = null): string | undefined {
  if (code === 0 && !signal) return undefined
  const relevant = cleanStderr
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/rmcp::transport::worker|AuthRequired|Cannot create Codex helper binaries/i.test(line))
  const joined = relevant.join('\n')
  const fallback = signal ? `Codex was terminated by signal ${signal}.` : `Codex exited unexpectedly (code ${code ?? 'unknown'}).`
  return translateCodexError(joined) ?? (relevant.slice(-2).join(' ') || fallback)
}

export type ParsedCodexRpc =
  | { kind: 'response'; id: number | string; result?: Record<string, unknown>; error?: string }
  | { kind: 'elicitation'; id: number | string; threadId?: string; turnId?: string; mcpServer?: string; elicitMode?: string; approvalKindMeta?: string }
  | { kind: 'permissionsRequest'; id: number | string }
  | { kind: 'decisionRequest'; id: number | string; decision: 'decline' | 'denied' }
  | { kind: 'userInputRequest'; id: number | string }
  | { kind: 'unknownRequest'; id: number | string }
  | { kind: 'mcpStatus'; threadId?: string; name: string; status: string }
  | { kind: 'turnStarted'; threadId?: string; turnId: string }
  | { kind: 'agentDelta'; threadId?: string; turnId?: string; itemId: string; delta: string }
  | { kind: 'reasoningDelta'; threadId?: string; turnId?: string; itemId: string; delta: string }
  | { kind: 'tool'; threadId?: string; turnId?: string; toolId: string; toolName: string; toolStatus: 'running' | 'done' | 'error'; toolInput?: string; toolOutput?: string }
  | { kind: 'agentCompleted'; threadId?: string; turnId?: string; itemId: string; text: string }
  | { kind: 'reasoningCompleted'; threadId?: string; turnId?: string; itemId: string; text: string }
  | { kind: 'tokenUsage'; threadId?: string; turnId?: string; inputTokens?: number; outputTokens?: number; cumulative: boolean }
  | { kind: 'turnCompleted'; threadId?: string; turnId?: string; status: 'completed' | 'interrupted' | 'failed'; durationMs?: number; error?: string; errorDetails?: string }
  | { kind: 'notice'; threadId?: string; text: string }
  | { kind: 'error'; threadId?: string; turnId?: string; text: string; errorDetails?: string }

function safeString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function safeJsonSlice(value: unknown, secretToken?: string): string | undefined {
  if (value === undefined || value === null) return undefined
  try {
    const raw = typeof value === 'string' ? value : JSON.stringify(value)
    return raw ? redactSecretToken(raw, secretToken).slice(0, 320) : undefined
  } catch {
    return undefined
  }
}

function extractErrorDetails(errObj: Record<string, unknown> | undefined): { message?: string; details?: string } {
  if (!errObj) return {}
  const message = safeString(errObj.message)?.trim() || undefined
  const parts: string[] = []
  if (message) parts.push(message)
  const additional = safeString(errObj.additionalDetails)?.trim()
  if (additional) parts.push(additional)
  const info = errObj.codexErrorInfo && typeof errObj.codexErrorInfo === 'object' ? (errObj.codexErrorInfo as Record<string, unknown>) : undefined
  if (info) {
    for (const val of Object.values(info)) {
      if (val && typeof val === 'object' && typeof (val as Record<string, unknown>).httpStatusCode === 'number') {
        parts.push(`HTTP ${(val as Record<string, unknown>).httpStatusCode}`)
      }
    }
  }
  return { message, details: parts.length ? parts.join(' ') : undefined }
}

function summarizeCodexToolItem(
  item: Record<string, unknown>,
  isStarted: boolean,
  secretToken?: string
): { toolId: string; toolName: string; toolStatus: 'running' | 'done' | 'error'; toolInput?: string; toolOutput?: string } | undefined {
  const itemType = safeString(item.type)
  if (itemType !== 'mcpToolCall' && itemType !== 'mcp_tool_call') return undefined
  const toolId = safeString(item.id) || 'codex-tool'
  const toolName = safeString(item.tool) || safeString(item.name) || 'mcp'
  const statusRaw = safeString(item.status)
  const failed = statusRaw === 'failed' || !!item.error
  const toolStatus = isStarted ? 'running' : failed ? 'error' : 'done'
  const toolInput = safeJsonSlice(item.arguments, secretToken)
  const errObj = item.error && typeof item.error === 'object' && !Array.isArray(item.error) ? (item.error as Record<string, unknown>) : undefined
  const toolOutput =
    safeJsonSlice(item.result, secretToken) ??
    safeJsonSlice(safeString(errObj?.message) ?? item.error, secretToken)
  return { toolId, toolName, toolStatus, toolInput, toolOutput }
}

export function parseCodexAppServerLine(line: string, secretToken?: string): ParsedCodexRpc | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch {
    return undefined
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const msg = raw as Record<string, unknown>
  const hasId = typeof msg.id === 'number' || typeof msg.id === 'string'
  const method = safeString(msg.method)

  if (hasId && !method) {
    const errObj = msg.error && typeof msg.error === 'object' && !Array.isArray(msg.error) ? (msg.error as Record<string, unknown>) : undefined
    const error = errObj ? safeString(errObj.message) || 'Codex app-server returned an error.' : undefined
    const result = msg.result && typeof msg.result === 'object' && !Array.isArray(msg.result) ? (msg.result as Record<string, unknown>) : undefined
    return { kind: 'response', id: msg.id as number | string, result, error }
  }

  if (hasId && method) {
    const id = msg.id as number | string
    const params = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? (msg.params as Record<string, unknown>) : {}
    if (method === 'mcpServer/elicitation/request') {
      const meta = params._meta && typeof params._meta === 'object' && !Array.isArray(params._meta) ? (params._meta as Record<string, unknown>) : undefined
      return {
        kind: 'elicitation',
        id,
        threadId: safeString(params.threadId),
        turnId: safeString(params.turnId),
        mcpServer: safeString(params.serverName),
        elicitMode: safeString(params.mode),
        approvalKindMeta: safeString(meta?.codex_approval_kind)
      }
    }
    if (method === 'item/permissions/requestApproval') return { kind: 'permissionsRequest', id }
    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      return { kind: 'decisionRequest', id, decision: 'decline' }
    }
    if (method === 'execCommandApproval' || method === 'applyPatchApproval') {
      return { kind: 'decisionRequest', id, decision: 'denied' }
    }
    if (method === 'item/tool/requestUserInput') return { kind: 'userInputRequest', id }
    return { kind: 'unknownRequest', id }
  }

  if (!method) return undefined
  const params = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? (msg.params as Record<string, unknown>) : {}
  const threadId = safeString(params.threadId)
  const turnId = safeString(params.turnId)

  if (method === 'mcpServer/startupStatus/updated') {
    const name = safeString(params.name)
    const status = safeString(params.status)
    if (name && status) return { kind: 'mcpStatus', threadId, name, status }
    return undefined
  }

  if (method === 'turn/started') {
    const turn = params.turn && typeof params.turn === 'object' && !Array.isArray(params.turn) ? (params.turn as Record<string, unknown>) : undefined
    const startedTurnId = safeString(turn?.id)
    if (startedTurnId) return { kind: 'turnStarted', threadId, turnId: startedTurnId }
    return undefined
  }

  if (method === 'item/agentMessage/delta') {
    const delta = safeString(params.delta)
    if (delta) return { kind: 'agentDelta', threadId, turnId, itemId: safeString(params.itemId) || 'codex-msg', delta }
    return undefined
  }

  if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
    const delta = safeString(params.delta)
    if (delta) return { kind: 'reasoningDelta', threadId, turnId, itemId: safeString(params.itemId) || 'codex-reason', delta }
    return undefined
  }

  if (method === 'item/started' || method === 'item/completed') {
    const item = params.item && typeof params.item === 'object' && !Array.isArray(params.item) ? (params.item as Record<string, unknown>) : undefined
    if (!item) return undefined
    const isStarted = method === 'item/started'
    const tool = summarizeCodexToolItem(item, isStarted, secretToken)
    if (tool) return { kind: 'tool', threadId, turnId, ...tool }
    if (!isStarted) {
      const itemType = safeString(item.type)
      const itemId = safeString(item.id) || 'codex-item'
      if (itemType === 'agentMessage') {
        const text = safeString(item.text)
        if (text) return { kind: 'agentCompleted', threadId, turnId, itemId, text }
      }
      if (itemType === 'reasoning') {
        const parts = [...(Array.isArray(item.summary) ? item.summary : []), ...(Array.isArray(item.content) ? item.content : [])]
          .filter((entry): entry is string => typeof entry === 'string' && !!entry.trim())
        if (parts.length) return { kind: 'reasoningCompleted', threadId, turnId, itemId, text: parts.join('\n') }
      }
    }
    return undefined
  }

  if (method === 'thread/tokenUsage/updated') {
    const tokenUsage = params.tokenUsage && typeof params.tokenUsage === 'object' ? (params.tokenUsage as Record<string, unknown>) : undefined
    const total = tokenUsage?.total && typeof tokenUsage.total === 'object' ? (tokenUsage.total as Record<string, unknown>) : undefined
    const last = tokenUsage?.last && typeof tokenUsage.last === 'object' ? (tokenUsage.last as Record<string, unknown>) : undefined
    const source = total ?? last
    if (source) {
      return {
        kind: 'tokenUsage',
        threadId,
        turnId,
        inputTokens: typeof source.inputTokens === 'number' ? source.inputTokens : undefined,
        outputTokens: typeof source.outputTokens === 'number' ? source.outputTokens : undefined,
        cumulative: !!total
      }
    }
    return undefined
  }

  if (method === 'turn/completed') {
    const turn = params.turn && typeof params.turn === 'object' && !Array.isArray(params.turn) ? (params.turn as Record<string, unknown>) : {}
    const completedTurnId = safeString(turn.id)
    const rawStatus = safeString(turn.status) ?? 'completed'
    const status = rawStatus === 'interrupted' ? 'interrupted' : rawStatus === 'failed' ? 'failed' : 'completed'
    const errObj = turn.error && typeof turn.error === 'object' && !Array.isArray(turn.error) ? (turn.error as Record<string, unknown>) : undefined
    const { message: error, details: errorDetails } = extractErrorDetails(errObj)
    const durationMs = typeof turn.durationMs === 'number' ? turn.durationMs : undefined
    return { kind: 'turnCompleted', threadId, turnId: completedTurnId, status, durationMs, error, errorDetails }
  }

  if (method === 'error') {
    const errObj = params.error && typeof params.error === 'object' && !Array.isArray(params.error) ? (params.error as Record<string, unknown>) : undefined
    const { message, details } = extractErrorDetails(errObj)
    const text = message || safeString(params.message) || 'Codex returned an error.'
    if (params.willRetry === true) return { kind: 'notice', threadId, text }
    return { kind: 'error', threadId, turnId, text, errorDetails: details ?? text }
  }

  if (method === 'warning') {
    const text = safeString(params.message)
    if (text) return { kind: 'notice', threadId, text }
  }

  return undefined
}
