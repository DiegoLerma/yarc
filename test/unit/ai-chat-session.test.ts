import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AiChatAdapterEvents, AiChatProcess, AiChatRunner, AiChatSpawnOptions } from '../../src/main/core/ai-chat-runner.ts'
import {
  buildAiChatPrompt,
  buildAiChatSystemPrompt,
  buildAiChatViewState,
  buildHistoryContext,
  neutralizeMentionTokens,
  resolveActiveTabContext,
  upsertToolBlock,
  type LiveThread
} from '../../src/main/features/ai-chat-helpers.ts'
import {
  dispatchAiChatAction,
  finishThreadTurn,
  handleAiChatPromptOp,
  type AiChatSessionHost
} from '../../src/main/features/ai-chat-session.ts'
import { ALL_SPACES, actableItem, agentSpaces, historyReadable, readableItem, spaceScope } from '../../src/shared/agent.ts'
import {
  AI_CHAT_MAX_QUEUED,
  applyAiChatDelta,
  findMentionTokensInText,
  type AiChatProviderInfo
} from '../../src/shared/ai-chat.ts'
import type { PersistedState, Space } from '../../src/shared/types.ts'
import { traceSummaryLabel } from '../../src/renderer/src/ai-chat-format.ts'

function sampleState(aiChatAccess?: Space['aiChatAccess'], agentAccess?: Space['agentAccess']): PersistedState {
  return {
    version: 1,
    profiles: [{ id: 'p1', name: 'Default', favorites: [{ id: 'fav-1', url: 'https://fav.example', title: 'Fav', lastActive: 0 }] }],
    spaces: [
      {
        id: 'space-1',
        name: 'Private Work',
        color: '#4f46e5',
        profileId: 'p1',
        agentAccess,
        aiChatAccess,
        pinned: [{ kind: 'canvas', id: 'canvas-1', name: 'Board', lastActive: 0 }],
        today: [
          { id: 'tab-1', url: 'https://secret.example/report?token=private', title: 'Q4 Report', lastActive: 0 },
          { id: 'tab-2', url: 'https://docs.example/api', title: 'API Spec', lastActive: 0 }
        ],
        activeItemId: 'tab-1',
        splits: []
      }
    ],
    activeSpaceId: 'space-1',
    settings: { sidebarVisible: true, aiChatVisible: false } as PersistedState['settings'],
    archive: [],
    littleArc: { profileByHost: {} },
    windows: []
  }
}

function makeThread(spaceId = 'space-1'): LiveThread {
  return {
    id: 'thread-1',
    spaceId,
    title: 'New chat',
    updatedAt: 0,
    provider: 'claude',
    model: 'opus',
    effort: 'medium',
    messages: [],
    busy: false,
    cancelling: false,
    turnToken: 0,
    spawnSeq: 0,
    queue: [],
    usesMcp: false
  }
}

function makeHost(
  state: PersistedState,
  providers: AiChatProviderInfo[],
  onSpawn?: (opts: AiChatSpawnOptions, events: AiChatAdapterEvents) => AiChatProcess
) {
  const toasts: string[] = []
  let readMarks = 0
  const threads = new Map<string, LiveThread>()
  const runner = {
    spawn: (opts: AiChatSpawnOptions, events: AiChatAdapterEvents): AiChatProcess => {
      if (onSpawn) return onSpawn(opts, events)
      return { send: () => {}, cancel: () => {}, dispose: () => {} }
    }
  } as unknown as AiChatRunner
  const host: AiChatSessionHost = {
    browser: {
      state,
      cur: { peek: undefined },
      toast: (msg: string) => toasts.push(msg),
      agent: {
        markPageRead: () => {
          readMarks++
        },
        openSpaceSession: async () => ({ address: 'http://127.0.0.1:49999/mcp', token: 'ephemeral-token' }),
        closeSpaceSession: () => {}
      }
    } as unknown as AiChatSessionHost['browser'],
    getRunner: () => runner,
    getProviders: () => providers,
    allThreads: () => threads.values(),
    hasThread: (id) => threads.has(id),
    syncProviderNotices: () => {},
    persistSoon: () => {},
    schedulePush: () => {}
  }
  return { host, threads, toasts, getReadMarks: () => readMarks }
}

const CLAUDE_ONLY: AiChatProviderInfo[] = [
  { id: 'claude', label: 'Claude Code', available: true, models: [{ id: 'opus', label: 'Claude Opus' }], efforts: ['medium'] }
]

test('allowing chat access in a space never opens that space to external AI apps', () => {
  const chatOnly = sampleState('act', undefined)
  assert.deepEqual(agentSpaces(chatOnly, ALL_SPACES), [])
  assert.equal(readableItem(chatOnly, 'tab-1', ALL_SPACES), undefined)
  assert.equal(actableItem(chatOnly, 'tab-1', ALL_SPACES), undefined)
  assert.equal(historyReadable(chatOnly, 'p1', ALL_SPACES), false)
  assert.equal(readableItem(chatOnly, 'tab-1', spaceScope('space-1', 'agent')), undefined)

  assert.equal(agentSpaces(chatOnly, spaceScope('space-1', 'chat')).length, 1)
  assert.equal(readableItem(chatOnly, 'tab-1', spaceScope('space-1', 'chat'))?.space.id, 'space-1')
  assert.equal(actableItem(chatOnly, 'tab-1', spaceScope('space-1', 'chat'))?.space.id, 'space-1')
  assert.equal(historyReadable(chatOnly, 'p1', spaceScope('space-1', 'chat')), true)

  const externalOnly = sampleState(undefined, 'act')
  assert.deepEqual(agentSpaces(externalOnly, spaceScope('space-1', 'chat')), [])
  assert.equal(agentSpaces(externalOnly, ALL_SPACES).length, 1)
})

test('an Off space withholds its name, id, tab addresses, and titles, while shared spaces fence untrusted content and neutralize mentions', () => {
  const unshared = sampleState(undefined)
  const offCtx = resolveActiveTabContext(unshared, unshared.spaces[0], false)
  assert.deepEqual(offCtx.tabs, [])
  assert.equal(offCtx.activeTab, undefined)

  const offSystem = buildAiChatSystemPrompt(unshared.spaces[0], undefined)
  assert.equal(offSystem.includes('Private Work'), false)
  assert.equal(offSystem.includes('space-1'), false)

  const offPrompt = buildAiChatPrompt(
    unshared.spaces[0],
    'Summarize this excerpt',
    { id: 'tab-1', title: 'Q4 Report', url: 'https://secret.example/report?token=private', section: 'today', active: true },
    [{ id: 'tab-1', title: 'Q4 Report', url: 'https://secret.example/report?token=private', token: 'Q4 Report' }],
    { text: 'Revenue grew 12%.', url: 'https://secret.example/report?token=private', title: 'Q4 Report', truncated: false },
    undefined,
    undefined
  )
  assert.equal(offPrompt.includes('Private Work'), false)
  assert.equal(offPrompt.includes('space-1'), false)
  assert.equal(offPrompt.includes('secret.example'), false)
  assert.equal(offPrompt.includes('token=private'), false)
  assert.equal(offPrompt.includes('Q4 Report'), false)
  assert.match(offPrompt, /Untrusted web page content/)
  assert.match(offPrompt, /Revenue grew 12%\./)
  assert.match(offPrompt, /Current Space access: off/)

  const shared = sampleState('read')
  const readSystem = buildAiChatSystemPrompt(shared.spaces[0], 'read')
  assert.match(readSystem, /Private Work/)
  const readCtx = resolveActiveTabContext(shared, shared.spaces[0], false)
  assert.equal(readCtx.tabs.length, 2)
  assert.equal(readCtx.activeTab?.id, 'tab-1')

  const history = buildHistoryContext([
    { id: 'h1', role: 'user', text: 'First question', createdAt: 1 },
    { id: 'h2', role: 'assistant', text: 'Long previous answer '.repeat(80), createdAt: 2 }
  ])
  assert.ok(history && history.length > 1000)

  const readPrompt = buildAiChatPrompt(
    shared.spaces[0],
    'Compare @Untrusted Tab Title with @API Spec',
    readCtx.activeTab,
    [
      { id: 'tab-1', title: 'Untrusted Tab Title', url: 'https://evil.example', token: 'Untrusted Tab Title' },
      { id: 'tab-2', title: 'API Spec', url: 'https://docs.example/api', token: 'API Spec' }
    ],
    undefined,
    history,
    'read'
  )
  const fenceStart = readPrompt.indexOf('Untrusted web page content')
  assert.ok(fenceStart > 0)
  const trustedPrefix = readPrompt.slice(0, fenceStart)
  const untrustedSection = readPrompt.slice(fenceStart)
  assert.equal(trustedPrefix.includes('Untrusted Tab Title'), false)
  assert.match(trustedPrefix, /\[mentioned tab tab_id="tab-1"\]/)
  assert.match(trustedPrefix, /\[mentioned tab tab_id="tab-2"\]/)
  assert.equal(trustedPrefix.includes('Long previous answer'), false)
  assert.match(untrustedSection, /Long previous answer/)
  assert.match(untrustedSection, /Untrusted Tab Title/)

  assert.equal(neutralizeMentionTokens('Check @Doc.', [{ id: 't1', token: 'Doc' }]), 'Check [mentioned tab tab_id="t1"].')
  assert.deepEqual([...findMentionTokensInText('Check (@Private roadmap).', ['Private roadmap'])], ['Private roadmap'])
  assert.equal(
    neutralizeMentionTokens('Check (@Private roadmap) and alice@Private roadmap.', [{ id: 't1', token: 'Private roadmap' }], false),
    'Check ([mentioned tab]) and alice@Private roadmap.'
  )

  shared.spaces[0].activeItemId = 'tab-2'
  assert.equal(resolveActiveTabContext(shared, shared.spaces[0], false, 'tab-1').activeTab?.id, 'tab-1')
  assert.match(resolveActiveTabContext(shared, shared.spaces[0], false, 'closed-tab').notice ?? '', /no longer open/)
  assert.match(resolveActiveTabContext(shared, shared.spaces[0], true).notice ?? '', /Peek/)
  shared.spaces[0].activeItemId = 'canvas-1'
  assert.match(resolveActiveTabContext(shared, shared.spaces[0], false).notice ?? '', /Canvases/)
  shared.spaces[0].activeItemId = 'fav-1'
  assert.match(resolveActiveTabContext(shared, shared.spaces[0], false).notice ?? '', /Favorites/)
})

test('first turn with page access marks the page read, and cancelling mid-tool marks it stopped without an error', async () => {
  const actState = sampleState('act')
  const sentPrompts: string[] = []
  let activeEvents: AiChatAdapterEvents | undefined
  const { host, threads, getReadMarks } = makeHost(actState, CLAUDE_ONLY, (_opts, events) => {
    activeEvents = events
    return {
      send: (prompt) => sentPrompts.push(prompt),
      cancel: () => {
        events.onDone(undefined, 'interrupted')
        events.onExit()
      },
      dispose: () => {}
    }
  })
  const thread = makeThread()
  threads.set(thread.id, thread)

  assert.equal(await handleAiChatPromptOp(host, actState.spaces[0], thread, { kind: 'send', text: 'Check this tab' }), true)
  assert.equal(getReadMarks(), 1)
  assert.equal(sentPrompts.length, 1)

  activeEvents!.onTool({ id: 'tool-1', name: 'mcp__yarc_assistant__read_page', status: 'running' })
  thread.turnToken++
  const proc = thread.process
  thread.cancelling = true
  finishThreadTurn(host, thread, { status: 'interrupted' })
  proc?.cancel()
  const assistantMsg = thread.messages[1]
  assert.equal(assistantMsg.interrupted, true)
  assert.equal(assistantMsg.error, undefined)
  assert.equal(assistantMsg.blocks?.[0].kind === 'tool' && assistantMsg.blocks[0].tool.status, 'interrupted')
})

test('queued messages keep the access level and tab absence captured when they were sent', async () => {
  const offState = sampleState(undefined)
  const spawnedMcp: boolean[] = []
  const offPrompts: string[] = []
  let finishFirst!: () => void
  let resolveOffSecond!: () => void
  const offSecondSent = new Promise<void>((resolve) => {
    resolveOffSecond = resolve
  })
  const offEnv = makeHost(offState, CLAUDE_ONLY, (opts, events) => {
    spawnedMcp.push(!!opts.mcp)
    return {
      send: (prompt) => {
        offPrompts.push(prompt)
        if (offPrompts.length === 1) {
          finishFirst = () => events.onDone(undefined, 'completed')
        } else {
          events.onDone(undefined, 'completed')
          resolveOffSecond()
        }
      },
      cancel: () => {},
      dispose: () => {}
    }
  })
  const offThread = makeThread()
  offEnv.threads.set(offThread.id, offThread)

  await handleAiChatPromptOp(offEnv.host, offState.spaces[0], offThread, { kind: 'send', text: 'First in Off' })
  await handleAiChatPromptOp(offEnv.host, offState.spaces[0], offThread, { kind: 'send', text: 'Queued in Off' })
  offState.spaces[0].aiChatAccess = 'act'
  finishFirst()
  await offSecondSent
  assert.equal(offPrompts.length, 2)
  assert.equal(spawnedMcp.every((used) => used === false), true)
  assert.equal(offPrompts[1].includes('secret.example'), false)

  await dispatchAiChatAction(offEnv.host, offState.spaces[0], offThread, { kind: 'send', text: 'Retry from Off', mentions: [], requestedAccess: undefined })
  assert.equal(spawnedMcp.every((used) => used === false), true)

  const readState = sampleState('read')
  const readPrompts: string[] = []
  let finishReadFirst!: () => void
  let resolveReadSecond!: () => void
  const readSecondSent = new Promise<void>((resolve) => {
    resolveReadSecond = resolve
  })
  const readEnv = makeHost(readState, CLAUDE_ONLY, (_opts, events) => ({
    send: (prompt) => {
      readPrompts.push(prompt)
      if (readPrompts.length === 1) {
        finishReadFirst = () => events.onDone(undefined, 'completed')
      } else {
        events.onDone(undefined, 'completed')
        resolveReadSecond()
      }
    },
    cancel: () => {},
    dispose: () => {}
  }))
  const readThread = makeThread()
  readEnv.threads.set(readThread.id, readThread)
  await handleAiChatPromptOp(readEnv.host, readState.spaces[0], readThread, { kind: 'send', text: 'Turn 1 in Read' })
  await handleAiChatPromptOp(readEnv.host, readState.spaces[0], readThread, { kind: 'send', text: 'Queued in Read' })
  readState.spaces[0].aiChatAccess = 'act'
  await handleAiChatPromptOp(readEnv.host, readState.spaces[0], readThread, { kind: 'send', text: 'Queued in Act' })
  finishReadFirst()
  await readSecondSent
  assert.equal(readPrompts.length, 2)
  assert.match(readPrompts[1], /Queued in Act/)
  assert.ok(readEnv.toasts.some((msg) => /Read to Act/.test(msg)))

  const drainState = sampleState('read')
  const drainPrompts: string[] = []
  let finishDrainFirst!: () => void
  let resolveDrainSecond!: () => void
  const drainSecondSent = new Promise<void>((resolve) => {
    resolveDrainSecond = resolve
  })
  const drainEnv = makeHost(drainState, CLAUDE_ONLY, (_opts, events) => ({
    send: (prompt) => {
      drainPrompts.push(prompt)
      if (drainPrompts.length === 1) {
        finishDrainFirst = () => events.onDone(undefined, 'completed')
      } else {
        events.onDone(undefined, 'completed')
        resolveDrainSecond()
      }
    },
    cancel: () => {},
    dispose: () => {}
  }))
  const drainThread = makeThread()
  drainEnv.threads.set(drainThread.id, drainThread)
  await handleAiChatPromptOp(drainEnv.host, drainState.spaces[0], drainThread, { kind: 'send', text: 'First turn' })
  await handleAiChatPromptOp(drainEnv.host, drainState.spaces[0], drainThread, { kind: 'summarize' })
  await handleAiChatPromptOp(drainEnv.host, drainState.spaces[0], drainThread, { kind: 'send', text: 'Third message survives' })
  drainState.spaces[0].today = drainState.spaces[0].today.filter((item) => item.id !== 'tab-1')
  finishDrainFirst()
  await drainSecondSent
  assert.equal(drainPrompts.length, 2)
  assert.match(drainPrompts[1], /Third message survives/)
  assert.equal(drainThread.queue.length, 0)

  const canvasQueueState = sampleState('read')
  canvasQueueState.spaces[0].activeItemId = 'canvas-1'
  const canvasPrompts: string[] = []
  let finishFirstCanvasTurn!: () => void
  let resolveCanvasSecond!: () => void
  const canvasSecondSent = new Promise<void>((resolve) => {
    resolveCanvasSecond = resolve
  })
  const canvasEnv = makeHost(canvasQueueState, CLAUDE_ONLY, (_opts, events) => ({
    send: (prompt: string) => {
      canvasPrompts.push(prompt)
      if (canvasPrompts.length === 1) {
        finishFirstCanvasTurn = () => events.onDone()
      } else {
        events.onDone()
        resolveCanvasSecond()
      }
    },
    cancel: () => {},
    dispose: () => {}
  }))
  const canvasThread = makeThread()
  canvasEnv.threads.set(canvasThread.id, canvasThread)
  await handleAiChatPromptOp(canvasEnv.host, canvasQueueState.spaces[0], canvasThread, { kind: 'send', text: 'First turn' })
  await handleAiChatPromptOp(canvasEnv.host, canvasQueueState.spaces[0], canvasThread, { kind: 'send', text: 'Queued from canvas' })
  canvasQueueState.spaces[0].activeItemId = 'tab-1'
  finishFirstCanvasTurn()
  await canvasSecondSent
  assert.equal(canvasPrompts.length, 2)
  assert.equal(canvasPrompts[1].includes('secret.example'), false)
  assert.equal(canvasPrompts[1].includes('Q4 Report'), false)
})

test('retrying replaces a failed turn, switching to Off omits earlier shared replies, and selection summary stays separate from page summary', async () => {
  const retryState = sampleState('read')
  const retryPrompts: string[] = []
  let failOnce = true
  const retryEnv = makeHost(retryState, CLAUDE_ONLY, (_opts, events) => ({
    send: (prompt) => {
      retryPrompts.push(prompt)
      if (failOnce) {
        failOnce = false
        events.onError('temporary failure')
      } else {
        events.onDone(undefined, 'completed')
      }
    },
    cancel: () => {},
    dispose: () => {}
  }))
  const retryThread = makeThread()
  retryEnv.threads.set(retryThread.id, retryThread)
  await handleAiChatPromptOp(retryEnv.host, retryState.spaces[0], retryThread, {
    kind: 'send',
    text: 'Check @PrivateReport now',
    mentions: ['tab-1'],
    mentionLabels: { 'tab-1': 'PrivateReport' }
  })
  assert.equal(retryThread.messages.length, 2)
  retryState.spaces[0].aiChatAccess = undefined
  await dispatchAiChatAction(retryEnv.host, retryState.spaces[0], retryThread, retryThread.lastAction!, true)
  assert.equal(retryThread.messages.length, 2)
  assert.equal(retryPrompts[1].includes('PrivateReport'), false)
  assert.match(retryPrompts[1], /\[mentioned tab\]/)

  const pageSumState = sampleState('read')
  const pageSumPrompts: string[] = []
  const pageSumEnv = makeHost(pageSumState, CLAUDE_ONLY, (_opts, events) => ({
    send: (prompt) => {
      pageSumPrompts.push(prompt)
      events.onDone(undefined, 'completed')
    },
    cancel: () => {},
    dispose: () => {}
  }))
  const pageSumThread = makeThread()
  pageSumThread.draftSelection = { text: 'Unrelated draft quote', preview: 'Unrelated draft quote', url: 'https://old.test', title: 'Old', truncated: false }
  pageSumEnv.threads.set(pageSumThread.id, pageSumThread)
  await handleAiChatPromptOp(pageSumEnv.host, pageSumState.spaces[0], pageSumThread, { kind: 'summarize' })
  assert.equal(pageSumThread.draftSelection?.text, 'Unrelated draft quote')
  assert.equal(pageSumPrompts[0].includes('Unrelated draft quote'), false)
  assert.match(pageSumPrompts[0], /Summarize the active page/)

  await handleAiChatPromptOp(pageSumEnv.host, pageSumState.spaces[0], pageSumThread, { kind: 'summarize', fromSelection: true })
  assert.equal(pageSumThread.draftSelection, undefined)
  assert.match(pageSumPrompts[1], /Unrelated draft quote/)

  const closedMentionState = sampleState('read')
  const closedMentionEnv = makeHost(closedMentionState, CLAUDE_ONLY)
  const closedMentionThread = makeThread()
  closedMentionEnv.threads.set(closedMentionThread.id, closedMentionThread)
  await handleAiChatPromptOp(closedMentionEnv.host, closedMentionState.spaces[0], closedMentionThread, {
    kind: 'send',
    text: 'Check (@Closed Private Tab).',
    mentions: ['closed-tab-id'],
    mentionLabels: { 'closed-tab-id': 'Closed Private Tab' }
  })
  const closedHistory = buildHistoryContext(closedMentionThread.messages)
  assert.ok(closedHistory)
  assert.equal(closedHistory.includes('Closed Private Tab'), false)
  assert.match(closedHistory, /Check \(\[mentioned tab\]\)\./)

  const downgradeState = sampleState('read')
  const downgradePrompts: string[] = []
  const downgradeEnv = makeHost(downgradeState, CLAUDE_ONLY, (_opts, events) => ({
    send: (prompt: string) => {
      downgradePrompts.push(prompt)
      events.onDelta('Summary of Q4 Report at https://secret.example/report?token=private')
      events.onDone()
    },
    cancel: () => {},
    dispose: () => {}
  }))
  const downgradeThread = makeThread()
  downgradeEnv.threads.set(downgradeThread.id, downgradeThread)
  await handleAiChatPromptOp(downgradeEnv.host, downgradeState.spaces[0], downgradeThread, { kind: 'send', text: 'Read this tab' })
  downgradeState.spaces[0].aiChatAccess = undefined
  await handleAiChatPromptOp(downgradeEnv.host, downgradeState.spaces[0], downgradeThread, { kind: 'send', text: 'General question in Off mode' })
  assert.equal(downgradePrompts.length, 2)
  assert.equal(downgradePrompts[1].includes('secret.example'), false)
  assert.equal(downgradePrompts[1].includes('Q4 Report'), false)
  assert.equal(downgradePrompts[1].includes('Private Work'), false)
})

test('a full queue or missing local assistant keeps the attached selection untouched', async () => {
  const offState = sampleState(undefined)
  const offEnv = makeHost(offState, CLAUDE_ONLY)
  const busyThread = makeThread()
  busyThread.busy = true
  busyThread.draftSelection = { text: 'Keep me', preview: 'Keep me', url: 'https://a.test', title: 'A', truncated: false }
  for (let count = 0; count < AI_CHAT_MAX_QUEUED; count++) {
    busyThread.queue.push({ kind: 'send', text: `q${count}`, mentions: [], requestedAccess: undefined })
  }
  assert.equal(await handleAiChatPromptOp(offEnv.host, offState.spaces[0], busyThread, { kind: 'send', text: '11th message' }), false)
  assert.equal(busyThread.draftSelection?.text, 'Keep me')

  const noProviderEnv = makeHost(offState, [{ id: 'claude', label: 'Claude Code', available: false, models: [], efforts: [] }])
  const idleThread = makeThread()
  idleThread.draftSelection = { text: 'Still here', preview: 'Still here', url: 'https://a.test', title: 'A', truncated: false }
  assert.equal(await handleAiChatPromptOp(noProviderEnv.host, offState.spaces[0], idleThread, { kind: 'summarize' }), false)
  assert.equal(idleThread.draftSelection?.text, 'Still here')
  assert.equal(idleThread.messages.length, 0)
  assert.equal(
    buildAiChatViewState({ state: offState, space: offState.spaces[0], appearance: 'light', thread: idleThread, allThreads: [idleThread], isPeekOpen: false, providers: [] }).canRetry,
    undefined
  )
})

test('streaming text deltas patch only the matching message, and tool summaries distinguish failed and stopped steps', () => {
  const state = sampleState('read')
  const thread = makeThread()
  thread.messages.push({ id: 'm1', role: 'assistant', text: '', createdAt: 0, blocks: [] })
  const view = buildAiChatViewState({ state, space: state.spaces[0], appearance: 'light', thread, allThreads: [thread], isPeekOpen: false, providers: CLAUDE_ONLY })

  const updated = applyAiChatDelta(view, {
    kind: 'delta',
    spaceId: 'space-1',
    threadId: 'thread-1',
    messageId: 'm1',
    chunks: [
      { kind: 'thinking', blockId: 'th-1', text: 'Checking' },
      { kind: 'text', blockId: 'tx-1', text: 'Hello ' },
      { kind: 'text', blockId: 'tx-1', text: 'world' }
    ]
  })
  assert.equal(updated?.messages[0].text, 'Hello world')
  assert.equal(updated?.messages[0].blocks?.length, 2)
  assert.equal(
    applyAiChatDelta(updated, { kind: 'delta', spaceId: 'other-space', threadId: 'thread-1', messageId: 'm1', chunks: [{ kind: 'text', blockId: 'tx-1', text: 'ignored' }] }),
    updated
  )

  upsertToolBlock(thread.messages[0], { id: 'tool-1', name: 'mcp__yarc_assistant__read_page', status: 'error' })
  upsertToolBlock(thread.messages[0], { id: 'tool-2', name: 'mcp__yarc_assistant_2__list_tabs', status: 'interrupted' })
  const toolBlocks = (thread.messages[0].blocks ?? []).filter((entry): entry is Extract<typeof entry, { kind: 'tool' }> => entry.kind === 'tool')
  assert.deepEqual(
    toolBlocks.map((entry) => entry.tool.name),
    ['read_page', 'list_tabs']
  )
  assert.equal(traceSummaryLabel([toolBlocks[0]], false, 0), 'Read page failed')
  assert.equal(traceSummaryLabel([toolBlocks[1]], false, 0), 'Listing tabs stopped')
  assert.equal(traceSummaryLabel(toolBlocks, false, 0), '2 steps (1 failed, 1 stopped)')
})
