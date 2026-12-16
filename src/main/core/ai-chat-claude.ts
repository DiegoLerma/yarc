import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { AiChatSecurityMode, AiChatUsage } from '../../shared/ai-chat.ts'
import type { AiChatAdapterEvents, AiChatProcess, AiChatSpawnOptions } from './ai-chat-runner.ts'

export const CLAUDE_PANEL_MCP_NAME = 'yarc_panel'

export function isAllowedYarcTool(name: string): boolean {
  return name.startsWith(`mcp__${CLAUDE_PANEL_MCP_NAME}__`)
}

export function unexpectedInitTools(tools: unknown, mode: AiChatSecurityMode, hasMcp = true): string[] {
  if (mode !== 'browser-only' || !Array.isArray(tools)) return []
  return tools.filter((entry): entry is string => typeof entry === 'string' && (!hasMcp || !isAllowedYarcTool(entry)))
}

export interface ParsedClaudeLine {
  kind:
    | 'init'
    | 'messageStart'
    | 'delta'
    | 'thinking'
    | 'toolStart'
    | 'toolInputDelta'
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
  input?: Record<string, unknown>
  usage?: AiChatUsage
  error?: string
  snapshotBlocks?: { kind: 'text' | 'thinking' | 'tool_use'; text?: string; toolId?: string; toolName?: string; toolInput?: string }[]
}

function summarizeToolResult(content: unknown): string | undefined {
  if (typeof content === 'string') return content.slice(0, 320)
  if (Array.isArray(content)) {
    const texts = content
      .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).text === 'string')
      .map((entry) => String(entry.text))
    if (texts.length) return texts.join('\n').slice(0, 320)
  }
  return undefined
}

/** Parses one Claude Code NDJSON line into zero or more normalized events (e.g. multiple parallel `tool_result` blocks in one `user` message). */
export function parseClaudeStreamEvents(line: string): ParsedClaudeLine[] {
  let msg: Record<string, unknown>
  try {
    msg = JSON.parse(line) as Record<string, unknown>
  } catch {
    return []
  }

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
    const ev = msg.event as Record<string, unknown>
    const index = typeof ev.index === 'number' ? ev.index : undefined
    if (ev.type === 'message_start') return [{ kind: 'messageStart' }]
    if (ev.type === 'content_block_start' && ev.content_block && typeof ev.content_block === 'object') {
      const block = ev.content_block as Record<string, unknown>
      if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        return [{ kind: 'toolStart', toolId: block.id, toolName: block.name, index }]
      }
      return []
    }
    if (ev.type === 'content_block_delta' && ev.delta && typeof ev.delta === 'object') {
      const delta = ev.delta as Record<string, unknown>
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
        const toolInput = block.input && typeof block.input === 'object' ? JSON.stringify(block.input).slice(0, 320) : undefined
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
          toolOutput: summarizeToolResult(resultBlock.content)
        })
      }
    }
    return results
  }

  if (msg.type === 'control_request' && typeof msg.request_id === 'string' && msg.request && typeof msg.request === 'object') {
    const req = msg.request as Record<string, unknown>
    if (req.subtype === 'can_use_tool' && typeof req.tool_name === 'string') {
      return [
        {
          kind: 'controlRequest',
          requestId: msg.request_id,
          toolName: req.tool_name,
          input: req.input && typeof req.input === 'object' ? (req.input as Record<string, unknown>) : {}
        }
      ]
    }
    return []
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

const INTERRUPT_GRACE_MS = 4000

export function claudeArgs(options: Pick<AiChatSpawnOptions, 'mode' | 'effort' | 'model' | 'systemPrompt'>, mcpConfigFile?: string): string[] {
  const args: string[] = ['-p', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--no-session-persistence', '--effort', options.effort]
  if (options.mode === 'browser-only') {
    args.push('--tools', '', '--strict-mcp-config', '--permission-mode', 'manual', '--permission-prompts', 'none')
  } else {
    args.push('--permission-mode', 'manual', '--permission-prompts', 'host', '--permission-prompt-tool', 'stdio')
  }
  if (mcpConfigFile) args.push('--mcp-config', mcpConfigFile, '--allowedTools', `mcp__${CLAUDE_PANEL_MCP_NAME}__*`)
  if (options.model && options.model !== 'default') args.push('--model', options.model)
  if (options.systemPrompt) args.push('--append-system-prompt', options.systemPrompt)
  return args
}

function summarizeControlInput(toolName: string, input: Record<string, unknown> | undefined): string {
  if (toolName === 'Bash' && typeof input?.command === 'string' && input.command.trim()) return input.command.trim().slice(0, 220)
  if (typeof input?.file_path === 'string' && input.file_path.trim()) return input.file_path.trim().slice(0, 220)
  return input && Object.keys(input).length ? JSON.stringify(input).slice(0, 220) : toolName
}

export function spawnClaudeProcess(options: AiChatSpawnOptions, events: AiChatAdapterEvents): AiChatProcess {
  let mcpConfigFile: string | undefined
  if (options.mcp) {
    mcpConfigFile = join(options.configDir, `mcp-${randomUUID()}.json`)
    const payload = { mcpServers: { [CLAUDE_PANEL_MCP_NAME]: { type: 'http', url: options.mcp.url, headers: { Authorization: `Bearer ${options.mcp.token}` } } } }
    writeFileSync(mcpConfigFile, JSON.stringify(payload), { mode: 0o600 })
    if (process.platform !== 'win32') chmodSync(mcpConfigFile, 0o600)
  }

  const args = claudeArgs(options, mcpConfigFile)

  const child: ChildProcessWithoutNullStreams = spawn(options.binary, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  })

  const stdoutDecoder = new StringDecoder('utf8')
  const stderrDecoder = new StringDecoder('utf8')
  let buffer = ''
  let stderrTail = ''
  let closed = false
  let stdinBroken = false
  let turnSeq = 0
  let messageSeq = 0
  let streamedAnyDelta = false
  let streamedTextInMessage = false
  let streamedThinkingInMessage = false
  let cancelPending = false
  let cancelTimer: ReturnType<typeof setTimeout> | undefined
  let stdinErrorTimer: ReturnType<typeof setTimeout> | undefined
  let resolvedModel: string | undefined
  const seenToolIds = new Set<string>()
  const blockToToolId = new Map<number, { id: string; name: string; input: string }>()
  const pendingControls = new Map<string, Record<string, unknown>>()

  const blockIdFor = (kind: 'text' | 'thinking', index?: number): string => `claude-${turnSeq}-${messageSeq}-${kind}-${index ?? 0}`

  const clearCancelTimer = (): void => {
    if (cancelTimer) { clearTimeout(cancelTimer); cancelTimer = undefined }
  }
  const clearStdinErrorTimer = (): void => {
    if (stdinErrorTimer) { clearTimeout(stdinErrorTimer); stdinErrorTimer = undefined }
  }

  const cleanupConfig = (): void => {
    if (!mcpConfigFile) return
    try {
      rmSync(mcpConfigFile, { force: true })
    } catch {
      // Best-effort cleanup of the ephemeral token config.
    }
    mcpConfigFile = undefined
  }

  const writeJson = (payload: object): void => {
    if (closed || stdinBroken || child.stdin.destroyed || !child.stdin.writable) return
    child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  const replyControl = (requestId: string, allow: boolean): void => {
    const updatedInput = pendingControls.get(requestId) ?? {}
    pendingControls.delete(requestId)
    writeJson({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response: allow
          ? { behavior: 'allow', updatedInput }
          : { behavior: 'deny', message: 'Denied by YARC browser-only security policy or user.' }
      }
    })
  }

  const processLine = (line: string): void => {
    const parsedEvents = parseClaudeStreamEvents(line)
    for (const parsed of parsedEvents) {
      if (parsed.kind === 'init') {
        resolvedModel = parsed.model
        const forbidden = unexpectedInitTools(parsed.tools, options.mode, !!options.mcp)
        if (forbidden.length) {
          dispose()
          events.onExit(`Isolation check failed: Claude loaded unexpected tools (${forbidden.slice(0, 4).join(', ')}).`)
          return
        }
      } else if (parsed.kind === 'messageStart') {
        messageSeq++
        streamedTextInMessage = false
        streamedThinkingInMessage = false
        blockToToolId.clear()
      } else if (parsed.kind === 'delta' && parsed.text) {
        if (cancelPending) continue
        streamedAnyDelta = true
        streamedTextInMessage = true
        events.onDelta(parsed.text, blockIdFor('text', parsed.index))
      } else if (parsed.kind === 'thinking' && parsed.text) {
        if (cancelPending) continue
        streamedThinkingInMessage = true
        events.onThinking(parsed.text, blockIdFor('thinking', parsed.index))
      } else if (parsed.kind === 'toolStart' && parsed.toolId && parsed.toolName) {
        if (cancelPending) continue
        seenToolIds.add(parsed.toolId)
        if (parsed.index !== undefined) blockToToolId.set(parsed.index, { id: parsed.toolId, name: parsed.toolName, input: '' })
        events.onTool({ id: parsed.toolId, name: parsed.toolName, status: 'running' })
      } else if (parsed.kind === 'toolInputDelta' && parsed.index !== undefined && parsed.text) {
        if (cancelPending) continue
        const tracked = blockToToolId.get(parsed.index)
        if (tracked && tracked.input.length < 400) {
          tracked.input += parsed.text
          events.onTool({ id: tracked.id, name: tracked.name, status: 'running', input: tracked.input.slice(0, 320) })
        }
      } else if (parsed.kind === 'assistantSnapshot' && parsed.snapshotBlocks) {
        if (cancelPending) continue
        // Reconcile any blocks that arrived without partial stream_events, without duplicating streamed deltas.
        let snapIdx = 0
        for (const block of parsed.snapshotBlocks) {
          if (block.kind === 'thinking' && block.text && !streamedThinkingInMessage) {
            events.onThinking(block.text, `claude-${turnSeq}-${messageSeq}-snap-think-${snapIdx++}`)
          } else if (block.kind === 'tool_use' && block.toolId && block.toolName && !seenToolIds.has(block.toolId)) {
            seenToolIds.add(block.toolId)
            events.onTool({ id: block.toolId, name: block.toolName, status: 'running', input: block.toolInput })
          } else if (block.kind === 'text' && block.text && !streamedTextInMessage) {
            streamedAnyDelta = true
            events.onDelta(block.text, `claude-${turnSeq}-${messageSeq}-snap-text-${snapIdx++}`)
          }
        }
      } else if (parsed.kind === 'toolResult' && parsed.toolId) {
        events.onTool({ id: parsed.toolId, name: '', status: parsed.isError ? 'error' : 'done', output: parsed.toolOutput })
      } else if (parsed.kind === 'controlRequest' && parsed.requestId && parsed.toolName) {
        pendingControls.set(parsed.requestId, parsed.input ?? {})
        if (cancelPending) {
          replyControl(parsed.requestId, false)
        } else if (!!options.mcp && isAllowedYarcTool(parsed.toolName)) {
          replyControl(parsed.requestId, true)
        } else if (options.mode === 'browser-only') {
          replyControl(parsed.requestId, false)
        } else {
          events.onPermission({ id: parsed.requestId, kind: 'tool', provider: 'claude', toolName: parsed.toolName, summary: summarizeControlInput(parsed.toolName, parsed.input) })
        }
      } else if (parsed.kind === 'notice' && parsed.text) {
        events.onNotice?.(parsed.text)
      } else if (parsed.kind === 'done') {
        clearCancelTimer()
        const wasCancelled = cancelPending
        cancelPending = false
        if (!streamedAnyDelta && parsed.text && !parsed.isError) events.onDelta(parsed.text, `claude-${turnSeq}-result`)
        streamedAnyDelta = false
        blockToToolId.clear()
        if (wasCancelled) {
          events.onDone({ ...parsed.usage, model: resolvedModel ?? parsed.usage?.model }, 'interrupted')
        } else if (parsed.isError) {
          events.onError(parsed.error ?? 'Claude Code returned an error.')
        } else {
          events.onDone({ ...parsed.usage, model: resolvedModel ?? parsed.usage?.model }, 'completed')
        }
      }
    }
  }

  child.stdout.on('data', (chunk: Buffer) => {
    buffer += stdoutDecoder.write(chunk)
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (line) processLine(line)
      newline = buffer.indexOf('\n')
    }
  })

  child.stdout.on('end', () => {
    buffer += stdoutDecoder.end()
    const tail = buffer.trim()
    buffer = ''
    if (tail) processLine(tail)
  })

  child.stderr.on('data', (chunk: Buffer) => {
    const clean = stderrDecoder.write(chunk).replace(/Bearer\s+[A-Za-z0-9._-]+/g, 'Bearer [redacted]')
    stderrTail = `${stderrTail}${clean}`.slice(-1200)
  })

  child.on('error', (err) => {
    clearCancelTimer()
    clearStdinErrorTimer()
    cleanupConfig()
    if (!closed) {
      closed = true
      events.onExit(`Failed to start Claude Code: ${err.message}`)
    }
  })

  child.on('exit', () => {
    cleanupConfig()
  })

  child.on('close', (code) => {
    clearCancelTimer()
    clearStdinErrorTimer()
    cleanupConfig()
    stderrTail = `${stderrTail}${stderrDecoder.end()}`.slice(-1200)
    if (!closed) {
      closed = true
      const hint = /login|auth|unauthorized/i.test(stderrTail)
        ? 'Sign in by running `claude login` in your terminal and try again.'
        : /rate.?limit|overloaded|429/i.test(stderrTail)
          ? 'Claude Code reached a temporary usage limit. Please try again in a moment.'
          : stderrTail.trim().split('\n').slice(-2).join(' ')
      events.onExit(code ? hint || `Claude Code exited unexpectedly (code ${code}).` : undefined)
    }
  })

  const dispose = (): void => {
    if (closed) return
    closed = true
    clearCancelTimer()
    clearStdinErrorTimer()
    cleanupConfig()
    try {
      child.stdin.end()
      child.kill('SIGTERM')
      setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') }, 2000).unref()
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
      events.onExit(`Failed to communicate with Claude Code: ${err.message}`)
    }, 400)
    stdinErrorTimer.unref()
  })

  return {
    send(prompt: string): void {
      turnSeq++
      messageSeq = 0
      streamedAnyDelta = false
      streamedTextInMessage = false
      streamedThinkingInMessage = false
      cancelPending = false
      clearCancelTimer()
      seenToolIds.clear()
      blockToToolId.clear()
      writeJson({ type: 'user', message: { role: 'user', content: prompt } })
    },
    cancel(): void {
      cancelPending = true
      writeJson({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } })
      clearCancelTimer()
      cancelTimer = setTimeout(() => {
        if (cancelPending && !closed) {
          cancelPending = false
          dispose()
          events.onExit()
        }
      }, INTERRUPT_GRACE_MS)
      cancelTimer.unref()
    },
    answerPermission(id: string, allow: boolean): void {
      replyControl(id, allow)
    },
    dispose
  }
}
