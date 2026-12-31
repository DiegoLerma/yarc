import { app } from 'electron'
import type { AiChatOp, AiChatViewState } from '../../shared/ai-chat'
import type { ID } from '../../shared/types'
import type { Browser, WindowSession } from '../browser'
import type { AiChatSpaceLink } from '../core/ai-chat-store'
import type { AiChat } from './ai-chat'

export class AiChatHost {
  private readonly browser: Browser
  private impl: AiChat | undefined
  private loading: Promise<AiChat | undefined> | undefined
  private loadFailed = false
  private disposed = false
  private historyQueue: Promise<unknown> = Promise.resolve()
  private pendingLinks: Record<ID, AiChatSpaceLink> = {}

  constructor(browser: Browser) {
    this.browser = browser
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.historyQueue.catch(() => undefined).then(task)
    this.historyQueue = run.catch(() => undefined)
    return run
  }

  private load(retry = false): Promise<AiChat | undefined> {
    if (this.disposed) return Promise.resolve(undefined)
    if (this.impl) return Promise.resolve(this.impl)
    if (this.loadFailed && !retry) return Promise.resolve(undefined)
    if (retry) this.loadFailed = false
    if (!this.loading) {
      this.loading = this.enqueue(async () => {
        if (this.disposed) return undefined
        const { AiChat: AiChatImpl } = await import('./ai-chat')
        if (this.disposed) return undefined
        const instance = new AiChatImpl(this.browser)
        await instance.init(() => this.pendingLinks)
        this.pendingLinks = {}
        if (this.disposed) {
          instance.shutdown()
          return undefined
        }
        this.impl = instance
        for (const windowSession of this.browser.wins) {
          if (!windowSession.open || !windowSession.layout.aiChat) continue
          this.browser.pushAiChatForSpace(this.browser.shownSpaceOf(windowSession))
        }
        return instance
      }).catch((err) => {
        this.loading = undefined
        this.loadFailed = true
        console.warn('[ai-chat] failed to load panel:', err)
        return undefined
      })
    }
    return this.loading
  }

  structuralKey(spaceId: ID, peekOpen: boolean): string | undefined {
    return this.impl?.structuralKey(spaceId, peekOpen)
  }

  flushDeltasForSpace(spaceId: ID): void {
    this.impl?.flushDeltasForSpace(spaceId)
  }

  viewState(spaceId: ID, peekOpen: boolean): AiChatViewState | undefined {
    if (!this.impl) {
      if (!this.disposed) void this.load()
      return undefined
    }
    return this.impl.viewState(spaceId, peekOpen)
  }

  ensureLoaded(): void {
    if (!this.disposed) void this.load(true)
  }

  async handleOp(window: WindowSession, spaceId: ID, op: AiChatOp): Promise<boolean> {
    const impl = await this.load(true)
    if (this.disposed || !impl || !window.open) return false
    let result: Promise<boolean> | undefined
    this.browser.resumeIn(window, () => {
      result = impl.handleOp(spaceId, op, window)
    })
    return result ? await result : false
  }

  summarizeActive(window: WindowSession, spaceId: ID, profileId: ID, tabId: ID | undefined, isPeekOpen: boolean): void {
    void this.load(true).then((impl) => {
      if (this.disposed || !impl || !window.open) return
      const space = this.browser.store.space(spaceId)
      if (!space || space.profileId !== profileId || this.browser.shownSpaceOf(window) !== spaceId) return
      this.browser.resumeIn(window, () => impl.summarizeActive(spaceId, tabId, isPeekOpen, window))
    })
  }

  openWithSelection(
    window: WindowSession,
    spaceId: ID,
    profileId: ID,
    text: string,
    url: string,
    title: string,
    summarizeNow: boolean
  ): void {
    void this.load(true).then((impl) => {
      if (this.disposed || !impl || !window.open) return
      const space = this.browser.store.space(spaceId)
      if (!space || space.profileId !== profileId || this.browser.shownSpaceOf(window) !== spaceId) return
      this.browser.resumeIn(window, () => impl.openWithSelection(spaceId, text, url, title, summarizeNow, window))
    })
  }

  spacesDeleted(spaceIds: ReadonlySet<ID>): void {
    if (this.disposed || !spaceIds.size) return
    const copy = new Set(spaceIds)
    void this.enqueue(async () => {
      if (this.disposed) return
      if (this.impl) return this.impl.spacesDeleted(copy)
      const { pruneAiChatHistory } = await import('../core/ai-chat-store')
      await pruneAiChatHistory(app.getPath('userData'), (thread) => copy.has(thread.spaceId))
    })
  }

  profilesDeleted(profileIds: ReadonlySet<ID>): void {
    if (this.disposed || !profileIds.size) return
    const copy = new Set(profileIds)
    void this.enqueue(async () => {
      if (this.disposed) return
      if (this.impl) return this.impl.profilesDeleted(copy)
      const { pruneAiChatHistory } = await import('../core/ai-chat-store')
      await pruneAiChatHistory(app.getPath('userData'), (thread) => copy.has(thread.profileId))
    })
  }

  spacesLinked(links: Readonly<Record<ID, AiChatSpaceLink>>): void {
    if (this.disposed || !Object.keys(links).length) return
    const copy: Record<ID, AiChatSpaceLink> = {}
    for (const [fromId, link] of Object.entries(links)) copy[fromId] = { ...link }
    if (!this.impl && this.loading) Object.assign(this.pendingLinks, copy)
    void this.enqueue(async () => {
      if (this.disposed) return
      if (this.impl) return this.impl.spacesLinked(copy)
      const { remapAiChatHistorySpaces } = await import('../core/ai-chat-store')
      await remapAiChatHistorySpaces(app.getPath('userData'), copy)
    })
  }

  spaceProfileChanged(spaceId: ID): void {
    if (this.disposed) return
    this.impl?.spaceProfileChanged(spaceId)
  }

  clearProfile(profileId: ID, since: number): Promise<void> {
    if (this.disposed) return Promise.resolve()
    return this.enqueue(async () => {
      if (this.disposed) return
      if (this.impl) return this.impl.clearProfile(profileId, since)
      const { pruneAiChatHistory } = await import('../core/ai-chat-store')
      await pruneAiChatHistory(
        app.getPath('userData'),
        (thread) => thread.profileId === profileId && thread.updatedAt >= since,
        { removeBackups: true, strict: true }
      )
    })
  }

  shutdown(): void {
    this.disposed = true
    this.impl?.shutdown()
  }
}
