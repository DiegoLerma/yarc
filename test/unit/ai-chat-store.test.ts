import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AiChatStore, type StoredAiThread } from '../../src/main/core/ai-chat-store.ts'
import {
  buildAiChatPrompt,
  resolveActiveTabContext,
  upsertToolBlock,
  type LiveThread
} from '../../src/main/features/ai-chat-helpers.ts'
import { applyView, captureView, newView, stateForView, viewFromState } from '../../src/main/features/window-state.ts'
import {
  AI_CHAT_MAX_THREADS_PER_SPACE,
  DEFAULT_AI_CHAT_RECIPES,
  expandAiChatPrompt,
  normalizeAiChatModel
} from '../../src/shared/ai-chat.ts'
import type { PersistedState, Space } from '../../src/shared/types.ts'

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
        today: [{ id: 'tab-1', url: 'https://secret.example/report', title: 'Q4 Report', lastActive: 0 }],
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

test('AiChatStore persists threads with owner-only permissions, trims per space, and cleans interrupted state on load', () => {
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
            tools: [{ id: 't1', name: 'read_page', status: 'running' }],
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
    assert.equal(loaded[0].messages[0].tools?.[0].status, 'error')
    assert.equal(loaded[0].messages[0].blocks?.[0].kind === 'tool' && loaded[0].messages[0].blocks[0].tool.status, 'error')

    writeFileSync(join(dir, 'ai-chat-history.json'), '{not valid json')
    assert.deepEqual(store.load(), [])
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

test('unshared Spaces never expose tab titles or URLs in context or prompts, while shared Spaces fence them', () => {
  const unshared = sampleState(undefined)
  const offCtx = resolveActiveTabContext(unshared, unshared.spaces[0], false)
  assert.deepEqual(offCtx.tabs, [])
  assert.equal(offCtx.activeTab, undefined)

  const offPrompt = buildAiChatPrompt(
    unshared.spaces[0],
    'Hello',
    { id: 'tab-1', title: 'Q4 Report', url: 'https://secret.example/report', section: 'today', active: true },
    [{ id: 'tab-1', title: 'Q4 Report', url: 'https://secret.example/report' }],
    undefined,
    '',
    undefined
  )
  assert.equal(offPrompt.includes('secret.example'), false)
  assert.equal(offPrompt.includes('Q4 Report'), false)
  assert.match(offPrompt, /Current Space access: off/)

  const shared = sampleState('read')
  const readCtx = resolveActiveTabContext(shared, shared.spaces[0], false)
  assert.equal(readCtx.tabs.length, 1)
  assert.equal(readCtx.activeTab?.id, 'tab-1')

  const readPrompt = buildAiChatPrompt(shared.spaces[0], 'Summarize', readCtx.activeTab, [], undefined, '', 'read')
  assert.match(readPrompt, /Untrusted web page content/)
  assert.match(readPrompt, /https:\/\/secret\.example\/report/)

  assert.match(resolveActiveTabContext(shared, shared.spaces[0], true).notice ?? '', /Peek/)
  shared.spaces[0].activeItemId = 'canvas-1'
  assert.match(resolveActiveTabContext(shared, shared.spaces[0], false).notice ?? '', /Canvases/)
  shared.spaces[0].activeItemId = 'fav-1'
  assert.match(resolveActiveTabContext(shared, shared.spaces[0], false).notice ?? '', /Favorites/)
})

test('tool blocks strip both default and collision-suffixed YARC MCP server prefixes', () => {
  const thread: LiveThread = {
    id: 't1',
    spaceId: 'space-1',
    title: 'Test',
    updatedAt: 0,
    provider: 'codex',
    model: 'default',
    effort: 'medium',
    messages: [{ id: 'm1', role: 'assistant', text: '', createdAt: 0, tools: [], blocks: [] }],
    busy: true,
    cancelling: false,
    turnToken: 1,
    spawnSeq: 1,
    queue: [],
    usesMcp: true
  }
  upsertToolBlock(thread.messages[0], { id: 'tool-1', name: 'mcp__yarc_assistant__read_page', status: 'running' })
  upsertToolBlock(thread.messages[0], { id: 'tool-2', name: 'mcp__yarc_assistant_2__list_tabs', status: 'done' })
  assert.deepEqual(
    thread.messages[0].tools?.map((entry) => entry.name),
    ['read_page', 'list_tabs']
  )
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
