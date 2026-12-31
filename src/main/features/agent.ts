import { app, clipboard, Notification, type PostBody, type WebContents } from 'electron'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { AGENT_ACTIVE_MS, AGENT_INSTRUCTIONS, ALL_SPACES, agentConnectFormat, agentConnectSnippet, noteBlocks, readableItem, spaceScope, type AgentApproval, type AgentBarOp, type AgentBarState, type AgentConnectFormat, type AgentNote, type AgentPick, type AgentScope, type SpaceSessionSource } from '../../shared/agent'
import { findItem } from '../../shared/tree'
import type { AgentConnect, ID } from '../../shared/types'
import { elementAt } from '../core/page-devtools'
import { AgentServer, readOrCreateToken, type AgentContent, type AgentTool, type AgentToolHost } from '../net/agent-server'
import type { Browser } from '../browser'
import { AgentApprovals, type AgentGuardState } from './agent-approvals'
import { AGENT_TOOLS, AgentTools, type AgentCaller } from './agent-tools'

const SPACE_SESSION_CLIENT = 'YARC Assistant'

export interface SpaceSessionAccess {
  address: string
  token: string
}

interface SpaceSession {
  key: string
  spaceId: ID
  source: SpaceSessionSource
  scope: AgentScope
  server: AgentServer
  approvals: AgentApprovals
  stopServing: () => void
  ready: Promise<SpaceSessionAccess>
}

interface WaitingCall {
  resolve: () => void
  sessionKey?: string
}

const spaceSessionKey = (spaceId: ID, source: SpaceSessionSource = 'agent'): string => `${source}:${spaceId}`

export class Agent {
  private server: AgentServer | undefined
  private serverPort = 0
  private error: string | undefined
  /** Says something went wrong without the server having stopped (a token that couldn't be renewed). */
  private warning: string | undefined
  private token: string | undefined
  private readonly guardState: AgentGuardState = { pageOwners: new WeakMap<WebContents, AgentApprovals>(), hasRead: false }
  private readonly approvals = new AgentApprovals(() => this.approvalsChanged(), this.guardState)
  private readonly spaceSessions = new Map<string, SpaceSession>()
  private readonly spaceClosedListeners = new Set<(spaceId: ID, reason: 'stopped' | 'closed', source: SpaceSessionSource) => void>()
  private disposed = false
  private alerted: { approvalId: string; bounce?: number } | undefined
  private readonly toolbox: AgentTools
  paused = false
  private readonly waiting: WaitingCall[] = []
  /** Goes up whenever the external server stops, so a call held from before can't start once the user resumes. */
  private serving = 0
  private readonly notes: AgentNote[] = []
  private readonly browser: Browser

  /** Never on at launch: the user turns AI apps on for each run of YARC, so a forgotten switch doesn't leave the door open. */
  constructor(browser: Browser) {
    this.browser = browser
    this.toolbox = new AgentTools(browser)
    browser.state.settings.agentControl = false
  }

  private get tokenFile(): string {
    return join(app.getPath('userData'), 'agent-token')
  }

  private approvalsChanged(): void {
    if (this.disposed) return
    this.browser.emitAll()
    this.callIfAway()
  }

  private wakeWaiting(sessionKey?: string): void {
    for (let index = this.waiting.length - 1; index >= 0; index--) {
      if (this.waiting[index].sessionKey !== sessionKey) continue
      const [entry] = this.waiting.splice(index, 1)
      entry.resolve()
    }
  }

  private closeServer(): void {
    if (!this.server) return
    this.serving++
    this.server.close()
    this.server = undefined
    this.wakeWaiting(undefined)
    if (!this.spaceSessions.size) this.setPaused(false)
  }

  async sync(): Promise<void> {
    const { agentControl, agentPort } = this.browser.state.settings
    if (this.server && agentControl && this.serverPort === agentPort) return
    this.closeServer()
    this.error = undefined
    this.warning = undefined
    this.notes.length = 0
    this.approvals.reset()
    if (!agentControl) return this.browser.emitAll()
    try {
      this.token ??= readOrCreateToken(this.tokenFile)
    } catch (err) {
      this.error = `YARC couldn’t read or write its token file: ${(err as Error).message}`
      return this.browser.emitAll()
    }
    const server = new AgentServer(this, agentPort, this.token, AGENT_INSTRUCTIONS)
    this.server = server
    this.serverPort = agentPort
    try {
      await server.listen()
      if (this.server !== server) server.close()
    } catch (err) {
      if (this.server === server) {
        this.server = undefined
        this.error = (err as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${agentPort} is in use by another app.` : String(err)
      }
    }
    this.browser.emitSoon()
  }

  newToken(): void {
    try {
      this.token = readOrCreateToken(this.tokenFile, true)
    } catch (err) {
      this.warning = `YARC couldn’t write a new token, so the old one still works: ${(err as Error).message}`
      return this.browser.emitAll()
    }
    this.warning = undefined
    this.closeServer()
    void this.sync()
  }

  /** Starts or reuses a dedicated localhost MCP server for one shared space, never above that space's own access level. */
  openSpaceSession(spaceId: ID, source: SpaceSessionSource = 'agent'): Promise<SpaceSessionAccess> {
    if (this.disposed) return Promise.reject(new Error('YARC is shutting down.'))
    const space = this.browser.state.spaces.find((candidate) => candidate.id === spaceId)
    const access = source === 'chat' ? space?.aiChatAccess : space?.agentAccess
    if (!access) return Promise.reject(new Error('This space is not shared with AI yet. Allow Read or Act for this space first.'))
    const key = spaceSessionKey(spaceId, source)
    const existing = this.spaceSessions.get(key)
    if (existing) return existing.ready
    const token = randomBytes(32).toString('base64url')
    const approvals = new AgentApprovals(() => this.approvalsChanged(), this.guardState)
    const scope = spaceScope(spaceId, source)
    let serving = 0
    const host: AgentToolHost = {
      tools: () => this.tools(),
      call: (name, args, client, clientWaiting) =>
        this.runCall(name, args, { client, approvals, scope }, () => serving, clientWaiting),
      sessionsChanged: () => this.sessionsChanged()
    }
    const server = new AgentServer(host, 0, token, AGENT_INSTRUCTIONS, SPACE_SESSION_CLIENT)
    const ready = server.listen().then(
      () => {
        if (this.disposed || this.spaceSessions.get(key) !== session) {
          server.close()
          approvals.dispose()
          throw new Error('This space is no longer shared with AI.')
        }
        this.browser.emitAll()
        return { address: `http://127.0.0.1:${server.boundPort}/mcp`, token }
      },
      (err) => {
        if (this.spaceSessions.get(key) !== session) throw new Error('This space is no longer shared with AI.')
        this.spaceSessions.delete(key)
        server.close()
        approvals.dispose()
        throw err
      }
    )
    const session: SpaceSession = {
      key,
      spaceId,
      source,
      scope,
      server,
      approvals,
      stopServing: () => {
        serving++
      },
      ready
    }
    this.spaceSessions.set(key, session)
    return ready
  }

  onSpaceSessionClosed(listener: (spaceId: ID, reason: 'stopped' | 'closed', source: SpaceSessionSource) => void): () => void {
    this.spaceClosedListeners.add(listener)
    return () => this.spaceClosedListeners.delete(listener)
  }

  /** Marks that page content was sent to an AI session (for example, user-selected text), keeping new-site approvals active. */
  markPageRead(): void {
    this.approvals.read()
  }

  closeSpaceSession(spaceId: ID, source?: SpaceSessionSource, reason: 'stopped' | 'closed' = 'closed'): void {
    const targets = source
      ? [this.spaceSessions.get(spaceSessionKey(spaceId, source))].filter((entry): entry is SpaceSession => !!entry)
      : [...this.spaceSessions.values()].filter((entry) => entry.spaceId === spaceId)
    if (!targets.length) return
    for (const session of targets) {
      this.spaceSessions.delete(session.key)
      session.stopServing()
      session.server.close()
      session.approvals.dispose()
      this.wakeWaiting(session.key)
      for (const listener of [...this.spaceClosedListeners]) listener(session.spaceId, reason, session.source)
    }
    if (this.disposed) return
    if (!this.browser.state.settings.agentControl && !this.spaceSessions.size) this.setPaused(false)
    else this.browser.emitAll()
  }

  resetSpaceApprovals(spaceId: ID, source?: SpaceSessionSource): void {
    for (const session of this.spaceSessions.values()) {
      if (session.spaceId === spaceId && (!source || session.source === source)) session.approvals.reset()
    }
  }

  releaseSpaceTab(spaceId: ID, tabId: ID): void {
    const wc = this.browser.live.get(tabId)?.wc
    if (!wc || wc.isDestroyed()) return
    for (const session of this.spaceSessions.values()) {
      if (session.spaceId === spaceId) session.approvals.releasePage(wc)
    }
  }

  stop(): void {
    const hadExternal = !!this.browser.state.settings.agentControl
    this.notes.length = 0
    this.browser.state.settings.agentControl = false
    this.closeServer()
    this.approvals.reset()
    for (const session of [...this.spaceSessions.values()]) this.closeSpaceSession(session.spaceId, session.source, 'stopped')
    this.setPaused(false)
    void this.sync()
    this.browser.changed()
    this.browser.toast(hadExternal ? 'AI apps are off. Turn them back on in Settings → AI Apps.' : 'AI sessions stopped.')
  }

  shutdown(): void {
    this.disposed = true
    this.serving++
    this.server?.close()
    this.server = undefined
    this.wakeWaiting(undefined)
    this.approvals.dispose()
    for (const session of [...this.spaceSessions.values()]) this.closeSpaceSession(session.spaceId, session.source)
  }

  private activeClientsOf(server: AgentServer | undefined): string[] {
    const now = Date.now()
    return [...new Set([...(server?.sessions.values() ?? [])].filter((session) => now - session.lastCall < AGENT_ACTIVE_MS).map((session) => session.client))]
  }

  clients(): string[] {
    return this.activeClientsOf(this.server)
  }

  private spaceSessionClients(): string[] {
    const names: string[] = []
    for (const session of this.spaceSessions.values()) names.push(...this.activeClientsOf(session.server))
    return [...new Set(names)]
  }

  private allApprovals(): AgentApprovals[] {
    return [this.approvals, ...[...this.spaceSessions.values()].map((session) => session.approvals)]
  }

  private currentApproval(): AgentApproval | undefined {
    let earliest: { approval: AgentApproval; askedAt: number } | undefined
    for (const bucket of this.allApprovals()) {
      const approval = bucket.current
      const askedAt = bucket.currentAskedAt
      if (!approval || askedAt === undefined) continue
      if (!earliest || askedAt < earliest.askedAt) earliest = { approval, askedAt }
    }
    return earliest?.approval
  }

  private ownerFor(page: WebContents): AgentCaller | undefined {
    const externalClient = this.approvals.actingIn(page)
    if (externalClient) return { client: externalClient, approvals: this.approvals, scope: ALL_SPACES }
    for (const session of this.spaceSessions.values()) {
      const client = session.approvals.actingIn(page)
      if (client) return { client, approvals: session.approvals, scope: session.scope }
    }
    return undefined
  }

  connect(): AgentConnect {
    return { listening: !!this.server && !this.error, error: this.error ?? this.warning, address: `http://127.0.0.1:${this.browser.state.settings.agentPort}/mcp` }
  }

  copyCommand(format?: AgentConnectFormat): void {
    const connect = this.connect()
    if (!this.token || !connect.listening) return
    const chosen = agentConnectFormat(format)
    clipboard.writeText(agentConnectSnippet(connect.address, this.token, chosen.value))
    this.browser.toast(chosen.copied)
  }

  copyUrl(): void {
    const connect = this.connect()
    if (!connect.listening) return
    clipboard.writeText(connect.address)
    this.browser.toast('Copied MCP URL.')
  }

  actedOn(id: ID): boolean {
    return this.toolbox.actedOn(id)
  }

  openedByApp(openerId: ID, opener: WebContents, url: string, postBody?: PostBody): boolean {
    const owner = this.ownerFor(opener)
    return owner ? this.toolbox.openedByApp(openerId, url, owner, postBody) : false
  }

  actingIn(page: WebContents): boolean {
    return !!this.ownerFor(page)
  }

  sessionsChanged(): void {
    this.browser.emitAll()
    setTimeout(() => this.browser.emitAll(), AGENT_ACTIVE_MS + 100).unref()
  }

  tools(): AgentTool[] {
    return AGENT_TOOLS
  }

  /** A question the user isn't looking at stalls the app and the user both: the Dock bounces, the taskbar flashes, a notification names it. */
  private callIfAway(): void {
    const approval = this.currentApproval()
    const windows = this.browser.wins.filter((window) => window.open && !window.main.win.isDestroyed()).map((window) => window.main.win)
    if (this.alerted && this.alerted.approvalId !== approval?.id) {
      if (this.alerted.bounce !== undefined) app.dock?.cancelBounce(this.alerted.bounce)
      for (const win of windows) win.flashFrame(false)
      this.alerted = undefined
    }
    if (!approval || this.alerted || windows.some((win) => win.isFocused())) return
    this.alerted = { approvalId: approval.id, bounce: app.dock?.bounce('critical') }
    for (const win of windows) win.flashFrame(true)
    if (!Notification.isSupported()) return
    const notice = new Notification({ title: 'YARC', body: `${approval.client} wants to ${approval.action}. It waits for your answer.` })
    notice.on('click', () => this.browser.focusWindow())
    notice.show()
  }

  barState(): AgentBarState | undefined {
    const externalOn = !!this.browser.state.settings.agentControl
    const spaceActive = this.spaceSessions.size > 0
    if (!externalOn && !spaceActive) return undefined
    const clients = [...new Set([...(externalOn ? this.clients() : []), ...this.spaceSessionClients()])]
    const notes = externalOn ? this.notes.length : 0
    const approval = this.currentApproval()
    return clients.length || this.paused || notes || approval ? { clients, paused: this.paused, notes, approval } : undefined
  }

  barOp(op: AgentBarOp, from: Browser): void {
    if (op.kind === 'pause') return this.setPaused(op.paused)
    if (op.kind === 'stop') return this.stop()
    if (op.kind === 'answer') {
      for (const bucket of this.allApprovals()) if (bucket.answer(op.id, op.answer)) return
      return
    }
    if (op.kind === 'tell') {
      if (from !== this.browser) return from.toast('AI apps can’t see incognito windows')
      if (!this.browser.state.settings.agentControl) return from.toast('Tell is only available for external AI apps')
      return this.openNote()
    }
  }

  call(name: string, args: Record<string, unknown>, client: string, clientWaiting: () => boolean): Promise<AgentContent[]> {
    return this.runCall(name, args, { client, approvals: this.approvals, scope: ALL_SPACES }, () => this.serving, clientWaiting)
  }

  private async runCall(
    name: string,
    args: Record<string, unknown>,
    caller: AgentCaller,
    currentServing: () => number,
    clientWaiting: () => boolean
  ): Promise<AgentContent[]> {
    const waited = this.paused
    const servedBy = currentServing()
    const waitingKey = caller.scope.kind === 'space' ? spaceSessionKey(caller.scope.spaceId, caller.scope.source) : undefined
    while (this.paused && servedBy === currentServing()) {
      await new Promise<void>((resolve) => this.waiting.push({ resolve, sessionKey: waitingKey }))
    }
    if (servedBy !== currentServing() || !clientWaiting()) throw new Error('The app stopped waiting for this call, or AI apps were turned off.')
    const content = await this.toolbox.run(name, args, caller, () => servedBy === currentServing() && clientWaiting())
    if (caller.scope.kind === 'space' || !this.notes.length || !clientWaiting()) return content
    // A space may have stopped being shared since the note was written: its page details stay behind.
    const notes = this.notes.splice(0).map((note) => (note.itemId && !readableItem(this.browser.state, note.itemId, ALL_SPACES) ? { text: note.text, itemId: '', url: '' } : note))
    this.browser.emitSoon()
    return [...noteBlocks(notes, waited, randomUUID()).map((text): AgentContent => ({ type: 'text', text })), ...content]
  }

  setPaused(paused: boolean): void {
    this.paused = paused
    if (!paused) this.waiting.splice(0).forEach((entry) => entry.resolve())
    this.browser.emitAll()
  }

  addNote(itemId: ID, text: string, pick?: AgentNote['pick']): void {
    const note = text.trim().slice(0, 4000)
    if (!note) return
    if (!readableItem(this.browser.state, itemId, ALL_SPACES)) {
      this.notes.push({ text: note, itemId: '', url: '' })
      return this.setPaused(false)
    }
    const url = this.browser.live.get(itemId)?.wc.getURL() ?? findItem(this.browser.state, itemId)?.item.url ?? ''
    const pointed = pick && { ref: Number(pick.ref), role: String(pick.role).slice(0, 60), name: String(pick.name).slice(0, 200) }
    this.notes.push({ text: note, itemId, url, pick: pointed })
    this.setPaused(false)
  }

  openNote(): void {
    const browser = this.browser
    const tab = browser.activeTab()
    const pane = tab && !browser.cur.peek ? browser.cur.layout.views.find((shown) => shown.id === tab.itemId && !shown.elsewhere) : undefined
    if (!tab || !pane) return browser.toast('Open a page to tell the AI app about it')
    const content = browser.cur.layout.content
    const page = { x: pane.rect.x - content.x, y: pane.rect.y - content.y, width: pane.rect.width, height: pane.rect.height }
    browser.setOverlay({ kind: 'agent-note', itemId: tab.itemId, page, readable: !!readableItem(browser.state, tab.itemId, ALL_SPACES) })
  }

  async pick(x: number, y: number): Promise<AgentPick | undefined> {
    const mode = this.browser.window.overlayMode
    const tab = mode.kind === 'agent-note' && mode.readable ? this.browser.live.get(mode.itemId) : undefined
    if (!tab || tab.destroyed) return undefined
    const zoom = tab.wc.getZoomFactor()
    const picked = await elementAt(tab.wc, x / zoom, y / zoom).catch(() => undefined)
    if (!picked) return undefined
    const { box } = picked
    return { ...picked, box: { x: box.x * zoom, y: box.y * zoom, width: box.width * zoom, height: box.height * zoom } }
  }
}
