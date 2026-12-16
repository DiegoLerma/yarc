import type { AiChatOp, AiChatViewState } from '../../shared/ai-chat'
import type { AgentAccess, ID } from '../../shared/types'
import type { Browser } from '../browser'
import type { AiChat } from './ai-chat'

/** Lazy facade over `AiChat` so the chat runtime, store, and CLI runner load only when the panel is used. */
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
        .then(({ AiChat: AiChatImpl }) => {
          if (this.disposed) return undefined
          const instance = new AiChatImpl(this.browser)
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

  async handleOp(spaceId: ID, op: AiChatOp): Promise<void> {
    const impl = await this.load(true)
    if (!this.disposed) await impl?.handleOp(spaceId, op)
  }

  summarizeActive(spaceId: ID): void {
    void this.load(true).then((impl) => {
      if (!this.disposed) impl?.summarizeActive(spaceId)
    })
  }

  openWithSelection(spaceId: ID, text: string, url: string, title: string, summarizeNow: boolean): void {
    void this.load(true).then((impl) => {
      if (!this.disposed) impl?.openWithSelection(spaceId, text, url, title, summarizeNow)
    })
  }

  effectiveSpaceAccess(spaceId: ID): AgentAccess | undefined {
    return this.impl ? this.impl.effectiveSpaceAccess(spaceId) : 'read'
  }

  canActInSpace(spaceId: ID): boolean {
    return this.impl ? this.impl.canActInSpace(spaceId) : false
  }

  isFollowingAgent(spaceId: ID): boolean {
    return this.impl ? this.impl.isFollowingAgent(spaceId) : false
  }

  holdOnceAct(spaceId: ID): () => void {
    return this.impl ? this.impl.holdOnceAct(spaceId) : () => {}
  }

  setSpaceAccess(spaceId: ID, access: AgentAccess | ''): void {
    if (this.impl) return this.impl.setSpaceAccess(spaceId, access)
    void this.load(true).then((impl) => {
      if (!this.disposed) impl?.setSpaceAccess(spaceId, access)
    })
  }

  async requestActUpgrade(
    spaceId: ID,
    toolName: string,
    args: Record<string, unknown>,
    isLive: () => boolean
  ): Promise<'space' | 'once' | 'deny'> {
    const impl = await this.load(true)
    if (this.disposed || !impl) return 'deny'
    return impl.requestActUpgrade(spaceId, toolName, args, isLive)
  }

  async handlePanelAccessRequest(
    spaceId: ID,
    name: string,
    args: Record<string, unknown>,
    isLive: () => boolean
  ): Promise<string | undefined> {
    const impl = await this.load(true)
    if (this.disposed || !impl) return undefined
    return impl.handlePanelAccessRequest(spaceId, name, args, isLive)
  }

  cancelSpace(spaceId: ID): void {
    this.impl?.cancelSpace(spaceId)
  }

  attachToolScreenshot(spaceId: ID, dataUrl: string): void {
    this.impl?.attachToolScreenshot(spaceId, dataUrl)
  }

  notifyApprovalsChanged(): void {
    this.impl?.notifyApprovalsChanged()
  }

  shutdown(): void {
    this.disposed = true
    this.impl?.shutdown()
  }
}
