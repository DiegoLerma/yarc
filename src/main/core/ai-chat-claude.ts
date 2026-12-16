import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import { BlockStreamRedactor, redactPermissionRequest, redactSecretToken, redactStderrTail, redactStreamingText, redactToolEvent, redactUsage, type AiChatUsage } from '../../shared/ai-chat.ts'
import type { AiChatAdapterEvents, AiChatProcess, AiChatSpawnOptions } from './ai-chat-runner.ts'
import { CLAUDE_PANEL_MCP_NAME, isAllowedYarcTool, parseClaudeStreamEvents, unexpectedInitTools } from './ai-chat-claude-protocol.ts'

export { CLAUDE_PANEL_MCP_NAME, isAllowedYarcTool, parseClaudeStreamEvents, unexpectedInitTools }
export type { ParsedClaudeLine } from './ai-chat-claude-protocol.ts'

const INTERRUPT_GRACE_MS = 4000

export function claudeArgs(options: Pick<AiChatSpawnOptions, 'mode' | 'effort' | 'model' | 'systemPrompt'>, inlineMcpConfig?: string): string[] {
  const args: string[] = ['-p', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--no-session-persistence', '--effort', options.effort]
  if (options.mode === 'browser-only') {
    args.push('--tools', '', '--strict-mcp-config', '--permission-mode', 'manual', '--permission-prompts', 'none')
  } else {
    args.push('--permission-mode', 'manual', '--permission-prompts', 'host', '--permission-prompt-tool', 'stdio')
  }
  if (inlineMcpConfig) args.push('--mcp-config', inlineMcpConfig, '--allowedTools', `mcp__${CLAUDE_PANEL_MCP_NAME}__*`)
  if (options.model && options.model !== 'default') args.push('--model', options.model)
  if (options.systemPrompt) args.push('--append-system-prompt', options.systemPrompt)
  return args
}

export function spawnClaudeProcess(options: AiChatSpawnOptions, events: AiChatAdapterEvents): AiChatProcess {
  // Pass only an env-var reference in `--mcp-config` and supply the ephemeral token via `YARC_MCP_TOKEN` in memory (never on disk or in argv).
  const inlineMcpConfig = options.mcp
    ? JSON.stringify({
        mcpServers: {
          [CLAUDE_PANEL_MCP_NAME]: {
            type: 'http',
            url: options.mcp.url,
            headers: { Authorization: 'Bearer ${YARC_MCP_TOKEN}' }
          }
        }
      })
    : undefined
  const childEnv: NodeJS.ProcessEnv = options.mcp ? { ...options.env, YARC_MCP_TOKEN: options.mcp.token } : options.env

  const args = claudeArgs(options, inlineMcpConfig)

  let child: ChildProcessWithoutNullStreams
  try {
    child = spawn(options.binary, args, {
      cwd: options.cwd,
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
  } catch (err) {
    throw new Error(redactSecretToken(`Failed to start Claude Code: ${err instanceof Error ? err.message : String(err)}`, options.mcp?.token))
  }

  const stdoutDecoder = new StringDecoder('utf8')
  const stderrDecoder = new StringDecoder('utf8')
  let buffer = ''
  let stderrTail = ''
  let stderrTruncated = false
  let closed = false
  let stdinBroken = false
  let turnSeq = 0, messageSeq = 0, nextApprovalSeq = 1, nextToolSeq = 1
  let streamedAnyDelta = false, streamedTextInMessage = false, streamedThinkingInMessage = false
  let turnInFlight = false, cancelPending = false, notifying = false, drainingChunk = false, bufferedLinePreTurn = false
  const pendingSends: string[] = []
  let cancelTimer: ReturnType<typeof setTimeout> | undefined, stdinErrorTimer: ReturnType<typeof setTimeout> | undefined
  let resolvedModel: string | undefined, sawValidInit = false
  const seenToolIds = new Map<string, string>(), usedControlToolIds = new Set<string>(), seenRequestIds = new Set<string>()
  const opaqueToolIds = new Map<string, string>()
  const blockToToolId = new Map<number, { id: string; name: string; input: string; finalized: boolean }>()
  const pendingControls = new Map<string, { requestId: string; toolUseId: string; input: Record<string, unknown> }>()

  const secretToken = options.mcp?.token
  const deltaStream = new BlockStreamRedactor(secretToken), thinkingStream = new BlockStreamRedactor(secretToken)
  const opaqueToolId = (raw: string): string => { let id = opaqueToolIds.get(raw); if (!id) { id = `claude-tool-${nextToolSeq++}`; opaqueToolIds.set(raw, id) } return id }
  const emitDelta = (text: string, blockId: string): void => { if (closed) return; const clean = deltaStream.push(blockId, text); if (clean) events.onDelta(clean, blockId) }
  const emitThinking = (text: string, blockId: string): void => { if (closed) return; const clean = thinkingStream.push(blockId, text); if (clean) events.onThinking(clean, blockId) }
  const flushStreams = (): void => {
    deltaStream.flushAll((text, id) => { if (!closed) events.onDelta(text, id) })
    if (!closed) thinkingStream.flushAll((text, id) => { if (!closed) events.onThinking(text, id) })
  }
  const emitTool = (tool: Parameters<AiChatAdapterEvents['onTool']>[0]): void => { if (!closed) events.onTool(redactToolEvent({ ...tool, id: opaqueToolId(tool.id) }, secretToken)) }
  const emitPermission = (req: Parameters<AiChatAdapterEvents['onPermission']>[0]): void => { if (!closed) events.onPermission(redactPermissionRequest(req, secretToken)) }
  const emitDone = (usage: AiChatUsage | undefined, status: 'completed' | 'interrupted'): void => { if (!closed) events.onDone(redactUsage(usage, secretToken), status) }
  const emitNotice = (message: string): void => { if (!closed) events.onNotice?.(redactSecretToken(message, secretToken)) }
  const emitExit = (message?: string): void => events.onExit(message === undefined ? undefined : redactSecretToken(message, secretToken))
  const emitError = (message: string): void => { if (!closed) events.onError(redactSecretToken(message, secretToken)) }

  const blockIdFor = (kind: 'text' | 'thinking', index?: number): string => `claude-${turnSeq}-${messageSeq}-${kind}-${index ?? 0}`

  const clearCancelTimer = (): void => {
    if (cancelTimer) { clearTimeout(cancelTimer); cancelTimer = undefined }
  }
  const clearStdinErrorTimer = (): void => {
    if (stdinErrorTimer) { clearTimeout(stdinErrorTimer); stdinErrorTimer = undefined }
  }

  const writeJson = (payload: object): void => {
    if (closed || stdinBroken || child.stdin.destroyed || !child.stdin.writable) return
    child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  const sendControlDeny = (requestId: string): void => {
    writeJson({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response: { behavior: 'deny', message: 'Denied by YARC browser-only security policy or user.' } } })
  }
  const sendControlAllow = (requestId: string, updatedInput: Record<string, unknown>): void => {
    writeJson({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response: { behavior: 'allow', updatedInput } } })
  }
  const replyControl = (localId: string, allow: boolean): void => {
    const entry = pendingControls.get(localId)
    if (!entry) return
    pendingControls.delete(localId)
    if (allow) sendControlAllow(entry.requestId, entry.input)
    else sendControlDeny(entry.requestId)
  }
  const denyPendingForRequestId = (requestId: string): boolean => {
    let found = false
    for (const [localId, entry] of [...pendingControls.entries()]) {
      if (entry.requestId === requestId) { pendingControls.delete(localId); sendControlDeny(requestId); found = true }
    }
    return found
  }
  const invalidateToolId = (toolId: string): void => {
    seenToolIds.set(toolId, '')
    for (const [localId, entry] of [...pendingControls.entries()]) {
      if (entry.toolUseId === toolId) { pendingControls.delete(localId); sendControlDeny(entry.requestId) }
    }
  }

  const processLine = (line: string, fromPriorTurn = false): void => {
    if (closed) return
    const parsedEvents = parseClaudeStreamEvents(line, secretToken)
    for (const parsed of parsedEvents) {
      if (closed) return
      if (fromPriorTurn && parsed.kind !== 'init') {
        if (parsed.kind === 'controlRequest' && parsed.requestId) {
          seenRequestIds.add(parsed.requestId)
          if (!denyPendingForRequestId(parsed.requestId)) sendControlDeny(parsed.requestId)
        }
        continue
      }
      if (parsed.kind === 'init') {
        resolvedModel = parsed.model ? redactSecretToken(parsed.model, secretToken) : undefined
        const forbidden = unexpectedInitTools(parsed.tools, options.mode, !!options.mcp)
        if (forbidden.length) {
          dispose()
          emitExit(`Isolation check failed: Claude loaded unexpected tools (${forbidden.slice(0, 4).join(', ')}).`)
          return
        }
        sawValidInit = true
      } else if (options.mode === 'browser-only' && !sawValidInit && parsed.kind !== 'notice' && parsed.kind !== 'ignore') {
        dispose()
        emitExit('Isolation check failed: Claude responded without a valid init event.')
        return
      } else if (parsed.kind === 'messageStart') {
        if (!cancelPending) flushStreams()
        else { deltaStream.clear(); thinkingStream.clear() }
        messageSeq++
        streamedTextInMessage = false
        streamedThinkingInMessage = false
        blockToToolId.clear()
      } else if (parsed.kind === 'delta' && parsed.text) {
        if (cancelPending) continue
        streamedAnyDelta = true
        streamedTextInMessage = true
        emitDelta(parsed.text, blockIdFor('text', parsed.index))
      } else if (parsed.kind === 'thinking' && parsed.text) {
        if (cancelPending) continue
        streamedThinkingInMessage = true
        emitThinking(parsed.text, blockIdFor('thinking', parsed.index))
      } else if (parsed.kind === 'toolStart' && parsed.toolId && parsed.toolName) {
        if (cancelPending) continue
        if (seenToolIds.has(parsed.toolId) && seenToolIds.get(parsed.toolId) !== parsed.toolName) invalidateToolId(parsed.toolId)
        else seenToolIds.set(parsed.toolId, parsed.toolName)
        if (parsed.index !== undefined) blockToToolId.set(parsed.index, { id: parsed.toolId, name: parsed.toolName, input: '', finalized: false })
        emitTool({ id: parsed.toolId, name: parsed.toolName, status: 'running' })
      } else if (parsed.kind === 'toolInputDelta' && parsed.index !== undefined && parsed.text) {
        if (cancelPending) continue
        const tracked = blockToToolId.get(parsed.index)
        if (tracked && !tracked.finalized) {
          if (tracked.input.length + parsed.text.length > 16384) {
            tracked.finalized = true
            continue
          }
          tracked.input += parsed.text
          const safe = redactStreamingText(tracked.input, secretToken)
          if (safe.length >= 320) tracked.finalized = true
          if (safe) emitTool({ id: tracked.id, name: tracked.name, status: 'running', input: safe.slice(0, 320) })
        }
      } else if (parsed.kind === 'toolStop' && parsed.index !== undefined) {
        if (cancelPending) continue
        const textId = blockIdFor('text', parsed.index)
        const textTail = deltaStream.flush(textId)
        if (textTail && !closed) events.onDelta(textTail, textId)
        if (closed) return
        const thinkId = blockIdFor('thinking', parsed.index)
        const thinkTail = thinkingStream.flush(thinkId)
        if (thinkTail && !closed) events.onThinking(thinkTail, thinkId)
        if (closed) return
        const tracked = blockToToolId.get(parsed.index)
        if (tracked && !tracked.finalized) {
          tracked.finalized = true
          const finalInput = redactSecretToken(tracked.input, secretToken).slice(0, 320)
          if (finalInput) emitTool({ id: tracked.id, name: tracked.name, status: 'running', input: finalInput })
        }
      } else if (parsed.kind === 'assistantSnapshot' && parsed.snapshotBlocks) {
        if (cancelPending) continue
        // Reconcile any blocks that arrived without partial stream_events, without duplicating streamed deltas.
        let snapIdx = 0
        for (const block of parsed.snapshotBlocks) {
          if (closed) return
          if (block.kind === 'thinking' && block.text && !streamedThinkingInMessage) {
            events.onThinking(redactSecretToken(block.text, secretToken), `claude-${turnSeq}-${messageSeq}-snap-think-${snapIdx++}`)
          } else if (block.kind === 'tool_use' && block.toolId && block.toolName) {
            if (!seenToolIds.has(block.toolId)) {
              seenToolIds.set(block.toolId, block.toolName)
              emitTool({ id: block.toolId, name: block.toolName, status: 'running', input: block.toolInput })
            } else if (seenToolIds.get(block.toolId) !== block.toolName) {
              invalidateToolId(block.toolId)
            } else if (block.toolInput) {
              for (const tracked of blockToToolId.values()) {
                if (closed) return
                if (tracked.id === block.toolId && !tracked.finalized) {
                  tracked.finalized = true
                  emitTool({ id: block.toolId, name: block.toolName, status: 'running', input: block.toolInput })
                }
              }
            }
          } else if (block.kind === 'text' && block.text && !streamedTextInMessage) {
            streamedAnyDelta = true
            events.onDelta(redactSecretToken(block.text, secretToken), `claude-${turnSeq}-${messageSeq}-snap-text-${snapIdx++}`)
          }
        }
      } else if (parsed.kind === 'toolResult' && parsed.toolId) {
        emitTool({ id: parsed.toolId, name: '', status: parsed.isError ? 'error' : 'done', output: parsed.toolOutput })
      } else if (parsed.kind === 'controlRequest' && parsed.requestId) {
        if (denyPendingForRequestId(parsed.requestId)) continue
        if (seenRequestIds.has(parsed.requestId)) { sendControlDeny(parsed.requestId); continue }
        seenRequestIds.add(parsed.requestId)
        if (!turnInFlight || cancelPending || !parsed.toolName || !parsed.toolUseId || seenToolIds.get(parsed.toolUseId) !== parsed.toolName || usedControlToolIds.has(parsed.toolUseId)) {
          sendControlDeny(parsed.requestId)
          continue
        }
        usedControlToolIds.add(parsed.toolUseId)
        const inputSnapshot = structuredClone(parsed.input ?? {})
        if (!!options.mcp && isAllowedYarcTool(parsed.toolName)) {
          sendControlAllow(parsed.requestId, inputSnapshot)
        } else if (options.mode === 'browser-only') {
          sendControlDeny(parsed.requestId)
        } else {
          const localId = `claude-req-${nextApprovalSeq++}`
          pendingControls.set(localId, { requestId: parsed.requestId, toolUseId: parsed.toolUseId, input: inputSnapshot })
          const summary = Object.keys(inputSnapshot).length ? redactSecretToken(JSON.stringify(inputSnapshot), secretToken) : parsed.toolName
          emitPermission({ id: localId, kind: 'tool', provider: 'claude', toolName: parsed.toolName, summary })
        }
      } else if (parsed.kind === 'notice' && parsed.text) {
        emitNotice(parsed.text)
      } else if (parsed.kind === 'done') {
        clearCancelTimer()
        const wasCancelled = cancelPending
        turnInFlight = false
        cancelPending = false
        for (const localId of [...pendingControls.keys()]) replyControl(localId, false)
        pendingControls.clear()
        const hadStreamed = streamedAnyDelta
        streamedAnyDelta = false
        blockToToolId.clear()
        notifying = true
        try {
          if (!wasCancelled) flushStreams()
          else { deltaStream.clear(); thinkingStream.clear() }
          if (closed) return
          if (!wasCancelled && !hadStreamed && parsed.text && !parsed.isError) {
            events.onDelta(redactSecretToken(parsed.text, secretToken), `claude-${turnSeq}-result`)
          }
          if (closed) return
          if (wasCancelled) emitDone({ ...parsed.usage, model: resolvedModel ?? parsed.usage?.model }, 'interrupted')
          else if (parsed.isError) emitError(parsed.error ?? 'Claude Code returned an error.')
          else emitDone({ ...parsed.usage, model: resolvedModel ?? parsed.usage?.model }, 'completed')
        } finally {
          notifying = false
        }
        drainQueue()
      }
    }
  }

  child.stdout.on('data', (chunk: Buffer) => {
    buffer += stdoutDecoder.write(chunk)
    drainingChunk = true
    try {
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const fromPriorTurn = bufferedLinePreTurn
        bufferedLinePreTurn = false
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line) processLine(line, fromPriorTurn)
        newline = buffer.indexOf('\n')
      }
    } finally {
      drainingChunk = false
    }
    drainQueue()
  })

  child.stdout.on('end', () => {
    buffer += stdoutDecoder.end()
    const fromPriorTurn = bufferedLinePreTurn
    bufferedLinePreTurn = false
    const tail = buffer.trim()
    buffer = ''
    drainingChunk = true
    try {
      if (tail) processLine(tail, fromPriorTurn)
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
    clearStdinErrorTimer()
    if (!closed) {
      closed = true
      emitExit(`Failed to start Claude Code: ${err.message}`)
    }
  })

  child.on('close', (code) => {
    clearCancelTimer()
    clearStdinErrorTimer()
    const cleanStderr = redactStderrTail(`${stderrTail}${stderrDecoder.end()}`, stderrTruncated, secretToken)
    stderrTail = ''
    if (!closed) {
      closed = true
      const hint = /unknown option|unrecognized option/i.test(cleanStderr)
        ? 'Your installed Claude Code CLI does not support a required flag. Update Claude Code and try again.'
        : /log\s*in|auth|unauthorized|invalid\s+api\s+key/i.test(cleanStderr)
          ? 'Sign in with `claude auth login` (or configure your API key or cloud provider) in your terminal and try again.'
          : /rate.?limit|overloaded|429/i.test(cleanStderr)
            ? 'Claude Code reached a temporary usage limit. Please try again in a moment.'
            : cleanStderr.trim().split('\n').slice(-2).join(' ')
      emitExit(code ? hint || `Claude Code exited unexpectedly (code ${code}).` : undefined)
    }
  })

  const dispose = (): void => {
    if (closed) return
    closed = true
    turnInFlight = false
    cancelPending = false
    pendingSends.length = 0
    pendingControls.clear()
    opaqueToolIds.clear()
    deltaStream.clear()
    thinkingStream.clear()
    clearCancelTimer()
    clearStdinErrorTimer()
    try {
      child.stdin.end()
      child.kill('SIGTERM')
      setTimeout(() => {
        try {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
        } catch {
          // Process already exited before the grace timeout fired.
        }
      }, 2000).unref()
    } catch {
      // Already exited.
    }
  }

  child.stdin.on('error', (err) => {
    stdinBroken = true
    if (closed || stdinErrorTimer) return
    // Give `close` a brief window to surface stderr hints before tearing down a child that closed stdin but stayed alive.
    stdinErrorTimer = setTimeout(() => {
      stdinErrorTimer = undefined
      if (closed) return
      dispose()
      emitExit(`Failed to communicate with Claude Code: ${err.message}`)
    }, 400)
    stdinErrorTimer.unref()
  })

  const sendTurnNow = (prompt: string): void => {
    if (buffer.length > 0) bufferedLinePreTurn = true
    turnSeq++
    messageSeq = 0
    streamedAnyDelta = false
    streamedTextInMessage = false
    streamedThinkingInMessage = false
    turnInFlight = true
    cancelPending = false
    clearCancelTimer()
    seenToolIds.clear()
    usedControlToolIds.clear()
    opaqueToolIds.clear()
    blockToToolId.clear()
    deltaStream.clear()
    thinkingStream.clear()
    writeJson({ type: 'user', message: { role: 'user', content: prompt } })
  }

  const drainQueue = (): void => {
    if (closed || notifying || drainingChunk || turnInFlight || cancelPending || !pendingSends.length) return
    const next = pendingSends.shift()
    if (next !== undefined) sendTurnNow(next)
  }

  return {
    // Claude Code pins model and effort at process startup; changing them starts a new process.
    send(prompt: string): void {
      if (closed) return
      pendingSends.push(prompt)
      drainQueue()
    },
    cancel(): void {
      if (closed) return
      pendingSends.length = 0
      if (!turnInFlight) { emitDone(undefined, 'interrupted'); return }
      cancelPending = true
      for (const localId of [...pendingControls.keys()]) replyControl(localId, false)
      writeJson({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } })
      clearCancelTimer()
      cancelTimer = setTimeout(() => {
        if (cancelPending && !closed) {
          cancelPending = false
          turnInFlight = false
          pendingSends.length = 0
          dispose()
          emitExit()
        }
      }, INTERRUPT_GRACE_MS)
      cancelTimer.unref()
    },
    answerPermission(id: string, allow: boolean): void {
      if (closed || !pendingControls.has(id)) return
      replyControl(id, allow)
    },
    dispose
  }
}
