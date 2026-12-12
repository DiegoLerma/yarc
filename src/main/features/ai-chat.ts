import { app, clipboard, nativeTheme } from 'electron'
import { randomUUID } from 'node:crypto'
import { isWebUrl } from '../../shared/agent'
import {
  AI_CHAT_MAX_SELECTION_CHARS,
  PROVIDER_EFFORTS,
  PROVIDER_MODELS,
  normalizeAiChatModel,
  type AiChatOp,
  type AiChatPermissionRequest,
  type AiChatProvider,
  type AiChatProviderInfo,
  type AiChatViewState
} from '../../shared/ai-chat'
import { appearanceOf } from '../../shared/sea'
import type { AgentAccess, ID, Space } from '../../shared/types'
import type { Browser } from '../browser'
import { AiChatRunner } from '../core/ai-chat-runner'
import { AiChatStore } from '../core/ai-chat-store'
import {
  buildAiChatViewState,
  listSpaceThreadSummaries,
  snapshotThreads,
  summarizeActArgs,
  type LiveThread
} from './ai-chat-helpers'
import {
  currentAssistantMessage,
  dispatchAiChatAction,
  disposeThreadProcess,
  failThreadTurn,
  handleAiChatPromptOp,
  type AiChatSessionHost
} from './ai-chat-session'

const STREAM_FLUSH_MS = 40

export class AiChat {
  private readonly browser: Browser
  private runner: AiChatRunner | undefined
  private store: AiChatStore | undefined
  private initialized = false
  private readonly allThreads = new Map<string, LiveThread>()
  private readonly activeThreadBySpace = new Map<ID, string>()
  private readonly spaceAccessBySpace = new Map<ID, AgentAccess | ''>()
  private readonly onceActCountBySpace = new Map<ID, number>()
  private readonly pendingActUpgrades = new Map<string, (decision: 'space' | 'once' | 'deny') => void>()
  private providers: AiChatProviderInfo[] = []
  private defaultProvider: AiChatProvider = 'claude'
  private followAgent = false
  private flushTimer: ReturnType<typeof setTimeout> | undefined
  private readonly dirtySpaces = new Set<ID>()

  private readonly sessionHost: AiChatSessionHost

  constructor(browser: Browser) {
    this.browser = browser
    this.sessionHost = {
      browser,
      getRunner: () => this.runner,
      getProviders: () => this.providers,
      hasThread: (threadId) => this.allThreads.has(threadId),
      effectiveSpaceAccess: (spaceId) => this.effectiveSpaceAccess(spaceId),
      denyPendingPermissions: (thread) => this.denyPendingPermissions(thread),
      persistSoon: () => this.persistSoon(),
      schedulePush: (spaceId, immediate) => this.schedulePush(spaceId, immediate)
    }
    browser.agent?.onServerClosed(() => this.onAgentServerClosed())
  }

  private ensureReady(): void {
    if (this.initialized) return
    this.initialized = true
    const userData = app.getPath('userData')
    this.runner = new AiChatRunner(userData)
    this.store = new AiChatStore(userData)
    this.refreshProviders()
    for (const saved of this.store.load()) {
      const provider: AiChatProvider = saved.provider === 'codex' ? 'codex' : 'claude'
      const live: LiveThread = {
        ...saved,
        provider,
        model: normalizeAiChatModel(provider, saved.model),
        securityMode: 'browser-only',
        busy: false,
        cancelling: false,
        turnToken: 0,
        permissions: [],
        queue: [],
        pendingScreenshots: []
      }
      this.allThreads.set(live.id, live)
      const currentId = this.activeThreadBySpace.get(live.spaceId)
      const current = currentId ? this.allThreads.get(currentId) : undefined
      if (!current || live.updatedAt > current.updatedAt) this.activeThreadBySpace.set(live.spaceId, live.id)
    }
  }

  effectiveSpaceAccess(spaceId: ID): AgentAccess | undefined {
    if (this.spaceAccessBySpace.has(spaceId)) return this.spaceAccessBySpace.get(spaceId) || undefined
    return 'read'
  }

  canActInSpace(spaceId: ID): boolean {
    return this.effectiveSpaceAccess(spaceId) === 'act' || (this.onceActCountBySpace.get(spaceId) ?? 0) > 0
  }

  isFollowingAgent(spaceId: ID): boolean {
    return (
      this.followAgent &&
      this.browser.wins.some((windowSession) => windowSession.open && !!windowSession.layout.aiChat && this.browser.shownSpaceOf(windowSession) === spaceId)
    )
  }

  holdOnceAct(spaceId: ID): () => void {
    this.onceActCountBySpace.set(spaceId, (this.onceActCountBySpace.get(spaceId) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const next = (this.onceActCountBySpace.get(spaceId) ?? 1) - 1
      if (next <= 0) this.onceActCountBySpace.delete(spaceId)
      else this.onceActCountBySpace.set(spaceId, next)
    }
  }

  setSpaceAccess(spaceId: ID, access: AgentAccess | ''): void {
    this.spaceAccessBySpace.set(spaceId, access)
    for (const candidate of this.allThreads.values()) {
      if (candidate.spaceId !== spaceId) continue
      if (access === 'act' || !access) {
        const decision: 'space' | 'deny' = access === 'act' ? 'space' : 'deny'
        for (let index = candidate.permissions.length - 1; index >= 0; index--) {
          const item = candidate.permissions[index]
          const resolver = this.pendingActUpgrades.get(item.id)
          if (!resolver) continue
          candidate.permissions.splice(index, 1)
          resolver(decision)
        }
      }
      if (!access && candidate.panelToken && !candidate.busy) disposeThreadProcess(this.sessionHost, candidate)
    }
    if (access !== 'act') this.browser.agent?.denyPanelApprovals(spaceId, access === '')
    this.schedulePush(spaceId, true)
  }

  requestActUpgrade(spaceId: ID, toolName: string, args: Record<string, unknown>, isLive: () => boolean): Promise<'space' | 'once' | 'deny'> {
    this.ensureReady()
    const space = this.browser.state.spaces.find((candidate) => candidate.id === spaceId)
    const thread =
      [...this.allThreads.values()].find((candidate) => candidate.spaceId === spaceId && candidate.busy) ?? this.threadFor(spaceId)
    const id = `act-${randomUUID()}`
    const request: AiChatPermissionRequest = {
      id,
      kind: 'act-upgrade',
      provider: thread.provider,
      toolName,
      summary: summarizeActArgs(toolName, args),
      spaceName: space?.name ?? 'this Space'
    }
    thread.permissions.push(request)
    this.schedulePush(spaceId, true)
    return new Promise((resolve) => {
      let settled = false
      const finish = (decision: 'space' | 'once' | 'deny') => {
        if (settled) return
        settled = true
        clearInterval(poll)
        this.pendingActUpgrades.delete(id)
        const index = thread.permissions.findIndex((entry) => entry.id === id)
        if (index >= 0) {
          thread.permissions.splice(index, 1)
          this.schedulePush(spaceId, true)
        }
        resolve(decision)
      }
      const poll = setInterval(() => {
        if (!isLive()) finish('deny')
      }, 400)
      poll.unref()
      this.pendingActUpgrades.set(id, finish)
    })
  }

  private denyPendingPermissions(thread: LiveThread): void {
    for (const pending of thread.permissions.splice(0)) {
      const resolver = this.pendingActUpgrades.get(pending.id)
      if (resolver) resolver('deny')
      else thread.process?.answerPermission(pending.id, false)
    }
  }

  refreshProviders(): void {
    this.ensureReady()
    const detected = this.runner!.detectProviders()
    this.providers = detected.info
    const first = detected.info.find((entry) => entry.available)
    if (first) this.defaultProvider = first.id
  }

  private createThread(spaceId: ID, template?: Pick<LiveThread, 'provider' | 'model' | 'effort' | 'securityMode'>): LiveThread {
    const provider = template?.provider ?? this.defaultProvider
    const thread: LiveThread = {
      id: randomUUID(),
      spaceId,
      title: 'New chat',
      updatedAt: Date.now(),
      provider,
      model: normalizeAiChatModel(provider, template?.model),
      effort: template?.effort ?? 'medium',
      securityMode: template?.securityMode ?? 'browser-only',
      messages: [],
      busy: false,
      cancelling: false,
      turnToken: 0,
      permissions: [],
      queue: [],
      pendingScreenshots: []
    }
    this.allThreads.set(thread.id, thread)
    this.activeThreadBySpace.set(spaceId, thread.id)
    return thread
  }

  private threadFor(spaceId: ID): LiveThread {
    const activeId = this.activeThreadBySpace.get(spaceId)
    return (activeId ? this.allThreads.get(activeId) : undefined) ?? this.createThread(spaceId)
  }

  private persistSoon(): void {
    this.store?.scheduleSave(snapshotThreads(this.allThreads.values()))
  }

  cancelSpace(spaceId: ID): void {
    const activeId = this.activeThreadBySpace.get(spaceId)
    const thread = activeId ? this.allThreads.get(activeId) : undefined
    if (thread) this.cancelThread(thread)
  }

  attachToolScreenshot(spaceId: ID, dataUrl: string): void {
    const activeId = this.activeThreadBySpace.get(spaceId)
    const thread = activeId ? this.allThreads.get(activeId) : undefined
    if (!thread || !thread.busy) return
    const current = currentAssistantMessage(thread)
    if (!current) return
    const target = [...(current.tools ?? [])].reverse().find((entry) => entry.name === 'screenshot' && !entry.screenshot)
    if (target) {
      target.screenshot = dataUrl
      const block = current.blocks?.find((entry) => entry.kind === 'tool' && entry.id === target.id)
      if (block && block.kind === 'tool') block.tool = { ...target }
      this.schedulePush(spaceId, true)
      return
    }
    thread.pendingScreenshots.push(dataUrl)
  }

  private pushVisiblePanelSpaces(): void {
    const pushed = new Set<ID>()
    for (const windowSession of this.browser.wins) {
      if (!windowSession.open || !windowSession.layout.aiChat) continue
      const shownSpace = this.browser.shownSpaceOf(windowSession)
      if (pushed.has(shownSpace)) continue
      pushed.add(shownSpace)
      this.schedulePush(shownSpace, true)
    }
    if (!pushed.has(this.browser.state.activeSpaceId)) this.schedulePush(this.browser.state.activeSpaceId, true)
  }

  notifyApprovalsChanged(): void {
    if (this.initialized) this.pushVisiblePanelSpaces()
  }

  private cancelThread(thread: LiveThread): void {
    this.denyPendingPermissions(thread)
    this.browser.agent?.denyPanelApprovals(thread.spaceId)
    this.browser.agent?.clearPanelActivity(thread.spaceId)
    thread.turnToken++
    if (thread.busy && thread.process) {
      thread.cancelling = true
      thread.process.cancel()
    }
    const current = currentAssistantMessage(thread)
    if (current) {
      current.pending = false
      current.interrupted = true
    }
    thread.busy = false
    thread.activeAssistantId = undefined
    thread.queue.length = 0
    thread.pendingScreenshots.length = 0
    this.persistSoon()
    this.schedulePush(thread.spaceId, true)
  }

  private appearanceFor(space: Space): 'light' | 'dark' {
    const explicit = appearanceOf(space)
    if (explicit) return explicit
    const theme = this.browser.state.settings.theme
    if (theme === 'light' || theme === 'dark') return theme
    return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  }

  viewState(spaceId: ID, isPeekOpen = false): AiChatViewState {
    this.ensureReady()
    const space = this.browser.state.spaces.find((candidate) => candidate.id === spaceId) ?? this.browser.space
    const thread = this.threadFor(space.id)
    return buildAiChatViewState({
      state: this.browser.state,
      space,
      thread,
      allThreads: this.allThreads.values(),
      isPeekOpen,
      spaceAccess: this.effectiveSpaceAccess(space.id),
      appearance: this.appearanceFor(space),
      providers: this.providers,
      followAgent: this.followAgent,
      pageApproval: this.browser.agent?.panelApprovalFor(space.id)
    })
  }

  private schedulePush(spaceId: ID, immediate = false): void {
    this.dirtySpaces.add(spaceId)
    if (immediate) {
      if (this.flushTimer) {
        clearTimeout(this.flushTimer)
        this.flushTimer = undefined
      }
      this.flushDirty()
      return
    }
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined
      this.flushDirty()
    }, STREAM_FLUSH_MS)
  }

  private flushDirty(): void {
    const spaces = [...this.dirtySpaces]
    this.dirtySpaces.clear()
    for (const spaceId of spaces) this.browser.pushAiChatForSpace(spaceId)
  }

  openWithSelection(spaceId: ID, rawText: string, url: string, title: string, summarizeNow: boolean): void {
    this.ensureReady()
    const trimmed = rawText.trim()
    if (!trimmed) return
    const truncated = trimmed.length > AI_CHAT_MAX_SELECTION_CHARS
    const text = trimmed.slice(0, AI_CHAT_MAX_SELECTION_CHARS)
    const preview = text.replace(/\s+/g, ' ').slice(0, 140)
    const thread = this.threadFor(spaceId)
    thread.draftSelection = { text, preview, url, title, truncated }
    this.browser.agent?.markPageRead(spaceId)
    this.schedulePush(spaceId, true)
    if (summarizeNow) void this.handleOp(spaceId, { kind: 'summarize' })
  }

  summarizeActive(spaceId: ID): void {
    void this.handleOp(spaceId, { kind: 'summarize' })
  }

  async handleOp(spaceId: ID, op: AiChatOp): Promise<void> {
    this.ensureReady()
    const space = this.browser.state.spaces.find((candidate) => candidate.id === spaceId)
    if (!space) return
    const thread = this.threadFor(space.id)

    if (op.kind === 'close') return void this.browser.toggleAiChat(false)
    if (op.kind === 'openUrl') return void (isWebUrl(op.url) && this.browser.tabs.open(op.url, 'tab'))
    if (op.kind === 'copyText') {
      clipboard.writeText(op.text)
      return void this.browser.toast('Copied to clipboard')
    }
    if (op.kind === 'setModel') {
      if (thread.busy) return
      const targetProvider = op.provider ?? thread.provider
      if (!PROVIDER_MODELS[targetProvider].some((entry) => entry.id === op.model)) return
      const providerChanged = targetProvider !== thread.provider
      if (!providerChanged && thread.model === op.model) return
      // Codex app-server overrides explicit models per turn without resetting thread memory.
      if (providerChanged || thread.provider !== 'codex') disposeThreadProcess(this.sessionHost, thread)
      thread.provider = targetProvider
      thread.model = op.model
      if (providerChanged && !PROVIDER_EFFORTS[targetProvider].includes(thread.effort)) thread.effort = 'medium'
      this.persistSoon()
      return void this.schedulePush(space.id, true)
    }
    if (op.kind === 'setEffort') {
      if (thread.busy || !PROVIDER_EFFORTS[thread.provider].includes(op.effort) || thread.effort === op.effort) return
      if (thread.provider !== 'codex') disposeThreadProcess(this.sessionHost, thread)
      thread.effort = op.effort
      this.persistSoon()
      return void this.schedulePush(space.id, true)
    }
    if (op.kind === 'setSecurityMode') {
      if ((op.mode !== 'browser-only' && op.mode !== 'full-access') || thread.busy || thread.securityMode === op.mode) return
      disposeThreadProcess(this.sessionHost, thread)
      thread.securityMode = op.mode
      return void this.schedulePush(space.id, true)
    }
    if (op.kind === 'setFollowAgent') {
      this.followAgent = !!op.follow
      return void this.pushVisiblePanelSpaces()
    }
    if (op.kind === 'clearSelection') {
      thread.draftSelection = undefined
      return void this.schedulePush(space.id, true)
    }
    if (op.kind === 'clearQueue') {
      thread.queue.length = 0
      return void this.schedulePush(space.id, true)
    }
    if (op.kind === 'newThread') {
      if (thread.busy) return
      if (thread.messages.length === 0) {
        disposeThreadProcess(this.sessionHost, thread)
        this.denyPendingPermissions(thread)
      } else {
        this.createThread(space.id, thread)
      }
      return void this.schedulePush(space.id, true)
    }
    if (op.kind === 'selectThread') {
      if (thread.busy) return
      const target = this.allThreads.get(op.threadId)
      if (!target || target.spaceId !== space.id) return
      this.activeThreadBySpace.set(space.id, target.id)
      return void this.schedulePush(space.id, true)
    }
    if (op.kind === 'deleteThread') {
      const target = this.allThreads.get(op.threadId)
      if (!target || target.spaceId !== space.id) return
      disposeThreadProcess(this.sessionHost, target)
      this.allThreads.delete(target.id)
      if (this.activeThreadBySpace.get(space.id) === target.id) {
        const next = listSpaceThreadSummaries(this.allThreads.values(), space.id)[0]
        if (next) this.activeThreadBySpace.set(space.id, next.id)
        else this.createThread(space.id, target)
      }
      this.persistSoon()
      return void this.schedulePush(space.id, true)
    }
    if (op.kind === 'cancel') return void this.cancelThread(thread)
    if (op.kind === 'retry') {
      if (thread.busy || !thread.lastAction) return
      const access = this.effectiveSpaceAccess(space.id)
      const direct = !!thread.lastAction.directWithoutMcp || (!access && !!thread.lastAction.selection)
      if (!access && !direct) return void this.browser.toast(`AI assistant has no access in ${space.name}. Switch to Read or Act in the menu.`)
      return void (await dispatchAiChatAction(this.sessionHost, space, thread, thread.lastAction, direct))
    }
    if (op.kind === 'answerPermission') return void this.answerPermission(space.id, thread, op)
    if (op.kind === 'grantSpace') {
      if (op.access === '' || op.access === 'read' || op.access === 'act') this.setSpaceAccess(space.id, op.access)
      return
    }
    if (op.kind === 'summarize' || op.kind === 'send') await handleAiChatPromptOp(this.sessionHost, space, thread, op)
  }

  private answerPermission(spaceId: ID, thread: LiveThread, op: Extract<AiChatOp, { kind: 'answerPermission' }>): void {
    if (this.browser.agent?.panelApprovalFor(spaceId)?.id === op.id) {
      const answer = !op.allow ? 'deny' : op.scope === 'site' ? 'site' : op.scope === 'everything' ? 'everything' : 'once'
      this.browser.agent.answerApproval(op.id, answer)
      this.schedulePush(spaceId, true)
      return
    }
    const index = thread.permissions.findIndex((entry) => entry.id === op.id)
    if (index < 0) return
    const [item] = thread.permissions.splice(index, 1)
    const actResolver = this.pendingActUpgrades.get(item.id)
    if (actResolver) actResolver(!op.allow ? 'deny' : op.scope === 'once' ? 'once' : 'space')
    else thread.process?.answerPermission(op.id, op.allow)
    this.schedulePush(spaceId, true)
  }

  private onAgentServerClosed(): void {
    for (const thread of this.allThreads.values()) {
      if (!thread.panelToken) continue
      thread.panelToken = undefined
      disposeThreadProcess(this.sessionHost, thread)
      if (thread.busy) failThreadTurn(this.sessionHost, thread, 'The local AI server stopped.')
    }
  }

  shutdown(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    if (!this.initialized) return
    for (const thread of this.allThreads.values()) disposeThreadProcess(this.sessionHost, thread)
    const liveSpaces = new Set(this.browser.state.spaces.map((space) => space.id))
    this.store?.flushSync(snapshotThreads(this.allThreads.values(), liveSpaces, true))
    this.runner?.disposeAll()
  }
}
