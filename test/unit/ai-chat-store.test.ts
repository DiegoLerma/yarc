import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AiChatStore, pruneAiChatHistory, type StoredAiThread } from '../../src/main/core/ai-chat-store.ts'
import { AI_CHAT_MAX_THREADS_PER_SPACE } from '../../src/shared/ai-chat.ts'

function sampleThread(id: string, spaceId = 'space-1', updatedAt = 1000, text = 'Answer'): StoredAiThread {
  return {
    id,
    spaceId,
    title: `Thread ${id}`,
    updatedAt,
    provider: 'claude',
    model: 'opus',
    effort: 'medium',
    messages: [{ id: `msg-${id}`, role: 'assistant', text, createdAt: updatedAt }]
  }
}

test('saved chat history stays private on disk, caps each space at 25 threads, and marks interrupted tools on load', async () => {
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
            sharedAccess: true,
            blocks: [{ id: 't1', kind: 'tool', tool: { id: 't1', name: 'read_page', status: 'running' } }]
          }
        ]
      })
    }
    threads.push({ ...sampleThread('empty-thread', 'space-1', 999999), messages: [] })

    store.flushSync(threads)
    if (process.platform !== 'win32') {
      const mode = statSync(join(dir, 'ai-chat-history.json')).mode & 0o777
      assert.equal(mode, 0o600)
    }

    const loaded = await store.loadAsync()
    assert.equal(loaded.length, AI_CHAT_MAX_THREADS_PER_SPACE)
    assert.equal(loaded.some((entry) => entry.id === 'empty-thread'), false)
    assert.equal(loaded[0].id, `thread-${AI_CHAT_MAX_THREADS_PER_SPACE + 2}`)
    assert.equal(loaded[0].messages[0].pending, false)
    assert.equal(loaded[0].messages[0].sharedAccess, true)
    assert.equal(loaded[0].messages[0].blocks?.[0].kind === 'tool' && loaded[0].messages[0].blocks[0].tool.status, 'interrupted')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a malformed entry, corrupt file, or unreadable file never loses good chat history', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yarc-ai-store-'))
  try {
    const store = new AiChatStore(dir)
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

    writeFileSync(join(dir, 'ai-chat-history.json'), '{not valid json')
    const corruptStore = new AiChatStore(dir)
    assert.deepEqual(await corruptStore.loadAsync(), [])
    const backups = readdirSync(dir).filter((name) => name.startsWith('ai-chat-history.json.corrupt-'))
    assert.equal(backups.length, 1)
    corruptStore.flushSync([])
    assert.equal(existsSync(join(dir, 'ai-chat-history.json')), false)

    await corruptStore.flushNow([sampleThread('recovered')])
    corruptStore.flushSync([{ ...sampleThread('recovered'), title: 'Updated after async save' }])
    assert.equal(corruptStore.load()[0]?.title, 'Updated after async save')

    const unreadableDir = mkdtempSync(join(tmpdir(), 'yarc-ai-unreadable-'))
    try {
      const target = join(unreadableDir, 'ai-chat-history.json')
      if (process.platform !== 'win32' && process.getuid?.() !== 0) {
        writeFileSync(target, '{"version":1,"threads":[]}')
        chmodSync(target, 0o000)
        const locked = new AiChatStore(unreadableDir)
        assert.deepEqual(await locked.loadAsync(), [])
        locked.flushSync([sampleThread('ignored')])
        chmodSync(target, 0o600)
        assert.equal(readFileSync(target, 'utf8'), '{"version":1,"threads":[]}')
      } else {
        mkdirSync(target)
        const locked = new AiChatStore(unreadableDir)
        assert.deepEqual(await locked.loadAsync(), [])
        locked.flushSync([sampleThread('ignored')])
        assert.equal(statSync(target).isDirectory(), true)
      }
    } finally {
      rmSync(unreadableDir, { recursive: true, force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('deleting a space or clearing history removes matching saved chats from disk', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yarc-ai-prune-'))
  try {
    const store = new AiChatStore(dir)
    await store.flushNow([
      sampleThread('keep-old', 'space-1', 1000),
      sampleThread('drop-recent', 'space-1', 5000),
      sampleThread('drop-space', 'space-2', 2000)
    ])

    await pruneAiChatHistory(dir, (thread) => thread.spaceId === 'space-2')
    assert.deepEqual(
      (await store.loadAsync()).map((thread) => thread.id),
      ['drop-recent', 'keep-old']
    )

    await pruneAiChatHistory(dir, (thread) => thread.spaceId === 'space-1' && thread.updatedAt >= 3000)
    assert.deepEqual(
      (await store.loadAsync()).map((thread) => thread.id),
      ['keep-old']
    )

    await pruneAiChatHistory(dir, () => true)
    assert.equal(existsSync(join(dir, 'ai-chat-history.json')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
