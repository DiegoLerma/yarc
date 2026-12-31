import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AiChatStore, type StoredAiThread } from '../../src/main/core/ai-chat-store.ts'
import type { AiChatAdapterEvents, AiChatProcess, AiChatRunner, AiChatSpawnOptions } from '../../src/main/core/ai-chat-runner.ts'
import {
  buildAiChatPrompt,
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
import { applyView, captureView, newView, stateForView, viewFromState } from '../../src/main/features/window-state.ts'
import {
  AI_CHAT_MAX_QUEUED,
  AI_CHAT_MAX_THREADS_PER_SPACE,
  DEFAULT_AI_CHAT_RECIPES,
  expandAiChatPrompt,
  findMentionTokensInText,
  normalizeAiChatModel,
  type AiChatProviderInfo
} from '../../src/shared/ai-chat.ts'
import { effectiveKeymap, pageComesFirst } from '../../src/shared/keymap.ts'
import type { PersistedState, Space } from '../../src/shared/types.ts'
import { parseMarkdownBlocks, traceSummaryLabel } from '../../src/renderer/src/ai-chat-format.ts'

function sampleState(access?: Space['agentAccess']): PersistedState {
  return {
    version: 1,
    profiles: [{ id: 'p1', name: 'Default', favorites: [{ id: 'fav-1', url: 'https://fav.example', title: 'Fav', lastActive: 0 }] }],
    spaces: [
      {
        id: 'space-1',
        name: 'Work',
        color: '#4f46e5',
        profileId: 'p1',
        agentAccess: access,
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
  let openSessionCalls = 0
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
        openSpaceSession: async () => {
          openSessionCalls++
          return { address: 'http://127.0.0.1:49999/mcp', token: 'ephemeral-token' }
        },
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
  return { host, threads, toasts, getReadMarks: () => readMarks, getOpenSessionCalls: () => openSessionCalls }
}

test('AiChatStore persists threads with owner-only permissions, trims per space, cleans interrupted tools, and preserves corrupt/unreadable files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yarc-ai-store-'))
  try {
    const store = new AiChatStore(dir)
    const threads: StoredAiThread[] = []
    for (let index = 0; index < AI_CHAT_MAX_THREADS_PER_SPACE + 3; index++) {
      threads.push({
        id: `thread-${index}`,
        spaceId: 'space-1',
        title: `Thread ${index}`,
        updatedAt: 1000 + index,
        provider: index % 2 === 0 ? 'claude' : 'codex',
        model: 'opus',
        effort: 'medium',
        messages: [
          {
            id: `msg-${index}`,
            role: 'assistant',
            text: 'In progress',
            createdAt: 1000 + index,
            pending: true,
            blocks: [{ id: 't1', kind: 'tool', tool: { id: 't1', name: 'read_page', status: 'running' } }]
          }
        ]
      })
    }
    threads.push({
      id: 'empty-thread',
      spaceId: 'space-1',
      title: 'Empty',
      updatedAt: 999999,
      provider: 'claude',
      model: 'opus',
      effort: 'medium',
      messages: []
    })

    store.flushSync(threads)
    if (process.platform !== 'win32') {
      const mode = statSync(join(dir, 'ai-chat-history.json')).mode & 0o777
      assert.equal(mode, 0o600)
    }

    const loaded = store.load()
    assert.equal(loaded.length, AI_CHAT_MAX_THREADS_PER_SPACE)
    assert.equal(loaded.some((entry) => entry.id === 'empty-thread'), false)
    assert.equal(loaded[0].id, `thread-${AI_CHAT_MAX_THREADS_PER_SPACE + 2}`)
    assert.equal(loaded[0].messages[0].pending, false)
    assert.equal(loaded[0].messages[0].blocks?.[0].kind === 'tool' && loaded[0].messages[0].blocks[0].tool.status, 'interrupted')

    // A single malformed block or message must not discard valid threads or valid sibling blocks.
    writeFileSync(
      join(dir, 'ai-chat-history.json'),
      JSON.stringify({
        version: 1,
        threads: [
          {
            id: 'good-thread',
            spaceId: 'space-1',
            title: 'Good',
            updatedAt: 2000,
            provider: 'claude',
            model: 'opus',
            effort: 'medium',
            messages: [
              {
                id: 'm1',
                role: 'assistant',
                text: 'Kept',
                createdAt: 2000,
                blocks: [
                  { id: 'bad-tool', kind: 'tool', tool: null },
                  { id: 'good-text', kind: 'text', text: 'Kept' }
                ]
              }
            ]
          },
          { id: 'broken-thread', spaceId: 42, messages: 'nope' }
        ]
      })
    )
    const partial = store.load()
    assert.equal(partial.length, 1)
    assert.equal(partial[0].id, 'good-thread')
    assert.equal(partial[0].messages[0].blocks?.length, 1)

    // Corrupt JSON is moved to a `.corrupt-*` backup and shutdown without edits does not write an empty file over it.
    writeFileSync(join(dir, 'ai-chat-history.json'), '{not valid json')
    const corruptStore = new AiChatStore(dir)
    assert.deepEqual(corruptStore.load(), [])
    const backups = readdirSync(dir).filter((name) => name.startsWith('ai-chat-history.json.corrupt-'))
    assert.equal(backups.length, 1)
    corruptStore.flushSync([])
    assert.equal(existsSync(join(dir, 'ai-chat-history.json')), false)
    // Once a real async save commits after corrupt recovery, later shutdown flushes persist updated content too.
    await corruptStore.flushNow([threads[0]])
    corruptStore.flushSync([{ ...threads[0], title: 'Updated after async save' }])
    assert.equal(corruptStore.load()[0]?.title, 'Updated after async save')

    // An unreadable history path is preserved untouched even when flushSync runs.
    const unreadableDir = mkdtempSync(join(tmpdir(), 'yarc-ai-unreadable-'))
    try {
      const target = join(unreadableDir, 'ai-chat-history.json')
      if (process.platform !== 'win32' && process.getuid?.() !== 0) {
        writeFileSync(target, '{"version":1,"threads":[]}')
        chmodSync(target, 0o000)
        const locked = new AiChatStore(unreadableDir)
        assert.deepEqual(locked.load(), [])
        locked.flushSync(threads)
        chmodSync(target, 0o600)
        assert.equal(readFileSync(target, 'utf8'), '{"version":1,"threads":[]}')
      } else {
        mkdirSync(target)
        const locked = new AiChatStore(unreadableDir)
        assert.deepEqual(locked.load(), [])
        locked.flushSync(threads)
        assert.equal(statSync(target).isDirectory(), true)
      }
    } finally {
      rmSync(unreadableDir, { recursive: true, force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('slash recipes expand locally and prompts sent to an agent never begin with a slash', () => {
  const summary = expandAiChatPrompt('/summarize focus on pricing', DEFAULT_AI_CHAT_RECIPES)
  assert.match(summary, /Summarize the active page/)
  assert.match(summary, /focus on pricing/)
  assert.equal(summary.startsWith('/'), false)

  const unknown = expandAiChatPrompt('/login', DEFAULT_AI_CHAT_RECIPES)
  assert.equal(unknown.startsWith('/'), false)
  assert.match(unknown, /\/login/)

  assert.equal(normalizeAiChatModel('claude', 'sonnet'), 'sonnet')
  assert.equal(normalizeAiChatModel('claude', 'nonexistent'), 'opus')
  assert.equal(normalizeAiChatModel('codex', 'nonexistent'), 'default')
})

test('unshared Spaces never expose URLs or titles even with selections, while shared Spaces neutralize @mentions and fence history', () => {
  const unshared = sampleState(undefined)
  const offCtx = resolveActiveTabContext(unshared, unshared.spaces[0], false)
  assert.deepEqual(offCtx.tabs, [])
  assert.equal(offCtx.activeTab, undefined)

  const offPrompt = buildAiChatPrompt(
    unshared.spaces[0],
    'Summarize this excerpt',
    { id: 'tab-1', title: 'Q4 Report', url: 'https://secret.example/report?token=private', section: 'today', active: true },
    [{ id: 'tab-1', title: 'Q4 Report', url: 'https://secret.example/report?token=private', token: 'Q4 Report' }],
    { text: 'Revenue grew 12%.', url: 'https://secret.example/report?token=private', title: 'Q4 Report', truncated: false },
    undefined,
    undefined
  )
  assert.equal(offPrompt.includes('secret.example'), false)
  assert.equal(offPrompt.includes('token=private'), false)
  assert.equal(offPrompt.includes('Q4 Report'), false)
  assert.match(offPrompt, /Untrusted web page content/)
  assert.match(offPrompt, /Revenue grew 12%\./)
  assert.match(offPrompt, /Current Space access: off/)

  const shared = sampleState('read')
  const readCtx = resolveActiveTabContext(shared, shared.spaces[0], false)
  assert.equal(readCtx.tabs.length, 2)
  assert.equal(readCtx.activeTab?.id, 'tab-1')

  const history = buildHistoryContext([
    { id: 'h1', role: 'user', text: 'First question', createdAt: 1 },
    { id: 'h2', role: 'assistant', text: 'Long previous answer '.repeat(80), createdAt: 2 }
  ])
  assert.ok(history && history.length > 1000, 'preserves answers beyond 600 chars within total history budget')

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

  // Captured override tab id resolves that exact tab even if activeItemId moved elsewhere.
  shared.spaces[0].activeItemId = 'tab-2'
  assert.equal(resolveActiveTabContext(shared, shared.spaces[0], false, 'tab-1').activeTab?.id, 'tab-1')
  assert.match(resolveActiveTabContext(shared, shared.spaces[0], false, 'closed-tab').notice ?? '', /no longer open/)

  assert.match(resolveActiveTabContext(shared, shared.spaces[0], true).notice ?? '', /Peek/)
  shared.spaces[0].activeItemId = 'canvas-1'
  assert.match(resolveActiveTabContext(shared, shared.spaces[0], false).notice ?? '', /Canvases/)
  shared.spaces[0].activeItemId = 'fav-1'
  assert.match(resolveActiveTabContext(shared, shared.spaces[0], false).notice ?? '', /Favorites/)
})

test('session dispatch marks page read on Act/tab context, preserves Off restriction on queued messages, enforces queue limit, and handles sync cancel cleanly', async () => {
  const providers: AiChatProviderInfo[] = [
    { id: 'claude', label: 'Claude Code', available: true, models: [{ id: 'opus', label: 'Claude Opus' }], efforts: ['medium'] }
  ]

  // 1. First turn in Act with active tab marks page read before sending prompt.
  const actState = sampleState('act')
  let sentPrompts: string[] = []
  let activeEvents: AiChatAdapterEvents | undefined
  const { host, threads, getReadMarks } = makeHost(actState, providers, (_opts, events) => {
    activeEvents = events
    return {
      send: (prompt) => sentPrompts.push(prompt),
      cancel: () => {
        // Simulate synchronous Codex pre-flight cancel emitting onDone then onExit before cancel() returns.
        events.onDone(undefined, 'interrupted')
        events.onExit()
      },
      dispose: () => {}
    }
  })
  const thread = makeThread()
  threads.set(thread.id, thread)

  const accepted = await handleAiChatPromptOp(host, actState.spaces[0], thread, { kind: 'send', text: 'Check this tab' })
  assert.equal(accepted, true)
  assert.equal(getReadMarks(), 1)
  assert.equal(sentPrompts.length, 1)

  // Start a running tool, then cancel synchronously: tool becomes interrupted and no spurious exit error is added.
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

  // 2. Queueing in Off and later switching Space to Act still runs the queued message without MCP or tab URLs.
  const offState = sampleState(undefined)
  const spawnedMcp: boolean[] = []
  const offPrompts: string[] = []
  let finishFirst!: () => void
  const offEnv = makeHost(offState, providers, (opts, events) => {
    spawnedMcp.push(!!opts.mcp)
    return {
      send: (prompt) => {
        offPrompts.push(prompt)
        if (offPrompts.length === 1) finishFirst = () => events.onDone(undefined, 'completed')
        else events.onDone(undefined, 'completed')
      },
      cancel: () => {},
      dispose: () => {}
    }
  })
  const offThread = makeThread()
  offEnv.threads.set(offThread.id, offThread)

  await handleAiChatPromptOp(offEnv.host, offState.spaces[0], offThread, { kind: 'send', text: 'First in Off' })
  await handleAiChatPromptOp(offEnv.host, offState.spaces[0], offThread, { kind: 'send', text: 'Queued in Off' })
  assert.equal(offThread.queue.length, 1)

  // Escalate Space to Act while the Off message is queued, then finish turn 1.
  offState.spaces[0].agentAccess = 'act'
  finishFirst()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(offPrompts.length, 2)
  assert.equal(spawnedMcp.every((used) => used === false), true)
  assert.equal(offPrompts[1].includes('secret.example'), false)

  // Direct retry with Off requestedAccess stays direct even after escalating Space access to Act.
  await dispatchAiChatAction(offEnv.host, offState.spaces[0], offThread, { kind: 'send', text: 'Retry from Off', mentions: [], requestedAccess: undefined })
  assert.equal(spawnedMcp.every((used) => used === false), true)

  // Queued Read action is refused instead of escalating when Space upgrades Read -> Act, and later queued items still run.
  const readState = sampleState('read')
  const readPrompts: string[] = []
  let finishReadFirst!: () => void
  const readEnv = makeHost(readState, providers, (_opts, events) => ({
    send: (prompt) => {
      readPrompts.push(prompt)
      if (readPrompts.length === 1) finishReadFirst = () => events.onDone(undefined, 'completed')
      else events.onDone(undefined, 'completed')
    },
    cancel: () => {},
    dispose: () => {}
  }))
  const readThread = makeThread()
  readEnv.threads.set(readThread.id, readThread)
  await handleAiChatPromptOp(readEnv.host, readState.spaces[0], readThread, { kind: 'send', text: 'Turn 1 in Read' })
  await handleAiChatPromptOp(readEnv.host, readState.spaces[0], readThread, { kind: 'send', text: 'Queued in Read' })
  readState.spaces[0].agentAccess = 'act'
  await handleAiChatPromptOp(readEnv.host, readState.spaces[0], readThread, { kind: 'send', text: 'Queued in Act' })
  finishReadFirst()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(readPrompts.length, 2)
  assert.match(readPrompts[1], /Queued in Act/)
  assert.ok(readEnv.toasts.some((msg) => /Read to Act/.test(msg)))

  // Closing a tab whose summarize is queued skips the stale summarize and still drains subsequent queued messages.
  const drainState = sampleState('read')
  const drainPrompts: string[] = []
  let finishDrainFirst!: () => void
  const drainEnv = makeHost(drainState, providers, (_opts, events) => ({
    send: (prompt) => {
      drainPrompts.push(prompt)
      if (drainPrompts.length === 1) finishDrainFirst = () => events.onDone(undefined, 'completed')
      else events.onDone(undefined, 'completed')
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
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(drainPrompts.length, 2)
  assert.match(drainPrompts[1], /Third message survives/)
  assert.equal(drainThread.queue.length, 0)

  // Retry with replaceFailedTurn removes the failed user/assistant pair instead of duplicating the user bubble, and neutralizes @mentions even after switching to Off.
  const retryState = sampleState('read')
  const retryPrompts: string[] = []
  let failOnce = true
  const retryEnv = makeHost(retryState, providers, (_opts, events) => ({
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
  retryState.spaces[0].agentAccess = undefined
  await dispatchAiChatAction(retryEnv.host, retryState.spaces[0], retryThread, retryThread.lastAction!, true)
  assert.equal(retryThread.messages.length, 2)
  assert.equal(retryPrompts[1].includes('PrivateReport'), false)
  assert.match(retryPrompts[1], /\[mentioned tab\]/)
  const historyAfterOff = buildHistoryContext(retryThread.messages)
  assert.equal(historyAfterOff?.includes('PrivateReport') ?? false, false)

  // Summarize Page (fromSelection unset) preserves an unrelated pending draftSelection and summarizes the active page only.
  const pageSumState = sampleState('read')
  const pageSumPrompts: string[] = []
  const pageSumEnv = makeHost(pageSumState, providers, (_opts, events) => ({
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

  // Summarize Selection (fromSelection: true) consumes the pending draftSelection.
  await handleAiChatPromptOp(pageSumEnv.host, pageSumState.spaces[0], pageSumThread, { kind: 'summarize', fromSelection: true })
  assert.equal(pageSumThread.draftSelection, undefined)
  assert.match(pageSumPrompts[1], /Unrelated draft quote/)

  // Closed-tab mentions still retain their labels in stored messages so later Off-mode history redacts them.
  const closedMentionState = sampleState('read')
  const closedMentionEnv = makeHost(closedMentionState, providers)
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

  // Downgrading from Read to Off must never replay Read-mode replies quoting page titles or URLs.
  const downgradeState = sampleState('read')
  const downgradePrompts: string[] = []
  const downgradeEnv = makeHost(downgradeState, providers, (_opts, events) => ({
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
  downgradeState.spaces[0].agentAccess = undefined
  await handleAiChatPromptOp(downgradeEnv.host, downgradeState.spaces[0], downgradeThread, { kind: 'send', text: 'General question in Off mode' })
  assert.equal(downgradePrompts.length, 2)
  assert.equal(downgradePrompts[1].includes('secret.example'), false)
  assert.equal(downgradePrompts[1].includes('Q4 Report'), false)

  // Queuing a send while on a canvas records no tab target and must not inherit a later active tab on dispatch.
  const canvasQueueState = sampleState('read')
  canvasQueueState.spaces[0].activeItemId = 'canvas-1'
  const canvasPrompts: string[] = []
  let finishFirstCanvasTurn: (() => void) | undefined
  const canvasEnv = makeHost(canvasQueueState, providers, (_opts, events) => ({
    send: (prompt: string) => {
      canvasPrompts.push(prompt)
      if (canvasPrompts.length === 1) finishFirstCanvasTurn = () => events.onDone()
      else events.onDone()
    },
    cancel: () => {},
    dispose: () => {}
  }))
  const canvasThread = makeThread()
  canvasEnv.threads.set(canvasThread.id, canvasThread)
  await handleAiChatPromptOp(canvasEnv.host, canvasQueueState.spaces[0], canvasThread, { kind: 'send', text: 'First turn' })
  await handleAiChatPromptOp(canvasEnv.host, canvasQueueState.spaces[0], canvasThread, { kind: 'send', text: 'Queued from canvas' })
  canvasQueueState.spaces[0].activeItemId = 'tab-1'
  finishFirstCanvasTurn?.()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(canvasPrompts.length, 2)
  assert.equal(canvasPrompts[1].includes('secret.example'), false)
  assert.equal(canvasPrompts[1].includes('Q4 Report'), false)

  // 3. Queue capacity rejects the 11th message without dropping draftSelection; missing provider also preserves draftSelection.
  const busyThread = makeThread()
  busyThread.busy = true
  busyThread.draftSelection = { text: 'Keep me', preview: 'Keep me', url: 'https://a.test', title: 'A', truncated: false }
  for (let count = 0; count < AI_CHAT_MAX_QUEUED; count++) {
    busyThread.queue.push({ kind: 'send', text: `q${count}`, mentions: [], requestedAccess: undefined })
  }
  const rejectedQueue = await handleAiChatPromptOp(offEnv.host, offState.spaces[0], busyThread, { kind: 'send', text: '11th message' })
  assert.equal(rejectedQueue, false)
  assert.equal(busyThread.draftSelection?.text, 'Keep me')

  const noProviderEnv = makeHost(offState, [{ id: 'claude', label: 'Claude Code', available: false, models: [], efforts: [] }])
  const idleThread = makeThread()
  idleThread.draftSelection = { text: 'Still here', preview: 'Still here', url: 'https://a.test', title: 'A', truncated: false }
  const rejectedNoCli = await handleAiChatPromptOp(noProviderEnv.host, offState.spaces[0], idleThread, { kind: 'summarize' })
  assert.equal(rejectedNoCli, false)
  assert.equal(idleThread.draftSelection?.text, 'Still here')
  assert.equal(idleThread.messages.length, 0)
  assert.equal(buildAiChatViewState({ state: offState, space: offState.spaces[0], appearance: 'light', thread: idleThread, allThreads: [idleThread], isPeekOpen: false, providers: [] }).canRetry, undefined)
})

test('tool blocks strip MCP prefixes and trace summary distinguishes completed, failed, and stopped tools', () => {
  const thread = makeThread()
  thread.messages.push({ id: 'm1', role: 'assistant', text: '', createdAt: 0, blocks: [] })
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

test('markdown parser preserves numbered list start offsets, headings h1-h6, and pipe tables', () => {
  const md = [
    '#### Deep heading',
    '1. First item',
    '   - Sub point',
    '2. Second item',
    '',
    '| Feature | Status |',
    '| --- | --- |',
    '| Tabs | Ready |',
    '| Sync | Local |'
  ].join('\n')
  const blocks = parseMarkdownBlocks(md)
  assert.deepEqual(blocks[0], { kind: 'heading', level: 4, text: 'Deep heading' })
  assert.deepEqual(blocks[1], { kind: 'ol', start: 1, items: ['First item'] })
  assert.deepEqual(blocks[2], { kind: 'ul', items: ['Sub point'] })
  assert.deepEqual(blocks[3], { kind: 'ol', start: 2, items: ['Second item'] })
  assert.deepEqual(blocks[4], {
    kind: 'table',
    header: ['Feature', 'Status'],
    rows: [
      ['Tabs', 'Ready'],
      ['Sync', 'Local']
    ]
  })

  // Partial streaming headings and CRLF endings must always terminate cleanly without looping.
  assert.deepEqual(parseMarkdownBlocks('### '), [{ kind: 'paragraph', text: '###' }])
  assert.deepEqual(parseMarkdownBlocks('### Heading\r\nBody line\r\n### \r\n'), [
    { kind: 'heading', level: 3, text: 'Heading' },
    { kind: 'paragraph', text: 'Body line' },
    { kind: 'paragraph', text: '###' }
  ])
})

test('AI chat shortcuts avoid Alt+A/Alt+S page conflicts and default summarize triggers', () => {
  assert.deepEqual(effectiveKeymap(false).get('toggleAiChat'), ['Ctrl+Shift+A'])
  assert.deepEqual(effectiveKeymap(true).get('toggleAiChat'), ['Cmd+Shift+A'])
  assert.equal(pageComesFirst('toggleAiChat'), true)
  assert.deepEqual(effectiveKeymap(false).get('summarizePage'), [])
  assert.deepEqual(effectiveKeymap(true).get('summarizePage'), [])
})

test('each window keeps its own AI chat sidebar visibility', () => {
  const state = sampleState('read')
  state.settings.aiChatVisible = true
  const first = viewFromState(state, 'win-1')
  const second = newView('win-2', 'space-1')

  applyView(state, second)
  assert.equal(state.settings.aiChatVisible, false)

  applyView(state, first)
  assert.equal(state.settings.aiChatVisible, true)

  state.settings.aiChatVisible = false
  captureView(state, first)
  assert.equal(stateForView(state, first).settings.aiChatVisible, false)
})
