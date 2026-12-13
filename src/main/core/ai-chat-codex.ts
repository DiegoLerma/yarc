import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { BlockStreamRedactor, redactPermissionRequest, redactSecretToken, redactStderrTail, redactToolEvent, redactUsage, type AiChatUsage } from '../../shared/ai-chat.ts'
import type { AiChatAdapterEvents, AiChatProcess, AiChatSpawnOptions, AiChatTurnOptions } from './ai-chat-runner.ts'
import {
  cleanCodexStderrHint, CODEX_PANEL_MCP_NAME, codexApprovalPayload, codexEnvFor, codexSpawnArgs,
  codexThreadStartParams, codexTurnStartParams, parseCodexAppServerLine, parseCodexConfigMcps,
  parseCodexMcpStatusPage, type ParsedCodexRpc, type PendingCodexApproval
} from './ai-chat-codex-protocol.ts'

type CodexServerRequest = Extract<ParsedCodexRpc, { kind: 'serverRequest' }>
type CodexTurnCompleted = Extract<ParsedCodexRpc, { kind: 'turnCompleted' }>

export { CODEX_PANEL_MCP_NAME, codexSpawnArgs, codexThreadStartParams, parseCodexAppServerLine }
export type { CodexApprovalKind, ParsedCodexRpc } from './ai-chat-codex-protocol.ts'

const INTERRUPT_GRACE_MS = 4000

/** Runs Codex via persistent `codex app-server --stdio` JSON-RPC 2.0 (streaming deltas, persistent threads, per-turn model/effort, interactive approvals). */
export function spawnCodexProcess(options: AiChatSpawnOptions, events: AiChatAdapterEvents): AiChatProcess {
  let disposed = false, turnInFlight = false, cancelRequested = false, notifying = false, drainingChunk = false, bufferedLinePreTurn = false
  let phase: 'init' | 'audit' | 'thread' | 'ready' = 'init'
  let threadId: string | undefined, activeTurnId: string | undefined, activeTurnError: string | undefined
  let activeTurnStartedAt = 0, activeTurnModel = options.model, latestUsage: AiChatUsage = {}
  let nextRpcId = 1, nextApprovalSeq = 1, nextItemSeq = 1, initReqId = 0, configReqId = 0, mcpStatusReqId = 0, statusPages = 0, threadReqId = 0, turnReqId = 0
  let configMcpNames: string[] | undefined, statusMcpNames: string[] | undefined
  const collectedStatusMcpNames = new Set<string>(), seenStatusCursors = new Set<string>()
  const pendingSends: { prompt: string; turnOptions?: AiChatTurnOptions }[] = []
  let cancelTimer: ReturnType<typeof setTimeout> | undefined
  const streamedAgentItems = new Set<string>(), streamedReasonItems = new Set<string>(), completedTurnIds = new Set<string>()
  const pendingApprovals = new Map<string, PendingCodexApproval>(), fileChangesByItemId = new Map<string, { summary?: string; fingerprint?: string; grantRoot?: string } | null>()
  const seenServerRpcIds = new Set<string>(), opaqueItemIds = new Map<string, string>()
  const deferredTurnEvents: ParsedCodexRpc[] = [], earlyCompletedTurns = new Map<string, CodexTurnCompleted>()
  const secretToken = options.mcp?.token
  const deltaStream = new BlockStreamRedactor(secretToken), thinkingStream = new BlockStreamRedactor(secretToken)
  const opaqueItemId = (raw: string): string => { let id = opaqueItemIds.get(raw); if (!id) { id = `codex-item-${nextItemSeq++}`; opaqueItemIds.set(raw, id) } return id }
  const fileChangeKey = (tId?: string, uId?: string, iId?: string): string | undefined => (tId && uId && iId ? `${tId}\0${uId}\0${iId}` : undefined)
  const emitDelta = (text: string, rawItemId: string): void => { if (disposed) return; const id = opaqueItemId(rawItemId); const clean = deltaStream.push(id, text); if (clean) events.onDelta(clean, id) }
  const emitThinking = (text: string, rawItemId: string): void => { if (disposed) return; const id = opaqueItemId(rawItemId); const clean = thinkingStream.push(id, text); if (clean) events.onThinking(clean, id) }
  const emitTool = (tool: Parameters<AiChatAdapterEvents['onTool']>[0]): void => { if (!disposed) events.onTool(redactToolEvent({ ...tool, id: opaqueItemId(tool.id) }, secretToken)) }
  const emitPermission = (req: Parameters<AiChatAdapterEvents['onPermission']>[0]): void => { if (!disposed) events.onPermission(redactPermissionRequest(req, secretToken)) }
  const emitDone = (usage: AiChatUsage | undefined, status: 'completed' | 'interrupted'): void => { if (!disposed) events.onDone(redactUsage(usage, secretToken), status) }
  const emitNotice = (message: string): void => { if (!disposed) events.onNotice?.(redactSecretToken(message, secretToken)) }
  const emitExit = (message?: string): void => events.onExit(message === undefined ? undefined : redactSecretToken(message, secretToken))
  const emitError = (message: string): void => { if (!disposed) events.onError(redactSecretToken(message, secretToken)) }

  let child: ChildProcessWithoutNullStreams
  try {
    child = spawn(options.binary, codexSpawnArgs(options), {
      cwd: options.cwd,
      env: codexEnvFor(options),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
  } catch (err) {
    throw new Error(redactSecretToken(`Failed to start Codex: ${err instanceof Error ? err.message : String(err)}`, options.mcp?.token))
  }

  const stdoutDecoder = new StringDecoder('utf8'), stderrDecoder = new StringDecoder('utf8')
  let buffer = '', stderrTail = '', stderrTruncated = false, stdinBroken = false
  let stdinErrorTimer: ReturnType<typeof setTimeout> | undefined

  const clearCancelTimer = (): void => { if (cancelTimer) { clearTimeout(cancelTimer); cancelTimer = undefined } }
  const clearStdinErrorTimer = (): void => { if (stdinErrorTimer) { clearTimeout(stdinErrorTimer); stdinErrorTimer = undefined } }

  const writeRpc = (payload: object): void => {
    if (disposed || stdinBroken || child.stdin.destroyed || !child.stdin.writable) return
    child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  const killAppServer = (): void => {
    try {
      child.stdin.end()
      child.kill('SIGTERM')
      setTimeout(() => { try { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') } catch {} }, 2000).unref()
    } catch {}
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true; turnInFlight = false
    clearCancelTimer(); clearStdinErrorTimer()
    pendingSends.length = 0; deferredTurnEvents.length = 0
    earlyCompletedTurns.clear(); pendingApprovals.clear(); fileChangesByItemId.clear(); opaqueItemIds.clear()
    deltaStream.clear(); thinkingStream.clear()
    killAppServer()
  }

  const sendApprovalResult = (entry: PendingCodexApproval, allow: boolean): void => writeRpc(codexApprovalPayload(entry, allow))

  const startThread = (inheritedMcps: string[]): void => {
    phase = 'thread'
    threadReqId = nextRpcId++
    writeRpc({ jsonrpc: '2.0', id: threadReqId, method: 'thread/start', params: codexThreadStartParams(options, inheritedMcps) })
  }

  const sendInterruptFor = (turnId: string): void => {
    if (!threadId || disposed) return
    writeRpc({ jsonrpc: '2.0', id: nextRpcId++, method: 'turn/interrupt', params: { threadId, turnId } })
  }

  const sendTurnNow = (prompt: string, turnOptions?: AiChatTurnOptions): void => {
    if (!threadId || disposed) return
    if (buffer.length > 0) bufferedLinePreTurn = true
    const model = turnOptions?.model ?? options.model, effort = turnOptions?.effort ?? options.effort
    activeTurnModel = model; activeTurnStartedAt = Date.now(); activeTurnId = undefined; activeTurnError = undefined
    turnInFlight = true; cancelRequested = false; latestUsage = {}
    streamedAgentItems.clear(); streamedReasonItems.clear(); fileChangesByItemId.clear(); earlyCompletedTurns.clear(); opaqueItemIds.clear()
    deltaStream.clear(); thinkingStream.clear()
    turnReqId = nextRpcId++
    writeRpc({ jsonrpc: '2.0', id: turnReqId, method: 'turn/start', params: codexTurnStartParams(threadId, prompt, model, effort) })
  }

  const drainQueue = (): void => {
    if (disposed || notifying || drainingChunk || !threadId || turnInFlight || cancelRequested || !pendingSends.length) return
    const queued = pendingSends.shift()
    if (queued) sendTurnNow(queued.prompt, queued.turnOptions)
  }

  const isStaleEvent = (eventThreadId?: string, eventTurnId?: string): boolean => {
    if (eventThreadId && threadId && eventThreadId !== threadId) return true
    if (eventTurnId && (completedTurnIds.has(eventTurnId) || (activeTurnId && eventTurnId !== activeTurnId))) return true
    return false
  }
  const matchesActiveTurn = (evThreadId?: string, evTurnId?: string): boolean => !!threadId && !!activeTurnId && evThreadId === threadId && evTurnId === activeTurnId

  const declinePendingApprovals = (): void => {
    for (const ev of deferredTurnEvents.splice(0)) {
      if (ev.kind === 'serverRequest') sendApprovalResult({ rpcId: ev.id, kind: ev.approvalKind, requestedPermissions: ev.requestedPermissions }, false)
    }
    for (const entry of pendingApprovals.values()) sendApprovalResult(entry, false)
    pendingApprovals.clear()
  }

  const invalidateFileChange = (changeKey: string): void => {
    fileChangesByItemId.set(changeKey, null)
    for (const [approvalKey, pending] of [...pendingApprovals.entries()]) {
      if (pending.changeKey === changeKey) { pendingApprovals.delete(approvalKey); sendApprovalResult(pending, false) }
    }
  }

  const recordFileChangeScope = (changeKey: string | undefined, summary: string | undefined, fingerprint: string | undefined): void => {
    if (!changeKey) return
    const prev = fileChangesByItemId.get(changeKey)
    if (!summary || !fingerprint || prev === null || (prev !== undefined && prev.fingerprint !== fingerprint)) invalidateFileChange(changeKey)
    else fileChangesByItemId.set(changeKey, { ...prev, summary, fingerprint })
  }

  const invalidateRpcId = (rpcId: number | string, declineExisting: boolean): void => {
    for (let cursor = deferredTurnEvents.length - 1; cursor >= 0; cursor--) {
      const event = deferredTurnEvents[cursor]
      if (event.kind === 'serverRequest' && event.id === rpcId) {
        deferredTurnEvents.splice(cursor, 1)
        if (event.method === 'item/fileChange/requestApproval') { const changeKey = fileChangeKey(event.threadId, event.turnId, event.itemId); if (changeKey) invalidateFileChange(changeKey) }
        if (declineExisting) sendApprovalResult({ rpcId: event.id, kind: event.approvalKind, requestedPermissions: event.requestedPermissions }, false)
      }
    }
    for (const [approvalKey, existing] of [...pendingApprovals.entries()]) {
      if (existing.rpcId === rpcId) { pendingApprovals.delete(approvalKey); if (existing.changeKey) invalidateFileChange(existing.changeKey); if (declineExisting) sendApprovalResult(existing, false) }
    }
  }

  const handleServerRequest = (req: CodexServerRequest, fromDeferred = false): void => {
    if (disposed) return
    const rpcKey = `${typeof req.id}:${String(req.id)}`
    const changeKey = req.method === 'item/fileChange/requestApproval' ? fileChangeKey(req.threadId, req.turnId, req.itemId) : undefined
    const entry: PendingCodexApproval = { rpcId: req.id, kind: req.approvalKind, requestedPermissions: req.requestedPermissions, changeKey }
    if (!fromDeferred && seenServerRpcIds.has(rpcKey)) {
      if (changeKey) invalidateFileChange(changeKey)
      invalidateRpcId(req.id, true)
      sendApprovalResult(entry, false)
      return
    }
    seenServerRpcIds.add(rpcKey)
    if (!turnInFlight || cancelRequested || !req.threadId || !req.turnId || req.threadId !== threadId || earlyCompletedTurns.has(req.turnId) || isStaleEvent(req.threadId, req.turnId)) {
      sendApprovalResult(entry, false)
    } else if (!activeTurnId) {
      deferredTurnEvents.push(req)
    } else if (req.turnId !== activeTurnId) {
      sendApprovalResult(entry, false)
    } else if (req.approvalKind === 'elicitation' && !!options.mcp && req.mcpServer === CODEX_PANEL_MCP_NAME) {
      sendApprovalResult(entry, true)
    } else if (options.mode === 'browser-only') {
      sendApprovalResult(entry, false)
    } else {
      let summary = req.summary, scopeUnknown = !!req.scopeUnknown
      if (req.method === 'item/fileChange/requestApproval' && changeKey) {
        const tracked = fileChangesByItemId.get(changeKey)
        const conflict = !!req.scopeInvalid || tracked === null || (!!tracked?.fingerprint && !!req.fileChangesFingerprint && tracked.fingerprint !== req.fileChangesFingerprint) || (!!tracked?.grantRoot && !!req.grantRoot && tracked.grantRoot !== req.grantRoot)
        if (conflict) { invalidateFileChange(changeKey); sendApprovalResult(entry, false); return }
        if (tracked?.summary && !req.fileChangesFingerprint) {
          summary = scopeUnknown ? (summary === 'Modify local files' ? tracked.summary : `${tracked.summary} — ${summary}`) : `${tracked.summary}; ${summary}`
          scopeUnknown = false
        }
        if (scopeUnknown) { sendApprovalResult(entry, false); return }
        fileChangesByItemId.set(changeKey, { summary: tracked?.summary, fingerprint: tracked?.fingerprint ?? req.fileChangesFingerprint, grantRoot: tracked?.grantRoot ?? req.grantRoot })
      } else if (scopeUnknown) { sendApprovalResult(entry, false); return }
      const key = `codex-req-${nextApprovalSeq++}`
      pendingApprovals.set(key, entry)
      emitPermission({ id: key, kind: 'tool', provider: 'codex', toolName: req.toolName, summary })
    }
  }

  const finishTurn = (parsed: CodexTurnCompleted): void => {
    if (disposed) return
    if (completedTurnIds.size >= 200) { const oldest = completedTurnIds.values().next().value; if (oldest !== undefined) completedTurnIds.delete(oldest) }
    completedTurnIds.add(parsed.turnId)
    clearCancelTimer()
    const wasCancelled = cancelRequested, turnError = parsed.error ?? activeTurnError
    turnInFlight = false; cancelRequested = false; activeTurnId = undefined; activeTurnError = undefined
    fileChangesByItemId.clear(); earlyCompletedTurns.clear()
    declinePendingApprovals()
    notifying = true
    try {
      if (!wasCancelled) {
        deltaStream.flushAll((text, id) => { if (!disposed) events.onDelta(text, id) })
        if (!disposed) thinkingStream.flushAll((text, id) => { if (!disposed) events.onThinking(text, id) })
      } else { deltaStream.clear(); thinkingStream.clear() }
      if (disposed) return
      if (parsed.status === 'failed' && !wasCancelled) emitError(turnError ?? 'Codex returned an error.')
      else {
        const durationMs = parsed.durationMs ?? (activeTurnStartedAt ? Date.now() - activeTurnStartedAt : undefined)
        emitDone({ ...latestUsage, model: activeTurnModel !== 'default' ? activeTurnModel : 'codex', durationMs }, wasCancelled || parsed.status === 'interrupted' ? 'interrupted' : 'completed')
      }
    } finally { notifying = false }
    drainQueue()
  }

  const processTurnEvent = (parsed: ParsedCodexRpc, fromDeferred = false): void => {
    if (disposed) return
    if (parsed.kind === 'serverRequest') return handleServerRequest(parsed, fromDeferred)
    if (parsed.kind === 'turnStarted' || parsed.kind === 'ignore' || parsed.kind === 'response' || parsed.kind === 'unknownRequest') return
    if (parsed.kind === 'turnCompleted') {
      if (!turnInFlight || !matchesActiveTurn(parsed.threadId, parsed.turnId)) return
      finishTurn(parsed)
      return
    }
    const isLiveTurn = phase === 'ready' && !cancelRequested && turnInFlight && matchesActiveTurn(parsed.threadId, parsed.turnId)
    if (parsed.kind === 'fileChangePatchUpdated') { if (isLiveTurn) recordFileChangeScope(fileChangeKey(parsed.threadId, parsed.turnId, parsed.itemId), parsed.fileChangesSummary, parsed.fileChangesFingerprint); return }
    if (parsed.kind === 'agentDelta') { if (!isLiveTurn) return; streamedAgentItems.add(parsed.itemId); emitDelta(parsed.delta, parsed.itemId); return }
    if (parsed.kind === 'reasoningDelta') { if (!isLiveTurn) return; streamedReasonItems.add(parsed.itemId); emitThinking(parsed.delta, parsed.itemId); return }
    if (parsed.kind === 'tool') {
      if (!isLiveTurn) return
      if (parsed.isFileChange) recordFileChangeScope(fileChangeKey(parsed.threadId, parsed.turnId, parsed.toolId), parsed.fileChangesSummary, parsed.fileChangesFingerprint)
      emitTool({ id: parsed.toolId, name: parsed.toolName, status: parsed.toolStatus, input: parsed.toolInput, output: parsed.toolOutput })
      return
    }
    if (parsed.kind === 'agentCompleted' || parsed.kind === 'reasoningCompleted') {
      if (!isLiveTurn) return
      const isAgent = parsed.kind === 'agentCompleted'
      const streamed = isAgent ? streamedAgentItems : streamedReasonItems
      const stream = isAgent ? deltaStream : thinkingStream
      const emit = isAgent ? events.onDelta : events.onThinking
      const localId = opaqueItemId(parsed.itemId)
      const text = streamed.has(parsed.itemId) ? stream.flush(localId) : redactSecretToken(parsed.text, secretToken)
      if (text) emit(text, localId)
      return
    }
    if (parsed.kind === 'tokenUsage') { if (!isStaleEvent(parsed.threadId, parsed.turnId)) latestUsage = { ...latestUsage, ...parsed.usage }; return }
    if (parsed.kind === 'notice') { if (!isStaleEvent(parsed.threadId, parsed.turnId)) emitNotice(parsed.text); return }
    if (parsed.kind === 'error') {
      if (isStaleEvent(parsed.threadId, parsed.turnId)) return
      if (turnInFlight) activeTurnError = parsed.text
      else emitError(parsed.text)
    }
  }

  const confirmActiveTurn = (turnId: string): void => {
    const alreadyActive = activeTurnId === turnId
    activeTurnId = turnId
    const earlyDone = earlyCompletedTurns.get(turnId)
    earlyCompletedTurns.clear()
    const queued = deferredTurnEvents.splice(0)
    if (earlyDone) {
      for (const ev of queued) {
        if (disposed) return
        if (ev.kind === 'serverRequest') sendApprovalResult({ rpcId: ev.id, kind: ev.approvalKind, requestedPermissions: ev.requestedPermissions }, false)
        else if (!cancelRequested && 'threadId' in ev && ev.threadId === threadId && 'turnId' in ev && ev.turnId === turnId) processTurnEvent(ev, true)
      }
      finishTurn(earlyDone)
      return
    }
    if (cancelRequested) {
      for (const ev of queued) if (ev.kind === 'serverRequest') sendApprovalResult({ rpcId: ev.id, kind: ev.approvalKind, requestedPermissions: ev.requestedPermissions }, false)
      declinePendingApprovals()
      if (!alreadyActive) sendInterruptFor(turnId)
      return
    }
    for (const ev of queued) { if (disposed) return; processTurnEvent(ev, true) }
  }

  const handleRpcLine = (line: string, fromPriorTurn = false): void => {
    if (disposed) return
    const parsed = parseCodexAppServerLine(line, secretToken)

    if (fromPriorTurn) {
      if (parsed.kind === 'serverRequest') {
        const rpcKey = `${typeof parsed.id}:${String(parsed.id)}`
        if (parsed.method === 'item/fileChange/requestApproval') { const changeKey = fileChangeKey(parsed.threadId, parsed.turnId, parsed.itemId); if (changeKey) invalidateFileChange(changeKey) }
        if (seenServerRpcIds.has(rpcKey)) invalidateRpcId(parsed.id, false)
        seenServerRpcIds.add(rpcKey)
        sendApprovalResult({ rpcId: parsed.id, kind: parsed.approvalKind, requestedPermissions: parsed.requestedPermissions }, false)
        return
      }
      if (parsed.kind !== 'response' && parsed.kind !== 'unknownRequest') return
    }

    if (parsed.kind === 'unknownRequest') {
      const rpcKey = `${typeof parsed.id}:${String(parsed.id)}`
      if (seenServerRpcIds.has(rpcKey)) invalidateRpcId(parsed.id, false)
      seenServerRpcIds.add(rpcKey)
      writeRpc({ jsonrpc: '2.0', id: parsed.id, error: { code: -32601, message: `Unsupported request: ${parsed.method}` } })
      return
    }

    if (parsed.kind === 'response') {
      if (phase === 'init' && initReqId > 0 && parsed.id === initReqId) {
        initReqId = 0
        if (parsed.error) { dispose(); emitExit(`Codex app-server failed to start: ${parsed.error}`); return }
        writeRpc({ jsonrpc: '2.0', method: 'initialized' })
        if (options.mode === 'browser-only') {
          phase = 'audit'
          configReqId = nextRpcId++
          mcpStatusReqId = nextRpcId++
          writeRpc({ jsonrpc: '2.0', id: configReqId, method: 'config/read', params: { cwd: options.cwd } })
          writeRpc({ jsonrpc: '2.0', id: mcpStatusReqId, method: 'mcpServerStatus/list', params: {} })
        } else startThread([])
        return
      }
      if (phase === 'audit' && configReqId > 0 && parsed.id === configReqId) {
        configReqId = 0
        const res = parseCodexConfigMcps(parsed.result, parsed.error)
        if (res.error || !res.names) { dispose(); emitExit(res.error ?? 'Codex failed to verify MCP server isolation.'); return }
        configMcpNames = res.names
        if (statusMcpNames !== undefined) startThread([...new Set([...configMcpNames, ...statusMcpNames])])
        return
      }
      if (phase === 'audit' && mcpStatusReqId > 0 && parsed.id === mcpStatusReqId) {
        mcpStatusReqId = 0
        const page = parseCodexMcpStatusPage(parsed.result, parsed.error)
        if (page.error || !page.names) { dispose(); emitExit(page.error ?? 'Codex failed to verify MCP server list.'); return }
        for (const name of page.names) collectedStatusMcpNames.add(name)
        if (page.nextCursor) {
          if (++statusPages > 50 || seenStatusCursors.has(page.nextCursor)) { dispose(); emitExit('Codex failed to verify MCP server list: pagination limit exceeded.'); return }
          seenStatusCursors.add(page.nextCursor)
          mcpStatusReqId = nextRpcId++
          writeRpc({ jsonrpc: '2.0', id: mcpStatusReqId, method: 'mcpServerStatus/list', params: { cursor: page.nextCursor } })
          return
        }
        statusMcpNames = [...collectedStatusMcpNames]
        if (configMcpNames !== undefined) startThread([...new Set([...configMcpNames, ...statusMcpNames])])
        return
      }
      if (phase === 'thread' && threadReqId > 0 && parsed.id === threadReqId) {
        threadReqId = 0
        const thread = parsed.result?.thread && typeof parsed.result.thread === 'object' ? (parsed.result.thread as Record<string, unknown>) : undefined
        const resolvedId = typeof thread?.id === 'string' ? thread.id : undefined
        if (parsed.error || !resolvedId) { dispose(); emitExit(`Codex app-server failed to open thread: ${parsed.error ?? 'missing thread.id in response'}`); return }
        phase = 'ready'
        threadId = resolvedId
        if (typeof parsed.result?.model === 'string') activeTurnModel = redactSecretToken(parsed.result.model, secretToken)
        drainQueue()
        return
      }
      if (phase === 'ready' && turnReqId > 0 && parsed.id === turnReqId) {
        turnReqId = 0
        const turn = parsed.result?.turn && typeof parsed.result.turn === 'object' ? (parsed.result.turn as Record<string, unknown>) : undefined
        const resolvedTurnId = typeof turn?.id === 'string' && turn.id && !completedTurnIds.has(turn.id) ? turn.id : undefined
        if (parsed.error || !resolvedTurnId) {
          clearCancelTimer(); turnInFlight = false; cancelRequested = false; activeTurnId = undefined; activeTurnError = undefined
          earlyCompletedTurns.clear(); declinePendingApprovals()
          notifying = true
          try { emitError(parsed.error ?? 'Codex app-server failed to start turn.') } finally { notifying = false }
          drainQueue()
          return
        }
        confirmActiveTurn(resolvedTurnId)
      }
      return
    }

    if (parsed.kind === 'serverRequest') return handleServerRequest(parsed)
    if (parsed.kind === 'turnStarted' || parsed.kind === 'ignore') return
    if (phase === 'ready' && turnInFlight && !activeTurnId) {
      if (parsed.kind === 'turnCompleted') {
        if (parsed.threadId === threadId && !completedTurnIds.has(parsed.turnId) && !earlyCompletedTurns.has(parsed.turnId)) earlyCompletedTurns.set(parsed.turnId, parsed)
        return
      }
      if (parsed.threadId === threadId && parsed.turnId && !completedTurnIds.has(parsed.turnId) && !earlyCompletedTurns.has(parsed.turnId)) deferredTurnEvents.push(parsed)
      return
    }
    processTurnEvent(parsed)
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
        if (line) handleRpcLine(line, fromPriorTurn)
        newline = buffer.indexOf('\n')
      }
    } finally { drainingChunk = false }
    drainQueue()
  })

  child.stdout.on('end', () => {
    buffer += stdoutDecoder.end()
    const fromPriorTurn = bufferedLinePreTurn
    bufferedLinePreTurn = false
    const tail = buffer.trim()
    buffer = ''
    drainingChunk = true
    try { if (tail) handleRpcLine(tail, fromPriorTurn) } finally { drainingChunk = false }
    drainQueue()
  })

  child.stderr.on('data', (chunk: Buffer) => {
    const combined = `${stderrTail}${stderrDecoder.write(chunk)}`
    if (combined.length > 4096) { stderrTruncated = true; stderrTail = combined.slice(-4096) }
    else stderrTail = combined
  })

  child.stdin.on('error', (err) => {
    stdinBroken = true
    if (disposed || stdinErrorTimer) return
    // Give `close` a brief window to surface stderr hints before tearing down a child that closed stdin but stayed alive.
    stdinErrorTimer = setTimeout(() => { stdinErrorTimer = undefined; if (disposed) return; dispose(); emitExit(`Failed to communicate with Codex: ${err.message}`) }, 400)
    stdinErrorTimer.unref()
  })

  child.on('error', (err) => {
    clearCancelTimer(); clearStdinErrorTimer()
    if (disposed) return
    disposed = true; pendingSends.length = 0; pendingApprovals.clear()
    emitExit(`Failed to start Codex: ${err.message}`)
  })

  child.on('close', (code) => {
    clearCancelTimer(); clearStdinErrorTimer()
    const cleanStderr = redactStderrTail(`${stderrTail}${stderrDecoder.end()}`, stderrTruncated, secretToken)
    stderrTail = ''
    if (disposed) return
    disposed = true; pendingSends.length = 0; pendingApprovals.clear()
    emitExit(code ? cleanCodexStderrHint(cleanStderr) || `Codex exited unexpectedly (code ${code}).` : undefined)
  })

  initReqId = nextRpcId++
  writeRpc({ jsonrpc: '2.0', id: initReqId, method: 'initialize', params: { clientInfo: { name: 'yarc', version: '1.0.0' }, capabilities: null } })

  return {
    send(prompt: string, turnOptions?: AiChatTurnOptions): void {
      if (disposed) return
      pendingSends.push({ prompt, turnOptions })
      drainQueue()
    },
    cancel(): void {
      if (disposed) return
      pendingSends.length = 0
      if (!turnInFlight) {
        if (!threadId) { dispose(); emitExit(); return }
        emitDone(undefined, 'interrupted')
        return
      }
      cancelRequested = true
      declinePendingApprovals()
      if (activeTurnId) sendInterruptFor(activeTurnId)
      clearCancelTimer()
      cancelTimer = setTimeout(() => {
        if (!turnInFlight || disposed) return
        turnInFlight = false; cancelRequested = false; activeTurnId = undefined
        dispose(); emitExit()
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
