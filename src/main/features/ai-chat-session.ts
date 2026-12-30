import { randomUUID } from 'node:crypto'
import { readableItem, spaceScope } from '../../shared/agent'
import {
  AI_CHAT_IDLE_MS,
  DEFAULT_AI_CHAT_RECIPES,
  expandAiChatPrompt,
  type AiChatMessage,
  type AiChatOp,
  type AiChatPendingAction,
  type AiChatProviderInfo
} from '../../shared/ai-chat'
import type { ID, Space } from '../../shared/types'
import type { Browser } from '../browser'
import type { AiChatProcess, AiChatRunner } from '../core/ai-chat-runner'
import {
  appendTextBlock,
  buildAiChatPrompt,
  buildAiChatSystemPrompt,
  resolveActiveTabContext,
  sanitizeMentionLabels,
  upsertToolBlock,
  type LiveThread
} from './ai-chat-helpers'

const MAX_QUEUED_ACTIONS = 10

export interface AiChatSessionHost {
  readonly browser: Browser
  getRunner(): AiChatRunner | undefined
  getProviders(): AiChatProviderInfo[]
  allThreads(): Iterable<LiveThread>
  hasThread(threadId: string): boolean
  syncProviderNotices(): void
  persistSoon(): void
  schedulePush(spaceId: ID, immediate?: boolean): void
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
  host.browser.agent?.closeSpaceSession(spaceId)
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

export function failThreadTurn(host: AiChatSessionHost, thread: LiveThread, message: string): void {
  const current = currentAssistantMessage(thread)
  if (current) {
    current.pending = false
    current.error = message
  } else {
    pushErrorMessage(thread, message)
  }
  thread.busy = false
  thread.activeAssistantId = undefined
  thread.queue.length = 0
  host.persistSoon()
  host.schedulePush(thread.spaceId, true)
}

export async function handleAiChatPromptOp(
  host: AiChatSessionHost,
  space: Space,
  thread: LiveThread,
  op: Extract<AiChatOp, { kind: 'summarize' | 'send' }>
): Promise<void> {
  const access = space.agentAccess
  const { activeTab, notice } = resolveActiveTabContext(host.browser.state, space, !!host.browser.cur.peek)
  const hasSelection = !!thread.draftSelection
  if (op.kind === 'summarize' && !hasSelection) {
    if (!access) {
      return void host.browser.toast(`Allow Read in ${space.name} to summarize pages with AI.`)
    }
    if (!activeTab) {
      return void host.browser.toast(notice ?? 'Open a web page to summarize it with AI.')
    }
  }
  const cleaned = op.kind === 'send' ? op.text.trim() : hasSelection ? 'Summarize the selected text in clear bullets.' : '/summarize'
  if (!cleaned) return
  const direct = !access
  const action: AiChatPendingAction = {
    kind: op.kind,
    text: cleaned,
    mentions: op.kind === 'send' ? (op.mentions ?? []).filter((id) => typeof id === 'string') : [],
    mentionLabels: op.kind === 'send' ? sanitizeMentionLabels(op.mentionLabels) : undefined,
    tabId: activeTab?.id,
    selection: thread.draftSelection,
    directWithoutMcp: direct
  }
  thread.draftSelection = undefined
  if (thread.busy) {
    if (thread.queue.length < MAX_QUEUED_ACTIONS) thread.queue.push(action)
    return void host.schedulePush(space.id, true)
  }
  await dispatchAiChatAction(host, space, thread, action, direct)
}

export async function dispatchAiChatAction(
  host: AiChatSessionHost,
  space: Space,
  thread: LiveThread,
  action: AiChatPendingAction,
  directWithoutMcp: boolean
): Promise<void> {
  if (thread.busy) return
  const providerInfo = host.getProviders().find((entry) => entry.id === thread.provider)
  if (!providerInfo?.available) {
    pushErrorMessage(thread, `${providerInfo?.label ?? thread.provider} is not installed on this computer.`)
    return void host.schedulePush(space.id, true)
  }
  const access = space.agentAccess
  const expanded = expandAiChatPrompt(action.text, DEFAULT_AI_CHAT_RECIPES)
  const { activeTab, tabs } = resolveActiveTabContext(host.browser.state, space, !!host.browser.cur.peek)
  const targetTab = action.tabId ? tabs.find((entry) => entry.id === action.tabId) : activeTab
  const scope = spaceScope(space.id)
  const validMentions = access
    ? action.mentions
        .map((id) => readableItem(host.browser.state, id, scope))
        .filter((found): found is NonNullable<typeof found> => !!found && found.space.id === space.id)
    : []

  if (thread.messages.length === 0) thread.title = action.text.replace(/\s+/g, ' ').slice(0, 48)
  thread.updatedAt = Date.now()
  thread.lastAction = { ...action, directWithoutMcp }
  const turnToken = ++thread.turnToken
  const priorTurns = thread.messages.slice(-6)
  const userMessage: AiChatMessage = {
    id: randomUUID(),
    role: 'user',
    text: action.text,
    createdAt: Date.now(),
    mentions: validMentions.map((found) => ({
      id: found.item.id,
      title: found.item.title || found.item.url,
      token: action.mentionLabels?.[found.item.id]
    })),
    selectionPreview: action.selection ? action.selection.text.replace(/\s+/g, ' ').slice(0, 120) : undefined
  }
  const assistantMessage: AiChatMessage = {
    id: randomUUID(),
    role: 'assistant',
    text: '',
    thinking: '',
    createdAt: Date.now(),
    provider: thread.provider,
    pending: true,
    tools: [],
    blocks: []
  }
  thread.messages.push(userMessage, assistantMessage)
  thread.busy = true
  thread.activeAssistantId = assistantMessage.id
  host.persistSoon()
  host.schedulePush(space.id, true)

  const wantMcp = !directWithoutMcp && !!access
  const processKey = processKeyFor(thread, wantMcp)
  const needsHistoryPrefix = !thread.process || thread.processKey !== processKey || thread.cancelling
  const historyBlock =
    needsHistoryPrefix && priorTurns.length
      ? `\n\nBrief summary of previous turns in this thread:\n${priorTurns
          .map((entry) => `${entry.role === 'user' ? 'User' : 'Assistant'}: ${entry.text.slice(0, 600)}`)
          .join('\n')}`
      : ''
  if (action.selection) host.browser.agent?.markPageRead()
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
    historyBlock,
    wantMcp ? access : undefined
  )
  try {
    const proc = await ensureAiChatProcess(host, space, thread, wantMcp, turnToken)
    if (!proc || thread.turnToken !== turnToken || !host.hasThread(thread.id)) return
    touchIdleTimer(host, thread)
    proc.send(prompt)
  } catch (err) {
    if (thread.turnToken !== turnToken || !host.hasThread(thread.id)) return
    failThreadTurn(host, thread, err instanceof Error ? err.message : String(err))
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
      const access = await host.browser.agent.openSpaceSession(space.id)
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
        instructions: buildAiChatSystemPrompt(space),
        mcp
      },
      {
        onDelta: (chunk, blockId) => {
          if (thread.process !== proc || !thread.busy) return
          const current = currentAssistantMessage(thread)
          if (!current) return
          appendTextBlock(current, 'text', chunk, blockId ? `s${spawnSeq}-${blockId}` : undefined)
          touchIdleTimer(host, thread)
          host.schedulePush(space.id)
        },
        onThinking: (chunk, blockId) => {
          if (thread.process !== proc || !thread.busy) return
          const current = currentAssistantMessage(thread)
          if (!current) return
          appendTextBlock(current, 'thinking', chunk, blockId ? `s${spawnSeq}-${blockId}` : undefined)
          touchIdleTimer(host, thread)
          host.schedulePush(space.id)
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
          host.browser.toast(message)
        },
        onDone: (usage, status) => {
          if (thread.process !== proc) return
          if (thread.cancelling) {
            thread.cancelling = false
            return
          }
          if (!thread.busy) return
          const current = currentAssistantMessage(thread)
          if (current) {
            current.pending = false
            if (status === 'interrupted') current.interrupted = true
            if (usage) current.usage = usage
            if (current.tools) {
              for (const tool of current.tools) if (tool.status === 'running') tool.status = status === 'interrupted' ? 'error' : 'done'
            }
            if (current.blocks) {
              for (const block of current.blocks) {
                if (block.kind === 'tool' && block.tool.status === 'running') block.tool.status = status === 'interrupted' ? 'error' : 'done'
              }
            }
          }
          thread.busy = false
          thread.activeAssistantId = undefined
          if (status === 'interrupted') thread.queue.length = 0
          thread.updatedAt = Date.now()
          touchIdleTimer(host, thread)
          host.persistSoon()
          host.schedulePush(space.id, true)
          if (status !== 'interrupted') {
            const nextQueued = thread.queue.shift()
            if (nextQueued) {
              const latestSpace = host.browser.state.spaces.find((candidate) => candidate.id === space.id)
              if (latestSpace) {
                const direct = !latestSpace.agentAccess
                void dispatchAiChatAction(host, latestSpace, thread, nextQueued, direct)
              }
            }
          }
        },
        onError: (message) => {
          if (thread.process !== proc) return
          if (thread.cancelling) {
            thread.cancelling = false
            return
          }
          if (thread.busy) failThreadTurn(host, thread, message)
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
          if (thread.busy && !wasCancelling) failThreadTurn(host, thread, message ?? 'The assistant exited before finishing its response.')
          else if (message && !wasCancelling) host.schedulePush(space.id, true)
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
