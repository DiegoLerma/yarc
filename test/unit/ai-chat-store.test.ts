import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  AiChatStore,
  pruneAiChatHistory,
  remapAiChatHistorySpaces,
  type StoredAiThread
} from '../../src/main/core/ai-chat-store.ts'
import { AI_CHAT_MAX_THREADS_PER_SPACE } from '../../src/shared/ai-chat.ts'

function tempDir(ctx: test.TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'yarc-ai-chat-store-'))
  ctx.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeThread(id: string, spaceId: string, updatedAt = 1000, profileId = 'profile-1'): StoredAiThread {
  return {
    id,
    spaceId,
    profileId,
    title: `Thread ${id}`,
    updatedAt,
    provider: 'claude',
    model: 'claude-sonnet-4-6',
    effort: 'medium',
    messages: [{ id: `m-${id}`, role: 'user', text: 'Hello', createdAt: updatedAt }]
  }
}

test('saved chat history persists per Space and profile, caps at 25 threads, marks interrupted tools, and stays owner-only on POSIX', async (ctx) => {
  const dir = tempDir(ctx)
  const store = new AiChatStore(dir)
  const threads: StoredAiThread[] = []
  for (let index = 0; index < AI_CHAT_MAX_THREADS_PER_SPACE + 5; index++) {
    threads.push({
      id: `t-${index}`,
      spaceId: 'space-a',
      profileId: 'profile-1',
      title: `Thread ${index}`,
      updatedAt: 1000 + index,
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      effort: 'medium',
      messages: [
        {
          id: `m-${index}`,
          role: 'assistant',
          text: `Answer ${index}`,
          createdAt: 1000 + index,
          pending: true,
          blocks: [
            { id: `b-${index}`, kind: 'tool', tool: { id: `b-${index}`, name: 'read_page', status: 'running' } },
            {
              id: `t-${index}`,
              kind: 'tool',
              tool: { id: `t-${index}`, name: 'type', status: 'done', input: JSON.stringify({ tab_id: 'tab-1', ref: 2, text: 'secret-value' }) }
            }
          ]
        }
      ]
    })
  }
  threads.push({
    id: 'empty-thread',
    spaceId: 'space-a',
    profileId: 'profile-1',
    title: 'New chat',
    updatedAt: 999999,
    provider: 'claude',
    model: 'claude-sonnet-4-6',
    effort: 'medium',
    messages: []
  })

  await store.flushNow(threads)
  const file = join(dir, 'ai-chat-history.json')
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)

  const loaded = await new AiChatStore(dir).loadAsync()
  assert.equal(loaded.length, AI_CHAT_MAX_THREADS_PER_SPACE)
  assert.equal(loaded[0].profileId, 'profile-1')
  assert.ok(!loaded.some((entry) => entry.id === 'empty-thread'))
  assert.equal(loaded[0].messages[0].pending, false)
  assert.equal(loaded[0].messages[0].interrupted, true)
  assert.equal(loaded[0].messages[0].blocks?.[0].kind, 'tool')
  if (loaded[0].messages[0].blocks?.[0].kind === 'tool') {
    assert.equal(loaded[0].messages[0].blocks[0].tool.status, 'interrupted')
  }
  if (loaded[0].messages[0].blocks?.[1].kind === 'tool') {
    assert.equal(loaded[0].messages[0].blocks[1].tool.input, '{"tab_id":"tab-1","ref":2}')
  }
})

test('a corrupt chat history file is backed up on load and removed cleanly on strict Clear Browsing Data', async (ctx) => {
  const dir = tempDir(ctx)
  const file = join(dir, 'ai-chat-history.json')
  writeFileSync(file, '{not valid json')

  const store = new AiChatStore(dir)
  assert.deepEqual(await store.loadAsync(), [])
  assert.equal(existsSync(file), false)
  const backups = readdirSync(dir).filter((name) => name.startsWith('ai-chat-history.json.corrupt-'))
  assert.equal(backups.length, 1)

  store.flushSync([])
  assert.equal(existsSync(file), false)

  writeFileSync(file, '{still corrupt')
  await pruneAiChatHistory(dir, () => true, { removeBackups: true, strict: true })
  assert.equal(existsSync(file), false)
  assert.equal(readdirSync(dir).filter((name) => name.startsWith('ai-chat-history.json.corrupt-')).length, 0)
})

test('an unreadable chat history file is preserved on normal saves and surfaces an error on strict clear without unhandled rejections', async (ctx) => {
  const dir = tempDir(ctx)
  const file = join(dir, 'ai-chat-history.json')
  // A directory at the file path fails readFile with EISDIR without needing root-sensitive chmod flags.
  mkdirSync(file)
  writeFileSync(join(file, 'marker'), 'preserve')

  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  ctx.after(() => process.off('unhandledRejection', onUnhandled))

  const store = new AiChatStore(dir)
  assert.deepEqual(await store.loadAsync(), [])
  await store.flushNow([makeThread('t1', 'space-a')])
  assert.equal(readFileSync(join(file, 'marker'), 'utf8'), 'preserve')

  await assert.rejects(() => store.flushNow([], { removeBackups: true, strict: true }), /could not be cleared/i)
  await assert.rejects(() => pruneAiChatHistory(dir, () => true, { removeBackups: true, strict: true }))
  await new Promise((resolveWait) => setImmediate(resolveWait))
  assert.deepEqual(unhandled, [])
})

test('concurrent pruning on disk serializes cleanly, removes corrupt backups and abandoned temps when requested, and drops the file when empty', async (ctx) => {
  const dir = tempDir(ctx)
  const file = join(dir, 'ai-chat-history.json')
  const backup = join(dir, 'ai-chat-history.json.corrupt-12345')
  const syncTemp = join(dir, 'ai-chat-history.json.tmp')
  const asyncTemp = join(dir, 'ai-chat-history.json.123.3.tmp')
  writeFileSync(backup, '{corrupt')
  writeFileSync(syncTemp, '{"version":1,"threads":[]}')
  writeFileSync(asyncTemp, '{"version":1,"threads":[]}')
  const store = new AiChatStore(dir)
  await store.flushNow([makeThread('a1', 'space-a', 100), makeThread('b1', 'space-b', 200), makeThread('c1', 'space-c', 500)])

  await Promise.all([
    pruneAiChatHistory(dir, (thread) => thread.spaceId === 'space-a'),
    pruneAiChatHistory(dir, (thread) => thread.spaceId === 'space-b')
  ])
  const afterConcurrent = await new AiChatStore(dir).loadAsync()
  assert.deepEqual(
    afterConcurrent.map((entry) => entry.id),
    ['c1']
  )

  writeFileSync(syncTemp, 'stale-sync')
  writeFileSync(asyncTemp, 'stale-async')
  await pruneAiChatHistory(dir, (thread) => thread.updatedAt >= 300, { removeBackups: true, strict: true })
  assert.equal(existsSync(file), false)
  assert.equal(existsSync(backup), false)
  assert.equal(existsSync(syncTemp), false)
  assert.equal(existsSync(asyncTemp), false)

  // A directory at a temp path fails strict cleanup instead of silently succeeding.
  mkdirSync(asyncTemp)
  await assert.rejects(() => pruneAiChatHistory(dir, () => true, { removeBackups: true, strict: true }))
})

test('linking a Space during sync moves saved chats to the linked Space and profile while keeping other profiles isolated', async (ctx) => {
  const dir = tempDir(ctx)
  const store = new AiChatStore(dir)
  await store.flushNow([
    makeThread('local-chat', 'local-space', 200, 'local-profile'),
    makeThread('isolated-chat', 'local-space', 250, 'previous-profile'),
    makeThread('other-chat', 'other-space', 300, 'local-profile')
  ])

  await remapAiChatHistorySpaces(dir, {
    'local-space': { toSpaceId: 'synced-space', fromProfileId: 'local-profile', toProfileId: 'synced-profile' }
  })
  const loaded = await new AiChatStore(dir).loadAsync()
  assert.deepEqual(
    loaded.map((entry) => [entry.id, entry.spaceId, entry.profileId]),
    [
      ['local-chat', 'synced-space', 'synced-profile'],
      ['isolated-chat', 'synced-space', 'previous-profile'],
      ['other-chat', 'other-space', 'local-profile']
    ]
  )
})
