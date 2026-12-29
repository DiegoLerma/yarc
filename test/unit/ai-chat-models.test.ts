import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, watch, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { isSafeAiChatModelId } from '../../src/shared/ai-chat.ts'
import { CLAUDE_REQUIRED_FLAGS } from '../../src/main/core/ai-chat-claude-protocol.ts'
import {
  loadModelCatalogCache,
  parseClaudeInitModels,
  parseCodexModelList,
  probeClaudeModels,
  probeCodexModels,
  saveModelCatalogCache
} from '../../src/main/core/ai-chat-models.ts'
import { AiChatRunner } from '../../src/main/core/ai-chat-runner.ts'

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
    { value: '--invalid-alias', resolvedModel: 'claude-nova-2-0', displayName: 'Invalid' },
    { value: 'dated', resolvedModel: 'claude-opus-5-20261101', displayName: 'Opus', description: 'Opus 5 · Snapshot', supportsEffort: false },
    { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku', description: 'Haiku 5.5 · Fast' }
  ])
  assert.equal(withUniqueDefault?.models[0]?.id, 'default')
  assert.equal(withUniqueDefault?.models[0]?.label, 'Claude Nova 2.0')
  assert.equal(withUniqueDefault?.models[0]?.hint, 'Preview')
  assert.equal(withUniqueDefault?.models[1]?.label, 'Claude Opus 5')
  assert.deepEqual(withUniqueDefault?.models[1]?.efforts, [])
  assert.equal(withUniqueDefault?.models[2]?.efforts, undefined)

  assert.equal(isSafeAiChatModelId('claude-opus-5-6[1m]'), true)
  assert.equal(isSafeAiChatModelId('--bad-flag'), false)
  assert.equal(isSafeAiChatModelId('bad model with spaces'), false)
})

test('live Codex model lists put the default first, skip hidden or unsafe entries, and keep effort support accurate', () => {
  const parsed = parseCodexModelList([
    {
      id: 'gpt-6.2-sol',
      model: 'gpt-6.2-sol',
      displayName: 'GPT-6.2-Sol',
      description: 'Fast everyday model',
      hidden: false,
      isDefault: false,
      supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }, { reasoningEffort: 'ultra' }]
    },
    {
      id: 'gpt-6.3-astra',
      model: 'gpt-6.3-astra',
      displayName: 'GPT-6.3-Astra',
      description: 'Most capable model',
      hidden: false,
      isDefault: true,
      supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'max' }]
    },
    { id: 'hidden-model', model: 'hidden-model', displayName: 'Hidden', hidden: true },
    { id: '--unsafe-codex', model: '--unsafe-codex', displayName: 'Unsafe', hidden: false, isDefault: true },
    { id: 'no-effort', model: 'no-effort', displayName: 'No Effort', supportedReasoningEfforts: [] }
  ])
  assert.ok(parsed)
  assert.deepEqual(parsed.models, [
    { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', hint: 'Most capable model', efforts: ['low', 'medium', 'max'] },
    { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', hint: 'Fast everyday model', efforts: ['low', 'high'] },
    { id: 'no-effort', label: 'No Effort', efforts: [] }
  ])
  assert.deepEqual(parsed.efforts, ['low', 'medium', 'high', 'max'])
})

test('cached model lists round-trip per provider on disk and recover from corrupt JSON', () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-models-cache-'))
  try {
    const file = join(root, 'ai-chat-models-cache.json')
    assert.deepEqual(loadModelCatalogCache(file), {})
    saveModelCatalogCache(file, {
      claude: {
        fetchedAt: 123456,
        models: [{ id: 'opus', label: 'Claude Opus 5.6', hint: 'Flagship', efforts: ['low', 'high'] }],
        efforts: ['low', 'high']
      },
      codex: {
        fetchedAt: 654321,
        models: [{ id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', hint: 'Most capable', efforts: ['low', 'max'] }],
        efforts: ['low', 'max']
      }
    })
    const loaded = loadModelCatalogCache(file)
    assert.equal(loaded.claude?.fetchedAt, 123456)
    assert.deepEqual(loaded.claude?.models, [{ id: 'opus', label: 'Claude Opus 5.6', hint: 'Flagship', efforts: ['low', 'high'] }])
    assert.equal(loaded.codex?.fetchedAt, 654321)
    assert.deepEqual(loaded.codex?.models, [{ id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', hint: 'Most capable', efforts: ['low', 'max'] }])
    writeFileSync(
      file,
      JSON.stringify({
        fetchedAt: 999,
        models: [{ id: 'opus', label: 'Claude Opus 5.6', efforts: ['low', 'high'] }],
        efforts: ['low', 'high']
      })
    )
    const legacyLoaded = loadModelCatalogCache(file)
    assert.equal(legacyLoaded.claude?.fetchedAt, 999)
    assert.deepEqual(legacyLoaded.claude?.models, [{ id: 'opus', label: 'Claude Opus 5.6', efforts: ['low', 'high'] }])
    writeFileSync(file, '{not valid json')
    assert.deepEqual(loadModelCatalogCache(file), {})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('live model discovery passes verbose and restricted stream flags and cancels cleanly on shutdown', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-models-probe-'))
  try {
    const claudeStub = join(root, 'fake-claude')
    writeFileSync(
      claudeStub,
      `#!/bin/sh
exec "${process.execPath}" -e '
const args = process.argv.slice(1);
for (const required of ["-p", "--verbose", "--restricted", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]) {
  if (!args.includes(required)) process.exit(2);
}
if (args[args.indexOf("--tools") + 1] !== "") process.exit(3);
if (args[args.indexOf("--input-format") + 1] !== "stream-json") process.exit(4);
if (args[args.indexOf("--output-format") + 1] !== "stream-json") process.exit(5);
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

    const slowHelp = join(root, 'slow-help')
    const fullHelp = [
      '  -p, --print  Print',
      ...CLAUDE_REQUIRED_FLAGS.filter((flag) => flag !== '-p').map((flag) => `  ${flag}  Option`)
    ].join('\n')
    writeFileSync(
      slowHelp,
      `#!/bin/sh
exec "${process.execPath}" -e '
if (process.argv.includes("--help")) {
  console.log(${JSON.stringify(fullHelp)});
  process.exit(0);
}
setInterval(() => {}, 1000);
' -- "$@"
`
    )
    chmodSync(slowHelp, 0o755)
    const runner = new AiChatRunner(join(root, 'user-data'))
    const pendingProbe = runner.probeCatalog('claude', slowHelp)
    runner.disposeAll()
    assert.equal(await pendingProbe, undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test(
  'cancelling an active model probe stops it before its timeout',
  { skip: process.platform === 'win32' ? 'POSIX shell stub' : false, timeout: 10_000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'yarc-models-cancel-'))
    try {
      const readyDir = mkdtempSync(join(root, 'active-probe-'))
      const activeProbeStub = join(root, 'active-probe')
      writeFileSync(
        activeProbeStub,
        `#!/bin/sh
exec "${process.execPath}" -e '
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request" && msg.request?.subtype === "initialize") {
    fs.writeFileSync(path.join(${JSON.stringify(readyDir)}, "initialized"), "1");
  }
});
setInterval(() => {}, 1000);
' -- "$@"
`
      )
      chmodSync(activeProbeStub, 0o755)
      let handle: ReturnType<typeof probeClaudeModels> | undefined
      let cancelled = false
      const watcher = watch(readyDir, (_event, filename) => {
        if (filename === 'initialized') {
          watcher.close()
          cancelled = true
          handle?.cancel()
        }
      })
      try {
        // Use a probe timeout far longer than the test timeout so falling through to timeout fails the test.
        handle = probeClaudeModels(activeProbeStub, process.env, root, 60_000)
        assert.equal(await handle.promise, undefined)
        assert.equal(cancelled, true)
      } finally {
        watcher.close()
        handle?.cancel()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)

test(
  'live Codex model discovery uses restricted flags, follows pages, drains stderr, and cancels before timeout',
  { skip: process.platform === 'win32' ? 'POSIX shell stub' : false, timeout: 10_000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'yarc-codex-models-probe-'))
    try {
      const codexStub = join(root, 'fake-codex')
      writeFileSync(
        codexStub,
        `#!/bin/sh
exec "${process.execPath}" -e '
const args = process.argv.slice(1);
if (args[0] !== "app-server" || !args.includes("--stdio")) process.exit(2);
if (!args.includes("approvals_reviewer=\\"user\\"") || !args.includes("web_search=\\"disabled\\"")) process.exit(3);
if (!args.includes("agents.enabled=false") || !args.includes("notify=[]") || !args.includes("project_root_markers=[]") || !args.includes("skills.include_instructions=false")) process.exit(3);
const disabled = [];
for (let i = 0; i < args.length; i++) if (args[i] === "--disable") disabled.push(args[i + 1]);
for (const req of ["shell_tool", "unified_exec", "hooks"]) if (!disabled.includes(req)) process.exit(4);
process.stderr.write("W".repeat(512 * 1024));
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { userAgent: "test" } }));
  } else if (msg.method === "model/list") {
    if (!msg.params?.cursor) {
      console.log(JSON.stringify({
        jsonrpc: "2.0", id: msg.id,
        result: {
          data: [{ id: "gpt-6.2-sol", model: "gpt-6.2-sol", displayName: "GPT-6.2-Sol", hidden: false, isDefault: false, supportedReasoningEfforts: [{ reasoningEffort: "low" }] }],
          nextCursor: "page-2"
        }
      }));
    } else {
      console.log(JSON.stringify({
        jsonrpc: "2.0", id: msg.id,
        result: {
          data: [{ id: "gpt-6.3-astra", model: "gpt-6.3-astra", displayName: "GPT-6.3-Astra", hidden: false, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: "high" }] }],
          nextCursor: null
        }
      }));
    }
  }
});
' -- "$@"
`
      )
      chmodSync(codexStub, 0o755)
      const res = await probeCodexModels(codexStub, process.env, root, ['shell_tool', 'unified_exec', 'hooks'], 5000).promise
      assert.deepEqual(
        res?.models.map((entry) => [entry.id, entry.label]),
        [
          ['gpt-6.3-astra', 'GPT-6.3-Astra'],
          ['gpt-6.2-sol', 'GPT-6.2-Sol']
        ]
      )

      const partialFailStub = join(root, 'partial-fail-codex')
      writeFileSync(
        partialFailStub,
        `#!/bin/sh
exec "${process.execPath}" -e '
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
  else if (msg.method === "model/list") {
    if (!msg.params?.cursor) {
      console.log(JSON.stringify({
        jsonrpc: "2.0", id: msg.id,
        result: { data: [{ id: "gpt-6.2-sol", model: "gpt-6.2-sol", displayName: "GPT-6.2-Sol" }], nextCursor: "page-2" }
      }));
    } else {
      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "page 2 failed" } }));
    }
  }
});
' -- "$@"
`
      )
      chmodSync(partialFailStub, 0o755)
      assert.equal(await probeCodexModels(partialFailStub, process.env, root, ['shell_tool', 'unified_exec', 'hooks'], 5000).promise, undefined)

      const earlyExitStub = join(root, 'early-exit-codex')
      writeFileSync(
        earlyExitStub,
        `#!/bin/sh
exec "${process.execPath}" -e '
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
  else if (msg.method === "model/list") {
    if (!msg.params?.cursor) {
      console.log(JSON.stringify({
        jsonrpc: "2.0", id: msg.id,
        result: { data: [{ id: "gpt-6.2-sol", model: "gpt-6.2-sol", displayName: "GPT-6.2-Sol" }], nextCursor: "page-2" }
      }));
    } else {
      process.exit(3);
    }
  }
});
' -- "$@"
`
      )
      chmodSync(earlyExitStub, 0o755)
      assert.equal(await probeCodexModels(earlyExitStub, process.env, root, ['shell_tool', 'unified_exec', 'hooks'], 5000).promise, undefined)

      const missingDataStub = join(root, 'missing-data-codex')
      writeFileSync(
        missingDataStub,
        `#!/bin/sh
exec "${process.execPath}" -e '
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
  else if (msg.method === "model/list") {
    if (!msg.params?.cursor) {
      console.log(JSON.stringify({
        jsonrpc: "2.0", id: msg.id,
        result: { data: [{ id: "gpt-6.2-sol", model: "gpt-6.2-sol", displayName: "GPT-6.2-Sol" }], nextCursor: "page-2" }
      }));
    } else {
      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { nextCursor: null } }));
    }
  }
});
' -- "$@"
`
      )
      chmodSync(missingDataStub, 0o755)
      assert.equal(await probeCodexModels(missingDataStub, process.env, root, ['shell_tool', 'unified_exec', 'hooks'], 5000).promise, undefined)

      const readyDir = mkdtempSync(join(root, 'codex-cancel-'))
      const hangStub = join(root, 'hang-codex')
      writeFileSync(
        hangStub,
        `#!/bin/sh
exec "${process.execPath}" -e '
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") fs.writeFileSync(path.join(${JSON.stringify(readyDir)}, "ready"), "1");
});
setInterval(() => {}, 1000);
' -- "$@"
`
      )
      chmodSync(hangStub, 0o755)
      let handle: ReturnType<typeof probeCodexModels> | undefined
      let cancelled = false
      const watcher = watch(readyDir, (_event, filename) => {
        if (filename === 'ready') {
          watcher.close()
          cancelled = true
          handle?.cancel()
        }
      })
      try {
        handle = probeCodexModels(hangStub, process.env, root, ['shell_tool', 'unified_exec', 'hooks'], 60_000)
        assert.equal(await handle.promise, undefined)
        assert.equal(cancelled, true)
      } finally {
        watcher.close()
        handle?.cancel()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)
