import { app } from 'electron'
import type { AiChatOp, AiChatViewState } from '../../shared/ai-chat'
import type { ID } from '../../shared/types'
import type { Browser, WindowSession } from '../browser'
import type { AiChat } from './ai-chat'

export class AiChatHost {
  private readonly browser: Browser
  private impl: AiChat | undefined
  private loading: Promise<AiChat | undefined> | undefined
  private loadFailed = false
  private disposed = false

  constructor(browser: Browser) {
    this.browser = browser
  }

  private load(retry = false): Promise<AiChat | undefined> {
    if (this.disposed) return Promise.resolve(undefined)
    if (this.impl) return Promise.resolve(this.impl)
    if (this.loadFailed && !retry) return Promise.resolve(undefined)
    if (retry) this.loadFailed = false
    if (!this.loading) {
      this.loading = import('./ai-chat')
        .then(async ({ AiChat: AiChatImpl }) => {
          if (this.disposed) return undefined
          const instance = new AiChatImpl(this.browser)
          await instance.init()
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
        })
        .catch((err) => {
          this.loading = undefined
          this.loadFailed = true
          console.warn('[ai-chat] failed to load panel:', err)
          return undefined
        })
    }
    return this.loading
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

  summarizeActive(window: WindowSession, spaceId: ID, tabId: ID | undefined, isPeekOpen: boolean): void {
    void this.load(true).then((impl) => {
      if (this.disposed || !impl) return
      this.browser.resumeIn(window, () => impl.summarizeActive(spaceId, tabId, isPeekOpen, window))
    })
  }

  openWithSelection(window: WindowSession, spaceId: ID, text: string, url: string, title: string, summarizeNow: boolean): void {
    void this.load(true).then((impl) => {
      if (this.disposed || !impl) return
      this.browser.resumeIn(window, () => impl.openWithSelection(spaceId, text, url, title, summarizeNow, window))
    })
  }

  spaceDeleted(spaceId: ID): void {
    if (this.disposed) return
    if (this.impl) return this.impl.spaceDeleted(spaceId)
    if (this.loading) {
      void this.loading.then((impl) => impl?.spaceDeleted(spaceId))
      return
    }
    void import('../core/ai-chat-store').then(({ pruneAiChatHistory }) =>
      pruneAiChatHistory(app.getPath('userData'), (thread) => thread.spaceId === spaceId)
    )
  }

  async clearSpaces(spaceIds: ReadonlySet<ID>, since: number): Promise<void> {
    if (this.disposed || !spaceIds.size) return
    if (this.impl) return this.impl.clearSpaces(spaceIds, since)
    if (this.loading) {
      const impl = await this.loading
      if (impl) return impl.clearSpaces(spaceIds, since)
    }
    const { pruneAiChatHistory } = await import('../core/ai-chat-store')
    await pruneAiChatHistory(app.getPath('userData'), (thread) => spaceIds.has(thread.spaceId) && thread.updatedAt >= since)
  }

  shutdown(): void {
    this.disposed = true
    this.impl?.shutdown()
  }
}
