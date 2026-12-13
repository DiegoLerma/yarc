import { app, clipboard, nativeImage, Notification, type PostBody, type WebContents } from 'electron'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { AGENT_ACTIVE_MS, AGENT_INSTRUCTIONS, agentConnectFormat, agentConnectSnippet, noteBlocks, readableItem, type AgentAnswer, type AgentApproval, type AgentBarOp, type AgentBarState, type AgentConnectFormat, type AgentNote, type AgentPick, type AgentSpaceScope } from '../../shared/agent'
import { findItem } from '../../shared/tree'
import type { AgentAccess, AgentConnect, ID } from '../../shared/types'
import { elementAt } from '../core/page-devtools'
import { AgentServer, readOrCreateToken, type AgentCallContext, type AgentContent, type AgentTool } from '../net/agent-server'
import type { Browser } from '../browser'
import { AgentApprovals } from './agent-approvals'
import type { AgentPanelAccessHost, AgentTools } from './agent-tools'

export interface AgentPanelHost extends AgentPanelAccessHost {
  requestActUpgrade(spaceId: ID, toolName: string, args: Record<string, unknown>, isLive: () => boolean): Promise<'deny' | 'once' | 'space'>
  setSpaceAccess(spaceId: ID, access: AgentAccess | ''): void
  notifyApprovalsChanged?(): void
  cancelSpace?(spaceId: ID): void
  attachToolScreenshot?(spaceId: ID, dataUrl: string): void
  isShowingApproval?(spaceId: ID): boolean
}

export class Agent {
  private server: AgentServer | undefined
  private serverPort = 0
  private starting: Promise<void> | undefined
  private error: string | undefined
  /** Says something went wrong without the server having stopped (a token that couldn't be renewed). */
  private warning: string | undefined
  private token: string | undefined
  private panelHost: AgentPanelHost | undefined
  private readonly approvals = new AgentApprovals(() => {
    this.browser.emitAll()
    this.panelHost?.notifyApprovalsChanged?.()
    this.callIfAway()
  })
  private alerted: { approvalId: string; bounce?: number } | undefined
  private toolsMod: typeof import('./agent-tools') | undefined
  private toolbox: AgentTools | undefined
  paused = false
  private readonly waiting: { resolve: () => void; bucket?: ID; isLive: () => boolean }[] = []
  /** Goes up whenever the server stops, so a call held from before can't start once the user resumes. */
  private serving = 0
  private readonly notes: AgentNote[] = []
  private readonly browser: Browser
  private readonly closedListeners = new Set<() => void>()
  private readonly panelActivities = new Map<ID, string>()
  private readonly genByBucket = new Map<string, number>()
  private panelStartsInFlight = 0
  private stopEpoch = 0

  private bucketKey = (panelSpaceId?: ID): string => (panelSpaceId ? `panel:${panelSpaceId}` : 'external')
  private bucketGen = (panelSpaceId?: ID): number => this.genByBucket.get(this.bucketKey(panelSpaceId)) ?? 0
  private hasLiveWaiting = (excludingBucket?: ID | 'external'): boolean =>
    this.waiting.some((entry) => (excludingBucket === 'external' ? !!entry.bucket : excludingBucket ? entry.bucket !== excludingBucket : true) && entry.isLive())
  private unpauseIfIdle(excludingBucket?: ID | 'external'): boolean {
    if (!this.paused || this.browser.state.settings.agentControl || this.clients().length || this.panelActivities.size || this.hasLiveWaiting(excludingBucket)) return false
    this.setPaused(false)
    return true
  }

  private bumpBucketGen(panelSpaceId?: ID): void {
    const key = this.bucketKey(panelSpaceId)
    this.genByBucket.set(key, (this.genByBucket.get(key) ?? 0) + 1)
    for (let index = this.waiting.length - 1; index >= 0; index--) {
      if (this.waiting[index].bucket !== panelSpaceId) continue
      const [entry] = this.waiting.splice(index, 1)
      entry.resolve()
    }
  }

  /** Never on at launch: the user turns AI apps on for each run of YARC, so a forgotten switch doesn't leave the door open. */
  constructor(browser: Browser) {
    this.browser = browser
    browser.state.settings.agentControl = false
  }

  setPanelHost(host?: AgentPanelHost): void { this.panelHost = host }
  private get tokenFile(): string { return join(app.getPath('userData'), 'agent-token') }
  markPageRead(spaceId?: ID): void { this.approvals.read(spaceId) }
  onServerClosed(listener: () => void): () => void {
    this.closedListeners.add(listener)
    return () => this.closedListeners.delete(listener)
  }

  private closeServer(): void {
    this.serving++
    this.starting = undefined
    if (!this.server) return
    this.server.close()
    this.server = undefined
    this.panelActivities.clear()
    this.setPaused(false)
    for (const listener of this.closedListeners) listener()
  }

  async sync(): Promise<void> {
    const stopGen = this.stopEpoch
    while (this.starting) await this.starting
    if (stopGen !== this.stopEpoch) return
    const { agentControl, agentPort } = this.browser.state.settings
    const needExternal = !!agentControl
    const needPanel = !!this.server?.hasPanelTokens || this.panelStartsInFlight > 0
    if (this.server && this.serverPort === agentPort) {
      if (needExternal) {
        const wasExternal = this.server.hasExternalToken
        try {
          this.token ??= readOrCreateToken(this.tokenFile)
        } catch (err) {
          this.error = `YARC couldn’t read or write its token file: ${(err as Error).message}`
          return this.browser.emitAll()
        }
        if (!wasExternal) this.notes.length = 0
        this.server.setExternalToken(this.token)
        this.error = undefined
        return this.browser.emitAll()
      }
      this.server.setExternalToken(undefined)
      this.notes.length = 0
      this.bumpBucketGen()
      if (needPanel) {
        this.approvals.resetExternal()
        if (!this.unpauseIfIdle('external')) this.browser.emitAll()
        return
      }
      this.setPaused(false)
      this.approvals.reset()
      this.closeServer()
      return this.browser.emitAll()
    }
    this.closeServer()
    this.error = undefined
    this.warning = undefined
    this.notes.length = 0
    this.approvals.reset()
    if (!needExternal) return this.browser.emitAll()
    await this.startServer(agentPort, true)
  }

  /** Starts the local MCP server for a space-scoped panel session without opening external `agent-token` access. */
  async ensurePanelAccess(spaceId: ID, clientLabel: string): Promise<{ url: string; token: string }> {
    this.panelStartsInFlight++
    const stopGen = this.stopEpoch
    const spaceGen = this.bucketGen(spaceId)
    const stopped = () => stopGen !== this.stopEpoch || spaceGen !== this.bucketGen(spaceId)
    try {
      while (this.starting) await this.starting
      if (stopped()) throw new Error('AI apps were turned off.')
      const port = this.browser.state.settings.agentPort
      if (!this.server || this.serverPort !== port) {
        this.closeServer()
        this.error = undefined
        this.warning = undefined
        await this.startServer(port, !!this.browser.state.settings.agentControl, true)
        if (stopped()) throw new Error('AI apps were turned off.')
      }
      if (!this.server || stopped()) throw new Error(this.error ?? `YARC couldn’t start its local MCP server on port ${port}.`)
      const token = this.server.grantPanelToken(spaceId, clientLabel)
      return { url: `http://127.0.0.1:${port}/mcp`, token }
    } finally {
      this.panelStartsInFlight--
      if (!this.browser.state.settings.agentControl && this.server && !this.server.hasPanelTokens && this.panelStartsInFlight === 0) this.closeServer()
    }
  }

  revokePanelToken(token: string): void {
    if (!this.server) return
    const revoked = this.server.revokePanelToken(token)
    if (revoked?.spaceEmpty) {
      this.panelActivities.delete(revoked.spaceId)
      this.denyPanelApprovals(revoked.spaceId)
    }
    if (!this.browser.state.settings.agentControl && !this.server.hasPanelTokens && !this.panelStartsInFlight) {
      this.closeServer()
      this.approvals.reset()
      this.browser.emitAll()
    } else if (revoked?.spaceEmpty && !this.unpauseIfIdle(revoked.spaceId)) {
      this.browser.emitAll()
    }
  }

  private async startServer(port: number, allowExternal: boolean, forPanel = false): Promise<void> {
    if (this.starting && this.serverPort === port) return this.starting
    this.serverPort = port
    const stopGen = this.stopEpoch
    let run: Promise<void> | undefined
    run = (async () => {
      let externalToken: string | undefined
      if (allowExternal) {
        try {
          this.token ??= readOrCreateToken(this.tokenFile)
          externalToken = this.token
        } catch (err) {
          this.error = `YARC couldn’t read or write its token file: ${(err as Error).message}`
          if (!forPanel && !this.panelStartsInFlight) {
            this.browser.emitAll()
            return
          }
        }
      }
      try {
        if (!this.toolsMod) {
          const loaded = await import('./agent-tools')
          if (this.starting !== run || stopGen !== this.stopEpoch) return
          this.toolsMod = loaded
          this.toolbox = new loaded.AgentTools(this.browser, this.approvals, () => this.panelHost)
        }
        const server = new AgentServer(this, port, externalToken, AGENT_INSTRUCTIONS)
        await server.listen()
        if (this.starting !== run || stopGen !== this.stopEpoch) {
          server.close()
          return
        }
        this.server = server
      } catch (err) {
        if (this.starting !== run || stopGen !== this.stopEpoch) return
        this.server = undefined
        this.error = (err as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${port} is in use by another app.` : String(err)
      }
      this.browser.emitSoon()
    })()
    this.starting = run
    try {
      await run
    } finally {
      if (this.starting === run) this.starting = undefined
    }
  }

  newToken(): void {
    try {
      this.token = readOrCreateToken(this.tokenFile, true)
    } catch (err) {
      this.warning = `YARC couldn’t write a new token, so the old one still works: ${(err as Error).message}`
      return this.browser.emitAll()
    }
    this.warning = undefined
    if (this.server?.hasPanelTokens && this.serverPort === this.browser.state.settings.agentPort) {
      this.server.setExternalToken(undefined)
      this.notes.length = 0
      this.bumpBucketGen()
      this.approvals.resetExternal()
      this.unpauseIfIdle('external')
      void this.sync()
      return
    }
    this.closeServer()
    void this.sync()
  }

  stop(): void {
    this.stopEpoch++
    const hadExternal = !!this.browser.state.settings.agentControl
    this.notes.length = 0
    this.setPaused(false)
    this.browser.state.settings.agentControl = false
    this.closeServer()
    this.approvals.reset()
    this.browser.emitAll()
    this.browser.changed()
    if (hadExternal) this.browser.toast('AI apps are off. Turn them back on in Settings → AI Apps.')
  }

  shutdown(): void {
    this.stopEpoch++
    this.starting = undefined
    this.server?.close()
  }

  clients(): string[] {
    const now = Date.now()
    return [
      ...new Set(
        [...(this.server?.sessions.values() ?? [])]
          .filter((session) => session.kind === 'external' && now - session.lastCall < AGENT_ACTIVE_MS)
          .map((session) => session.client)
      )
    ]
  }

  connect(): AgentConnect {
    return { listening: !!this.server && !!this.browser.state.settings.agentControl && !this.error, error: this.error ?? this.warning, address: `http://127.0.0.1:${this.browser.state.settings.agentPort}/mcp` }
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

  actedOn(id: ID): boolean { return this.toolbox?.actedOn(id) ?? false }
  openedByApp(openerId: ID, opener: WebContents, url: string, postBody?: PostBody): boolean { return this.toolbox?.openedByApp(openerId, opener, url, postBody) ?? false }
  actingIn(page: WebContents): boolean { return !!this.approvals.actingIn(page) }
  tools(): AgentTool[] { return this.toolsMod?.AGENT_TOOLS ?? [] }
  panelApprovalFor(spaceId: ID): AgentApproval | undefined { return this.approvals.forPanel(spaceId) }
  answerApproval(id: string, answer: AgentAnswer): void { this.approvals.answer(id, answer) }

  sessionsChanged(): void {
    this.browser.emitAll()
    setTimeout(() => this.browser.emitAll(), AGENT_ACTIVE_MS + 100)
  }

  /** A question the user isn't looking at stalls the app and the user both: the Dock bounces, the taskbar flashes, a notification names it. */
  private callIfAway(): void {
    const approval = this.approvals.current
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

  denyPanelApprovals(spaceId: ID, abortCalls = true): void {
    if (abortCalls) this.bumpBucketGen(spaceId)
    this.approvals.denyForPanel(spaceId, abortCalls)
  }

  clearPanelActivity(spaceId?: ID): void {
    if (!this.panelActivities.size) return
    if (spaceId) {
      if (!this.panelActivities.delete(spaceId)) return
    } else {
      this.panelActivities.clear()
    }
    if (!this.unpauseIfIdle()) this.browser.emitAll()
  }

  currentPanelActivity(): { spaceId: ID; label: string } | undefined {
    const activeSpace = this.browser.state.activeSpaceId
    const activeLabel = this.panelActivities.get(activeSpace)
    if (activeLabel) return { spaceId: activeSpace, label: activeLabel }
    const first = this.panelActivities.entries().next().value as [ID, string] | undefined
    return first ? { spaceId: first[0], label: first[1] } : undefined
  }

  barState(): AgentBarState | undefined {
    const approval = this.approvals.current
    const shownInPanel = !!approval?.panelSpaceId && !!this.panelHost?.isShowingApproval?.(approval.panelSpaceId)
    if (!this.browser.state.settings.agentControl && !approval && !this.paused) return undefined
    const state: AgentBarState = {
      clients: this.clients(),
      paused: this.paused,
      notes: this.notes.length,
      approval: shownInPanel ? undefined : approval
    }
    return state.clients.length || state.paused || state.notes || state.approval ? state : undefined
  }

  barOp(op: AgentBarOp, from: Browser): void {
    if (op.kind === 'pause') return this.setPaused(op.paused)
    if (op.kind === 'stop') {
      const targetSpace = this.approvals.current?.panelSpaceId ?? this.currentPanelActivity()?.spaceId
      if (!this.browser.state.settings.agentControl && targetSpace) {
        this.panelActivities.delete(targetSpace)
        this.bumpBucketGen(targetSpace)
        this.server?.revokePanelTokensForSpace(targetSpace)
        this.approvals.denyForPanel(targetSpace)
        this.unpauseIfIdle(targetSpace)
        this.panelHost?.cancelSpace?.(targetSpace)
        if (this.server && !this.server.hasPanelTokens && this.panelStartsInFlight === 0) this.closeServer()
        this.browser.emitAll()
        return
      }
      this.panelActivities.clear()
      return this.stop()
    }
    if (op.kind === 'answer') return this.approvals.answer(op.id, op.answer)
    if (op.kind === 'tell') return from === this.browser ? this.openNote() : from.toast('AI apps can’t see incognito windows')
  }

  async call(name: string, args: Record<string, unknown>, context: AgentCallContext): Promise<AgentContent[]> {
    const waited = this.paused
    const servedBy = this.serving
    const bucket = context.kind === 'panel' ? context.spaceScope : undefined
    const gen = this.bucketGen(bucket)
    const isLive = (): boolean => servedBy === this.serving && context.clientWaiting() && this.bucketGen(bucket) === gen
    while (this.paused && isLive()) {
      await new Promise<void>((resolve) => this.waiting.push({ resolve, bucket, isLive }))
    }
    if (!isLive()) throw new Error('The app stopped waiting for this call, or AI apps were turned off.')
    const mod = this.toolsMod
    const toolbox = this.toolbox
    if (!mod || !toolbox) throw new Error('AI apps were turned off.')
    let scope: AgentSpaceScope | undefined
    let releaseOnce: (() => void) | undefined
    if (context.kind === 'panel') {
      const spaceId = context.spaceScope
      const host = this.panelHost
      const current = spaceId ? host?.effectiveSpaceAccess(spaceId) : undefined
      if (!spaceId || !host || !current) throw new Error('The assistant has no access in this Space.')
      let grantedOnce = false
      if (mod.isActTool(name) && current !== 'act') {
        const decision = await host.requestActUpgrade(spaceId, name, args, isLive)
        if (!isLive()) throw new Error('The app stopped waiting for this call, or AI apps were turned off.')
        if (decision === 'deny') throw new Error('The user denied Act permission in this Space. Continue in Read mode only.')
        if (decision === 'space') host.setSpaceAccess(spaceId, 'act')
        else {
          grantedOnce = true
          releaseOnce = host.holdOnceAct(spaceId)
        }
      }
      scope = {
        spaceId,
        access: () => {
          const liveAccess = host.effectiveSpaceAccess(spaceId)
          if (!liveAccess) return undefined
          return grantedOnce ? 'act' : liveAccess
        }
      }
    }
    if (context.kind === 'panel' && context.spaceScope && mod.isActTool(name)) {
      this.panelActivities.set(context.spaceScope, mod.panelActionLabel(name, args))
      this.browser.emitAll()
    }
    let content: AgentContent[]
    try {
      content = await toolbox.run(name, args, context.client, isLive, scope)
    } finally {
      releaseOnce?.()
    }
    if (context.kind === 'panel' && context.spaceScope && name === 'screenshot' && this.panelHost?.attachToolScreenshot) {
      const shot = content.find((entry): entry is Extract<AgentContent, { type: 'image' }> => entry.type === 'image')
      if (shot?.data) {
        try {
          const preview = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64')).resize({ width: 560 }).toJPEG(78)
          if (preview.length > 0) this.panelHost.attachToolScreenshot(context.spaceScope, `data:image/jpeg;base64,${preview.toString('base64')}`)
        } catch {
          // Thumbnail preview is best-effort; never fail the tool response.
        }
      }
    }
    if (context.kind !== 'external' || !this.notes.length || !context.clientWaiting()) return content
    // A space may have stopped being shared since the note was written: its page details stay behind.
    const notes = this.notes.splice(0).map((note) => (note.itemId && !readableItem(this.browser.state, note.itemId) ? { text: note.text, itemId: '', url: '' } : note))
    this.browser.emitSoon()
    return [...noteBlocks(notes, waited, randomUUID()).map((text): AgentContent => ({ type: 'text', text })), ...content]
  }

  setPaused(paused: boolean): void {
    this.paused = paused
    if (!paused) this.waiting.splice(0).forEach((entry) => entry.resolve())
    this.browser.emitAll()
  }

  addNote(itemId: ID, text: string, pick?: AgentNote['pick']): void {
    if (!this.browser.state.settings.agentControl) return
    const note = text.trim().slice(0, 4000)
    if (!note) return
    if (!readableItem(this.browser.state, itemId)) {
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
    if (!browser.state.settings.agentControl) return browser.toast('Notes are only sent to external AI apps.')
    const tab = browser.activeTab()
    const pane = tab && !browser.cur.peek ? browser.cur.layout.views.find((shown) => shown.id === tab.itemId && !shown.elsewhere) : undefined
    if (!tab || !pane) return browser.toast('Open a page to tell the AI app about it')
    const content = browser.cur.layout.content
    const page = { x: pane.rect.x - content.x, y: pane.rect.y - content.y, width: pane.rect.width, height: pane.rect.height }
    browser.setOverlay({ kind: 'agent-note', itemId: tab.itemId, page, readable: !!readableItem(browser.state, tab.itemId) })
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
