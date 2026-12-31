import { app, clipboard } from 'electron'
import { randomUUID } from 'node:crypto'
import { isWebUrl } from '../../shared/agent'
import {
  AI_CHAT_MAX_SELECTION_CHARS,
  AI_CHAT_MAX_THREADS_PER_SPACE,
  PROVIDER_EFFORTS,
  PROVIDER_MODELS,
  isSafeAiChatModelId,
  normalizeAiChatModel,
  type AiChatDelta,
  type AiChatEffort,
  type AiChatModelOption,
  type AiChatOp,
  type AiChatProvider,
  type AiChatProviderInfo,
  type AiChatStreamChunk,
  type AiChatViewState
} from '../../shared/ai-chat'
import type { ID } from '../../shared/types'
import type { Browser, WindowSession } from '../browser'
import { AiChatRunner } from '../core/ai-chat-runner'
import { AiChatStore } from '../core/ai-chat-store'
import {
  buildAiChatViewState,
  listSpaceThreadSummaries,
  snapshotThreads,
  type LiveThread
} from './ai-chat-helpers'
import {
  dispatchAiChatAction,
  disposeThreadProcess,
  finishThreadTurn,
  handleAiChatPromptOp,
  type AiChatSessionHost
} from './ai-chat-session'

const STREAM_FLUSH_MS = 40
const MODEL_PROBE_TTL_MS = 5 * 60_000

export class AiChat {
  private readonly browser: Browser
  private runner: AiChatRunner | undefined
  private store: AiChatStore | undefined
  private initialized = false
  private readonly allThreads = new Map<string, LiveThread>()
  private readonly activeThreadBySpace = new Map<ID, string>()
  private providers: AiChatProviderInfo[] = []
  private binaries: Partial<Record<AiChatProvider, string>> = {}
  private modelsRefreshing = false
  private lastModelProbeAt = 0
  private modelProbeToken = 0
  private defaultProvider: AiChatProvider = 'claude'
  private flushTimer: ReturnType<typeof setTimeout> | undefined
  private deltaTimer: ReturnType<typeof setTimeout> | undefined
  private readonly dirtySpaces = new Set<ID>()
  private readonly pendingDeltas = new Map<ID, AiChatDelta>()
  private readonly stopListeningSpaceClose: (() => void) | undefined
  private readonly sessionHost: AiChatSessionHost

  constructor(browser: Browser) {
    this.browser = browser
    this.sessionHost = {
      browser,
      getRunner: () => this.runner,
      getProviders: () => this.providers,
      allThreads: () => this.allThreads.values(),
      hasThread: (threadId) => this.allThreads.has(threadId),
      syncProviderNotices: () => this.syncProviderNotices(),
      persistSoon: () => this.persistSoon(),
      schedulePush: (spaceId, immediate) => this.schedulePush(spaceId, immediate),
      scheduleDelta: (spaceId, threadId, messageId, chunk) => this.scheduleDelta(spaceId, threadId, messageId, chunk),
      trimSpaceThreads: (spaceId) => this.trimSpaceThreads(spaceId)
    }
    this.stopListeningSpaceClose = browser.agent?.onSpaceSessionClosed((spaceId, reason, source) => {
      if (source === 'chat') this.onSpaceSessionClosed(spaceId, reason)
    })
  }

  async init(): Promise<void> {
    if (this.initialized) return
    this.initialized = true
    const userData = app.getPath('userData')
    this.runner = new AiChatRunner(userData)
    this.store = new AiChatStore(userData)
    const savedThreads = await this.store.loadAsync()
    const liveSpaceIds = new Set(this.browser.state.spaces.map((space) => space.id))
    let prunedDeleted = false
    for (const saved of savedThreads) {
      if (!liveSpaceIds.has(saved.spaceId)) {
        prunedDeleted = true
        continue
      }
      const provider: AiChatProvider = saved.provider === 'codex' ? 'codex' : 'claude'
      const known = this.modelsFor(provider)
      const model =
        saved.model && (known.some((entry) => entry.id === saved.model) || isSafeAiChatModelId(saved.model))
          ? saved.model
          : normalizeAiChatModel(provider, saved.model, known)
      const live: LiveThread = {
        ...saved,
        provider,
        model,
        busy: false,
        cancelling: false,
        turnToken: 0,
        spawnSeq: 0,
        queue: [],
        usesMcp: false
      }
      this.allThreads.set(live.id, live)
      const currentId = this.activeThreadBySpace.get(live.spaceId)
      const current = currentId ? this.allThreads.get(currentId) : undefined
      if (!current || live.updatedAt > current.updatedAt) this.activeThreadBySpace.set(live.spaceId, live.id)
    }
    for (const spaceId of liveSpaceIds) this.trimSpaceThreads(spaceId)
    if (prunedDeleted) this.persistSoon()
    // Keep PATH scanning and CLI probing off the initial layout pass.
    await new Promise<void>((resolve) => setImmediate(resolve))
    this.detectProvidersSync()
    void this.probeModels(false)
  }

  private modelsFor(provider: AiChatProvider): AiChatModelOption[] {
    return this.providers.find((entry) => entry.id === provider)?.models ?? PROVIDER_MODELS[provider]
  }

  private effortsFor(provider: AiChatProvider, modelId: string): AiChatEffort[] {
    const info = this.providers.find((entry) => entry.id === provider)
    const model = info?.models.find((entry) => entry.id === modelId)
    if (model?.efforts?.length) return model.efforts
    return info?.efforts?.length ? info.efforts : PROVIDER_EFFORTS[provider]
  }

  private isProviderAvailable(provider: AiChatProvider): boolean {
    return !!this.providers.find((entry) => entry.id === provider)?.available
  }

  private detectProvidersSync(): void {
    const claude = this.runner!.detectProvider('claude')
    const codex = this.runner!.detectProvider('codex')
    this.providers = [claude.info, codex.info]
    this.binaries = {
      ...(claude.binary ? { claude: claude.binary } : {}),
      ...(codex.binary ? { codex: codex.binary } : {})
    }
    const first = this.providers.find((entry) => entry.available)
    if (first) {
      this.defaultProvider = first.id
      for (const thread of this.allThreads.values()) {
        if (thread.busy || thread.messages.length > 0 || this.isProviderAvailable(thread.provider)) continue
        thread.provider = this.defaultProvider
        thread.model = normalizeAiChatModel(this.defaultProvider, undefined, this.modelsFor(this.defaultProvider))
        const allowedEfforts = this.effortsFor(this.defaultProvider, thread.model)
        thread.effort = allowedEfforts.includes('medium') ? 'medium' : allowedEfforts[0] ?? 'medium'
      }
    }
  }

  private syncProviderNotices(): void {
    if (!this.runner) return
    let changed = false
    this.providers = this.providers.map((info) => {
      const nextNotice = this.runner!.versionNotice(info.id, this.binaries[info.id])
      if (nextNotice === info.versionNotice) return info
      changed = true
      return { ...info, versionNotice: nextNotice }
    })
    if (changed) this.pushVisiblePanelSpaces()
  }

  private reconcileEmptyThreadsForProvider(provider: AiChatProvider): void {
    const models = this.modelsFor(provider)
    if (!models.length) return
    for (const thread of this.allThreads.values()) {
      if (thread.provider !== provider || thread.busy || thread.messages.length > 0) continue
      if (models.some((entry) => entry.id === thread.model)) continue
      thread.model = models[0].id
      const allowedEfforts = this.effortsFor(provider, thread.model)
      if (!allowedEfforts.includes(thread.effort)) {
        thread.effort = allowedEfforts.includes('medium') ? 'medium' : allowedEfforts[0] ?? 'medium'
      }
    }
  }

  private async probeModels(force = false): Promise<void> {
    if (!this.runner || this.modelsRefreshing) return
    if (!force && this.lastModelProbeAt && Date.now() - this.lastModelProbeAt < MODEL_PROBE_TTL_MS) return
    if (force) {
      this.detectProvidersSync()
      this.pushVisiblePanelSpaces()
    }
    const targets = (['claude', 'codex'] as const)
      .map((provider) => ({ provider, binary: this.binaries[provider] }))
      .filter((entry): entry is { provider: AiChatProvider; binary: string } => !!entry.binary)
    if (!targets.length) return
    const token = ++this.modelProbeToken
    this.modelsRefreshing = true
    this.pushVisiblePanelSpaces()
    try {
      await Promise.allSettled(
        targets.map(async ({ provider, binary }) => {
          const catalog = await this.runner!.probeCatalog(provider, binary)
          if (this.modelProbeToken !== token) return
          const versionNotice = this.runner!.versionNotice(provider, binary)
          this.providers = this.providers.map((info) => {
            if (info.id !== provider) return info
            return {
              ...info,
              versionNotice,
              models: catalog?.models.length ? catalog.models : info.models,
              efforts: catalog?.efforts?.length ? catalog.efforts : info.efforts
            }
          })
          if (catalog?.models.length) this.reconcileEmptyThreadsForProvider(provider)
          this.pushVisiblePanelSpaces()
        })
      )
    } finally {
      if (this.modelProbeToken === token) {
        this.modelsRefreshing = false
        this.lastModelProbeAt = Date.now()
        this.pushVisiblePanelSpaces()
      }
    }
  }

  private createThread(spaceId: ID, template?: Pick<LiveThread, 'provider' | 'model' | 'effort'>): LiveThread {
    const useTemplate = !!template && this.isProviderAvailable(template.provider)
    const provider = useTemplate ? template.provider : this.defaultProvider
    const model = normalizeAiChatModel(provider, useTemplate ? template.model : undefined, this.modelsFor(provider))
    const efforts = this.effortsFor(provider, model)
    const thread: LiveThread = {
      id: randomUUID(),
      spaceId,
      title: 'New chat',
      updatedAt: Date.now(),
      provider,
      model,
      effort: useTemplate && efforts.includes(template.effort) ? template.effort : efforts.includes('medium') ? 'medium' : efforts[0] ?? 'medium',
      messages: [],
      busy: false,
      cancelling: false,
      turnToken: 0,
      spawnSeq: 0,
      queue: [],
      usesMcp: false
    }
    this.allThreads.set(thread.id, thread)
    this.activeThreadBySpace.set(spaceId, thread.id)
    this.trimSpaceThreads(spaceId)
    return thread
  }

  private trimSpaceThreads(spaceId: ID): void {
    const activeId = this.activeThreadBySpace.get(spaceId)
    const populated: LiveThread[] = []
    for (const candidate of this.allThreads.values()) {
      if (candidate.spaceId !== spaceId || candidate.messages.length === 0) continue
      populated.push(candidate)
    }
    if (populated.length <= AI_CHAT_MAX_THREADS_PER_SPACE) return
    populated.sort((first, second) => second.updatedAt - first.updatedAt)
    for (const overflow of populated.slice(AI_CHAT_MAX_THREADS_PER_SPACE)) {
      if (overflow.id === activeId || overflow.busy) continue
      disposeThreadProcess(this.sessionHost, overflow)
      this.allThreads.delete(overflow.id)
    }
  }

  private threadFor(spaceId: ID): LiveThread {
    const activeId = this.activeThreadBySpace.get(spaceId)
    return (activeId ? this.allThreads.get(activeId) : undefined) ?? this.createThread(spaceId)
  }

  private persistSoon(): void {
    const liveSpaces = new Set(this.browser.state.spaces.map((space) => space.id))
    this.store?.scheduleSave(snapshotThreads(this.allThreads.values(), liveSpaces))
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

  private cancelThread(thread: LiveThread): void {
    thread.turnToken++
    const proc = thread.busy ? thread.process : undefined
    const hadMcp = thread.usesMcp
    if (proc) thread.cancelling = true
    // Finish turn state before cancelling so a synchronous onDone/onExit cannot overwrite the interruption with an exit error.
    finishThreadTurn(this.sessionHost, thread, { status: 'interrupted' })
    if (hadMcp) {
      this.browser.agent?.resetSpaceApprovals(thread.spaceId, 'chat')
      disposeThreadProcess(this.sessionHost, thread, true)
      this.browser.agent?.closeSpaceSession(thread.spaceId, 'chat', 'stopped')
      return
    }
    proc?.cancel()
  }

  viewState(spaceId: ID, isPeekOpen = false): AiChatViewState {
    // Discard buffered streaming deltas once a full snapshot carries those characters.
    this.pendingDeltas.delete(spaceId)
    const space = this.browser.state.spaces.find((candidate) => candidate.id === spaceId) ?? this.browser.space
    const thread = this.threadFor(space.id)
    const spaceTheme = this.browser.themeFor(space)
    return buildAiChatViewState({
      state: this.browser.state,
      space,
      appearance: spaceTheme.appearance,
      scene: spaceTheme.scene,
      thread,
      allThreads: this.allThreads.values(),
      isPeekOpen,
      providers: this.providers,
      modelsRefreshing: this.modelsRefreshing
    })
  }

  private scheduleDelta(spaceId: ID, threadId: string, messageId: string, chunk: AiChatStreamChunk): void {
    const existing = this.pendingDeltas.get(spaceId)
    if (existing && existing.threadId === threadId && existing.messageId === messageId) {
      const last = existing.chunks[existing.chunks.length - 1]
      if (last && last.kind === chunk.kind && last.blockId === chunk.blockId) last.text += chunk.text
      else existing.chunks.push({ ...chunk })
    } else {
      this.pendingDeltas.set(spaceId, { kind: 'delta', spaceId, threadId, messageId, chunks: [{ ...chunk }] })
    }
    if (this.deltaTimer) return
    this.deltaTimer = setTimeout(() => {
      this.deltaTimer = undefined
      this.flushDeltas()
    }, STREAM_FLUSH_MS)
  }

  private flushDeltas(): void {
    const pending = [...this.pendingDeltas.values()]
    this.pendingDeltas.clear()
    for (const delta of pending) this.browser.pushAiChatDelta(delta)
  }

  private schedulePush(spaceId: ID, immediate = false): void {
    this.pendingDeltas.delete(spaceId)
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

  openWithSelection(spaceId: ID, rawText: string, url: string, title: string, summarizeNow: boolean, window?: WindowSession): void {
    const trimmed = rawText.trim()
    if (!trimmed) return
    const truncated = trimmed.length > AI_CHAT_MAX_SELECTION_CHARS
    const text = trimmed.slice(0, AI_CHAT_MAX_SELECTION_CHARS)
    const preview = text.replace(/\s+/g, ' ').slice(0, 140)
    const thread = this.threadFor(spaceId)
    if (window) thread.lastWindow = window
    thread.draftSelection = { text, preview, url, title, truncated }
    this.schedulePush(spaceId, true)
    if (summarizeNow) void this.handleOp(spaceId, { kind: 'summarize', fromSelection: true }, window)
  }

  summarizeActive(spaceId: ID, tabId?: ID, isPeekOpen?: boolean, window?: WindowSession): void {
    const space = this.browser.state.spaces.find((candidate) => candidate.id === spaceId)
    if (!space) return
    const thread = this.threadFor(space.id)
    void handleAiChatPromptOp(this.sessionHost, space, thread, { kind: 'summarize' }, { tabId, isPeekOpen, window })
  }

  async handleOp(spaceId: ID, op: AiChatOp, window?: WindowSession): Promise<boolean> {
    const space = this.browser.state.spaces.find((candidate) => candidate.id === spaceId)
    if (!space) return false
    if ('spaceId' in op && op.spaceId !== undefined && op.spaceId !== space.id) return false
    const thread = this.threadFor(space.id)
    if (window) thread.lastWindow = window

    if (op.kind === 'close') {
      this.browser.toggleAiChat(false)
      return true
    }
    if (op.kind === 'openUrl') {
      if (typeof op.url !== 'string' || !isWebUrl(op.url)) return false
      this.browser.tabs.open(op.url, 'tab')
      return true
    }
    if (op.kind === 'copyText') {
      if (typeof op.text !== 'string') return false
      clipboard.writeText(op.text)
      this.browser.toast('Copied to clipboard')
      return true
    }
    if (op.kind === 'refreshModels') {
      void this.probeModels(!!op.force)
      return true
    }
    if (op.kind === 'setModel') {
      if (thread.busy || typeof op.model !== 'string') return false
      const targetProvider: AiChatProvider = op.provider === 'claude' || op.provider === 'codex' ? op.provider : thread.provider
      if (!this.modelsFor(targetProvider).some((entry) => entry.id === op.model)) return false
      if (targetProvider === thread.provider && thread.model === op.model) return true
      disposeThreadProcess(this.sessionHost, thread)
      thread.provider = targetProvider
      thread.model = op.model
      const allowedEfforts = this.effortsFor(targetProvider, op.model)
      if (!allowedEfforts.includes(thread.effort)) thread.effort = allowedEfforts.includes('medium') ? 'medium' : allowedEfforts[0] ?? 'medium'
      this.persistSoon()
      this.schedulePush(space.id, true)
      return true
    }
    if (op.kind === 'setEffort') {
      if (thread.busy || !this.effortsFor(thread.provider, thread.model).includes(op.effort)) return false
      if (thread.effort === op.effort) return true
      disposeThreadProcess(this.sessionHost, thread)
      thread.effort = op.effort
      this.persistSoon()
      this.schedulePush(space.id, true)
      return true
    }
    if (op.kind === 'clearSelection') {
      thread.draftSelection = undefined
      this.schedulePush(space.id, true)
      return true
    }
    if (op.kind === 'clearQueue') {
      thread.queue.length = 0
      this.schedulePush(space.id, true)
      return true
    }
    if (op.kind === 'newThread') {
      if (thread.busy) return false
      if (thread.messages.length === 0) {
        disposeThreadProcess(this.sessionHost, thread)
        this.allThreads.delete(thread.id)
      }
      this.createThread(space.id, thread)
      this.schedulePush(space.id, true)
      return true
    }
    if (op.kind === 'selectThread') {
      if (thread.busy || typeof op.threadId !== 'string') return false
      const target = this.allThreads.get(op.threadId)
      if (!target || target.spaceId !== space.id) return false
      this.activeThreadBySpace.set(space.id, target.id)
      this.schedulePush(space.id, true)
      return true
    }
    if (op.kind === 'deleteThread') {
      if (typeof op.threadId !== 'string') return false
      const target = this.allThreads.get(op.threadId)
      if (!target || target.spaceId !== space.id || target.busy) return false
      disposeThreadProcess(this.sessionHost, target)
      this.allThreads.delete(target.id)
      if (this.activeThreadBySpace.get(space.id) === target.id) {
        const next = listSpaceThreadSummaries(this.allThreads.values(), space.id)[0]
        if (next) this.activeThreadBySpace.set(space.id, next.id)
        else this.createThread(space.id, target)
      }
      this.persistSoon()
      this.schedulePush(space.id, true)
      return true
    }
    if (op.kind === 'cancel') {
      this.cancelThread(thread)
      return true
    }
    if (op.kind === 'retry') {
      if (thread.busy || !thread.lastAction) return false
      return await dispatchAiChatAction(this.sessionHost, space, thread, thread.lastAction, true)
    }
    if (op.kind === 'grantSpace') {
      if (op.access !== '' && op.access !== 'read' && op.access !== 'act') return false
      const prevAccess = space.aiChatAccess
      space.aiChatAccess = op.access === 'read' || op.access === 'act' ? op.access : undefined
      if (!space.aiChatAccess && prevAccess) {
        this.browser.agent?.closeSpaceSession(space.id, 'chat')
      } else if (prevAccess === 'act' && space.aiChatAccess === 'read') {
        this.browser.agent?.resetSpaceApprovals(space.id, 'chat')
      } else if (prevAccess === 'read' && space.aiChatAccess === 'act') {
        this.spaceAccessUpgraded(space.id)
      }
      this.browser.changed()
      this.schedulePush(space.id, true)
      return true
    }
    if (op.kind === 'send') {
      if (op.threadId !== undefined && op.threadId !== thread.id) return false
      return await handleAiChatPromptOp(this.sessionHost, space, thread, op, { window })
    }
    if (op.kind === 'summarize') return await handleAiChatPromptOp(this.sessionHost, space, thread, op, { window })
    return false
  }

  spaceDeleted(spaceId: ID): void {
    this.pendingDeltas.delete(spaceId)
    this.activeThreadBySpace.delete(spaceId)
    let removed = false
    for (const thread of [...this.allThreads.values()]) {
      if (thread.spaceId !== spaceId) continue
      disposeThreadProcess(this.sessionHost, thread, true)
      this.allThreads.delete(thread.id)
      removed = true
    }
    if (removed) {
      const liveSpaces = new Set(this.browser.state.spaces.map((space) => space.id))
      liveSpaces.delete(spaceId)
      void this.store?.flushNow(snapshotThreads(this.allThreads.values(), liveSpaces))
    }
  }

  async clearSpaces(spaceIds: ReadonlySet<ID>, since: number): Promise<void> {
    let removed = false
    const touchedSpaces = new Set<ID>()
    for (const thread of [...this.allThreads.values()]) {
      if (!spaceIds.has(thread.spaceId) || thread.updatedAt < since) continue
      disposeThreadProcess(this.sessionHost, thread)
      this.allThreads.delete(thread.id)
      if (this.activeThreadBySpace.get(thread.spaceId) === thread.id) this.activeThreadBySpace.delete(thread.spaceId)
      this.pendingDeltas.delete(thread.spaceId)
      touchedSpaces.add(thread.spaceId)
      removed = true
    }
    for (const spaceId of touchedSpaces) {
      const next = listSpaceThreadSummaries(this.allThreads.values(), spaceId)[0]
      if (next) this.activeThreadBySpace.set(spaceId, next.id)
      this.schedulePush(spaceId, true)
    }
    if (removed) {
      const liveSpaces = new Set(this.browser.state.spaces.map((space) => space.id))
      await this.store?.flushNow(snapshotThreads(this.allThreads.values(), liveSpaces))
    }
  }

  spaceAccessUpgraded(spaceId: ID): void {
    if (!this.initialized) return
    const hasInFlightRead = [...this.allThreads.values()].some(
      (thread) => thread.spaceId === spaceId && thread.busy && thread.usesMcp && thread.lastAction?.requestedAccess === 'read'
    )
    if (hasInFlightRead) this.browser.agent?.closeSpaceSession(spaceId, 'chat')
  }

  private onSpaceSessionClosed(spaceId: ID, reason: 'stopped' | 'closed'): void {
    const space = this.browser.state.spaces.find((candidate) => candidate.id === spaceId)
    const error = space?.aiChatAccess ? 'Space access changed. Send your message again to continue.' : 'Browser access for this Space stopped.'
    for (const thread of this.allThreads.values()) {
      if (thread.spaceId !== spaceId || !thread.usesMcp) continue
      const wasBusy = thread.busy
      disposeThreadProcess(this.sessionHost, thread, true)
      if (wasBusy) {
        if (reason === 'stopped') finishThreadTurn(this.sessionHost, thread, { status: 'interrupted' })
        else finishThreadTurn(this.sessionHost, thread, { status: 'error', error })
      }
    }
  }

  shutdown(): void {
    this.stopListeningSpaceClose?.()
    this.modelProbeToken++
    if (this.flushTimer) clearTimeout(this.flushTimer)
    if (this.deltaTimer) clearTimeout(this.deltaTimer)
    if (!this.initialized) return
    for (const thread of this.allThreads.values()) disposeThreadProcess(this.sessionHost, thread, true)
    const liveSpaces = new Set(this.browser.state.spaces.map((space) => space.id))
    this.store?.flushSync(snapshotThreads(this.allThreads.values(), liveSpaces, true))
    this.runner?.disposeAll()
  }
}
