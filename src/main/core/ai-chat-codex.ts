import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import {
  BlockStreamRedactor,
  isSafeAiChatModelId,
  redactSecretToken,
  redactStderrTail,
  redactToolEvent,
  redactUsage,
  validateLocalYarcMcpUrl,
  type AiChatUsage
} from '../../shared/ai-chat.ts'
import { attachLineReader, terminateChild } from './ai-chat-claude.ts'
import {
  CODEX_MCP_SERVER_NAME,
  CODEX_REQUIRED_DISABLE_FEATURES,
  codexBaseArgs,
  codexExitHint,
  codexThreadIsolationError,
  codexThreadStartParams,
  parseCodexAppServerLine,
  pickCodexMcpServerName,
  translateCodexError
} from './ai-chat-codex-protocol.ts'
import type { AiChatAdapterEvents, AiChatProcess, AiChatSpawnOptions } from './ai-chat-runner.ts'

const INTERRUPT_GRACE_MS = 4000
const STARTUP_TIMEOUT_MS = 15_000

interface StreamChannel {
  kind: 'text' | 'thinking'
  raw: Map<string, string>
  redactor: BlockStreamRedactor
  emit: (text: string, blockId?: string) => void
}

export function spawnCodexProcess(
  options: AiChatSpawnOptions,
  events: AiChatAdapterEvents,
  startupTimeoutMs = STARTUP_TIMEOUT_MS
): AiChatProcess {
  if (options.model && options.model !== 'default' && !isSafeAiChatModelId(options.model)) {
    throw new Error('Invalid Codex model identifier.')
  }
  const validatedMcpUrl = options.mcp ? validateLocalYarcMcpUrl(options.mcp.url) : undefined
  const disabledFeatures = options.disabledFeatures ?? CODEX_REQUIRED_DISABLE_FEATURES
  const args = codexBaseArgs(disabledFeatures)
  const childEnv: NodeJS.ProcessEnv = options.mcp ? { ...options.env, YARC_MCP_TOKEN: options.mcp.token } : options.env

  let child: ChildProcessWithoutNullStreams
  try {
    child = spawn(options.binary, args, { cwd: options.cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  } catch (err) {
    throw new Error(redactSecretToken(`Failed to start Codex: ${err instanceof Error ? err.message : String(err)}`, options.mcp?.token))
  }

  const stderrDecoder = new StringDecoder('utf8')
  const secretToken = options.mcp?.token
  let stderrTail = ''
  let stderrTruncated = false
  let closed = false
  let stdinBroken = false
  let threadId: string | undefined
  let activeMcpServerName: string = CODEX_MCP_SERVER_NAME
  let mcpReady = !options.mcp
  let activeTurnId: string | undefined
  let activeTurnStartedAt = 0
  let resolvedModel: string | undefined = options.model !== 'default' ? options.model : undefined
  let latestUsage: AiChatUsage = {}
  let threadTotalInput = 0
  let threadTotalOutput = 0
  let turnStartInput = 0
  let turnStartOutput = 0
  let pendingTurnError: { text: string; details?: string } | undefined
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
  const finishedTurnIds = new Set<string>()
  const opaqueToolIds = new Map<string, string>()
  let cancelTimer: ReturnType<typeof setTimeout> | undefined
  let startupTimer: ReturnType<typeof setTimeout> | undefined
  let stdinErrorTimer: ReturnType<typeof setTimeout> | undefined

  const textChannel: StreamChannel = {
    kind: 'text',
    raw: new Map(),
    redactor: new BlockStreamRedactor(secretToken),
    emit: (text, blockId) => events.onDelta(text, blockId)
  }
  const thinkingChannel: StreamChannel = {
    kind: 'thinking',
    raw: new Map(),
    redactor: new BlockStreamRedactor(secretToken),
    emit: (text, blockId) => events.onThinking(text, blockId)
  }

  const blockIdFor = (kind: 'text' | 'thinking', itemId: string): string => `codex-${turnSeq}-${kind}-${itemId}`

  const pushChannelDelta = (ch: StreamChannel, itemId: string, delta: string): void => {
    if (closed) return
    ch.raw.set(itemId, (ch.raw.get(itemId) ?? '') + delta)
    const blockId = blockIdFor(ch.kind, itemId)
    const clean = ch.redactor.push(blockId, delta)
    if (clean) ch.emit(clean, blockId)
  }

  const completeChannelBlock = (ch: StreamChannel, itemId: string, fullText: string): void => {
    const prev = ch.raw.get(itemId)
    const blockId = blockIdFor(ch.kind, itemId)
    if (prev === undefined) {
      ch.raw.set(itemId, fullText)
      const clean = ch.redactor.push(blockId, fullText)
      if (clean && !closed) ch.emit(clean, blockId)
    } else if (fullText.startsWith(prev) && fullText.length > prev.length) {
      ch.raw.set(itemId, fullText)
      const clean = ch.redactor.push(blockId, fullText.slice(prev.length))
      if (clean && !closed) ch.emit(clean, blockId)
    }
    const rest = ch.redactor.flush(blockId)
    if (rest && !closed) ch.emit(rest, blockId)
  }

  const flushStreams = (): void => {
    for (const ch of [textChannel, thinkingChannel]) {
      if (closed) return
      ch.redactor.flushAll((text, id) => {
        if (!closed) ch.emit(text, id)
      })
    }
  }

  const clearTurnBuffers = (): void => {
    textChannel.raw.clear()
    thinkingChannel.raw.clear()
    textChannel.redactor.clear()
    thinkingChannel.redactor.clear()
    opaqueToolIds.clear()
  }

  const clearTimers = (): void => {
    if (cancelTimer) {
      clearTimeout(cancelTimer)
      cancelTimer = undefined
    }
    if (startupTimer) {
      clearTimeout(startupTimer)
      startupTimer = undefined
    }
    if (stdinErrorTimer) {
      clearTimeout(stdinErrorTimer)
      stdinErrorTimer = undefined
    }
  }

  const opaqueToolId = (raw: string): string => {
    let id = opaqueToolIds.get(raw)
    if (!id) {
      id = `codex-tool-${nextToolSeq++}`
      opaqueToolIds.set(raw, id)
    }
    return id
  }

  const emitExit = (message?: string): void => events.onExit(message === undefined ? undefined : redactSecretToken(message, secretToken))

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
    pendingTurnError = undefined
    pendingSends.length = 0
    finishedTurnIds.clear()
    clearTurnBuffers()
    clearTimers()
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
    pendingTurnError = undefined
    turnInFlight = true
    cancelPending = false
    latestUsage = {}
    turnStartInput = threadTotalInput
    turnStartOutput = threadTotalOutput
    clearTurnBuffers()
    if (cancelTimer) {
      clearTimeout(cancelTimer)
      cancelTimer = undefined
    }
    turnReqId = nextRpcId++
    const params: Record<string, unknown> = { threadId, input: [{ type: 'text', text: prompt, text_elements: [] }] }
    if (options.effort) params.effort = options.effort
    if (options.model && options.model !== 'default') params.model = options.model
    writeRpc({ jsonrpc: '2.0', id: turnReqId, method: 'turn/start', params })
  }

  const drainQueue = (): void => {
    if (closed || notifying || drainingChunk || !threadId || !mcpReady || turnInFlight || cancelPending || !pendingSends.length) return
    const next = pendingSends.shift()
    if (next !== undefined) sendTurnNow(next)
  }

  const maybeFinishStartup = (): void => {
    if (threadId && mcpReady) {
      if (startupTimer) {
        clearTimeout(startupTimer)
        startupTimer = undefined
      }
      drainQueue()
    }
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
        turnInFlight &&
        !cancelPending &&
        parsed.mcpServer === activeMcpServerName &&
        parsed.elicitMode === 'form' &&
        parsed.approvalKindMeta === 'mcp_tool_call' &&
        parsed.threadId === threadId &&
        !!activeTurnId &&
        parsed.turnId === activeTurnId
      writeRpc({ jsonrpc: '2.0', id: parsed.id, result: { action: allowYarcToolCall ? 'accept' : 'decline' } })
      return
    }
    if (parsed.kind === 'permissionsRequest') {
      writeRpc({ jsonrpc: '2.0', id: parsed.id, result: { permissions: {}, scope: 'turn' } })
      return
    }
    if (parsed.kind === 'decisionRequest') {
      writeRpc({ jsonrpc: '2.0', id: parsed.id, result: { decision: parsed.decision } })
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
      if (parsed.threadId && threadId && parsed.threadId !== threadId) return
      if (parsed.status === 'ready') {
        mcpReady = true
        maybeFinishStartup()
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
            { cwd: options.cwd, model: options.model, instructions: options.instructions, mcpUrl: validatedMcpUrl, mcpServerName: activeMcpServerName },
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
        threadId = (parsed.result?.thread as Record<string, unknown>).id as string
        if (typeof parsed.result?.model === 'string' && parsed.result.model) {
          resolvedModel = redactSecretToken(parsed.result.model, secretToken)
        }
        maybeFinishStartup()
        return
      }
      if (turnReqId && parsed.id === turnReqId) {
        if (parsed.error) {
          if (cancelTimer) {
            clearTimeout(cancelTimer)
            cancelTimer = undefined
          }
          turnInFlight = false
          cancelPending = false
          activeTurnId = undefined
          pendingTurnError = undefined
          clearTurnBuffers()
          notifying = true
          try {
            if (!closed) events.onError(redactSecretToken(translateCodexError(parsed.error) ?? parsed.error, secretToken))
          } finally {
            notifying = false
          }
          drainQueue()
          return
        }
        const turn = parsed.result?.turn && typeof parsed.result.turn === 'object' ? (parsed.result.turn as Record<string, unknown>) : undefined
        if (typeof turn?.id === 'string' && turn.id && turnInFlight && !finishedTurnIds.has(turn.id)) {
          activeTurnId = turn.id
          if (cancelPending) sendInterruptFor(turn.id)
        }
      }
      return
    }

    // Ignore notifications belonging to any foreign thread.
    if (parsed.threadId && threadId && parsed.threadId !== threadId) return

    if (parsed.kind === 'turnStarted') {
      if (!turnInFlight || activeTurnId || finishedTurnIds.has(parsed.turnId)) return
      activeTurnId = parsed.turnId
      if (cancelPending) sendInterruptFor(parsed.turnId)
      return
    }
    if (parsed.kind === 'notice') {
      if (!closed) events.onNotice?.(redactSecretToken(parsed.text, secretToken))
      return
    }

    // Ignore late or out-of-order events belonging to an earlier or unconfirmed turn.
    if (parsed.turnId && (finishedTurnIds.has(parsed.turnId) || !activeTurnId || parsed.turnId !== activeTurnId)) return

    if (parsed.kind === 'agentDelta') {
      if (!cancelPending && turnInFlight) pushChannelDelta(textChannel, parsed.itemId, parsed.delta)
      return
    }
    if (parsed.kind === 'reasoningDelta') {
      if (!cancelPending && turnInFlight) pushChannelDelta(thinkingChannel, parsed.itemId, parsed.delta)
      return
    }
    if (parsed.kind === 'tool') {
      if (!cancelPending && turnInFlight && !closed) {
        events.onTool(
          redactToolEvent(
            { id: opaqueToolId(parsed.toolId), name: parsed.toolName, status: parsed.toolStatus, input: parsed.toolInput, output: parsed.toolOutput },
            secretToken
          )
        )
      }
      return
    }
    if (parsed.kind === 'agentCompleted') {
      if (!cancelPending && turnInFlight) completeChannelBlock(textChannel, parsed.itemId, parsed.text)
      return
    }
    if (parsed.kind === 'reasoningCompleted') {
      if (!cancelPending && turnInFlight) completeChannelBlock(thinkingChannel, parsed.itemId, parsed.text)
      return
    }
    if (parsed.kind === 'tokenUsage') {
      if (parsed.cumulative) {
        if (typeof parsed.inputTokens === 'number') {
          threadTotalInput = parsed.inputTokens
          if (turnInFlight && !cancelPending) latestUsage.inputTokens = Math.max(0, parsed.inputTokens - turnStartInput)
        }
        if (typeof parsed.outputTokens === 'number') {
          threadTotalOutput = parsed.outputTokens
          if (turnInFlight && !cancelPending) latestUsage.outputTokens = Math.max(0, parsed.outputTokens - turnStartOutput)
        }
      } else if (turnInFlight && !cancelPending) {
        if (typeof parsed.inputTokens === 'number') latestUsage.inputTokens = (latestUsage.inputTokens ?? 0) + parsed.inputTokens
        if (typeof parsed.outputTokens === 'number') latestUsage.outputTokens = (latestUsage.outputTokens ?? 0) + parsed.outputTokens
      }
      return
    }
    if (parsed.kind === 'error') {
      if (!turnInFlight) return
      // Record the diagnostic and let `turn/completed` close the turn so retries and finalization stay ordered.
      pendingTurnError = { text: parsed.text, details: parsed.errorDetails }
      return
    }
    if (parsed.kind === 'turnCompleted') {
      if (cancelTimer) {
        clearTimeout(cancelTimer)
        cancelTimer = undefined
      }
      const wasInFlight = turnInFlight
      const wasCancelled = cancelPending
      const savedError = pendingTurnError
      if (activeTurnId) finishedTurnIds.add(activeTurnId)
      if (parsed.turnId) finishedTurnIds.add(parsed.turnId)
      turnInFlight = false
      cancelPending = false
      activeTurnId = undefined
      pendingTurnError = undefined
      if (!wasInFlight) return
      notifying = true
      try {
        if (!wasCancelled && parsed.status !== 'failed') flushStreams()
        else clearTurnBuffers()
        if (closed) return
        if (parsed.status === 'failed' && !wasCancelled) {
          const rawError = parsed.error ?? savedError?.text ?? 'Codex returned an error.'
          const details = parsed.errorDetails ?? savedError?.details ?? rawError
          events.onError(redactSecretToken(translateCodexError(details) ?? rawError, secretToken))
        } else {
          const durationMs = parsed.durationMs ?? (activeTurnStartedAt ? Date.now() - activeTurnStartedAt : undefined)
          const usage = redactUsage({ ...latestUsage, model: resolvedModel ?? latestUsage.model, durationMs }, secretToken)
          events.onDone(usage, wasCancelled || parsed.status === 'interrupted' ? 'interrupted' : 'completed')
        }
      } finally {
        notifying = false
      }
      drainQueue()
    }
  }

  attachLineReader(child.stdout, handleRpcLine, {
    isStopped: () => closed,
    onChunkStart: () => {
      drainingChunk = true
    },
    onChunkEnd: () => {
      drainingChunk = false
      drainQueue()
    }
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
    clearTimers()
    if (!closed) {
      closed = true
      emitExit(`Failed to start Codex: ${err.message}`)
    }
  })

  child.on('close', (code, signal) => {
    clearTimers()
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
      if (!closed) abortWith(`Failed to communicate with Codex: ${err.message}`)
    }, 400)
    stdinErrorTimer.unref()
  })

  // Cover initialize, config/read, thread/start, and MCP readiness under one deadline so a hung child cannot stall startup.
  startupTimer = setTimeout(() => {
    if (closed || (threadId && mcpReady)) return
    abortWith(
      threadId && options.mcp && !mcpReady
        ? 'Could not connect Codex to YARC’s browser tools.'
        : 'Codex app-server timed out while starting.'
    )
  }, startupTimeoutMs)
  startupTimer.unref()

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
      if (!threadId || !mcpReady) {
        dispose()
        events.onDone(undefined, 'interrupted')
        emitExit()
        return
      }
      if (!turnInFlight) {
        events.onDone(undefined, 'interrupted')
        return
      }
      cancelPending = true
      if (activeTurnId) sendInterruptFor(activeTurnId)
      if (cancelTimer) clearTimeout(cancelTimer)
      cancelTimer = setTimeout(() => {
        if (cancelPending && !closed) {
          dispose()
          emitExit()
        }
      }, INTERRUPT_GRACE_MS)
      cancelTimer.unref()
    },
    dispose
  }
}
