import { randomUUID } from 'node:crypto'
import { readableItem } from '../../shared/agent'
import {
  AI_CHAT_IDLE_MS,
  DEFAULT_AI_CHAT_RECIPES,
  expandAiChatPrompt,
  type AiChatMessage,
  type AiChatOp,
  type AiChatPendingAction,
  type AiChatProviderInfo
} from '../../shared/ai-chat'
import type { AgentAccess, ID, Space } from '../../shared/types'
import type { Browser } from '../browser'
import type { AiChatProcess, AiChatRunner } from '../core/ai-chat-runner'
import {
  appendTextBlock,
  buildAiChatPrompt,
  buildAiChatSystemPrompt,
  buildComputerUpgradeResumePrompt,
  resolveActiveTabContext,
  sanitizeMentionLabels,
  upsertToolBlock,
  type LiveThread
} from './ai-chat-helpers'

export interface AiChatSessionHost {
  readonly browser: Browser
  getRunner(): AiChatRunner | undefined
  getProviders(): AiChatProviderInfo[]
  hasThread(threadId: string): boolean
  effectiveSpaceAccess(spaceId: ID): AgentAccess | undefined
  denyPendingPermissions(thread: LiveThread): void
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
  return thread.provider === 'codex'
    ? `${thread.provider}:${thread.securityMode}:${wantMcp ? 'mcp' : 'direct'}`
    : `${thread.provider}:${thread.model}:${thread.effort}:${thread.securityMode}:${wantMcp ? 'mcp' : 'direct'}`
}

function releaseThreadToken(host: AiChatSessionHost, thread: LiveThread): void {
  if (!thread.panelToken) return
  const token = thread.panelToken
  thread.panelToken = undefined
  host.browser.agent?.revokePanelToken(token)
}

export function disposeThreadProcess(host: AiChatSessionHost, thread: LiveThread): void {
  if (thread.idleTimer) {
    clearTimeout(thread.idleTimer)
    thread.idleTimer = undefined
  }
  const proc = thread.process
  thread.process = undefined
  thread.processKey = undefined
  thread.cancelling = false
  thread.pendingScreenshots.length = 0
  host.denyPendingPermissions(thread)
  host.browser.agent?.clearPanelActivity(thread.spaceId)
  proc?.dispose()
  releaseThreadToken(host, thread)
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
  thread.pendingScreenshots.length = 0
  host.denyPendingPermissions(thread)
  host.browser.agent?.clearPanelActivity(thread.spaceId)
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
  const access = host.effectiveSpaceAccess(space.id)
  const { activeTab, notice } = resolveActiveTabContext(host.browser.state, space, !!host.browser.cur.peek)
  const hasSelection = !!thread.draftSelection
  if (op.kind === 'summarize' && !hasSelection && !activeTab) {
    return void host.browser.toast(notice ?? 'Open a web page to summarize it with AI.')
  }
  const cleaned = op.kind === 'send' ? op.text.trim() : hasSelection ? 'Summarize the selected text in clear bullets.' : '/summarize'
  if (!cleaned) return
  const direct = !access && hasSelection
  if (!access && !direct) {
    return void host.browser.toast(`AI assistant has no access in ${space.name}. Switch to Read or Act in the menu.`)
  }
  const action: AiChatPendingAction = {
    kind: op.kind,
    text: cleaned,
    mentions: op.kind === 'send' ? (op.mentions ?? []).filter((id) => typeof id === 'string') : [],
    mentionLabels: op.kind === 'send' ? sanitizeMentionLabels(op.mentionLabels) : undefined,
    tabId: activeTab?.id,
    selection: thread.draftSelection
  }
  thread.draftSelection = undefined
  if (thread.busy) {
    thread.queue.push(action)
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
  const expanded = expandAiChatPrompt(action.text, DEFAULT_AI_CHAT_RECIPES)
  const { activeTab, tabs } = resolveActiveTabContext(host.browser.state, space, !!host.browser.cur.peek)
  const targetTab = action.tabId ? tabs.find((entry) => entry.id === action.tabId) : activeTab
  const panelScope = { spaceId: space.id, access: () => host.effectiveSpaceAccess(space.id) }
  const validMentions = action.mentions
    .map((id) => readableItem(host.browser.state, id, panelScope))
    .filter((found): found is NonNullable<typeof found> => !!found && found.space.id === space.id)

  if (thread.messages.length === 0) thread.title = action.text.replace(/\s+/g, ' ').slice(0, 48)
  thread.updatedAt = Date.now()
  thread.lastAction = { ...action, directWithoutMcp }
  thread.deniedAccessInTurn.clear()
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

  const wantMcp = !directWithoutMcp && !!host.effectiveSpaceAccess(space.id)
  const processKey = processKeyFor(thread, wantMcp)
  const needsHistoryPrefix = !thread.process || thread.processKey !== processKey || thread.cancelling
  const historyBlock =
    needsHistoryPrefix && priorTurns.length
      ? `\n\nBrief summary of previous turns in this thread:\n${priorTurns
          .map((entry) => `${entry.role === 'user' ? 'User' : 'Assistant'}: ${entry.text.slice(0, 600)}`)
          .join('\n')}`
      : ''
  if (action.selection) host.browser.agent?.markPageRead(space.id)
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
    directWithoutMcp,
    host.effectiveSpaceAccess(space.id),
    thread.securityMode
  )
  try {
    const proc = await ensureAiChatProcess(host, space, thread, wantMcp, turnToken)
    if (!proc || thread.turnToken !== turnToken || !host.hasThread(thread.id)) return
    touchIdleTimer(host, thread)
    proc.send(prompt, { model: thread.model, effort: thread.effort })
  } catch (err) {
    if (thread.turnToken !== turnToken || !host.hasThread(thread.id)) return
    failThreadTurn(host, thread, err instanceof Error ? err.message : String(err))
  }
}

export async function resumeAfterComputerUpgrade(
  host: AiChatSessionHost,
  space: Space,
  thread: LiveThread,
  detachedProc?: AiChatProcess
): Promise<void> {
  if (!thread.busy || !host.hasThread(thread.id)) {
    detachedProc?.dispose()
    return
  }
  const turnToken = ++thread.turnToken
  const lastAction = thread.lastAction
  const wantMcp = !lastAction?.directWithoutMcp && !!host.effectiveSpaceAccess(space.id)
  const { activeTab, tabs } = resolveActiveTabContext(host.browser.state, space, !!host.browser.cur.peek)
  const targetTab = lastAction?.tabId ? tabs.find((entry) => entry.id === lastAction.tabId) : activeTab
  const panelScope = { spaceId: space.id, access: () => host.effectiveSpaceAccess(space.id) }
  const validMentions = (lastAction?.mentions ?? [])
    .map((id) => readableItem(host.browser.state, id, panelScope))
    .filter((found): found is NonNullable<typeof found> => !!found && found.space.id === space.id)
  const activeIdx = thread.activeAssistantId ? thread.messages.findIndex((entry) => entry.id === thread.activeAssistantId) : -1
  const currentUserIdx = activeIdx > 0 && thread.messages[activeIdx - 1]?.role === 'user' ? activeIdx - 1 : -1
  const priorTurns = thread.messages.filter((_entry, index) => index !== activeIdx && index !== currentUserIdx).slice(-6)
  const historyBlock = priorTurns.length
    ? `\n\nBrief summary of previous turns in this thread:\n${priorTurns
        .map((entry) => `${entry.role === 'user' ? 'User' : 'Assistant'}: ${entry.text.slice(0, 600)}`)
        .join('\n')}`
    : ''
  const originalRequest = lastAction?.text
    ? expandAiChatPrompt(lastAction.text, DEFAULT_AI_CHAT_RECIPES)
    : 'Continue helping the user with their latest request.'
  const prompt = buildComputerUpgradeResumePrompt(
    space,
    originalRequest,
    targetTab,
    validMentions.map((entry) => ({
      id: entry.item.id,
      title: entry.item.title,
      url: entry.item.url,
      token: lastAction?.mentionLabels?.[entry.item.id]
    })),
    lastAction?.selection,
    historyBlock,
    host.effectiveSpaceAccess(space.id)
  )
  host.persistSoon()
  host.schedulePush(space.id, true)
  try {
    const proc = await ensureAiChatProcess(host, space, thread, wantMcp, turnToken, detachedProc)
    if (!proc || !thread.busy || thread.turnToken !== turnToken || !host.hasThread(thread.id)) return
    touchIdleTimer(host, thread)
    proc.send(prompt, { model: thread.model, effort: thread.effort })
  } catch (err) {
    detachedProc?.dispose()
    if (!thread.busy || thread.turnToken !== turnToken || !host.hasThread(thread.id)) return
    failThreadTurn(host, thread, err instanceof Error ? err.message : String(err))
  }
}

async function ensureAiChatProcess(
  host: AiChatSessionHost,
  space: Space,
  thread: LiveThread,
  wantMcp: boolean,
  turnToken: number,
  detachedProc?: AiChatProcess
): Promise<AiChatProcess | undefined> {
  const key = processKeyFor(thread, wantMcp)
  if (thread.process && thread.processKey === key && !thread.cancelling) {
    detachedProc?.dispose()
    return thread.process
  }

  // Acquire the replacement panel token BEFORE disposing the old process so the local MCP server never tears down mid-restart.
  let mcp: { url: string; token: string } | undefined
  if (wantMcp && host.browser.agent) {
    const label = thread.provider === 'claude' ? 'Claude Code (Panel)' : 'Codex (Panel)'
    mcp = await host.browser.agent.ensurePanelAccess(space.id, label)
    if (!thread.busy || thread.turnToken !== turnToken || !host.hasThread(thread.id)) {
      detachedProc?.dispose()
      host.browser.agent.revokePanelToken(mcp.token)
      return undefined
    }
  }

  disposeThreadProcess(host, thread)
  detachedProc?.dispose()
  if (mcp) thread.panelToken = mcp.token
  const spawnSeq = ++thread.spawnSeq

  let proc: AiChatProcess
  try {
    proc = host.getRunner()!.spawn(
    thread.provider,
    { mode: thread.securityMode, model: thread.model, effort: thread.effort, systemPrompt: buildAiChatSystemPrompt(space), mcp },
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
        upsertToolBlock(thread, current, { ...tool, id: `s${spawnSeq}-${tool.id}` })
        touchIdleTimer(host, thread)
        host.schedulePush(space.id, true)
      },
      onPermission: (request) => {
        if (thread.process !== proc || !thread.busy) return
        thread.permissions.push(request)
        const who = thread.provider === 'codex' ? 'Codex' : 'Claude'
        host.browser.agent?.notifyAway(request.id, `${who} wants to use ${request.toolName}. It waits for your answer.`)
        host.schedulePush(space.id, true)
      },
      onNotice: (message) => {
        if (thread.process === proc) host.browser.toast(message)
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
        thread.pendingScreenshots.length = 0
        host.denyPendingPermissions(thread)
        host.browser.agent?.clearPanelActivity(space.id)
        if (status === 'interrupted') thread.queue.length = 0
        thread.updatedAt = Date.now()
        touchIdleTimer(host, thread)
        host.persistSoon()
        host.schedulePush(space.id, true)
        if (status !== 'interrupted') {
          const nextQueued = thread.queue.shift()
          if (nextQueued) {
            const access = host.effectiveSpaceAccess(space.id)
            const direct = !!nextQueued.directWithoutMcp || (!access && !!nextQueued.selection)
            if (access || direct) void dispatchAiChatAction(host, space, thread, nextQueued, direct)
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
        thread.process = undefined
        thread.processKey = undefined
        thread.cancelling = false
        releaseThreadToken(host, thread)
        if (thread.busy && !wasCancelling) failThreadTurn(host, thread, message ?? 'The assistant exited before finishing its response.')
        else if (message && !wasCancelling) host.schedulePush(space.id, true)
      }
    }
  )
  } catch (err) {
    releaseThreadToken(host, thread)
    throw err
  }
  thread.process = proc
  thread.processKey = key
  thread.cancelling = false
  return proc
}
