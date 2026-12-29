import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { BlockStreamRedactor, isSafeAiChatModelId, redactSecretToken, redactStderrTail, redactToolEvent, redactUsage, type AiChatUsage } from '../../shared/ai-chat.ts'
import { terminateChild } from './ai-chat-claude.ts'
import {
  CODEX_MCP_SERVER_NAME,
  CODEX_REQUIRED_DISABLE_FEATURES,
  codexExitHint,
  codexSpawnArgs,
  codexThreadIsolationError,
  codexThreadStartParams,
  parseCodexAppServerLine,
  pickCodexMcpServerName,
  translateCodexError
} from './ai-chat-codex-protocol.ts'
import type { AiChatAdapterEvents, AiChatProcess, AiChatSpawnOptions } from './ai-chat-runner.ts'

const INTERRUPT_GRACE_MS = 4000
const MCP_CONNECT_TIMEOUT_MS = 15_000

export function spawnCodexProcess(options: AiChatSpawnOptions, events: AiChatAdapterEvents): AiChatProcess {
  if (options.model && options.model !== 'default' && !isSafeAiChatModelId(options.model)) {
    throw new Error('Invalid Codex model identifier.')
  }
  const disabledFeatures = options.disabledFeatures ?? CODEX_REQUIRED_DISABLE_FEATURES
  const args = codexSpawnArgs(disabledFeatures, options.mcp?.url)
  const childEnv: NodeJS.ProcessEnv = options.mcp ? { ...options.env, YARC_MCP_TOKEN: options.mcp.token } : options.env

  let child: ChildProcessWithoutNullStreams
  try {
    child = spawn(options.binary, args, {
      cwd: options.cwd,
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
  } catch (err) {
    throw new Error(redactSecretToken(`Failed to start Codex: ${err instanceof Error ? err.message : String(err)}`, options.mcp?.token))
  }

  const stdoutDecoder = new StringDecoder('utf8')
  const stderrDecoder = new StringDecoder('utf8')
  let lineParts: string[] = []
  let stderrTail = ''
  let stderrTruncated = false
  let closed = false
  let stdinBroken = false
  let threadId: string | undefined
  let activeMcpServerName: string = CODEX_MCP_SERVER_NAME
  let mcpReady = !options.mcp
  let activeTurnId: string | undefined
  let lastErroredTurnId: string | undefined
  let activeTurnStartedAt = 0
  let resolvedModel: string | undefined = options.model !== 'default' ? options.model : undefined
  let latestUsage: AiChatUsage = {}
  let turnSeq = 0
  let nextToolSeq = 1
  let nextRpcId = 1
  let initReqId = 0
  let configReqId = 0
  let threadReqId = 0
  let turnReqId = 0
  let turnInFlight = false
  let cancelPending = false
  let notifying = false
  let drainingChunk = false
  const pendingSends: string[] = []
  const streamedAgentRaw = new Map<string, string>()
  const streamedReasonRaw = new Map<string, string>()
  const opaqueToolIds = new Map<string, string>()
  let cancelTimer: ReturnType<typeof setTimeout> | undefined
  let mcpTimer: ReturnType<typeof setTimeout> | undefined
  let stdinErrorTimer: ReturnType<typeof setTimeout> | undefined

  const secretToken = options.mcp?.token
  const deltaStream = new BlockStreamRedactor(secretToken)
  const thinkingStream = new BlockStreamRedactor(secretToken)

  const opaqueToolId = (raw: string): string => {
    let id = opaqueToolIds.get(raw)
    if (!id) {
      id = `codex-tool-${nextToolSeq++}`
      opaqueToolIds.set(raw, id)
    }
    return id
  }

  const blockIdFor = (kind: 'text' | 'thinking', itemId: string): string => `codex-${turnSeq}-${kind}-${itemId}`

  const emitDelta = (text: string, blockId: string): void => {
    if (closed) return
    const clean = deltaStream.push(blockId, text)
    if (clean) events.onDelta(clean, blockId)
  }

  const emitThinking = (text: string, blockId: string): void => {
    if (closed) return
    const clean = thinkingStream.push(blockId, text)
    if (clean) events.onThinking(clean, blockId)
  }

  const flushStreams = (): void => {
    deltaStream.flushAll((text, id) => {
      if (!closed) events.onDelta(text, id)
    })
    if (!closed) {
      thinkingStream.flushAll((text, id) => {
        if (!closed) events.onThinking(text, id)
      })
    }
  }

  const emitTool = (tool: Parameters<AiChatAdapterEvents['onTool']>[0]): void => {
    if (!closed) events.onTool(redactToolEvent({ ...tool, id: opaqueToolId(tool.id) }, secretToken))
  }

  const emitDone = (usage: AiChatUsage | undefined, status: 'completed' | 'interrupted'): void => {
    if (!closed) events.onDone(redactUsage(usage, secretToken), status)
  }

  const emitNotice = (message: string): void => {
    if (!closed) events.onNotice?.(redactSecretToken(message, secretToken))
  }

  const emitError = (message: string): void => {
    if (!closed) events.onError(redactSecretToken(message, secretToken))
  }

  const emitExit = (message?: string): void => events.onExit(message === undefined ? undefined : redactSecretToken(message, secretToken))

  const clearCancelTimer = (): void => {
    if (cancelTimer) {
      clearTimeout(cancelTimer)
      cancelTimer = undefined
    }
  }

  const clearMcpTimer = (): void => {
    if (mcpTimer) {
      clearTimeout(mcpTimer)
      mcpTimer = undefined
    }
  }

  const clearStdinErrorTimer = (): void => {
    if (stdinErrorTimer) {
      clearTimeout(stdinErrorTimer)
      stdinErrorTimer = undefined
    }
  }

  const writeRpc = (payload: object): void => {
    if (closed || stdinBroken || child.stdin.destroyed || !child.stdin.writable) return
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`)
    } catch {
      stdinBroken = true
    }
  }

  const dispose = (): void => {
    if (closed) return
    closed = true
    turnInFlight = false
    cancelPending = false
    activeTurnId = undefined
    pendingSends.length = 0
    streamedAgentRaw.clear()
    streamedReasonRaw.clear()
    opaqueToolIds.clear()
    deltaStream.clear()
    thinkingStream.clear()
    clearCancelTimer()
    clearMcpTimer()
    clearStdinErrorTimer()
    terminateChild(child, 2000)
  }

  const abortWith = (message: string): void => {
    dispose()
    emitExit(message)
  }

  const sendInterruptFor = (turnId: string): void => {
    if (!threadId || closed) return
    writeRpc({ jsonrpc: '2.0', id: nextRpcId++, method: 'turn/interrupt', params: { threadId, turnId } })
  }

  const sendTurnNow = (prompt: string): void => {
    if (!threadId || !mcpReady || closed) return
    turnSeq++
    activeTurnStartedAt = Date.now()
    activeTurnId = undefined
    turnInFlight = true
    cancelPending = false
    latestUsage = {}
    streamedAgentRaw.clear()
    streamedReasonRaw.clear()
    opaqueToolIds.clear()
    deltaStream.clear()
    thinkingStream.clear()
    clearCancelTimer()
    turnReqId = nextRpcId++
    const params: Record<string, unknown> = {
      threadId,
      input: [{ type: 'text', text: prompt, text_elements: [] }]
    }
    if (options.effort) params.effort = options.effort
    if (options.model && options.model !== 'default') params.model = options.model
    writeRpc({ jsonrpc: '2.0', id: turnReqId, method: 'turn/start', params })
  }

  const drainQueue = (): void => {
    if (closed || notifying || drainingChunk || !threadId || !mcpReady || turnInFlight || cancelPending || !pendingSends.length) return
    const next = pendingSends.shift()
    if (next !== undefined) sendTurnNow(next)
  }

  const handleRpcLine = (line: string): void => {
    if (closed) return
    const parsed = parseCodexAppServerLine(line, secretToken)
    if (!parsed) return

    if (parsed.kind === 'unknownRequest') {
      writeRpc({ jsonrpc: '2.0', id: parsed.id, error: { code: -32601, message: 'Method not supported in YARC browser-only mode.' } })
      return
    }

    if (parsed.kind === 'elicitation') {
      const allowYarcToolCall =
        !!options.mcp &&
        !!threadId &&
        !cancelPending &&
        parsed.mcpServer === activeMcpServerName &&
        parsed.elicitMode !== 'url' &&
        (parsed.approvalKindMeta === undefined || parsed.approvalKindMeta === 'mcp_tool_call')
      writeRpc({ jsonrpc: '2.0', id: parsed.id, result: { action: allowYarcToolCall ? 'accept' : 'decline' } })
      return
    }

    if (parsed.kind === 'permissionsRequest') {
      writeRpc({ jsonrpc: '2.0', id: parsed.id, result: { permissions: {}, scope: 'turn' } })
      return
    }

    if (parsed.kind === 'decisionRequest') {
      writeRpc({ jsonrpc: '2.0', id: parsed.id, result: { decision: 'decline' } })
      return
    }

    if (parsed.kind === 'userInputRequest') {
      writeRpc({ jsonrpc: '2.0', id: parsed.id, result: { answers: {} } })
      return
    }

    if (parsed.kind === 'mcpStatus') {
      if (!options.mcp || !threadReqId || parsed.name !== activeMcpServerName) {
        if (parsed.status === 'starting' || parsed.status === 'ready') {
          abortWith(`Isolation check failed: Codex started unexpected MCP server (${parsed.name}).`)
        }
        return
      }
      if (parsed.status === 'ready') {
        mcpReady = true
        clearMcpTimer()
        drainQueue()
      } else if (parsed.status === 'failed' || parsed.status === 'cancelled') {
        abortWith('Could not connect Codex to YARC’s browser tools.')
      }
      return
    }

    if (parsed.kind === 'response') {
      if (parsed.id === initReqId) {
        if (parsed.error) return abortWith(translateCodexError(parsed.error) ?? `Codex app-server failed to start: ${parsed.error}`)
        writeRpc({ jsonrpc: '2.0', method: 'initialized' })
        configReqId = nextRpcId++
        writeRpc({ jsonrpc: '2.0', id: configReqId, method: 'config/read', params: { cwd: options.cwd } })
        return
      }
      if (configReqId && parsed.id === configReqId) {
        if (parsed.error) return abortWith(`Codex failed to verify MCP server isolation: ${parsed.error}`)
        const cfg = parsed.result?.config && typeof parsed.result.config === 'object' ? (parsed.result.config as Record<string, unknown>) : undefined
        const mcpMap = cfg?.mcp_servers && typeof cfg.mcp_servers === 'object' && !Array.isArray(cfg.mcp_servers)
          ? (cfg.mcp_servers as Record<string, unknown>)
          : undefined
        const inheritedMcpNames = mcpMap ? Object.keys(mcpMap) : []
        activeMcpServerName = pickCodexMcpServerName(inheritedMcpNames)
        let threadParams: Record<string, unknown>
        try {
          threadParams = codexThreadStartParams(
            {
              cwd: options.cwd,
              model: options.model,
              instructions: options.instructions,
              mcpUrl: options.mcp?.url,
              mcpServerName: activeMcpServerName
            },
            inheritedMcpNames
          )
        } catch (err) {
          return abortWith(err instanceof Error ? err.message : String(err))
        }
        threadReqId = nextRpcId++
        writeRpc({ jsonrpc: '2.0', id: threadReqId, method: 'thread/start', params: threadParams })
        return
      }
      if (threadReqId && parsed.id === threadReqId) {
        if (parsed.error) return abortWith(translateCodexError(parsed.error) ?? `Codex app-server failed to open thread: ${parsed.error}`)
        const isolationError = codexThreadIsolationError(parsed.result)
        if (isolationError) return abortWith(isolationError)
        const thread = parsed.result?.thread as Record<string, unknown>
        threadId = thread.id as string
        if (typeof parsed.result?.model === 'string' && parsed.result.model) {
          resolvedModel = redactSecretToken(parsed.result.model, secretToken)
        }
        if (options.mcp && !mcpReady) {
          clearMcpTimer()
          mcpTimer = setTimeout(() => {
            if (!closed && !mcpReady) abortWith('Could not connect Codex to YARC’s browser tools.')
          }, MCP_CONNECT_TIMEOUT_MS)
          mcpTimer.unref()
        }
        drainQueue()
        return
      }
      if (turnReqId && parsed.id === turnReqId) {
        if (parsed.error) {
          clearCancelTimer()
          turnInFlight = false
          cancelPending = false
          activeTurnId = undefined
          deltaStream.clear()
          thinkingStream.clear()
          notifying = true
          try {
            emitError(translateCodexError(parsed.error) ?? parsed.error)
          } finally {
            notifying = false
          }
          drainQueue()
          return
        }
        const turn = parsed.result?.turn && typeof parsed.result.turn === 'object' ? (parsed.result.turn as Record<string, unknown>) : undefined
        if (typeof turn?.id === 'string' && turn.id) {
          activeTurnId = turn.id
          if (cancelPending) sendInterruptFor(turn.id)
        }
      }
      return
    }

    if (parsed.kind === 'turnStarted') {
      activeTurnId = parsed.turnId
      if (cancelPending) sendInterruptFor(parsed.turnId)
      return
    }

    if (parsed.kind === 'agentDelta') {
      if (cancelPending || !turnInFlight) return
      const prev = streamedAgentRaw.get(parsed.itemId) ?? ''
      streamedAgentRaw.set(parsed.itemId, prev + parsed.delta)
      emitDelta(parsed.delta, blockIdFor('text', parsed.itemId))
      return
    }

    if (parsed.kind === 'reasoningDelta') {
      if (cancelPending || !turnInFlight) return
      const prev = streamedReasonRaw.get(parsed.itemId) ?? ''
      streamedReasonRaw.set(parsed.itemId, prev + parsed.delta)
      emitThinking(parsed.delta, blockIdFor('thinking', parsed.itemId))
      return
    }

    if (parsed.kind === 'tool') {
      if (cancelPending || !turnInFlight) return
      emitTool({ id: parsed.toolId, name: parsed.toolName, status: parsed.toolStatus, input: parsed.toolInput, output: parsed.toolOutput })
      return
    }

    if (parsed.kind === 'agentCompleted') {
      if (cancelPending || !turnInFlight) return
      const prev = streamedAgentRaw.get(parsed.itemId)
      const blockId = blockIdFor('text', parsed.itemId)
      if (prev === undefined) {
        streamedAgentRaw.set(parsed.itemId, parsed.text)
        emitDelta(parsed.text, blockId)
      } else if (parsed.text.startsWith(prev) && parsed.text.length > prev.length) {
        const missing = parsed.text.slice(prev.length)
        streamedAgentRaw.set(parsed.itemId, parsed.text)
        emitDelta(missing, blockId)
      }
      const rest = deltaStream.flush(blockId)
      if (rest && !closed) events.onDelta(rest, blockId)
      return
    }

    if (parsed.kind === 'reasoningCompleted') {
      if (cancelPending || !turnInFlight) return
      const prev = streamedReasonRaw.get(parsed.itemId)
      const blockId = blockIdFor('thinking', parsed.itemId)
      if (prev === undefined) {
        streamedReasonRaw.set(parsed.itemId, parsed.text)
        emitThinking(parsed.text, blockId)
      } else if (parsed.text.startsWith(prev) && parsed.text.length > prev.length) {
        const missing = parsed.text.slice(prev.length)
        streamedReasonRaw.set(parsed.itemId, parsed.text)
        emitThinking(missing, blockId)
      }
      const rest = thinkingStream.flush(blockId)
      if (rest && !closed) events.onThinking(rest, blockId)
      return
    }

    if (parsed.kind === 'tokenUsage') {
      latestUsage = { ...latestUsage, ...parsed.usage }
      return
    }

    if (parsed.kind === 'notice') {
      emitNotice(parsed.text)
      return
    }

    if (parsed.kind === 'error') {
      clearCancelTimer()
      const wasInFlight = turnInFlight
      lastErroredTurnId = activeTurnId
      turnInFlight = false
      cancelPending = false
      activeTurnId = undefined
      deltaStream.clear()
      thinkingStream.clear()
      if (!wasInFlight) return
      notifying = true
      try {
        emitError(translateCodexError(parsed.errorDetails ?? parsed.text) ?? parsed.text)
      } finally {
        notifying = false
      }
      drainQueue()
      return
    }

    if (parsed.kind === 'turnCompleted') {
      if (parsed.turnId && lastErroredTurnId && parsed.turnId === lastErroredTurnId) {
        lastErroredTurnId = undefined
        return
      }
      if (parsed.turnId && activeTurnId && parsed.turnId !== activeTurnId) return
      clearCancelTimer()
      const wasInFlight = turnInFlight
      const wasCancelled = cancelPending
      turnInFlight = false
      cancelPending = false
      activeTurnId = undefined
      if (!wasInFlight) return
      notifying = true
      try {
        if (!wasCancelled && parsed.status !== 'failed') {
          flushStreams()
        } else {
          deltaStream.clear()
          thinkingStream.clear()
        }
        if (closed) return
        if (parsed.status === 'failed' && !wasCancelled) {
          const rawError = parsed.error ?? 'Codex returned an error.'
          emitError(translateCodexError(parsed.errorDetails ?? rawError) ?? rawError)
        } else {
          const durationMs = parsed.durationMs ?? (activeTurnStartedAt ? Date.now() - activeTurnStartedAt : undefined)
          emitDone(
            { ...latestUsage, model: resolvedModel ?? latestUsage.model, durationMs },
            wasCancelled || parsed.status === 'interrupted' ? 'interrupted' : 'completed'
          )
        }
      } finally {
        notifying = false
      }
      drainQueue()
    }
  }

  child.stdout.on('data', (chunk: Buffer) => {
    const text = stdoutDecoder.write(chunk)
    if (!text) return
    drainingChunk = true
    try {
      let start = 0
      let newline = text.indexOf('\n')
      while (newline >= 0) {
        const piece = text.slice(start, newline)
        const line = (lineParts.length ? `${lineParts.join('')}${piece}` : piece).trim()
        lineParts = []
        start = newline + 1
        if (line) handleRpcLine(line)
        if (closed) break
        newline = text.indexOf('\n', start)
      }
      if (closed) lineParts = []
      else if (start < text.length) lineParts.push(start === 0 ? text : text.slice(start))
    } finally {
      drainingChunk = false
    }
    drainQueue()
  })

  child.stdout.on('end', () => {
    const tailText = stdoutDecoder.end()
    if (tailText) lineParts.push(tailText)
    const tail = lineParts.join('').trim()
    lineParts = []
    drainingChunk = true
    try {
      if (tail) handleRpcLine(tail)
    } finally {
      drainingChunk = false
    }
    drainQueue()
  })

  child.stderr.on('data', (chunk: Buffer) => {
    const combined = `${stderrTail}${stderrDecoder.write(chunk)}`
    if (combined.length > 4096) {
      stderrTruncated = true
      stderrTail = combined.slice(-4096)
    } else {
      stderrTail = combined
    }
  })

  child.on('error', (err) => {
    clearCancelTimer()
    clearMcpTimer()
    clearStdinErrorTimer()
    if (!closed) {
      closed = true
      emitExit(`Failed to start Codex: ${err.message}`)
    }
  })

  child.on('close', (code, signal) => {
    clearCancelTimer()
    clearMcpTimer()
    clearStdinErrorTimer()
    const cleanStderr = redactStderrTail(`${stderrTail}${stderrDecoder.end()}`, stderrTruncated, secretToken)
    stderrTail = ''
    if (!closed) {
      closed = true
      emitExit(codexExitHint(cleanStderr, code, signal))
    }
  })

  child.stdin.on('error', (err) => {
    stdinBroken = true
    if (closed || stdinErrorTimer) return
    // Give `close` a brief window to surface stderr hints before tearing down a child that closed stdin but stayed alive.
    stdinErrorTimer = setTimeout(() => {
      stdinErrorTimer = undefined
      if (closed) return
      abortWith(`Failed to communicate with Codex: ${err.message}`)
    }, 400)
    stdinErrorTimer.unref()
  })

  initReqId = nextRpcId++
  writeRpc({
    jsonrpc: '2.0',
    id: initReqId,
    method: 'initialize',
    params: { clientInfo: { name: 'yarc', version: '1.0.0' }, capabilities: null }
  })

  return {
    send(prompt: string): void {
      if (closed) return
      pendingSends.push(prompt)
      drainQueue()
    },
    cancel(): void {
      if (closed) return
      pendingSends.length = 0
      if (notifying) return
      if (!turnInFlight) {
        emitDone(undefined, 'interrupted')
        return
      }
      cancelPending = true
      if (activeTurnId) sendInterruptFor(activeTurnId)
      clearCancelTimer()
      cancelTimer = setTimeout(() => {
        if (cancelPending && !closed) {
          cancelPending = false
          turnInFlight = false
          activeTurnId = undefined
          pendingSends.length = 0
          dispose()
          emitExit()
        }
      }, INTERRUPT_GRACE_MS)
      cancelTimer.unref()
    },
    dispose
  }
}
