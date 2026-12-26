import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { isSafeAiChatModelId, normalizeAiChatModel } from '../../src/shared/ai-chat.ts'
import { loadClaudeModelCache, parseClaudeInitModels, probeClaudeModels, saveClaudeModelCache } from '../../src/main/core/ai-chat-models.ts'

test('live Claude model lists keep current versions, strip pricing, skip duplicate defaults, and reject unsafe ids', () => {
  const parsed = parseClaudeInitModels([
    {
      value: 'default',
      resolvedModel: 'claude-opus-5-6',
      displayName: 'Default (recommended)',
      description: 'Use the default model (currently Opus 5.6) · $4/$20 per Mtok',
      supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max']
    },
    {
      value: 'opus',
      resolvedModel: 'claude-opus-5-6',
      displayName: 'Opus',
      description: 'Opus 5.6 · For complex work and everyday tasks · $4/$20 per Mtok',
      supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max']
    },
    {
      value: 'opus[1m]',
      resolvedModel: 'claude-opus-5-6',
      displayName: 'Opus (1M context)',
      description: 'Opus 5.6 with extended context · $4/$20 per Mtok',
      supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max']
    },
    {
      value: 'mythos',
      resolvedModel: 'claude-mythos-1',
      displayName: 'Mythos',
      description: 'Mythos 1 · Frontier research · $15/$75 per Mtok',
      supportedEffortLevels: ['medium', 'high', 'max']
    },
    {
      value: '--unsafe-flag',
      resolvedModel: 'claude-opus-5-6',
      displayName: 'Injected'
    }
  ])
  assert.ok(parsed)
  assert.deepEqual(parsed.models, [
    {
      id: 'opus',
      label: 'Claude Opus 5.6',
      hint: 'For complex work and everyday tasks',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max']
    },
    {
      id: 'opus[1m]',
      label: 'Claude Opus 5.6 (1M context)',
      hint: 'Opus 5.6 with extended context',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max']
    },
    {
      id: 'mythos',
      label: 'Claude Mythos 1',
      hint: 'Frontier research',
      efforts: ['medium', 'high', 'max']
    }
  ])
  assert.deepEqual(parsed.efforts, ['low', 'medium', 'high', 'xhigh', 'max'])

  const withUniqueDefault = parseClaudeInitModels([
    { value: 'default', resolvedModel: 'claude-nova-2-0', displayName: 'Default (recommended)', description: 'Nova 2.0 · Preview · $9/$30 per Mtok' },
    { value: 'dated', resolvedModel: 'claude-opus-5-20261101', displayName: 'Opus', description: 'Opus 5 · Snapshot' },
    { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku', description: 'Haiku 5.5 · Fast' }
  ])
  assert.equal(withUniqueDefault?.models[0]?.id, 'default')
  assert.equal(withUniqueDefault?.models[0]?.label, 'Claude Nova 2.0')
  assert.equal(withUniqueDefault?.models[0]?.hint, 'Preview')
  assert.equal(withUniqueDefault?.models[1]?.label, 'Claude Opus 5')
})

test('model normalization accepts live model catalogs and rejects flag-like or spaced ids', () => {
  const live = [
    { id: 'claude-next-7', label: 'Claude Next 7' },
    { id: 'opus', label: 'Claude Opus 5.6' }
  ]
  assert.equal(normalizeAiChatModel('claude-next-7', live), 'claude-next-7')
  assert.equal(normalizeAiChatModel('missing', live), 'claude-next-7')
  assert.equal(isSafeAiChatModelId('claude-opus-5-6[1m]'), true)
  assert.equal(isSafeAiChatModelId('--bad-flag'), false)
  assert.equal(isSafeAiChatModelId('bad model with spaces'), false)
})

test('cached model lists round-trip on disk and recover from corrupt JSON', () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-models-cache-'))
  try {
    const file = join(root, 'ai-chat-models-cache.json')
    assert.equal(loadClaudeModelCache(file), undefined)
    saveClaudeModelCache(file, {
      fetchedAt: 123456,
      models: [{ id: 'opus', label: 'Claude Opus 5.6', hint: 'Flagship', efforts: ['low', 'high'] }],
      efforts: ['low', 'high']
    })
    const loaded = loadClaudeModelCache(file)
    assert.equal(loaded?.fetchedAt, 123456)
    assert.deepEqual(loaded?.models, [{ id: 'opus', label: 'Claude Opus 5.6', hint: 'Flagship', efforts: ['low', 'high'] }])
    writeFileSync(file, '{not valid json')
    assert.equal(loadClaudeModelCache(file), undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('probing Claude models runs in restricted mode and supports cancellation', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-models-probe-'))
  try {
    const claudeStub = join(root, 'fake-claude')
    writeFileSync(
      claudeStub,
      `#!/bin/sh
exec "${process.execPath}" -e '
const args = process.argv.slice(1);
if (!args.includes("--restricted") || !args.includes("--strict-mcp-config")) process.exit(2);
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request" && msg.request?.subtype === "initialize") {
    console.log(JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: msg.request_id,
        response: {
          models: [
            { value: "opus", resolvedModel: "claude-opus-5-6", displayName: "Opus", description: "Opus 5.6 · Flagship · $4/$20 per Mtok", supportedEffortLevels: ["low", "medium", "high"] },
            { value: "sonnet", resolvedModel: "claude-sonnet-5-6", displayName: "Sonnet", description: "Sonnet 5.6 · Balanced · $2/$10 per Mtok", supportedEffortLevels: ["low", "medium", "high"] }
          ]
        }
      }
    }));
  }
});
' -- "$@"
`
    )
    chmodSync(claudeStub, 0o755)
    const result = await probeClaudeModels(claudeStub, process.env, root, 5000).promise
    assert.deepEqual(
      result?.models.map((entry) => [entry.id, entry.label]),
      [
        ['opus', 'Claude Opus 5.6'],
        ['sonnet', 'Claude Sonnet 5.6']
      ]
    )

    const stallStub = join(root, 'stall')
    writeFileSync(stallStub, `#!/bin/sh\nexec "${process.execPath}" -e "setInterval(() => {}, 1000)"\n`)
    chmodSync(stallStub, 0o755)
    const handle = probeClaudeModels(stallStub, process.env, root, 5000)
    handle.cancel()
    assert.equal(await handle.promise, undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
