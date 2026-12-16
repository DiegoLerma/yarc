import { randomUUID } from 'node:crypto'
import type { AiChatOp, AiChatPermissionRequest } from '../../shared/ai-chat'
import type { AgentAccess, ID, Space } from '../../shared/types'
import type { Browser } from '../browser'
import { sanitizeAccessReason } from './agent-panel-tools'
import { summarizeActArgs, type LiveThread } from './ai-chat-helpers'
import { currentAssistantMessage } from './ai-chat-session'

type UpgradeDecision = 'space' | 'once' | 'computer' | 'deny'

interface PendingUpgrade {
  kind: 'act' | 'computer'
  resolve: (decision: UpgradeDecision) => void
}

export interface AiChatPermissionsHost {
  readonly browser: Browser
  ensureReady(): void
  allThreads(): Iterable<LiveThread>
  hasThread(threadId: string): boolean
  threadFor(spaceId: ID): LiveThread
  disposeThread(thread: LiveThread): void
  resumeAfterComputerUpgrade(space: Space, thread: LiveThread, detachedProc?: LiveThread['process']): Promise<void>
  persistSoon(): void
  schedulePush(spaceId: ID, immediate?: boolean): void
}

export class AiChatPermissions {
  private readonly host: AiChatPermissionsHost
  private readonly spaceAccessBySpace = new Map<ID, AgentAccess | ''>()
  private readonly onceActCountBySpace = new Map<ID, number>()
  private readonly pendingUpgrades = new Map<string, PendingUpgrade>()

  constructor(host: AiChatPermissionsHost) {
    this.host = host
  }

  effectiveSpaceAccess(spaceId: ID): AgentAccess | undefined {
    if (this.spaceAccessBySpace.has(spaceId)) return this.spaceAccessBySpace.get(spaceId) || undefined
    return 'read'
  }

  canActInSpace(spaceId: ID): boolean {
    return this.effectiveSpaceAccess(spaceId) === 'act' || (this.onceActCountBySpace.get(spaceId) ?? 0) > 0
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
    for (const candidate of this.host.allThreads()) {
      if (candidate.spaceId !== spaceId) continue
      if (access === 'act' || !access) {
        const decision: UpgradeDecision = access === 'act' ? 'space' : 'deny'
        for (let index = candidate.permissions.length - 1; index >= 0; index--) {
          const item = candidate.permissions[index]
          const pending = this.pendingUpgrades.get(item.id)
          if (!pending || pending.kind !== 'act') continue
          candidate.permissions.splice(index, 1)
          pending.resolve(decision)
        }
      }
      if (!access && candidate.panelToken && !candidate.busy) this.host.disposeThread(candidate)
    }
    if (access !== 'act') this.host.browser.agent?.denyPanelApprovals(spaceId, access === '')
    this.host.schedulePush(spaceId, true)
  }

  private activeThreadIn(spaceId: ID): LiveThread {
    return [...this.host.allThreads()].find((candidate) => candidate.spaceId === spaceId && candidate.busy) ?? this.host.threadFor(spaceId)
  }

  private syncAwayAlert(): void {
    for (const candidate of this.host.allThreads()) {
      const next = candidate.permissions[0]
      if (!next) continue
      const body =
        next.kind === 'computer-upgrade'
          ? 'Allow files & terminal in this chat?'
          : next.kind === 'act-upgrade'
            ? `Allow acting in ${next.spaceName ?? 'this Space'}?`
            : `${next.provider === 'codex' ? 'Codex' : 'Claude'} wants to use ${next.toolName}.`
      this.host.browser.agent?.notifyAway(next.id, body)
      return
    }
    this.host.browser.agent?.notifyAway(undefined, undefined)
  }

  private enqueueUpgrade(
    spaceId: ID,
    thread: LiveThread,
    kind: 'act' | 'computer',
    request: AiChatPermissionRequest,
    notifyBody: string,
    isLive: () => boolean
  ): Promise<UpgradeDecision> {
    thread.permissions.push(request)
    this.host.schedulePush(spaceId, true)
    this.host.browser.agent?.notifyAway(request.id, notifyBody)
    return new Promise((resolve) => {
      let settled = false
      const finish = (decision: UpgradeDecision) => {
        if (settled) return
        settled = true
        clearInterval(poll)
        this.pendingUpgrades.delete(request.id)
        const index = thread.permissions.findIndex((entry) => entry.id === request.id)
        if (index >= 0) {
          thread.permissions.splice(index, 1)
          this.host.schedulePush(spaceId, true)
        }
        this.syncAwayAlert()
        resolve(decision)
      }
      const poll = setInterval(() => {
        if (!isLive()) finish('deny')
      }, 400)
      poll.unref()
      this.pendingUpgrades.set(request.id, { kind, resolve: finish })
    })
  }

  requestActUpgrade(spaceId: ID, toolName: string, args: Record<string, unknown>, isLive: () => boolean): Promise<'space' | 'once' | 'deny'> {
    this.host.ensureReady()
    const space = this.host.browser.state.spaces.find((candidate) => candidate.id === spaceId)
    const thread = this.activeThreadIn(spaceId)
    if (thread.deniedAccessInTurn.has('act')) return Promise.resolve('deny')
    const spaceName = space?.name ?? 'this Space'
    const request: AiChatPermissionRequest = {
      id: `act-${randomUUID()}`,
      kind: 'act-upgrade',
      provider: thread.provider,
      toolName,
      summary: summarizeActArgs(toolName, args),
      spaceName,
      allowOnce: true
    }
    return this.enqueueUpgrade(spaceId, thread, 'act', request, `Allow acting in ${spaceName}?`, isLive).then((decision) =>
      decision === 'space' || decision === 'once' ? decision : 'deny'
    )
  }

  async handlePanelAccessRequest(spaceId: ID, name: string, args: Record<string, unknown>, isLive: () => boolean): Promise<string> {
    if (name !== 'request_access') throw new Error(`Unknown panel tool: ${name}`)
    this.host.ensureReady()
    const level = args.level === 'act' || args.level === 'computer' ? args.level : undefined
    if (!level) throw new Error('Invalid level: pass "act" or "computer".')
    const reason = sanitizeAccessReason(args.reason)
    const space = this.host.browser.state.spaces.find((candidate) => candidate.id === spaceId)
    const spaceName = space?.name ?? 'this Space'
    const thread = this.activeThreadIn(spaceId)

    if (level === 'act') {
      const current = this.effectiveSpaceAccess(spaceId)
      if (current === 'act') return `You already have Act access in "${spaceName}". Proceed directly with browser tools.`
      if (!current) {
        return `Space "${spaceName}" is currently set to Off. Ask the user to open the ⋯ menu at the top-right of the chat panel and set Space access to Read or Act.`
      }
      if (thread.deniedAccessInTurn.has('act')) {
        return 'The user already declined Act access in this turn. Stay in Read mode and let them know they can switch Space access to Act anytime from the ⋯ menu at the top-right of the chat panel.'
      }
      if (thread.permissions.some((entry) => entry.kind === 'act-upgrade' || entry.kind === 'computer-upgrade')) {
        return 'An access approval card is already waiting for the user in the chat panel.'
      }
      const request: AiChatPermissionRequest = {
        id: `act-${randomUUID()}`,
        kind: 'act-upgrade',
        provider: thread.provider,
        toolName: 'request_access',
        summary: reason || `Act on browser tabs in ${spaceName}`,
        reason: reason || undefined,
        spaceName,
        allowOnce: false
      }
      const decision = await this.enqueueUpgrade(spaceId, thread, 'act', request, `Allow acting in ${spaceName}?`, isLive)
      if (decision === 'space') return `Approved: you now have Act access in Space "${spaceName}". Continue with the user’s request.`
      return `The user declined Act access in "${spaceName}". Continue in Read mode and let them know they can switch Space access to Act anytime from the ⋯ menu at the top-right of the chat panel.`
    }

    if (thread.securityMode === 'full-access') {
      return 'Computer access (Include files & terminal) is already enabled in this chat. You can use local files, terminal commands, and external MCP tools directly.'
    }
    if (thread.deniedAccessInTurn.has('computer')) {
      return 'The user already declined Computer access in this turn. Continue in Browser-only mode and let them know they can enable Include files & terminal anytime from the ⋯ menu at the top-right of the chat panel.'
    }
    if (thread.permissions.some((entry) => entry.kind === 'act-upgrade' || entry.kind === 'computer-upgrade')) {
      return 'An access approval card is already waiting for the user in the chat panel.'
    }
    const request: AiChatPermissionRequest = {
      id: `comp-${randomUUID()}`,
      kind: 'computer-upgrade',
      provider: thread.provider,
      toolName: 'request_access',
      summary: reason || 'Use local files, terminal commands, and external tools',
      reason: reason || undefined,
      sensitive: true
    }
    const decision = await this.enqueueUpgrade(spaceId, thread, 'computer', request, 'Allow files & terminal in this chat?', isLive)
    if (decision === 'computer') {
      return 'Approved: Computer access (Include files & terminal) is now enabled. YARC is restarting this chat session with local tools enabled and will continue automatically.'
    }
    return 'The user declined Computer access. Continue in Browser-only mode and let them know they can enable Include files & terminal anytime from the ⋯ menu at the top-right of the chat panel.'
  }

  denyPendingPermissions(thread: LiveThread): void {
    for (const pending of thread.permissions.splice(0)) {
      const upgrade = this.pendingUpgrades.get(pending.id)
      if (upgrade) upgrade.resolve('deny')
      else thread.process?.answerPermission(pending.id, false)
    }
    this.syncAwayAlert()
  }

  answerPermission(spaceId: ID, thread: LiveThread, op: Extract<AiChatOp, { kind: 'answerPermission' }>): void {
    if (this.host.browser.agent?.panelApprovalFor(spaceId)?.id === op.id) {
      const answer = !op.allow ? 'deny' : op.scope === 'page' ? 'page' : op.scope === 'site' ? 'site' : op.scope === 'everything' ? 'everything' : 'once'
      this.host.browser.agent.answerApproval(op.id, answer)
      this.host.schedulePush(spaceId, true)
      return
    }
    const index = thread.permissions.findIndex((entry) => entry.id === op.id)
    if (index < 0) return
    const [item] = thread.permissions.splice(index, 1)
    const upgrade = this.pendingUpgrades.get(item.id)
    if (upgrade?.kind === 'act') {
      if (!op.allow) {
        thread.deniedAccessInTurn.add('act')
        upgrade.resolve('deny')
      } else if (op.scope === 'once') {
        upgrade.resolve('once')
      } else {
        // Apply synchronously so the user's approval is never lost even if the waiting MCP call timed out.
        this.setSpaceAccess(spaceId, 'act')
        upgrade.resolve('space')
      }
      this.host.schedulePush(spaceId, true)
      return
    }
    if (upgrade?.kind === 'computer') {
      if (!op.allow) {
        thread.deniedAccessInTurn.add('computer')
        upgrade.resolve('deny')
        this.host.schedulePush(spaceId, true)
        return
      }
      if (!this.host.hasThread(thread.id)) {
        upgrade.resolve('deny')
        return
      }
      thread.securityMode = 'full-access'
      const current = currentAssistantMessage(thread)
      if (current) {
        const markDone = (tool: { name: string; status: string; output?: string }) => {
          if (tool.name === 'request_access' && tool.status === 'running') {
            tool.status = 'done'
            tool.output = 'Approved: Computer access (Include files & terminal) enabled.'
          }
        }
        current.tools?.forEach(markDone)
        current.blocks?.forEach((block) => {
          if (block.kind === 'tool') markDone(block.tool)
        })
      }
      // Detach the old browser-only process BEFORE resolving the MCP call so its late onDone/onDelta/onExit events can never race the full-access restart.
      const detachedProc = thread.busy ? thread.process : undefined
      if (detachedProc) {
        thread.process = undefined
        thread.processKey = undefined
      }
      upgrade.resolve('computer')
      const space = this.host.browser.state.spaces.find((candidate) => candidate.id === spaceId)
      if (thread.busy && space) {
        void this.host.resumeAfterComputerUpgrade(space, thread, detachedProc)
      } else {
        detachedProc?.dispose()
        this.host.persistSoon()
        this.host.schedulePush(spaceId, true)
      }
      return
    }
    thread.process?.answerPermission(op.id, op.allow)
    this.syncAwayAlert()
    this.host.schedulePush(spaceId, true)
  }
}
