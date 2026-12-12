import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import type { AiChatUsage } from '../../shared/ai-chat.ts'
import type { AiChatAdapterEvents, AiChatProcess, AiChatSpawnOptions, AiChatTurnOptions } from './ai-chat-runner.ts'
import {
  CODEX_PANEL_MCP_NAME,
  codexSpawnArgs,
  codexThreadStartParams,
  parseCodexAppServerLine,
  type CodexApprovalKind
} from './ai-chat-codex-protocol.ts'

export { CODEX_PANEL_MCP_NAME, codexSpawnArgs, codexThreadStartParams, parseCodexAppServerLine }
export type { CodexApprovalKind, ParsedCodexRpc } from './ai-chat-codex-protocol.ts'

function codexEnvFor(options: AiChatSpawnOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...options.env }
  if (options.mcp) env.YARC_MCP_TOKEN = options.mcp.token
  return env
}

function cleanCodexStderrHint(stderrTail: string): string {
  const relevant = stderrTail
    .split('\n')
    .filter((line) => line.trim() && !/rmcp::transport::worker|AuthRequired/i.test(line))
  const joined = relevant.join('\n')
  if (/not logged in|codex login|api key|401 unauthorized/i.test(joined)) {
    return 'Sign in by running `codex login` in your terminal and try again.'
  }
  if (/rate.?limit|429|quota/i.test(joined)) {
    return 'Codex reached a temporary usage limit. Please try again in a moment.'
  }
  return relevant.slice(-2).join(' ')
}

const INTERRUPT_GRACE_MS = 4000

interface PendingCodexApproval {
  rpcId: number | string
  kind: CodexApprovalKind
  requestedPermissions?: Record<string, unknown>
}

/** Runs Codex via persistent `codex app-server --stdio` JSON-RPC 2.0 (streaming deltas, persistent threads, per-turn model/effort, interactive approvals). */
export function spawnCodexProcess(options: AiChatSpawnOptions, events: AiChatAdapterEvents): AiChatProcess {
  let disposed = false
  let threadId: string | undefined
  let activeTurnId: string | undefined
  let turnInFlight = false
  let cancelRequested = false
  let activeTurnStartedAt = 0
  let activeTurnModel = options.model
  let latestUsage: AiChatUsage = {}
  let nextRpcId = 1
  let initReqId = 0
  let configReqId = 0
  let threadReqId = 0
  let turnReqId = 0
  let pendingSend: { prompt: string; turnOptions?: AiChatTurnOptions } | undefined
  let cancelTimer: ReturnType<typeof setTimeout> | undefined
  const streamedAgentItems = new Set<string>()
  const streamedReasonItems = new Set<string>()
  const pendingApprovals = new Map<string, PendingCodexApproval>()

  const child: ChildProcessWithoutNullStreams = spawn(options.binary, codexSpawnArgs(options), {
    cwd: options.cwd,
    env: codexEnvFor(options),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  })

  const stdoutDecoder = new StringDecoder('utf8')
  const stderrDecoder = new StringDecoder('utf8')
  let buffer = ''
  let stderrTail = ''
  let stdinBroken = false
  let stdinErrorTimer: ReturnType<typeof setTimeout> | undefined

  const clearCancelTimer = (): void => {
    if (cancelTimer) {
      clearTimeout(cancelTimer)
      cancelTimer = undefined
    }
  }

  const clearStdinErrorTimer = (): void => {
    if (stdinErrorTimer) {
      clearTimeout(stdinErrorTimer)
      stdinErrorTimer = undefined
    }
  }

  const writeRpc = (payload: object): void => {
    if (disposed || stdinBroken || child.stdin.destroyed || !child.stdin.writable) return
    child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  const killAppServer = (): void => {
    try {
      child.stdin.end()
      child.kill('SIGTERM')
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      }, 2000).unref()
    } catch {
      // Already exited.
    }
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    clearCancelTimer()
    clearStdinErrorTimer()
    pendingSend = undefined
    pendingApprovals.clear()
    killAppServer()
  }

  const sendApprovalResult = (entry: PendingCodexApproval, allow: boolean): void => {
    const verdict = allow ? 'accept' : 'decline'
    if (entry.kind === 'elicitation') {
      writeRpc({ jsonrpc: '2.0', id: entry.rpcId, result: { action: verdict } })
    } else if (entry.kind === 'permissions') {
      writeRpc({ jsonrpc: '2.0', id: entry.rpcId, result: { permissions: allow ? (entry.requestedPermissions ?? {}) : {}, scope: 'turn' } })
    } else {
      writeRpc({ jsonrpc: '2.0', id: entry.rpcId, result: { decision: verdict } })
    }
  }

  const startThread = (inheritedMcps: string[]): void => {
    threadReqId = nextRpcId++
    writeRpc({ jsonrpc: '2.0', id: threadReqId, method: 'thread/start', params: codexThreadStartParams(options, inheritedMcps) })
  }

  const sendInterruptFor = (turnId: string): void => {
    if (!threadId || disposed) return
    writeRpc({ jsonrpc: '2.0', id: nextRpcId++, method: 'turn/interrupt', params: { threadId, turnId } })
  }

  const sendTurnNow = (prompt: string, turnOptions?: AiChatTurnOptions): void => {
    if (!threadId || disposed) return
    const model = turnOptions?.model ?? options.model
    const effort = turnOptions?.effort ?? options.effort
    activeTurnModel = model
    activeTurnStartedAt = Date.now()
    activeTurnId = undefined
    turnInFlight = true
    cancelRequested = false
    latestUsage = {}
    streamedAgentItems.clear()
    streamedReasonItems.clear()
    turnReqId = nextRpcId++
    const params: Record<string, unknown> = {
      threadId,
      effort,
      input: [{ type: 'text', text: prompt, text_elements: [] }]
    }
    if (model && model !== 'default') params.model = model
    writeRpc({ jsonrpc: '2.0', id: turnReqId, method: 'turn/start', params })
  }

  const handleRpcLine = (line: string): void => {
    if (disposed) return
    const parsed = parseCodexAppServerLine(line)

    if (parsed.kind === 'unknownRequest') {
      writeRpc({ jsonrpc: '2.0', id: parsed.id, error: { code: -32601, message: `Unsupported request: ${parsed.method}` } })
      return
    }

    if (parsed.kind === 'response') {
      if (parsed.id === initReqId) {
        if (parsed.error) {
          dispose()
          events.onExit(`Codex app-server failed to start: ${parsed.error}`)
          return
        }
        writeRpc({ jsonrpc: '2.0', method: 'initialized' })
        if (options.mode === 'browser-only') {
          configReqId = nextRpcId++
          writeRpc({ jsonrpc: '2.0', id: configReqId, method: 'config/read', params: { cwd: options.cwd } })
        } else {
          startThread([])
        }
        return
      }
      if (configReqId && parsed.id === configReqId) {
        if (parsed.error) {
          dispose()
          events.onExit(`Codex failed to verify MCP server isolation: ${parsed.error}`)
          return
        }
        const cfg = parsed.result?.config && typeof parsed.result.config === 'object' ? (parsed.result.config as Record<string, unknown>) : undefined
        const mcpMap = cfg?.mcp_servers && typeof cfg.mcp_servers === 'object' ? (cfg.mcp_servers as Record<string, unknown>) : undefined
        startThread(mcpMap ? Object.keys(mcpMap) : [])
        return
      }
      if (parsed.id === threadReqId) {
        const thread = parsed.result?.thread && typeof parsed.result.thread === 'object' ? (parsed.result.thread as Record<string, unknown>) : undefined
        const resolvedId = typeof thread?.id === 'string' ? thread.id : undefined
        if (parsed.error || !resolvedId) {
          dispose()
          events.onExit(`Codex app-server failed to open thread: ${parsed.error ?? 'missing thread.id in response'}`)
          return
        }
        threadId = resolvedId
        if (typeof parsed.result?.model === 'string') activeTurnModel = parsed.result.model
        if (pendingSend) {
          const queued = pendingSend
          pendingSend = undefined
          sendTurnNow(queued.prompt, queued.turnOptions)
        }
        return
      }
      if (parsed.id === turnReqId) {
        if (parsed.error) {
          clearCancelTimer()
          turnInFlight = false
          cancelRequested = false
          activeTurnId = undefined
          events.onError(parsed.error)
          return
        }
        const turn = parsed.result?.turn && typeof parsed.result.turn === 'object' ? (parsed.result.turn as Record<string, unknown>) : undefined
        if (typeof turn?.id === 'string') {
          activeTurnId = turn.id
          if (cancelRequested) sendInterruptFor(turn.id)
        }
      }
      return
    }

    if (parsed.kind === 'serverRequest') {
      const entry: PendingCodexApproval = {
        rpcId: parsed.id,
        kind: parsed.approvalKind,
        requestedPermissions: parsed.requestedPermissions
      }
      if (parsed.approvalKind === 'elicitation' && !!options.mcp && parsed.mcpServer === CODEX_PANEL_MCP_NAME && !cancelRequested) {
        sendApprovalResult(entry, true)
      } else if (options.mode === 'browser-only' || cancelRequested) {
        sendApprovalResult(entry, false)
      } else {
        const key = `codex-req-${String(parsed.id)}`
        pendingApprovals.set(key, entry)
        events.onPermission({ id: key, kind: 'tool', provider: 'codex', toolName: parsed.toolName, summary: parsed.summary })
      }
      return
    }

    if (parsed.kind === 'turnStarted') {
      activeTurnId = parsed.turnId
      if (cancelRequested) sendInterruptFor(parsed.turnId)
      return
    }

    if (parsed.kind === 'agentDelta') {
      if (cancelRequested || !turnInFlight) return
      streamedAgentItems.add(parsed.itemId)
      events.onDelta(parsed.delta, parsed.itemId)
      return
    }

    if (parsed.kind === 'reasoningDelta') {
      if (cancelRequested || !turnInFlight) return
      streamedReasonItems.add(parsed.itemId)
      events.onThinking(parsed.delta, parsed.itemId)
      return
    }

    if (parsed.kind === 'tool') {
      if (cancelRequested || !turnInFlight) return
      events.onTool({ id: parsed.toolId, name: parsed.toolName, status: parsed.toolStatus, input: parsed.toolInput, output: parsed.toolOutput })
      return
    }

    if (parsed.kind === 'agentCompleted') {
      if (cancelRequested || !turnInFlight) return
      if (!streamedAgentItems.has(parsed.itemId)) events.onDelta(parsed.text, parsed.itemId)
      return
    }

    if (parsed.kind === 'reasoningCompleted') {
      if (cancelRequested || !turnInFlight) return
      if (!streamedReasonItems.has(parsed.itemId)) events.onThinking(parsed.text, parsed.itemId)
      return
    }

    if (parsed.kind === 'tokenUsage') {
      latestUsage = { ...latestUsage, ...parsed.usage }
      return
    }

    if (parsed.kind === 'notice') {
      events.onNotice?.(parsed.text)
      return
    }

    if (parsed.kind === 'error') {
      clearCancelTimer()
      turnInFlight = false
      cancelRequested = false
      activeTurnId = undefined
      events.onError(parsed.text)
      return
    }

    if (parsed.kind === 'turnCompleted') {
      clearCancelTimer()
      const wasInFlight = turnInFlight
      const wasCancelled = cancelRequested
      turnInFlight = false
      cancelRequested = false
      activeTurnId = undefined
      if (!wasInFlight) return
      if (parsed.status === 'failed' && !wasCancelled) {
        events.onError(parsed.error ?? 'Codex returned an error.')
      } else {
        const durationMs = parsed.durationMs ?? (activeTurnStartedAt ? Date.now() - activeTurnStartedAt : undefined)
        events.onDone(
          { ...latestUsage, model: activeTurnModel !== 'default' ? activeTurnModel : 'codex', durationMs },
          wasCancelled || parsed.status === 'interrupted' ? 'interrupted' : 'completed'
        )
      }
    }
  }

  child.stdout.on('data', (chunk: Buffer) => {
    buffer += stdoutDecoder.write(chunk)
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (line) handleRpcLine(line)
      newline = buffer.indexOf('\n')
    }
  })

  child.stdout.on('end', () => {
    buffer += stdoutDecoder.end()
    const tail = buffer.trim()
    buffer = ''
    if (tail) handleRpcLine(tail)
  })

  child.stderr.on('data', (chunk: Buffer) => {
    const clean = stderrDecoder.write(chunk).replace(/Bearer\s+[A-Za-z0-9._-]+/g, 'Bearer [redacted]')
    stderrTail = `${stderrTail}${clean}`.slice(-1600)
  })

  child.stdin.on('error', (err) => {
    stdinBroken = true
    if (disposed || stdinErrorTimer) return
    // Give `close` a brief window to surface stderr hints before tearing down a child that closed stdin but stayed alive.
    stdinErrorTimer = setTimeout(() => {
      stdinErrorTimer = undefined
      if (disposed) return
      dispose()
      events.onExit(`Failed to communicate with Codex: ${err.message}`)
    }, 400)
    stdinErrorTimer.unref()
  })

  child.on('error', (err) => {
    clearCancelTimer()
    clearStdinErrorTimer()
    if (disposed) return
    disposed = true
    pendingSend = undefined
    pendingApprovals.clear()
    events.onExit(`Failed to start Codex: ${err.message}`)
  })

  child.on('close', (code) => {
    clearCancelTimer()
    clearStdinErrorTimer()
    stderrTail = `${stderrTail}${stderrDecoder.end()}`.slice(-1600)
    if (disposed) return
    disposed = true
    pendingSend = undefined
    pendingApprovals.clear()
    events.onExit(code ? cleanCodexStderrHint(stderrTail) || `Codex exited unexpectedly (code ${code}).` : undefined)
  })

  initReqId = nextRpcId++
  writeRpc({
    jsonrpc: '2.0',
    id: initReqId,
    method: 'initialize',
    params: { clientInfo: { name: 'yarc', version: '1.0.0' }, capabilities: null }
  })

  return {
    send(prompt: string, turnOptions?: AiChatTurnOptions): void {
      if (disposed) return
      if (!threadId) {
        pendingSend = { prompt, turnOptions }
        return
      }
      sendTurnNow(prompt, turnOptions)
    },
    cancel(): void {
      if (disposed) return
      pendingSend = undefined
      if (!turnInFlight) {
        if (!threadId) {
          dispose()
          events.onExit()
          return
        }
        events.onDone(undefined, 'interrupted')
        return
      }
      cancelRequested = true
      if (activeTurnId) sendInterruptFor(activeTurnId)
      clearCancelTimer()
      cancelTimer = setTimeout(() => {
        if (turnInFlight && !disposed) {
          turnInFlight = false
          cancelRequested = false
          activeTurnId = undefined
          dispose()
          events.onExit()
        }
      }, INTERRUPT_GRACE_MS)
      cancelTimer.unref()
    },
    answerPermission(id: string, allow: boolean): void {
      const entry = pendingApprovals.get(id)
      if (!entry) return
      pendingApprovals.delete(id)
      sendApprovalResult(entry, allow)
    },
    dispose
  }
}
