import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { originOf } from '../../src/shared/agent.ts'
import type { Space } from '../../src/shared/types.ts'
import type { LiveThread } from '../../src/main/features/ai-chat-helpers.ts'

async function loadModules() {
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'electron') {
        return {
          url: 'data:text/javascript,export class WebContentsView {} export const app = {}, ipcMain = {}, protocol = {}, webContents = {}, BrowserWindow = {}, Menu = {}, session = {}, shell = {}, clipboard = {}, nativeImage = {}, dialog = {}, screen = {}; export default {};',
          shortCircuit: true
        }
      }
      if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z]+$/i.test(specifier) && context.parentURL?.startsWith('file:')) {
        const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL))
        if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true }
      }
      return nextResolve(specifier, context)
    }
  })
  try {
    const [{ AgentApprovals }, { buildAiChatPrompt, buildAiChatSystemPrompt }, { AiChatPermissions }, { resumeAfterComputerUpgrade }] = await Promise.all([
      import('../../src/main/features/agent-approvals.ts'),
      import('../../src/main/features/ai-chat-helpers.ts'),
      import('../../src/main/features/ai-chat-permissions.ts'),
      import('../../src/main/features/ai-chat-session.ts')
    ])
    return { AgentApprovals, buildAiChatPrompt, buildAiChatSystemPrompt, AiChatPermissions, resumeAfterComputerUpgrade }
  } finally {
    hook.deregister()
  }
}

class FakePage extends EventEmitter {
  url: string
  destroyed = false
  constructor(url: string) {
    super()
    this.url = url
  }
  getURL(): string {
    return this.url
  }
  isDestroyed(): boolean {
    return this.destroyed
  }
  navigateTo(nextUrl: string): void {
    this.url = nextUrl
    this.emit('did-navigate', {}, nextUrl, 200, 'OK')
  }
  navigateInPage(nextUrl: string): void {
    this.url = nextUrl
    this.emit('did-navigate-in-page', {}, nextUrl, true)
  }
}

test('originOf accepts only http(s) origins and fails closed on special schemes', () => {
  assert.equal(originOf('https://dash.cloudflare.com/abc/domains'), 'https://dash.cloudflare.com')
  assert.equal(originOf('http://127.0.0.1:4123/test'), 'http://127.0.0.1:4123')
  assert.equal(originOf('about:blank'), '')
  assert.equal(originOf('file:///etc/passwd'), '')
  assert.equal(originOf('javascript:alert(1)'), '')
  assert.equal(originOf('not a url'), '')
})

test('Allow on this page drains same-tab background requests across subdomains without leaking to other tabs, navigations, or secret fields', async () => {
  const { AgentApprovals } = await loadModules()
  const approvals = new AgentApprovals(() => {})
  const tabA = new FakePage('https://dash.cloudflare.com/domains') as any
  const tabB = new FakePage('https://dash.cloudflare.com/dns') as any
  const ctxA = { page: tabA, origin: 'https://dash.cloudflare.com', site: 'dash.cloudflare.com' }
  const ctxB = { page: tabB, origin: 'https://dash.cloudflare.com', site: 'dash.cloudflare.com' }
  approvals.read('space-1')

  const reqA1 = approvals.allow({ url: 'https://dash.cloudflare.com/api/v4/x', method: 'POST', navigation: false }, 'Claude Code (Panel)', 'space-1', 'dash.cloudflare.com', ctxA)
  const reqA2 = approvals.allow({ url: 'https://sparrow.cloudflare.com/event', method: 'POST', navigation: false }, 'Claude Code (Panel)', 'space-1', 'dash.cloudflare.com', ctxA)
  const reqB1 = approvals.allow({ url: 'https://sparrow.cloudflare.com/event', method: 'POST', navigation: false }, 'Claude Code (Panel)', 'space-1', 'dash.cloudflare.com', ctxB)
  const navOther = approvals.allow({ url: 'https://evil.example/steal', method: 'GET', navigation: true }, 'Claude Code (Panel)', 'space-1')
  const secretA = approvals.allow({ url: 'https://dash.cloudflare.com/login', method: 'GET', navigation: false, secretField: true }, 'Claude Code (Panel)', 'space-1')

  assert.equal(approvals.countForPanel('space-1'), 5)
  const first = approvals.forPanel('space-1')!
  assert.equal(first.pageSite, 'dash.cloudflare.com')

  approvals.answer(first.id, 'page')
  assert.deepEqual(await Promise.all([reqA1, reqA2]), [true, true])

  const reqA3 = await approvals.allow({ url: 'https://c.cloudflare.com/telemetry', method: 'POST', navigation: false }, 'Claude Code (Panel)', 'space-1', 'dash.cloudflare.com', ctxA)
  assert.equal(reqA3, true)

  tabA.navigateInPage('https://dash.cloudflare.com/security-center')
  const reqA4 = await approvals.allow({ url: 'https://api.cloudflare.com/graphql', method: 'POST', navigation: false }, 'Claude Code (Panel)', 'space-1', 'dash.cloudflare.com', ctxA)
  assert.equal(reqA4, true)

  assert.equal(approvals.countForPanel('space-1'), 3)
  approvals.answer(approvals.forPanel('space-1')!.id, 'deny')
  approvals.answer(approvals.forPanel('space-1')!.id, 'deny')
  approvals.answer(approvals.forPanel('space-1')!.id, 'deny')
  assert.deepEqual(await Promise.all([reqB1, navOther, secretA]), [false, false, false])

  // Full document navigation A -> B -> A must revoke the page grant permanently (no resurrection on returning to A).
  tabA.navigateTo('https://other.example/page')
  tabA.navigateTo('https://dash.cloudflare.com/domains')
  const afterReturn = approvals.allow({ url: 'https://sparrow.cloudflare.com/event', method: 'POST', navigation: false }, 'Claude Code (Panel)', 'space-1', 'dash.cloudflare.com', ctxA)
  assert.equal(approvals.countForPanel('space-1'), 1)
  approvals.answer(approvals.forPanel('space-1')!.id, 'deny')
  assert.equal(await afterReturn, false)

  // Fail closed: if tab navigates or closes before clicking "Allow on this page", pending background requests deny and never drain.
  const stale1 = approvals.allow({ url: 'https://sparrow.cloudflare.com/stale1', method: 'POST', navigation: false }, 'Claude Code (Panel)', 'space-1', 'dash.cloudflare.com', ctxA)
  const stale2 = approvals.allow({ url: 'https://sparrow.cloudflare.com/stale2', method: 'POST', navigation: false }, 'Claude Code (Panel)', 'space-1', 'dash.cloudflare.com', ctxA)
  tabA.navigateTo('https://other.example/new')
  assert.deepEqual(await Promise.all([stale1, stale2]), [false, false])

  // Even without did-navigate firing (e.g. URL already changed or tab destroyed), answer('page') must fail closed.
  const tabC = new FakePage('https://dash.cloudflare.com/domains') as any
  const ctxC = { page: tabC, origin: 'https://dash.cloudflare.com', site: 'dash.cloudflare.com' }
  const c1 = approvals.allow({ url: 'https://sparrow.cloudflare.com/c1', method: 'POST', navigation: false }, 'Claude Code (Panel)', 'space-1', 'dash.cloudflare.com', ctxC)
  const c2 = approvals.allow({ url: 'https://sparrow.cloudflare.com/c2', method: 'POST', navigation: false }, 'Claude Code (Panel)', 'space-1', 'dash.cloudflare.com', ctxC)
  tabC.destroyed = true
  approvals.answer(approvals.forPanel('space-1')!.id, 'page')
  assert.equal(await c1, false)
  assert.equal(approvals.countForPanel('space-1'), 1)
  approvals.answer(approvals.forPanel('space-1')!.id, 'deny')
  assert.equal(await c2, false)
})

test('endPanelSession drops pending prompts and invalidates page grants while preserving Space site grants and read taint', async () => {
  const { AgentApprovals } = await loadModules()
  const approvals = new AgentApprovals(() => {})
  const tab = new FakePage('https://dash.cloudflare.com/domains') as any
  const ctx = { page: tab, origin: 'https://dash.cloudflare.com', site: 'dash.cloudflare.com' }
  approvals.read('space-1')

  const siteAsk = approvals.allow({ url: 'https://allowed.example/api', method: 'POST', navigation: false }, 'Claude Code (Panel)', 'space-1')
  approvals.answer(approvals.forPanel('space-1')!.id, 'site')
  assert.equal(await siteAsk, true)

  const pageAsk = approvals.allow({ url: 'https://sparrow.cloudflare.com/e', method: 'POST', navigation: false }, 'Claude Code (Panel)', 'space-1', 'dash.cloudflare.com', ctx)
  approvals.answer(approvals.forPanel('space-1')!.id, 'page')
  assert.equal(await pageAsk, true)

  const dangling = approvals.allow({ url: 'https://pending.example/x', method: 'POST', navigation: false }, 'Claude Code (Panel)', 'space-1')
  approvals.endPanelSession('space-1')
  assert.equal(await dangling, false)

  assert.equal(await approvals.allow({ url: 'https://allowed.example/api', method: 'POST', navigation: false }, 'Claude Code (Panel)', 'space-1'), true)

  const navNew = approvals.allow({ url: 'https://brandnew.example/', method: 'GET', navigation: true }, 'Claude Code (Panel)', 'space-1')
  assert.equal(approvals.countForPanel('space-1'), 1)
  approvals.answer(approvals.forPanel('space-1')!.id, 'deny')
  assert.equal(await navNew, false)

  const pageAfter = approvals.allow({ url: 'https://sparrow.cloudflare.com/e', method: 'POST', navigation: false }, 'Claude Code (Panel)', 'space-1', 'dash.cloudflare.com', ctx)
  assert.equal(approvals.countForPanel('space-1'), 1)
  approvals.answer(approvals.forPanel('space-1')!.id, 'deny')
  assert.equal(await pageAfter, false)
})

test('AiChatPermissions handles request_access for act and computer with sync apply, anti-nagging, and upgrade resume', async () => {
  const { AiChatPermissions, buildAiChatPrompt, buildAiChatSystemPrompt } = await loadModules()
  const space: Space = { id: 'space-1', name: 'Work', emoji: '', color: '#000', profileId: 'p1', pinned: [], today: [], splits: [] }
  const thread: LiveThread = {
    id: 't1',
    spaceId: 'space-1',
    title: 'Test',
    updatedAt: 1,
    provider: 'claude',
    model: 'opus',
    effort: 'medium',
    securityMode: 'browser-only',
    messages: [
      { id: 'u1', role: 'user', text: 'Check DNS', createdAt: 1 },
      {
        id: 'a1',
        role: 'assistant',
        text: '',
        createdAt: 2,
        provider: 'claude',
        pending: true,
        tools: [{ id: 's1-req', name: 'request_access', status: 'running' }],
        blocks: [{ id: 's1-req', kind: 'tool', tool: { id: 's1-req', name: 'request_access', status: 'running' } }]
      }
    ],
    busy: true,
    cancelling: false,
    turnToken: 1,
    spawnSeq: 1,
    deniedAccessInTurn: new Set(),
    activeAssistantId: 'a1',
    lastAction: { kind: 'send', text: 'Check DNS', mentions: [] },
    permissions: [],
    queue: [],
    pendingScreenshots: []
  }

  let resumed = 0
  const notified: string[] = []
  const perms = new AiChatPermissions({
    browser: {
      state: { spaces: [space] },
      agent: {
        panelApprovalFor: () => undefined,
        denyPanelApprovals: () => {},
        notifyAway: (id: string) => notified.push(id)
      }
    } as any,
    ensureReady: () => {},
    allThreads: () => [thread],
    hasThread: (id) => id === thread.id,
    threadFor: () => thread,
    disposeThread: () => {},
    resumeAfterComputerUpgrade: async () => {
      resumed++
    },
    persistSoon: () => {},
    schedulePush: () => {}
  })

  const firstAct = perms.handlePanelAccessRequest('space-1', 'request_access', { level: 'act', reason: 'Click the alert button' }, () => true)
  assert.equal(thread.permissions.length, 1)
  assert.equal(thread.permissions[0].kind, 'act-upgrade')
  assert.equal(thread.permissions[0].allowOnce, false)
  assert.equal(thread.permissions[0].reason, 'Click the alert button')
  assert.equal(notified.length, 1)
  perms.answerPermission('space-1', thread, { kind: 'answerPermission', id: thread.permissions[0].id, allow: false })
  assert.match(await firstAct, /declined Act access/i)
  const nagReply = await perms.handlePanelAccessRequest('space-1', 'request_access', { level: 'act', reason: 'Try again' }, () => true)
  assert.match(nagReply, /already declined Act access in this turn/i)
  // Implicit act-upgrade from a direct click/navigate tool must also respect anti-nagging in the same turn.
  assert.equal(await perms.requestActUpgrade('space-1', 'click', { ref: 1 }, () => true), 'deny')
  assert.equal(thread.permissions.length, 0)

  thread.deniedAccessInTurn.clear()
  let live = true
  const secondAct = perms.handlePanelAccessRequest('space-1', 'request_access', { level: 'act', reason: 'Open details' }, () => live)
  assert.equal(thread.permissions.length, 1)
  live = false
  perms.answerPermission('space-1', thread, { kind: 'answerPermission', id: thread.permissions[0].id, allow: true, scope: 'space' })
  assert.equal(perms.effectiveSpaceAccess('space-1'), 'act')
  assert.match(await secondAct, /Approved/i)

  assert.match(await perms.handlePanelAccessRequest('space-1', 'request_access', { level: 'act', reason: 'Again' }, () => true), /already have Act access/i)

  const compAsk = perms.handlePanelAccessRequest('space-1', 'request_access', { level: 'computer', reason: 'Run dig\nfor DNS' }, () => true)
  assert.equal(thread.permissions.length, 1)
  assert.equal(thread.permissions[0].kind, 'computer-upgrade')
  assert.equal(thread.permissions[0].sensitive, true)
  assert.equal(thread.permissions[0].reason, 'Run dig for DNS')
  perms.answerPermission('space-1', thread, { kind: 'answerPermission', id: thread.permissions[0].id, allow: true })
  assert.equal(thread.securityMode, 'full-access')
  assert.equal(thread.messages[1].tools?.[0].status, 'done')
  assert.equal(resumed, 1)
  assert.match(await compAsk, /Approved/i)

  const sys = buildAiChatSystemPrompt(space)
  assert.match(sys, /request_access/)
  assert.match(sys, /⋯/)
  assert.match(sys, /Settings → AI Apps/)
  const turnPrompt = buildAiChatPrompt(space, 'Control my browser', undefined, [], undefined, '', false, 'read', 'browser-only')
  assert.match(turnPrompt, /Space access = read, Computer access = browser-only/)
})

test('resumeAfterComputerUpgrade swaps token before disposal, neutralizes old process events, preserves mentions/selection, and aborts cleanly on Stop', async () => {
  const { AiChatPermissions, resumeAfterComputerUpgrade } = await loadModules()
  const tabItem = { id: 'tab-1', url: 'https://dash.cloudflare.com/dns', title: 'DNS Records' }
  const space: Space = { id: 'space-1', name: 'Work', emoji: '', color: '#000', profileId: 'p1', pinned: [], today: [tabItem as any], splits: [], activeItemId: 'tab-1' }
  const order: string[] = []
  let releaseEnsure!: (val: { url: string; token: string }) => void
  let oldDisposed = 0
  let oldEventsRef: any
  let spawnedModes: string[] = []
  let sentPrompts: string[] = []
  let newEventsRef: any

  const oldProc = {
    send: () => {},
    cancel: () => {},
    answerPermission: () => {},
    dispose: () => {
      oldDisposed++
      order.push('dispose-old')
    }
  }
  const newProc = {
    send: (prompt: string) => sentPrompts.push(prompt),
    cancel: () => {},
    answerPermission: () => {},
    dispose: () => order.push('dispose-new')
  }

  const thread: LiveThread = {
    id: 't-resume',
    spaceId: 'space-1',
    title: 'DNS',
    updatedAt: 1,
    provider: 'claude',
    model: 'opus',
    effort: 'medium',
    securityMode: 'browser-only',
    messages: [
      { id: 'u0', role: 'user', text: 'Earlier question', createdAt: 1 },
      { id: 'a0', role: 'assistant', text: 'Earlier answer', createdAt: 2, provider: 'claude' },
      { id: 'u1', role: 'user', text: 'Check @DNS Records with dig', createdAt: 3 },
      {
        id: 'a1',
        role: 'assistant',
        text: 'Checking…',
        createdAt: 4,
        provider: 'claude',
        pending: true,
        tools: [{ id: 's1-req', name: 'request_access', status: 'running' }],
        blocks: [
          { id: 's1-claude-1-1-text-0', kind: 'text', text: 'Checking…' },
          { id: 's1-req', kind: 'tool', tool: { id: 's1-req', name: 'request_access', status: 'running' } }
        ]
      }
    ],
    busy: true,
    cancelling: false,
    turnToken: 1,
    spawnSeq: 1,
    deniedAccessInTurn: new Set(),
    activeAssistantId: 'a1',
    lastAction: {
      kind: 'send',
      text: 'Check @DNS Records with dig',
      mentions: ['tab-1'],
      mentionLabels: { 'tab-1': 'DNS Records' },
      tabId: 'tab-1',
      selection: { text: 'comunidadiaetica.com', url: tabItem.url, title: tabItem.title, truncated: false }
    },
    permissions: [],
    queue: [],
    pendingScreenshots: [],
    process: oldProc,
    processKey: 'claude:opus:medium:browser-only:mcp',
    panelToken: 'tok-old'
  }

  const browserStub = {
    state: { spaces: [space], profiles: [{ id: 'p1', favorites: [] }], archive: [] },
    cur: { peek: undefined },
    agent: {
      panelApprovalFor: () => undefined,
      denyPanelApprovals: () => {},
      clearPanelActivity: () => {},
      notifyAway: () => {},
      ensurePanelAccess: () =>
        new Promise<{ url: string; token: string }>((resolve) => {
          order.push('ensure-new-token')
          releaseEnsure = resolve
        }),
      revokePanelToken: (tok: string) => order.push(`revoke:${tok}`)
    }
  } as any

  const sessionHost = {
    browser: browserStub,
    getRunner: () => ({
      spawn: (_provider: any, opts: any, events: any) => {
        spawnedModes.push(opts.mode)
        newEventsRef = events
        return newProc
      }
    }) as any,
    getProviders: () => [],
    hasThread: (id: string) => id === thread.id,
    effectiveSpaceAccess: () => 'read' as const,
    denyPendingPermissions: () => {},
    persistSoon: () => {},
    schedulePush: () => {}
  }

  // Simulate old process emitting a late onDone during the ensurePanelAccess await.
  oldEventsRef = {
    onDone: () => {
      if (thread.process !== oldProc) return
      thread.busy = false
      thread.activeAssistantId = undefined
    }
  }

  const perms = new AiChatPermissions({
    browser: browserStub,
    ensureReady: () => {},
    allThreads: () => [thread],
    hasThread: (id) => id === thread.id,
    threadFor: () => thread,
    disposeThread: () => {},
    resumeAfterComputerUpgrade: (sp, th, detached) => resumeAfterComputerUpgrade(sessionHost, sp, th, detached),
    persistSoon: () => {},
    schedulePush: () => {}
  })

  const ask = perms.handlePanelAccessRequest('space-1', 'request_access', { level: 'computer', reason: 'Run dig' }, () => true)
  perms.answerPermission('space-1', thread, { kind: 'answerPermission', id: thread.permissions[0].id, allow: true })
  assert.match(await ask, /Approved/i)

  // Old process is already detached, so its late onDone must not clobber busy/activeAssistantId.
  oldEventsRef.onDone()
  assert.equal(thread.busy, true)
  assert.equal(thread.activeAssistantId, 'a1')

  releaseEnsure({ url: 'http://127.0.0.1:47821/mcp', token: 'tok-new' })
  await new Promise((resolve) => setTimeout(resolve, 10))

  assert.deepEqual(spawnedModes, ['full-access'])
  assert.equal(oldDisposed, 1)
  assert.ok(order.indexOf('ensure-new-token') < order.indexOf('revoke:tok-old'))
  assert.equal(sentPrompts.length, 1)
  assert.match(sentPrompts[0], /Mentioned tab \(tab-1\)/)
  assert.match(sentPrompts[0], /comunidadiaetica\.com/)
  assert.match(sentPrompts[0], /Earlier question/)
  assert.equal(sentPrompts[0].includes('User: Check @DNS Records with dig'), false)

  // New process emitting the same raw blockId ("claude-1-1-text-0") must create a new block (via spawnSeq=2), not append into the pre-upgrade block.
  newEventsRef.onDelta('DNS points to Vercel.', 'claude-1-1-text-0')
  const blocks = thread.messages[3].blocks!
  assert.equal(blocks.filter((block) => block.kind === 'text').length, 2)
  const lastBlock = blocks[blocks.length - 1]
  assert.equal(lastBlock.kind, 'text')
  if (lastBlock.kind === 'text') assert.equal(lastBlock.text, 'DNS points to Vercel.')

  // Stop during ensurePanelAccess must revoke the newly allocated token and never send a prompt.
  const stopOrder: string[] = []
  let releaseStopEnsure!: (val: { url: string; token: string }) => void
  browserStub.agent.ensurePanelAccess = () => new Promise((resolve) => { releaseStopEnsure = resolve })
  browserStub.agent.revokePanelToken = (tok: string) => stopOrder.push(`revoke:${tok}`)
  const stopDetached = { send: () => {}, cancel: () => {}, answerPermission: () => {}, dispose: () => stopOrder.push('dispose-detached') }
  thread.process = undefined
  thread.processKey = undefined
  const resumePromise = resumeAfterComputerUpgrade(sessionHost, space, thread, stopDetached)
  thread.turnToken++
  thread.busy = false
  releaseStopEnsure({ url: 'http://127.0.0.1:47821/mcp', token: 'tok-cancelled' })
  await resumePromise
  assert.deepEqual(stopOrder, ['dispose-detached', 'revoke:tok-cancelled'])
  assert.equal(sentPrompts.length, 1)
})
