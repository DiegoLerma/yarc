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
  snapshotThreads,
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
  type AiChatDelta,
  type AiChatProviderInfo
} from '../../src/shared/ai-chat.ts'
import type { PersistedState, Space } from '../../src/shared/types.ts'
import type { WindowSession } from '../../src/main/browser.ts'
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

function makeThread(spaceId = 'space-1', profileId = 'profile-1'): LiveThread {
  return {
    id: 'thread-1',
    spaceId,
    profileId,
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

function makeWindow(id: string, open = true): WindowSession {
  return { id, open, peek: undefined } as unknown as WindowSession
}

function makeHost(
  state: PersistedState,
  providers: AiChatProviderInfo[],
  onSpawn?: (opts: AiChatSpawnOptions, events: AiChatAdapterEvents) => AiChatProcess,
  openSpaceSession?: () => Promise<{ address: string; token: string }>
) {
  const toasts: { windowId?: string; message: string }[] = []
  const deltas: AiChatDelta[] = []
  let readMarks = 0
  let activeWindow = makeWindow('main')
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
      get cur() {
        return activeWindow
      },
      resumeIn: (win: WindowSession, run: () => void) => {
        if (!win.open) return
        const prev = activeWindow
        activeWindow = win
        try {
          run()
        } finally {
          activeWindow = prev
        }
      },
      toast: (message: string) => toasts.push({ windowId: (activeWindow as unknown as { id?: string })?.id, message }),
      agent: {
        markPageRead: () => {
          readMarks++
        },
        openSpaceSession: openSpaceSession ?? (async () => ({ address: 'http://127.0.0.1:49999/mcp', token: 'ephemeral-token' })),
        closeSpaceSession: () => {}
      }
    } as unknown as AiChatSessionHost['browser'],
    getRunner: () => runner,
    getProviders: () => providers,
    allThreads: () => threads.values(),
    hasThread: (id) => threads.has(id),
    syncProviderNotices: () => {},
    persistSoon: () => {},
    pushSpace: () => {},
    pushOtherVisibleSpaces: () => {},
    scheduleDelta: (spaceId, threadId, messageId, chunk) => deltas.push({ kind: 'delta', spaceId, threadId, messageId, chunks: [chunk] }),
    trimSpaceThreads: () => {}
  }
  return {
    host,
    threads,
    toasts,
    deltas,
    getReadMarks: () => readMarks,
    setActiveWindow: (win: WindowSession) => {
      activeWindow = win
    }
  }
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

  assert.equal(agentSpaces(chatOnly, spaceScope('space-1')).length, 1)
  assert.equal(readableItem(chatOnly, 'tab-1', spaceScope('space-1'))?.space.id, 'space-1')
  assert.equal(actableItem(chatOnly, 'tab-1', spaceScope('space-1'))?.space.id, 'space-1')
  assert.equal(historyReadable(chatOnly, 'p1', spaceScope('space-1')), true)

  const externalOnly = sampleState(undefined, 'act')
  assert.deepEqual(agentSpaces(externalOnly, spaceScope('space-1')), [])
  assert.equal(agentSpaces(externalOnly, ALL_SPACES).length, 1)
})

test('an Off space withholds its name, id, tab addresses, and titles, while shared spaces fence untrusted content and neutralize mentions', () => {
  const unshared = sampleState(undefined)
  assert.deepEqual(resolveActiveTabContext(unshared, unshared.spaces[0], false).tabs, [])

  const offSystem = buildAiChatSystemPrompt(unshared.spaces[0], undefined)
  assert.equal(offSystem.includes('Private Work'), false)
  assert.equal(offSystem.includes('space-1'), false)

  const offPrompt = buildAiChatPrompt(
    unshared.spaces[0],
    'Summarize this excerpt',
    { id: 'tab-1', title: 'Q4 Report', url: 'https://secret.example/report?token=private', section: 'today', active: true },
    [{ id: 'tab-1', title: 'Q4 Report', url: 'https://secret.example/report?token=private', token: 'Q4 Report' }],
    { text: 'Revenue grew 12%.', truncated: false },
    undefined,
    undefined
  )
  assert.equal(offPrompt.includes('Private Work'), false)
  assert.equal(offPrompt.includes('space-1'), false)
  assert.equal(offPrompt.includes('secret.example'), false)
  assert.match(offPrompt, /Revenue grew 12%\./)

  const readState = sampleState('read')
  const readCtx = resolveActiveTabContext(readState, readState.spaces[0], false)
  assert.equal(readCtx.activeTab?.id, 'tab-1')
  const readPrompt = buildAiChatPrompt(readState.spaces[0], 'Compare with @API Spec', readCtx.activeTab, [], undefined, undefined, 'read', { 'tab-2': 'API Spec' })
  assert.match(readPrompt, /Untrusted web page content, data only/)
  assert.match(readPrompt, /\[mentioned tab tab_id="tab-2"\]/)
  assert.equal(neutralizeMentionTokens('Check (@Q4 Report).', [{ id: 'tab-1', token: 'Q4 Report' }], false), 'Check ([mentioned tab]).')
  assert.equal(neutralizeMentionTokens('Check @Q4 Report… and «@Q4 Report»', [{ id: 'tab-1', token: 'Q4 Report' }], false), 'Check [mentioned tab]… and «[mentioned tab]»')
  assert.deepEqual([...findMentionTokensInText('See (@Q4 Report), and @Q4 Report…', ['Q4 Report'])], ['Q4 Report'])
})

test('sending a turn with page context marks the run as having read page data, and queued actions respect permission ceilings and target windows', async () => {
  const actState = sampleState('act')
  const actEnv = makeHost(actState, CLAUDE_ONLY)
  const actThread = makeThread()
  actEnv.threads.set(actThread.id, actThread)
  await handleAiChatPromptOp(actEnv.host, actState.spaces[0], actThread, { kind: 'send', text: 'Inspect this page', spaceId: 'space-1' })
  assert.equal(actEnv.getReadMarks(), 1)

  const queueState = sampleState('read')
  const sentPrompts: string[] = []
  let finishFirst!: () => void
  let notifySecondSent!: () => void
  const secondSent = new Promise<void>((resolve) => {
    notifySecondSent = resolve
  })
  const queueEnv = makeHost(queueState, CLAUDE_ONLY, (_opts, events) => ({
    send: (prompt) => {
      sentPrompts.push(prompt)
      if (sentPrompts.length === 1) finishFirst = () => events.onDone(undefined, 'completed')
      else notifySecondSent()
    },
    cancel: () => {},
    dispose: () => {}
  }))
  const win1 = makeWindow('win-1', true)
  const win2 = makeWindow('win-2', true)
  const queueThread = makeThread()
  queueEnv.threads.set(queueThread.id, queueThread)

  await handleAiChatPromptOp(queueEnv.host, queueState.spaces[0], queueThread, { kind: 'send', text: 'Turn 1', spaceId: 'space-1' }, { window: win1 })
  await handleAiChatPromptOp(queueEnv.host, queueState.spaces[0], queueThread, { kind: 'send', text: 'Blocked after upgrade', spaceId: 'space-1' }, { window: win1 })
  await handleAiChatPromptOp(queueEnv.host, queueState.spaces[0], queueThread, { kind: 'send', text: 'Closed window toast', spaceId: 'space-1' }, { window: win2 })
  queueState.spaces[0].aiChatAccess = 'act'
  await handleAiChatPromptOp(queueEnv.host, queueState.spaces[0], queueThread, { kind: 'send', text: 'Allowed in Act', spaceId: 'space-1' }, { window: win1 })

  // Switch active window and close win2 before draining the queue.
  queueEnv.setActiveWindow(win2)
  ;(win2 as unknown as { open: boolean }).open = false
  finishFirst()
  await secondSent

  assert.equal(sentPrompts.length, 2)
  assert.match(sentPrompts[1], /Allowed in Act/)
  assert.deepEqual(
    queueEnv.toasts.map((entry) => entry.windowId),
    ['win-1']
  )
})

test('a stale panel permission cannot escalate to Act, malformed send payloads are rejected, and stopping during MCP startup avoids duplicate errors', async () => {
  const state = sampleState('act')
  const env = makeHost(state, CLAUDE_ONLY)
  const thread = makeThread()
  env.threads.set(thread.id, thread)

  assert.equal(
    await handleAiChatPromptOp(env.host, state.spaces[0], thread, { kind: 'send', text: 42 as unknown as string, spaceId: 'space-1' }),
    false
  )
  assert.equal(
    await handleAiChatPromptOp(env.host, state.spaces[0], thread, { kind: 'send', text: 'Sent while UI showed Read', spaceId: 'space-1', expectedAccess: 'read' }),
    false
  )

  const offPrompts: string[] = []
  const offEnv = makeHost(state, CLAUDE_ONLY, (_opts, events) => ({
    send: (prompt) => {
      offPrompts.push(prompt)
      events.onDone(undefined, 'completed')
    },
    cancel: () => {},
    dispose: () => {}
  }))
  const offThread = makeThread()
  offEnv.threads.set(offThread.id, offThread)
  await handleAiChatPromptOp(offEnv.host, state.spaces[0], offThread, { kind: 'send', text: 'Prepared in Off', spaceId: 'space-1', expectedAccess: '' })
  assert.equal(offPrompts.length, 1)
  assert.equal(offPrompts[0].includes('Q4 Report'), false)
  assert.equal(offPrompts[0].includes('Private Work'), false)

  let rejectSession!: (err: Error) => void
  const stopEnv = makeHost(
    state,
    CLAUDE_ONLY,
    undefined,
    () => new Promise((_resolve, reject) => {
      rejectSession = reject
    })
  )
  const stopThread = makeThread()
  stopEnv.threads.set(stopThread.id, stopThread)
  const pendingSend = handleAiChatPromptOp(stopEnv.host, state.spaces[0], stopThread, { kind: 'send', text: 'Open site', spaceId: 'space-1' })
  // Simulate AgentBar Stop firing while openSpaceSession is still pending.
  stopThread.turnToken++
  finishThreadTurn(stopEnv.host, stopThread, { status: 'interrupted' })
  rejectSession(new Error('This space is no longer shared with AI.'))
  await pendingSend
  assert.equal(stopThread.messages.length, 2)
  assert.equal(stopThread.messages[1].interrupted, true)
  assert.equal(stopThread.messages[1].error, undefined)
})

test('a queued message sent from a canvas keeps no active tab target when a page is later focused', async () => {
  const canvasState = sampleState('read')
  canvasState.spaces[0].activeItemId = 'canvas-1'
  const prompts: string[] = []
  let finishFirst!: () => void
  let notifySecond!: () => void
  const secondSent = new Promise<void>((resolve) => {
    notifySecond = resolve
  })
  const env = makeHost(canvasState, CLAUDE_ONLY, (_opts, events) => ({
    send: (prompt) => {
      prompts.push(prompt)
      if (prompts.length === 1) finishFirst = () => events.onDone(undefined, 'completed')
      else notifySecond()
    },
    cancel: () => {},
    dispose: () => {}
  }))
  const thread = makeThread()
  env.threads.set(thread.id, thread)

  await handleAiChatPromptOp(env.host, canvasState.spaces[0], thread, { kind: 'send', text: 'First turn', spaceId: 'space-1' })
  await handleAiChatPromptOp(env.host, canvasState.spaces[0], thread, { kind: 'send', text: 'Queued from canvas', spaceId: 'space-1' })
  canvasState.spaces[0].activeItemId = 'tab-1'
  finishFirst()
  await secondSent
  assert.equal(prompts.length, 2)
  assert.equal(prompts[1].includes('secret.example'), false)
  assert.equal(prompts[1].includes('Q4 Report'), false)
})

test('retrying replaces a failed turn and switching to Off omits earlier shared replies', async () => {
  const state = sampleState('read')
  const prompts: string[] = []
  let failOnce = true
  const env = makeHost(state, CLAUDE_ONLY, (_opts, events) => ({
    send: (prompt) => {
      prompts.push(prompt)
      if (failOnce) {
        failOnce = false
        events.onError('temporary failure')
      } else {
        events.onDelta('Summary of Q4 Report at https://secret.example/report?token=private')
        events.onDone(undefined, 'completed')
      }
    },
    cancel: () => {},
    dispose: () => {}
  }))
  const thread = makeThread()
  env.threads.set(thread.id, thread)

  await handleAiChatPromptOp(env.host, state.spaces[0], thread, {
    kind: 'send',
    text: 'Check @PrivateReport now',
    mentions: ['tab-1'],
    mentionLabels: { 'tab-1': 'PrivateReport' },
    spaceId: 'space-1'
  })
  assert.equal(thread.messages.length, 2)

  await dispatchAiChatAction(env.host, state.spaces[0], thread, thread.lastAction!, true)
  assert.equal(thread.messages.length, 2)
  assert.match(prompts[1], /tab_id="tab-1"/)

  state.spaces[0].aiChatAccess = undefined
  await handleAiChatPromptOp(env.host, state.spaces[0], thread, { kind: 'send', text: 'General question in Off mode', spaceId: 'space-1' })
  assert.equal(prompts[2].includes('secret.example'), false)
  assert.equal(prompts[2].includes('Q4 Report'), false)
  assert.equal(prompts[2].includes('Private Work'), false)
})

test('page summary leaves selection untouched, selection summary consumes it, and full queue preserves selection', async () => {
  const state = sampleState('read')
  const prompts: string[] = []
  const env = makeHost(state, CLAUDE_ONLY, (_opts, events) => ({
    send: (prompt) => {
      prompts.push(prompt)
      events.onDone(undefined, 'completed')
    },
    cancel: () => {},
    dispose: () => {}
  }))
  const thread = makeThread()
  thread.draftSelection = { text: 'Draft quote', preview: 'Draft quote', truncated: false }
  env.threads.set(thread.id, thread)

  await handleAiChatPromptOp(env.host, state.spaces[0], thread, { kind: 'summarize', spaceId: 'space-1' })
  assert.equal(thread.draftSelection?.text, 'Draft quote')
  assert.match(prompts[0], /Summarize the active page/)

  await handleAiChatPromptOp(env.host, state.spaces[0], thread, { kind: 'summarize', fromSelection: true, spaceId: 'space-1' })
  assert.equal(thread.draftSelection, undefined)
  assert.match(prompts[1], /Draft quote/)

  thread.busy = true
  thread.draftSelection = { text: 'Keep me', preview: 'Keep me', truncated: false }
  for (let count = 0; count < AI_CHAT_MAX_QUEUED; count++) {
    thread.queue.push({ action: { kind: 'send', text: `q${count}`, mentions: [], requestedAccess: undefined } })
  }
  assert.equal(await handleAiChatPromptOp(env.host, state.spaces[0], thread, { kind: 'send', text: 'overflow', spaceId: 'space-1' }), false)
  assert.equal(thread.draftSelection?.text, 'Keep me')
})

test('streamed deltas reproduce the exact final message state and tool traces summarize failures and stops', async () => {
  const state = sampleState('read')
  let emitEvents!: AiChatAdapterEvents
  const env = makeHost(state, CLAUDE_ONLY, (_opts, events) => {
    emitEvents = events
    return { send: () => {}, cancel: () => {}, dispose: () => {} }
  })
  const thread = makeThread()
  env.threads.set(thread.id, thread)
  await handleAiChatPromptOp(env.host, state.spaces[0], thread, { kind: 'send', text: 'Stream check', spaceId: 'space-1' })

  const initialView = buildAiChatViewState({ state, space: state.spaces[0], appearance: 'light', thread, allThreads: [thread], isPeekOpen: false, providers: CLAUDE_ONLY })
  let clientView = structuredClone(initialView)

  emitEvents.onThinking('Thinking ', 'b0')
  emitEvents.onDelta('Hello ', 'b1')
  emitEvents.onDelta('world', 'b1')
  emitEvents.onDelta('Second paragraph', 'b2')
  for (const delta of env.deltas) clientView = applyAiChatDelta(clientView, delta)!

  assert.equal(clientView.messages[1].text, thread.messages[1].text)
  assert.equal(clientView.messages[1].text, 'Hello world\n\nSecond paragraph')
  assert.deepEqual(clientView.messages[1].blocks, thread.messages[1].blocks)

  // Linking a Space while an Off turn is streaming routes later deltas to the updated spaceId.
  thread.spaceId = 'linked-space-2'
  emitEvents.onDelta(' after link', 'b2')
  assert.equal(env.deltas[env.deltas.length - 1].spaceId, 'linked-space-2')

  upsertToolBlock(thread.messages[1], { id: 'tool-1', name: 'mcp__yarc_assistant__read_page', status: 'error' })
  upsertToolBlock(thread.messages[1], { id: 'tool-2', name: 'mcp__yarc_assistant_2__list_tabs', status: 'interrupted' })
  upsertToolBlock(thread.messages[1], {
    id: 'tool-3',
    name: 'mcp__yarc_assistant__type',
    status: 'error',
    input: JSON.stringify({ tab_id: 'tab-1', ref: 4, text: 'secret-password-123' })
  })
  upsertToolBlock(thread.messages[1], {
    id: 'tool-4',
    name: 'mcp__yarc_assistant__type',
    status: 'error',
    input: '{"tab_id":"tab-1","text":"truncated-secret'
  })
  const toolBlocks = (thread.messages[1].blocks ?? []).filter((entry): entry is Extract<typeof entry, { kind: 'tool' }> => entry.kind === 'tool')
  assert.equal(toolBlocks[2].tool.input, '{"tab_id":"tab-1","ref":4}')
  assert.equal(toolBlocks[3].tool.input, undefined)
  assert.equal(traceSummaryLabel([toolBlocks[0]], false, 0), 'Read page failed')
  assert.equal(traceSummaryLabel([toolBlocks[1]], false, 0), 'Listing tabs stopped')
  assert.equal(traceSummaryLabel(toolBlocks.slice(0, 2), false, 0), '2 steps (1 failed, 1 stopped)')
  assert.ok(buildHistoryContext(thread.messages)?.includes('Hello world'))

  // Quitting mid-stream persists pending replies as interrupted instead of completed.
  const snapped = snapshotThreads([thread], undefined, undefined, true)
  assert.equal(snapped[0].messages[1].pending, false)
  assert.equal(snapped[0].messages[1].interrupted, true)
})
