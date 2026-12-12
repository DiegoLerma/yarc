import { app, clipboard, nativeImage, Notification, type PostBody, type WebContents } from 'electron'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { AGENT_ACTIVE_MS, AGENT_INSTRUCTIONS, agentConnectFormat, agentConnectSnippet, noteBlocks, readableItem, type AgentAnswer, type AgentApproval, type AgentBarOp, type AgentBarState, type AgentConnectFormat, type AgentNote, type AgentPick, type AgentSpaceScope } from '../../shared/agent'
import { findItem } from '../../shared/tree'
import type { AgentConnect, ID } from '../../shared/types'
import { elementAt } from '../core/page-devtools'
import { AgentServer, readOrCreateToken, type AgentCallContext, type AgentContent, type AgentTool } from '../net/agent-server'
import type { Browser } from '../browser'
import { AgentApprovals } from './agent-approvals'
import { AGENT_TOOLS, AgentTools, isActTool } from './agent-tools'

export class Agent {
  private server: AgentServer | undefined
  private serverPort = 0
  private starting: Promise<void> | undefined
  private error: string | undefined
  /** Says something went wrong without the server having stopped (a token that couldn't be renewed). */
  private warning: string | undefined
  private token: string | undefined
  private readonly approvals = new AgentApprovals(() => {
    this.browser.emitAll()
    this.browser.aiChat?.notifyApprovalsChanged()
    this.callIfAway()
  })
  private alerted: { approvalId: string; bounce?: number } | undefined
  private readonly toolbox: AgentTools
  paused = false
  private readonly waiting: { resolve: () => void; bucket?: ID; isLive: () => boolean }[] = []
  /** Goes up whenever the server stops, so a call held from before can't start once the user resumes. */
  private serving = 0
  private readonly notes: AgentNote[] = []
  private readonly browser: Browser
  private readonly closedListeners = new Set<() => void>()
  private readonly panelActivities = new Map<ID, string>()
  private readonly genByBucket = new Map<string, number>()

  private bucketKey(panelSpaceId?: ID): string {
    return panelSpaceId ? `panel:${panelSpaceId}` : 'external'
  }

  private bucketGen(panelSpaceId?: ID): number {
    return this.genByBucket.get(this.bucketKey(panelSpaceId)) ?? 0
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

  private hasLiveWaitingPanel(excludingSpaceId?: ID): boolean {
    return this.waiting.some((entry) => !!entry.bucket && entry.bucket !== excludingSpaceId && entry.isLive())
  }

  /** Never on at launch: the user turns AI apps on for each run of YARC, so a forgotten switch doesn't leave the door open. */
  constructor(browser: Browser) {
    this.browser = browser
    this.toolbox = new AgentTools(browser, this.approvals)
    browser.state.settings.agentControl = false
  }

  private get tokenFile(): string {
    return join(app.getPath('userData'), 'agent-token')
  }

  onServerClosed(listener: () => void): () => void {
    this.closedListeners.add(listener)
    return () => this.closedListeners.delete(listener)
  }

  markPageRead(spaceId?: ID): void {
    this.approvals.read(spaceId)
  }

  private closeServer(): void {
    this.starting = undefined
    if (!this.server) return
    this.serving++
    this.server.close()
    this.server = undefined
    this.setPaused(false)
    for (const listener of this.closedListeners) listener()
  }

  async sync(): Promise<void> {
    while (this.starting) await this.starting
    const { agentControl, agentPort } = this.browser.state.settings
    const needExternal = !!agentControl
    const needPanel = !!this.server?.hasPanelTokens
    if (this.server && this.serverPort === agentPort) {
      if (needExternal) {
        try {
          this.token ??= readOrCreateToken(this.tokenFile)
        } catch (err) {
          this.error = `YARC couldn’t read or write its token file: ${(err as Error).message}`
          return this.browser.emitAll()
        }
        this.server.setExternalToken(this.token)
        this.error = undefined
        return this.browser.emitAll()
      }
      this.server.setExternalToken(undefined)
      this.notes.length = 0
      this.bumpBucketGen()
      if (needPanel) {
        this.approvals.resetExternal()
        if (!this.panelActivities.size && !this.hasLiveWaitingPanel()) this.setPaused(false)
      } else {
        this.setPaused(false)
        this.approvals.reset()
        this.closeServer()
      }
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

  /** Starts the local MCP server for the built-in AI panel without opening external `agent-token` access. */
  async ensurePanelAccess(spaceId: ID, clientLabel: string): Promise<{ url: string; token: string }> {
    const port = this.browser.state.settings.agentPort
    while (this.starting) await this.starting
    if (!this.server || this.serverPort !== port) {
      this.closeServer()
      this.error = undefined
      this.warning = undefined
      await this.startServer(port, !!this.browser.state.settings.agentControl)
    }
    if (!this.server) throw new Error(this.error ?? `YARC couldn’t start its local MCP server on port ${port}.`)
    const token = this.server.grantPanelToken(spaceId, clientLabel)
    return { url: `http://127.0.0.1:${port}/mcp`, token }
  }

  revokePanelToken(token: string): void {
    if (!this.server) return
    this.server.revokePanelToken(token)
    if (!this.browser.state.settings.agentControl && !this.server.hasPanelTokens) {
      this.closeServer()
      this.approvals.reset()
      this.browser.emitAll()
    }
  }

  private async startServer(port: number, allowExternal: boolean): Promise<void> {
    if (this.starting && this.serverPort === port) return this.starting
    this.serverPort = port
    let run: Promise<void> | undefined
    run = (async () => {
      let externalToken: string | undefined
      if (allowExternal) {
        try {
          this.token ??= readOrCreateToken(this.tokenFile)
          externalToken = this.token
        } catch (err) {
          this.error = `YARC couldn’t read or write its token file: ${(err as Error).message}`
          this.browser.emitAll()
          return
        }
      }
      const server = new AgentServer(this, port, externalToken, AGENT_INSTRUCTIONS)
      try {
        await server.listen()
        if (this.starting !== run) {
          server.close()
          return
        }
        this.server = server
      } catch (err) {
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
      if (!this.panelActivities.size && !this.hasLiveWaitingPanel()) this.setPaused(false)
      void this.sync()
      return
    }
    this.closeServer()
    void this.sync()
  }

  stop(): void {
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

  actedOn(id: ID): boolean {
    return this.toolbox.actedOn(id)
  }

  openedByApp(openerId: ID, opener: WebContents, url: string, postBody?: PostBody): boolean {
    return this.toolbox.openedByApp(openerId, opener, url, postBody)
  }

  actingIn(page: WebContents): boolean {
    return !!this.approvals.actingIn(page)
  }

  sessionsChanged(): void {
    this.browser.emitAll()
    setTimeout(() => this.browser.emitAll(), AGENT_ACTIVE_MS + 100)
  }

  tools(): AgentTool[] {
    return AGENT_TOOLS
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

  panelApprovalFor(spaceId: ID): AgentApproval | undefined {
    return this.approvals.forPanel(spaceId)
  }

  answerApproval(id: string, answer: AgentAnswer): void {
    this.approvals.answer(id, answer)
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
    if (this.paused && this.clients().length === 0 && !this.panelActivities.size && !this.hasLiveWaitingPanel()) this.setPaused(false)
    else this.browser.emitAll()
  }

  private panelActionLabel(name: string, args: Record<string, unknown>): string {
    const hostOf = (raw: unknown): string | undefined => {
      try {
        return typeof raw === 'string' && raw ? new URL(raw).hostname.replace(/^www\./, '') : undefined
      } catch {
        return undefined
      }
    }
    if (name === 'navigate') {
      const host = hostOf(args.url)
      if (host) return `Navigating to ${host}…`
      if (args.go === 'back') return 'Going back…'
      if (args.go === 'forward') return 'Going forward…'
      if (args.go === 'reload') return 'Reloading page…'
      return 'Navigating…'
    }
    if (name === 'open_tab') {
      const host = hostOf(args.url)
      return host ? `Opening ${host}…` : 'Opening tab…'
    }
    if (name === 'click') return 'Clicking on page…'
    if (name === 'type') return 'Typing on page…'
    if (name === 'drag') return 'Dragging element…'
    if (name === 'scroll') return 'Scrolling page…'
    if (name === 'press_key') return `Pressing ${String(args.key ?? 'key')}…`
    if (name === 'write_bend') return 'Creating Bend…'
    if (name === 'select_tab') return 'Switching tab…'
    if (name === 'close_tab') return 'Closing tab…'
    if (name === 'pin_tab' || name === 'move_tab' || name === 'split') return 'Organizing tabs…'
    return 'Acting on page…'
  }

  private currentPanelActivity(): { spaceId: ID; label: string } | undefined {
    const activeSpace = this.browser.state.activeSpaceId
    const activeLabel = this.panelActivities.get(activeSpace)
    if (activeLabel) return { spaceId: activeSpace, label: activeLabel }
    const first = this.panelActivities.entries().next().value as [ID, string] | undefined
    return first ? { spaceId: first[0], label: first[1] } : undefined
  }

  barState(): AgentBarState | undefined {
    const approval = this.approvals.current
    const shownInPanel =
      !!approval?.panelSpaceId &&
      this.browser.wins.some((windowSession) => windowSession.open && !!windowSession.layout.aiChat && this.browser.shownSpaceOf(windowSession) === approval.panelSpaceId)
    const activity = this.currentPanelActivity()
    if (!this.server && !activity && !approval) return undefined
    const panelAction = shownInPanel ? { spaceId: approval.panelSpaceId!, label: 'Waiting for your approval in the panel…' } : activity
    const state: AgentBarState = {
      clients: this.clients(),
      paused: this.paused,
      notes: this.notes.length,
      approval: shownInPanel ? undefined : approval,
      panelAction
    }
    return state.clients.length || state.panelAction || state.paused || state.notes || state.approval ? state : undefined
  }

  barOp(op: AgentBarOp, from: Browser): void {
    if (op.kind === 'pause') return this.setPaused(op.paused)
    if (op.kind === 'stop') {
      const activity = this.currentPanelActivity()
      if (!this.browser.state.settings.agentControl && activity) {
        const targetSpace = activity.spaceId
        this.panelActivities.delete(targetSpace)
        this.bumpBucketGen(targetSpace)
        this.approvals.denyForPanel(targetSpace)
        if (!this.panelActivities.size && !this.hasLiveWaitingPanel(targetSpace)) this.setPaused(false)
        this.browser.aiChat?.cancelSpace(targetSpace)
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
    let scope: AgentSpaceScope | undefined
    let releaseOnce: (() => void) | undefined
    if (context.kind === 'panel' && context.spaceScope) {
      const spaceId = context.spaceScope
      const aiChat = this.browser.aiChat
      const current = aiChat?.effectiveSpaceAccess(spaceId)
      if (!current) throw new Error('The assistant has no access in this Space.')
      let grantedOnce = false
      if (isActTool(name) && current !== 'act') {
        const decision = aiChat ? await aiChat.requestActUpgrade(spaceId, name, args, isLive) : 'deny'
        if (!isLive()) throw new Error('The app stopped waiting for this call, or AI apps were turned off.')
        if (decision === 'deny') throw new Error('The user denied Act permission in this Space. Continue in Read mode only.')
        if (decision === 'space') aiChat?.setSpaceAccess(spaceId, 'act')
        else {
          grantedOnce = true
          releaseOnce = aiChat?.holdOnceAct(spaceId)
        }
      }
      scope = {
        spaceId,
        access: () => {
          const liveAccess = aiChat?.effectiveSpaceAccess(spaceId)
          if (!liveAccess) return undefined
          return grantedOnce ? 'act' : liveAccess
        }
      }
    }
    if (context.kind === 'panel' && context.spaceScope && isActTool(name)) {
      this.panelActivities.set(context.spaceScope, this.panelActionLabel(name, args))
      this.browser.emitAll()
    }
    let content: AgentContent[]
    try {
      content = await this.toolbox.run(name, args, context.client, isLive, scope)
    } finally {
      releaseOnce?.()
    }
    if (context.kind === 'panel' && context.spaceScope && name === 'screenshot') {
      const shot = content.find((entry): entry is Extract<AgentContent, { type: 'image' }> => entry.type === 'image')
      if (shot?.data) {
        try {
          const preview = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64')).resize({ width: 560 }).toJPEG(78)
          if (preview.length > 0) this.browser.aiChat?.attachToolScreenshot(context.spaceScope, `data:image/jpeg;base64,${preview.toString('base64')}`)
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
