import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyView, captureView, newView, stateForView, viewFromState } from '../../src/main/features/window-state.ts'
import { DEFAULT_AI_CHAT_RECIPES, expandAiChatPrompt, normalizeAiChatModel } from '../../src/shared/ai-chat.ts'
import { effectiveKeymap, pageComesFirst } from '../../src/shared/keymap.ts'
import type { PersistedState } from '../../src/shared/types.ts'
import { parseMarkdownBlocks } from '../../src/renderer/src/ai-chat-format.ts'

test('slash recipes expand locally and prompts sent to an assistant never begin with a slash', () => {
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

test('markdown replies keep numbered list offsets, headings, tables, and incomplete streaming lines', () => {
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

  assert.deepEqual(parseMarkdownBlocks('### '), [{ kind: 'paragraph', text: '###' }])
  assert.deepEqual(parseMarkdownBlocks('### Heading\r\nBody line\r\n### \r\n'), [
    { kind: 'heading', level: 3, text: 'Heading' },
    { kind: 'paragraph', text: 'Body line' },
    { kind: 'paragraph', text: '###' }
  ])
})

test('AI chat shortcuts avoid page editing conflicts and leave summarize unbound by default', () => {
  assert.deepEqual(effectiveKeymap(false).get('toggleAiChat'), ['Ctrl+Shift+A'])
  assert.deepEqual(effectiveKeymap(true).get('toggleAiChat'), ['Cmd+Shift+A'])
  assert.equal(pageComesFirst('toggleAiChat'), true)
  assert.deepEqual(effectiveKeymap(false).get('summarizePage'), [])
  assert.deepEqual(effectiveKeymap(true).get('summarizePage'), [])
})

test('each browser window remembers its own AI chat sidebar visibility', () => {
  const state: PersistedState = {
    version: 1,
    profiles: [{ id: 'p1', name: 'Default', favorites: [] }],
    spaces: [{ id: 'space-1', name: 'Work', color: '#4f46e5', profileId: 'p1', pinned: [], today: [], splits: [] }],
    activeSpaceId: 'space-1',
    settings: { sidebarVisible: true, aiChatVisible: true } as PersistedState['settings'],
    archive: [],
    littleArc: { profileByHost: {} },
    windows: []
  }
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
