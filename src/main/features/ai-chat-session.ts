import { randomUUID } from 'node:crypto'
import { readableItem, spaceScope } from '../../shared/agent.ts'
import {
  AI_CHAT_IDLE_MS,
  AI_CHAT_MAX_QUEUED,
  DEFAULT_AI_CHAT_RECIPES,
  expandAiChatPrompt,
  type AiChatMessage,
  type AiChatOp,
  type AiChatPendingAction,
  type AiChatProviderInfo,
  type AiChatStreamChunk,
  type AiChatUsage
} from '../../shared/ai-chat.ts'
import type { ID, Space } from '../../shared/types.ts'
import type { Browser, WindowSession } from '../browser.ts'
import type { AiChatProcess, AiChatRunner } from '../core/ai-chat-runner.ts'
import {
  appendTextBlock,
  buildAiChatPrompt,
  buildAiChatSystemPrompt,
  buildHistoryContext,
  resolveActiveTabContext,
  sanitizeMentionLabels,
  upsertToolBlock,
  type LiveThread
} from './ai-chat-helpers.ts'

export interface AiChatSessionHost {
  readonly browser: Browser
  getRunner(): AiChatRunner | undefined
  getProviders(): AiChatProviderInfo[]
  allThreads(): Iterable<LiveThread>
  hasThread(threadId: string): boolean
  syncProviderNotices(): void
  persistSoon(): void
  schedulePush(spaceId: ID, immediate?: boolean): void
  scheduleDelta?(spaceId: ID, threadId: string, messageId: string, chunk: AiChatStreamChunk): void
  trimSpaceThreads?(spaceId: ID): void
}

function toastFor(host: AiChatSessionHost, window: WindowSession | undefined, message: string): void {
  if (window?.open && typeof host.browser.resumeIn === 'function') host.browser.resumeIn(window, () => host.browser.toast(message))
  else host.browser.toast(message)
}

export function currentAssistantMessage(thread: LiveThread): AiChatMessage | undefined {
  return thread.activeAssistantId ? thread.messages.find((entry) => entry.id === thread.activeAssistantId) : undefined
}

function pushErrorMessage(thread: LiveThread, message: string): void {
  thread.messages.push({ id: randomUUID(), role: 'assistant', text: '', error: message, createdAt: Date.now(), provider: thread.provider })
}

function processKeyFor(thread: LiveThread, wantMcp: boolean): string {
  return `${thread.provider}:${thread.model}:${thread.effort}:${wantMcp ? 'mcp' : 'direct'}`
}

function maybeCloseSpaceSession(host: AiChatSessionHost, spaceId: ID): void {
  for (const candidate of host.allThreads()) {
    if (candidate.spaceId === spaceId && candidate.usesMcp) return
  }
  host.browser.agent?.closeSpaceSession(spaceId, 'chat')
}

export function disposeThreadProcess(host: AiChatSessionHost, thread: LiveThread, keepSpaceSession = false): void {
  if (thread.idleTimer) {
    clearTimeout(thread.idleTimer)
    thread.idleTimer = undefined
  }
  const proc = thread.process
  const hadMcp = thread.usesMcp
  thread.process = undefined
  thread.processKey = undefined
  thread.cancelling = false
  thread.usesMcp = false
  proc?.dispose()
  if (hadMcp && !keepSpaceSession) maybeCloseSpaceSession(host, thread.spaceId)
}

function touchIdleTimer(host: AiChatSessionHost, thread: LiveThread): void {
  if (thread.idleTimer) clearTimeout(thread.idleTimer)
  thread.idleTimer = setTimeout(() => {
    if (!thread.busy) disposeThreadProcess(host, thread)
  }, AI_CHAT_IDLE_MS)
  thread.idleTimer.unref()
}

export function finishThreadTurn(
  host: AiChatSessionHost,
  thread: LiveThread,
  options: { status: 'done' | 'interrupted' | 'error'; error?: string; usage?: AiChatUsage }
): void {
  const current = currentAssistantMessage(thread)
  if (current) {
    current.pending = false
    if (options.status === 'interrupted') current.interrupted = true
    if (options.status === 'error' && options.error) current.error = options.error
    if (options.usage) current.usage = options.usage
    if (current.blocks) {
      const terminalStatus = options.status === 'done' ? 'done' : options.status === 'interrupted' ? 'interrupted' : 'error'
      for (const block of current.blocks) {
        if (block.kind === 'tool' && block.tool.status === 'running') block.tool.status = terminalStatus
      }
    }
  } else if (options.status === 'error' && options.error) {
    pushErrorMessage(thread, options.error)
  }
  thread.busy = false
  thread.activeAssistantId = undefined
  if (options.status !== 'done') thread.queue.length = 0
  thread.updatedAt = Date.now()
  host.trimSpaceThreads?.(thread.spaceId)
  host.persistSoon()
  host.schedulePush(thread.spaceId, true)
}

export async function handleAiChatPromptOp(
  host: AiChatSessionHost,
  space: Space,
  thread: LiveThread,
  op: Extract<AiChatOp, { kind: 'summarize' | 'send' }>,
  capturedTarget?: { tabId?: ID; isPeekOpen?: boolean; window?: WindowSession }
): Promise<boolean> {
  if (capturedTarget?.window) thread.lastWindow = capturedTarget.window
  else if (host.browser.cur?.open) thread.lastWindow = host.browser.cur
  const access = space.aiChatAccess
  const peekOpen = capturedTarget?.isPeekOpen ?? !!host.browser.cur.peek
  const { activeTab, notice } = resolveActiveTabContext(host.browser.state, space, peekOpen, capturedTarget?.tabId)
  const attachSelection = op.kind === 'send' || (op.kind === 'summarize' && !!op.fromSelection)
  const useSelection = attachSelection && !!thread.draftSelection
  if (op.kind === 'summarize' && !useSelection) {
    if (op.fromSelection) return false
    if (!access) {
      toastFor(host, thread.lastWindow, `Allow Read in ${space.name} to summarize pages with AI.`)
      return false
    }
    if (!activeTab) {
      toastFor(host, thread.lastWindow, notice ?? 'Open a web page to summarize it with AI.')
      return false
    }
  }
  const cleaned = op.kind === 'send' ? op.text.trim() : useSelection ? 'Summarize the selected text in clear bullets.' : '/summarize'
  if (!cleaned) return false
  const providerInfo = host.getProviders().find((entry) => entry.id === thread.provider)
  if (!providerInfo?.available) {
    toastFor(host, thread.lastWindow, `${providerInfo?.label ?? thread.provider} is not installed on this computer.`)
    return false
  }
  if (thread.busy && thread.queue.length >= AI_CHAT_MAX_QUEUED) {
    toastFor(host, thread.lastWindow, `Queue is full (${AI_CHAT_MAX_QUEUED} messages max).`)
    return false
  }
  const action: AiChatPendingAction = {
    kind: op.kind,
    text: cleaned,
    mentions: op.kind === 'send' ? (op.mentions ?? []).filter((id) => typeof id === 'string') : [],
    mentionLabels: op.kind === 'send' ? sanitizeMentionLabels(op.mentionLabels) : undefined,
    tabId: activeTab ? activeTab.id : null,
    selection: useSelection ? thread.draftSelection : undefined,
    requestedAccess: access
  }
  if (useSelection) thread.draftSelection = undefined
  if (thread.busy) {
    thread.queue.push(action)
    host.schedulePush(space.id, true)
    return true
  }
  return await dispatchAiChatAction(host, space, thread, action)
}

function resolveEffectiveAccess(
  requested: Space['agentAccess'],
  current: Space['agentAccess']
): { ok: true; access: Space['agentAccess'] } | { ok: false; reason: string } {
  // Never exceed the more restrictive permission between when the action was created and the Space's current access.
  if (!requested || !current) return { ok: true, access: undefined }
  if (requested === 'read' && current === 'act') {
    return { ok: false, reason: 'Space access changed from Read to Act — send again if you want AI to act.' }
  }
  return { ok: true, access: current }
}

async function drainQueue(host: AiChatSessionHost, spaceId: ID, thread: LiveThread): Promise<void> {
  while (!thread.busy && thread.queue.length > 0) {
    const nextQueued = thread.queue.shift()!
    const latestSpace = host.browser.state.spaces.find((candidate) => candidate.id === spaceId)
    if (!latestSpace) {
      thread.queue.length = 0
      host.schedulePush(spaceId, true)
      return
    }
    const started = await dispatchAiChatAction(host, latestSpace, thread, nextQueued)
    if (started) return
  }
  host.schedulePush(spaceId, true)
}

export async function dispatchAiChatAction(
  host: AiChatSessionHost,
  space: Space,
  thread: LiveThread,
  action: AiChatPendingAction,
  replaceFailedTurn = false
): Promise<boolean> {
  if (thread.busy) return false
  const providerInfo = host.getProviders().find((entry) => entry.id === thread.provider)
  if (!providerInfo?.available) {
    pushErrorMessage(thread, `${providerInfo?.label ?? thread.provider} is not installed on this computer.`)
    host.schedulePush(space.id, true)
    return false
  }
  const resolved = resolveEffectiveAccess(action.requestedAccess, space.aiChatAccess)
  if (!resolved.ok) {
    toastFor(host, thread.lastWindow, resolved.reason)
    return false
  }
  const effectiveAccess = resolved.access
  if (action.kind === 'summarize' && !action.selection && !effectiveAccess) {
    toastFor(host, thread.lastWindow, `Allow Read in ${space.name} to summarize pages with AI.`)
    return false
  }
  const expanded = expandAiChatPrompt(action.text, DEFAULT_AI_CHAT_RECIPES)
  const { activeTab, tabs } = resolveActiveTabContext(host.browser.state, space, !!host.browser.cur.peek)
  const targetTab = effectiveAccess
    ? action.tabId === null
      ? undefined
      : action.tabId
        ? tabs.find((entry) => entry.id === action.tabId)
        : activeTab
    : undefined
  if (action.kind === 'summarize' && !action.selection && action.tabId && effectiveAccess && !targetTab) {
    toastFor(host, thread.lastWindow, 'That tab is no longer open to summarize.')
    return false
  }
  const scope = spaceScope(space.id, 'chat')
  const validMentions = effectiveAccess
    ? action.mentions
        .map((id) => readableItem(host.browser.state, id, scope))
        .filter((found): found is NonNullable<typeof found> => !!found && found.space.id === space.id)
    : []

  if (replaceFailedTurn) {
    const last = thread.messages[thread.messages.length - 1]
    if (last?.role === 'assistant' && last.error) {
      thread.messages.pop()
      if (thread.messages[thread.messages.length - 1]?.role === 'user') thread.messages.pop()
    }
  }

  if (thread.messages.length === 0) thread.title = action.text.replace(/\s+/g, ' ').slice(0, 48)
  thread.updatedAt = Date.now()
  thread.lastAction = { ...action, requestedAccess: effectiveAccess }
  const turnToken = ++thread.turnToken
  const priorTurns = thread.messages.slice()
  const storedMentionsById = new Map<ID, { id: ID; title: string; token?: string }>()
  for (const found of validMentions) {
    storedMentionsById.set(found.item.id, {
      id: found.item.id,
      title: found.item.title || found.item.url,
      token: action.mentionLabels?.[found.item.id]
    })
  }
  for (const [id, token] of Object.entries(action.mentionLabels ?? {})) {
    if (!storedMentionsById.has(id)) storedMentionsById.set(id, { id, title: token, token })
  }
  const storedMentions = [...storedMentionsById.values()]
  const userMessage: AiChatMessage = {
    id: randomUUID(),
    role: 'user',
    text: action.text,
    createdAt: Date.now(),
    mentions: storedMentions.length ? storedMentions : undefined,
    selectionPreview: action.selection ? action.selection.text.replace(/\s+/g, ' ').slice(0, 120) : undefined,
    ...(effectiveAccess ? { sharedAccess: true } : {})
  }
  const assistantMessage: AiChatMessage = {
    id: randomUUID(),
    role: 'assistant',
    text: '',
    createdAt: Date.now(),
    provider: thread.provider,
    pending: true,
    blocks: [],
    ...(effectiveAccess ? { sharedAccess: true } : {})
  }
  thread.messages.push(userMessage, assistantMessage)
  thread.busy = true
  thread.activeAssistantId = assistantMessage.id
  host.persistSoon()
  host.schedulePush(space.id, true)

  const wantMcp = !!effectiveAccess
  const processKey = processKeyFor(thread, wantMcp)
  const needsHistoryPrefix = !thread.process || thread.processKey !== processKey || thread.cancelling
  const historyContext = needsHistoryPrefix ? buildHistoryContext(priorTurns, undefined, !effectiveAccess) : undefined
  const prompt = buildAiChatPrompt(
    space,
    expanded,
    targetTab,
    validMentions.map((entry) => ({
      id: entry.item.id,
      title: entry.item.title,
      url: entry.item.url,
      token: action.mentionLabels?.[entry.item.id]
    })),
    action.selection,
    historyContext,
    effectiveAccess,
    action.mentionLabels
  )
  const sendsPageContext = !!action.selection || (wantMcp && (!!targetTab || validMentions.length > 0)) || !!historyContext
  try {
    const proc = await ensureAiChatProcess(host, space, thread, wantMcp, turnToken)
    if (!proc || thread.turnToken !== turnToken || !host.hasThread(thread.id)) return true
    if (sendsPageContext) host.browser.agent?.markPageRead()
    touchIdleTimer(host, thread)
    proc.send(prompt)
    return true
  } catch (err) {
    if (thread.turnToken !== turnToken || !host.hasThread(thread.id)) return true
    finishThreadTurn(host, thread, { status: 'error', error: err instanceof Error ? err.message : String(err) })
    return true
  }
}

async function ensureAiChatProcess(
  host: AiChatSessionHost,
  space: Space,
  thread: LiveThread,
  wantMcp: boolean,
  turnToken: number
): Promise<AiChatProcess | undefined> {
  const key = processKeyFor(thread, wantMcp)
  if (thread.process && thread.processKey === key && !thread.cancelling) {
    return thread.process
  }

  let mcp: { url: string; token: string } | undefined
  if (wantMcp && host.browser.agent) {
    // Keep the space session alive across a process restart so the ephemeral MCP server is not torn down mid-switch.
    thread.usesMcp = true
    try {
      const access = await host.browser.agent.openSpaceSession(space.id, 'chat')
      mcp = { url: access.address, token: access.token }
    } catch (err) {
      thread.usesMcp = false
      maybeCloseSpaceSession(host, space.id)
      throw err
    }
    if (!thread.busy || thread.turnToken !== turnToken || !host.hasThread(thread.id)) {
      thread.usesMcp = false
      maybeCloseSpaceSession(host, space.id)
      return undefined
    }
  }

  disposeThreadProcess(host, thread, wantMcp)
  if (mcp) thread.usesMcp = true
  const spawnSeq = ++thread.spawnSeq

  let proc: AiChatProcess
  try {
    proc = host.getRunner()!.spawn(
      {
        provider: thread.provider,
        model: thread.model,
        effort: thread.effort,
        instructions: buildAiChatSystemPrompt(space, wantMcp ? space.aiChatAccess : undefined),
        mcp
      },
      {
        onDelta: (chunk, blockId) => {
          if (thread.process !== proc || !thread.busy) return
          const current = currentAssistantMessage(thread)
          if (!current) return
          const resolvedId = appendTextBlock(current, 'text', chunk, blockId ? `s${spawnSeq}-${blockId}` : undefined)
          touchIdleTimer(host, thread)
          if (host.scheduleDelta) host.scheduleDelta(space.id, thread.id, current.id, { kind: 'text', blockId: resolvedId, text: chunk })
          else host.schedulePush(space.id)
        },
        onThinking: (chunk, blockId) => {
          if (thread.process !== proc || !thread.busy) return
          const current = currentAssistantMessage(thread)
          if (!current) return
          const resolvedId = appendTextBlock(current, 'thinking', chunk, blockId ? `s${spawnSeq}-${blockId}` : undefined)
          touchIdleTimer(host, thread)
          if (host.scheduleDelta) host.scheduleDelta(space.id, thread.id, current.id, { kind: 'thinking', blockId: resolvedId, text: chunk })
          else host.schedulePush(space.id)
        },
        onTool: (tool) => {
          if (thread.process !== proc || !thread.busy) return
          const current = currentAssistantMessage(thread)
          if (!current) return
          upsertToolBlock(current, { ...tool, id: `s${spawnSeq}-${tool.id}` })
          touchIdleTimer(host, thread)
          host.schedulePush(space.id, true)
        },
        onNotice: (message) => {
          if (thread.process !== proc) return
          host.syncProviderNotices()
          toastFor(host, thread.lastWindow, message)
        },
        onDone: (usage, status) => {
          if (thread.process !== proc) return
          if (thread.cancelling) {
            thread.cancelling = false
            return
          }
          if (!thread.busy) return
          const turnStatus = status === 'interrupted' ? 'interrupted' : 'done'
          finishThreadTurn(host, thread, { status: turnStatus, usage })
          touchIdleTimer(host, thread)
          if (turnStatus === 'done' && thread.queue.length > 0) {
            void drainQueue(host, space.id, thread)
          }
        },
        onError: (message) => {
          if (thread.process !== proc) return
          if (thread.cancelling) {
            thread.cancelling = false
            return
          }
          if (thread.busy) {
            finishThreadTurn(host, thread, { status: 'error', error: message })
            touchIdleTimer(host, thread)
          }
        },
        onExit: (message) => {
          if (thread.process !== proc) return
          const wasCancelling = thread.cancelling
          const hadMcp = thread.usesMcp
          thread.process = undefined
          thread.processKey = undefined
          thread.cancelling = false
          thread.usesMcp = false
          if (hadMcp) maybeCloseSpaceSession(host, space.id)
          if (thread.busy && !wasCancelling) {
            finishThreadTurn(host, thread, { status: 'error', error: message ?? 'The assistant exited before finishing its response.' })
          } else if (message && !wasCancelling) {
            host.schedulePush(space.id, true)
          }
        }
      }
    )
  } catch (err) {
    if (mcp) {
      thread.usesMcp = false
      maybeCloseSpaceSession(host, space.id)
    }
    throw err
  }
  thread.process = proc
  thread.processKey = key
  thread.cancelling = false
  return proc
}
