import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { BlockStreamRedactor, redactSecretToken, redactStderrTail, redactToolEvent, redactUsage, type AiChatUsage } from '../../shared/ai-chat.ts'
import type { AiChatAdapterEvents, AiChatProcess, AiChatSpawnOptions } from './ai-chat-runner.ts'
import {
  claudeArgs,
  claudeControlDenyResponse,
  claudeExitHint,
  claudeMcpConfig,
  initIsolationError,
  parseClaudeStreamEvents,
  translateClaudeError
} from './ai-chat-claude-protocol.ts'

const INTERRUPT_GRACE_MS = 4000

export function terminateChild(child: ChildProcessWithoutNullStreams, graceMs = 2000): void {
  try {
    child.stdin.end()
    child.kill('SIGTERM')
    setTimeout(() => {
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      } catch {
        // Process already exited before the grace timeout fired.
      }
    }, graceMs).unref()
  } catch {
    // Already exited.
  }
}

export function attachLineReader(
  stream: Readable,
  onLine: (line: string) => void,
  hooks?: { isStopped?: () => boolean; onChunkStart?: () => void; onChunkEnd?: () => void }
): void {
  const decoder = new StringDecoder('utf8')
  let parts: string[] = []
  const stopped = (): boolean => hooks?.isStopped?.() === true

  stream.on('data', (chunk: Buffer) => {
    const text = decoder.write(chunk)
    if (!text) return
    hooks?.onChunkStart?.()
    try {
      let start = 0
      let newline = text.indexOf('\n')
      while (newline >= 0) {
        const piece = text.slice(start, newline)
        const line = (parts.length ? `${parts.join('')}${piece}` : piece).trim()
        parts = []
        start = newline + 1
        if (line) onLine(line)
        if (stopped()) break
        newline = text.indexOf('\n', start)
      }
      if (stopped()) parts = []
      else if (start < text.length) parts.push(start === 0 ? text : text.slice(start))
    } finally {
      hooks?.onChunkEnd?.()
    }
  })

  stream.on('end', () => {
    const tailText = decoder.end()
    if (tailText) parts.push(tailText)
    const tail = parts.join('').trim()
    parts = []
    hooks?.onChunkStart?.()
    try {
      if (tail && !stopped()) onLine(tail)
    } finally {
      hooks?.onChunkEnd?.()
    }
  })
}

export function spawnClaudeProcess(options: AiChatSpawnOptions, events: AiChatAdapterEvents): AiChatProcess {
  const inlineMcpConfig = options.mcp ? claudeMcpConfig(options.mcp.url) : undefined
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

  const stderrDecoder = new StringDecoder('utf8')
  let stderrTail = ''
  let stderrTruncated = false
  let closed = false
  let stdinBroken = false
  let turnSeq = 0
  let messageSeq = 0
  let snapBlockSeq = 0
  let nextToolSeq = 1
  let streamedAnyDelta = false
  let streamedThinkingInMessage = false
  let streamedTextBlocks: ({ blockId: string; raw: string } | undefined)[] = []
  const streamedTextByIndex = new Map<number, { blockId: string; raw: string }>()
  let reconciledTextIdx = 0
  let reconciledSnapshotTexts: string[] = []
  let turnInFlight = false
  let cancelPending = false
  let notifying = false
  let drainingChunk = false
  const pendingSends: string[] = []
  let pendingSnapshotText: { text: string; blockId: string }[] = []
  let cancelTimer: ReturnType<typeof setTimeout> | undefined
  let stdinErrorTimer: ReturnType<typeof setTimeout> | undefined
  let resolvedModel: string | undefined
  let sawValidInit = false
  const startedTools = new Set<string>()
  const opaqueToolIds = new Map<string, string>()

  const secretToken = options.mcp?.token
  const deltaStream = new BlockStreamRedactor(secretToken)
  const thinkingStream = new BlockStreamRedactor(secretToken)

  const opaqueToolId = (raw: string): string => {
    let id = opaqueToolIds.get(raw)
    if (!id) {
      id = `claude-tool-${nextToolSeq++}`
      opaqueToolIds.set(raw, id)
    }
    return id
  }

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

  const flushPendingSnapshotText = (): void => {
    if (!pendingSnapshotText.length) return
    const buffered = pendingSnapshotText
    pendingSnapshotText = []
    for (const item of buffered) {
      if (closed) return
      streamedAnyDelta = true
      events.onDelta(redactSecretToken(item.text, secretToken), item.blockId)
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

  const emitExit = (message?: string): void => events.onExit(message === undefined ? undefined : redactSecretToken(message, secretToken))

  const emitError = (message: string): void => {
    if (!closed) events.onError(redactSecretToken(message, secretToken))
  }

  const resetMessageStream = (): void => {
    streamedThinkingInMessage = false
    streamedTextBlocks = []
    streamedTextByIndex.clear()
    reconciledTextIdx = 0
    reconciledSnapshotTexts = []
  }

  const blockIdFor = (kind: 'text' | 'thinking', index?: number): string => `claude-${turnSeq}-${messageSeq}-${kind}-${index ?? 0}`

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

  const writeJson = (payload: object): void => {
    if (closed || stdinBroken || child.stdin.destroyed || !child.stdin.writable) return
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`)
    } catch {
      stdinBroken = true
    }
  }

  const processLine = (line: string): void => {
    if (closed) return
    const parsedEvents = parseClaudeStreamEvents(line, secretToken)
    for (const parsed of parsedEvents) {
      if (closed) return
      if (parsed.kind === 'init') {
        resolvedModel = parsed.model ? redactSecretToken(parsed.model, secretToken) : undefined
        const isolationError = initIsolationError(parsed.tools, parsed.mcpServers, !!options.mcp)
        if (isolationError) {
          dispose()
          emitExit(isolationError)
          return
        }
        sawValidInit = true
      } else if (!sawValidInit && parsed.kind !== 'notice') {
        dispose()
        emitExit('Isolation check failed: Claude responded without a valid init event.')
        return
      } else if (parsed.kind === 'messageStart') {
        if (!cancelPending) {
          flushStreams()
          flushPendingSnapshotText()
        } else {
          deltaStream.clear()
          thinkingStream.clear()
          pendingSnapshotText = []
        }
        messageSeq++
        resetMessageStream()
      } else if (parsed.kind === 'delta' && parsed.text) {
        if (cancelPending) continue
        streamedAnyDelta = true
        const idx = parsed.index ?? 0
        let entry = streamedTextByIndex.get(idx)
        if (!entry) {
          entry = { blockId: blockIdFor('text', parsed.index), raw: '' }
          streamedTextByIndex.set(idx, entry)
          streamedTextBlocks.push(entry)
        }
        entry.raw += parsed.text
        emitDelta(parsed.text, entry.blockId)
      } else if (parsed.kind === 'thinking' && parsed.text) {
        if (cancelPending) continue
        streamedThinkingInMessage = true
        emitThinking(parsed.text, blockIdFor('thinking', parsed.index))
      } else if (parsed.kind === 'toolStart' && parsed.toolId && parsed.toolName) {
        if (cancelPending) continue
        flushPendingSnapshotText()
        startedTools.add(parsed.toolId)
        emitTool({ id: parsed.toolId, name: parsed.toolName, status: 'running' })
      } else if (parsed.kind === 'assistantSnapshot' && parsed.snapshotBlocks) {
        if (cancelPending) continue
        const snapTexts = parsed.snapshotBlocks.filter((block) => block.kind === 'text' && block.text)
        // Claude usually emits one assistant snapshot per completed block; only restart from 0 when a snapshot repeats prior blocks cumulatively.
        const isCumulative =
          reconciledTextIdx > 0 &&
          snapTexts.length > reconciledTextIdx &&
          snapTexts.slice(0, reconciledTextIdx).every((block, idx) => block.text === reconciledSnapshotTexts[idx])
        let skipTextBlocks = isCumulative ? reconciledTextIdx : 0
        for (const block of parsed.snapshotBlocks) {
          if (closed) return
          if (block.kind === 'thinking' && block.text && !streamedThinkingInMessage) {
            events.onThinking(redactSecretToken(block.text, secretToken), `claude-${turnSeq}-snap-think-${snapBlockSeq++}`)
          } else if (block.kind === 'tool_use' && block.toolId && block.toolName) {
            flushPendingSnapshotText()
            if (!startedTools.has(block.toolId) || block.toolInput) {
              startedTools.add(block.toolId)
              emitTool({ id: block.toolId, name: block.toolName, status: 'running', input: block.toolInput })
            }
          } else if (block.kind === 'text' && block.text) {
            if (skipTextBlocks > 0) {
              skipTextBlocks--
              continue
            }
            const idx = reconciledTextIdx++
            reconciledSnapshotTexts[idx] = block.text
            const streamed = streamedTextBlocks[idx]
            if (!streamed) {
              while (streamedTextBlocks.length <= idx) streamedTextBlocks.push(undefined)
              // Defer non-streamed text until `result` confirms this turn is not an auth or API error (which Claude repeats in `result`).
              pendingSnapshotText.push({ text: block.text, blockId: `claude-${turnSeq}-snap-text-${snapBlockSeq++}` })
            } else if (block.text.startsWith(streamed.raw) && block.text.length > streamed.raw.length) {
              // Reconcile recovered text per block through the same stream redactor so tokens split across recovery stay redacted.
              const missing = block.text.slice(streamed.raw.length)
              streamed.raw = block.text
              emitDelta(missing, streamed.blockId)
            }
          }
        }
      } else if (parsed.kind === 'toolResult' && parsed.toolId) {
        // A tool_result starts a new assistant reply phase even if Claude omits an intervening `message_start` stream event.
        if (!cancelPending) flushStreams()
        resetMessageStream()
        emitTool({ id: parsed.toolId, name: '', status: parsed.isError ? 'error' : 'done', output: parsed.toolOutput })
      } else if (parsed.kind === 'controlRequest' && parsed.requestId) {
        writeJson(claudeControlDenyResponse(parsed.requestId))
      } else if (parsed.kind === 'notice' && parsed.text) {
        emitNotice(parsed.text)
      } else if (parsed.kind === 'done') {
        clearCancelTimer()
        const wasCancelled = cancelPending
        turnInFlight = false
        cancelPending = false
        const hadStreamed = streamedAnyDelta
        streamedAnyDelta = false
        notifying = true
        try {
          if (!wasCancelled && !parsed.isError) {
            const lastStreamed = streamedTextBlocks.length === 1 ? streamedTextBlocks[0] : undefined
            // Push any suffix recovered via `result` BEFORE flushing so secrets split across the stream boundary stay redacted.
            if (lastStreamed && parsed.text && parsed.text.startsWith(lastStreamed.raw) && parsed.text.length > lastStreamed.raw.length) {
              const missing = parsed.text.slice(lastStreamed.raw.length)
              lastStreamed.raw = parsed.text
              emitDelta(missing, lastStreamed.blockId)
            }
            flushStreams()
            if (closed) return
            flushPendingSnapshotText()
            if (!hadStreamed && !streamedAnyDelta && parsed.text) {
              events.onDelta(redactSecretToken(parsed.text, secretToken), `claude-${turnSeq}-result`)
            }
          } else {
            deltaStream.clear()
            thinkingStream.clear()
            pendingSnapshotText = []
          }
          if (closed) return
          if (wasCancelled) {
            emitDone({ ...parsed.usage, model: resolvedModel ?? parsed.usage?.model }, 'interrupted')
          } else if (parsed.isError) {
            const rawError = parsed.error ?? 'Claude Code returned an error.'
            emitError(translateClaudeError(rawError) ?? rawError)
          } else {
            emitDone({ ...parsed.usage, model: resolvedModel ?? parsed.usage?.model }, 'completed')
          }
        } finally {
          notifying = false
        }
        drainQueue()
      }
    }
  }

  attachLineReader(child.stdout, processLine, {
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
    clearCancelTimer()
    clearStdinErrorTimer()
    if (!closed) {
      closed = true
      emitExit(`Failed to start Claude Code: ${err.message}`)
    }
  })

  child.on('close', (code, signal) => {
    clearCancelTimer()
    clearStdinErrorTimer()
    const cleanStderr = redactStderrTail(`${stderrTail}${stderrDecoder.end()}`, stderrTruncated, secretToken)
    stderrTail = ''
    if (!closed) {
      closed = true
      emitExit(claudeExitHint(cleanStderr, code, signal))
    }
  })

  const dispose = (): void => {
    if (closed) return
    closed = true
    turnInFlight = false
    cancelPending = false
    pendingSends.length = 0
    pendingSnapshotText = []
    startedTools.clear()
    opaqueToolIds.clear()
    deltaStream.clear()
    thinkingStream.clear()
    clearCancelTimer()
    clearStdinErrorTimer()
    terminateChild(child, 2000)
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
    turnSeq++
    messageSeq = 0
    snapBlockSeq = 0
    streamedAnyDelta = false
    resetMessageStream()
    turnInFlight = true
    cancelPending = false
    pendingSnapshotText = []
    clearCancelTimer()
    startedTools.clear()
    opaqueToolIds.clear()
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
      pendingSnapshotText = []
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
    dispose
  }
}
