import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { BlockStreamRedactor, redactSecretToken, redactStderrTail } from '../../src/shared/ai-chat.ts'
import {
  CLAUDE_MCP_SERVER_NAME,
  CLAUDE_REQUIRED_FLAGS,
  claudeArgs,
  isAllowedYarcTool,
  parseClaudeStreamEvents,
  spawnClaudeProcess,
  unexpectedInitTools,
  validateClaudeHelp
} from '../../src/main/core/ai-chat-claude.ts'
import { AiChatRunner } from '../../src/main/core/ai-chat-runner.ts'

test('Claude always launches in restricted browser-only mode and refuses unsafe model identifiers', () => {
  const args = claudeArgs({ effort: 'high', model: 'opus', instructions: 'Focus on the current tab.' }, '{"mcpServers":{}}')
  assert.ok(args.includes('--restricted'))
  assert.equal(args[args.indexOf('--tools') + 1], '')
  assert.ok(args.includes('--strict-mcp-config'))
  assert.ok(args.includes('--disable-slash-commands'))
  assert.ok(args.includes('--no-session-persistence'))
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'manual')
  assert.equal(args[args.indexOf('--permission-prompts') + 1], 'none')
  assert.equal(args.includes('--permission-prompt-tool'), false)
  assert.equal(args[args.indexOf('--allowedTools') + 1], `mcp__${CLAUDE_MCP_SERVER_NAME}__*`)
  assert.equal(args[args.indexOf('--model') + 1], 'opus')
  assert.equal(args[args.indexOf('--effort') + 1], 'high')
  assert.equal(args[args.indexOf('--append-system-prompt') + 1], 'Focus on the current tab.')

  const withoutMcp = claudeArgs({ effort: 'medium', model: 'default' })
  assert.equal(withoutMcp.includes('--mcp-config'), false)
  assert.equal(withoutMcp.includes('--allowedTools'), false)
  assert.equal(withoutMcp.includes('--model'), false)

  assert.throws(() => claudeArgs({ effort: 'medium', model: '--dangerously-skip-permissions' }), /invalid/i)
})

test('pre-flight flag verification accepts complete help output and names any missing isolation flags', () => {
  const fullHelp = CLAUDE_REQUIRED_FLAGS.map((flag) => `  ${flag} <val>  description`).join('\n')
  assert.deepEqual(validateClaudeHelp(fullHelp), [])

  const oldHelp = CLAUDE_REQUIRED_FLAGS.filter((flag) => flag !== '--restricted' && flag !== '--strict-mcp-config')
    .map((flag) => `  ${flag}  description`)
    .join('\n')
  assert.deepEqual(validateClaudeHelp(oldHelp), ['--restricted', '--strict-mcp-config'])
})

test('stream parsing checks the YARC tool allowlist, handles parallel tool results, and redacts secrets across chunks', () => {
  assert.equal(isAllowedYarcTool(`mcp__${CLAUDE_MCP_SERVER_NAME}__read_page`), true)
  assert.equal(isAllowedYarcTool('mcp__yarc__read_page'), false)
  assert.equal(isAllowedYarcTool('Bash'), false)
  assert.deepEqual(unexpectedInitTools([`mcp__${CLAUDE_MCP_SERVER_NAME}__read_page`, 'Bash', 'Read'], true), ['Bash', 'Read'])
  assert.deepEqual(unexpectedInitTools([`mcp__${CLAUDE_MCP_SERVER_NAME}__read_page`], false), [`mcp__${CLAUDE_MCP_SERVER_NAME}__read_page`])
  assert.deepEqual(unexpectedInitTools(undefined, true), ['<missing-tool-list>'])

  const delta = parseClaudeStreamEvents(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } } }))[0]
  assert.deepEqual(delta, { kind: 'delta', text: 'Hello', index: 0 })

  const thinking = parseClaudeStreamEvents(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'thinking_delta', thinking: 'Checking…' } } }))[0]
  assert.deepEqual(thinking, { kind: 'thinking', text: 'Checking…', index: 1 })

  const done = parseClaudeStreamEvents(JSON.stringify({ type: 'result', is_error: false, duration_ms: 900, usage: { input_tokens: 40, output_tokens: 12 }, result: 'OK' }))[0]
  assert.equal(done.kind, 'done')
  assert.deepEqual(done.usage, { durationMs: 900, inputTokens: 40, outputTokens: 12 })

  const parallel = parseClaudeStreamEvents(
    JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'tool-1', content: 'Bearer secret-abc-123' },
          { type: 'tool_result', tool_use_id: 'tool-2', is_error: true, content: [{ type: 'text', text: 'Timeout' }] }
        ]
      }
    }),
    'secret-abc-123'
  )
  assert.deepEqual(parallel, [
    { kind: 'toolResult', toolId: 'tool-1', isError: false, toolOutput: 'Bearer [redacted]' },
    { kind: 'toolResult', toolId: 'tool-2', isError: true, toolOutput: 'Timeout' }
  ])

  const redactor = new BlockStreamRedactor('ephemeral-tok-999')
  const parts = [
    redactor.push('b1', 'Header: Bea'),
    redactor.push('b1', 'rer ephem'),
    redactor.push('b1', 'eral-tok-999 done'),
    redactor.flush('b1')
  ]
  assert.equal(parts.join(''), 'Header: Bearer [redacted] done')
  assert.equal(redactSecretToken('tok=ephemeral-tok-999', 'ephemeral-tok-999'), 'tok=[redacted]')
  assert.equal(redactStderrTail('split-line-secret\nreal error Bearer tok123', true, 'tok123'), 'real error Bearer [redacted]')
})

test('a run aborts immediately if Claude loads unexpected tools or skips the init check', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-claude-isolation-'))
  try {
    const badToolsStub = join(root, 'bad-tools')
    writeFileSync(
      badToolsStub,
      `#!/bin/sh
exec "${process.execPath}" -e '
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", () => {
  console.log(JSON.stringify({ type: "system", subtype: "init", tools: ["Bash", "mcp__${CLAUDE_MCP_SERVER_NAME}__read_page"] }));
});
'
`
    )
    chmodSync(badToolsStub, 0o755)
    const badExit = await new Promise<string | undefined>((resolve) => {
      const proc = spawnClaudeProcess(
        { binary: badToolsStub, cwd: root, env: process.env, model: 'default', effort: 'medium', mcp: { url: 'http://127.0.0.1:9/mcp', token: 'tok-1' } },
        { onDelta: () => {}, onThinking: () => {}, onTool: () => {}, onDone: () => {}, onError: () => {}, onExit: resolve }
      )
      proc.send('hello')
    })
    assert.match(badExit ?? '', /unexpected tools.*Bash/i)

    const noInitStub = join(root, 'no-init')
    writeFileSync(
      noInitStub,
      `#!/bin/sh
exec "${process.execPath}" -e '
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", () => {
  console.log(JSON.stringify({ type: "result", is_error: false, result: "leaked" }));
});
'
`
    )
    chmodSync(noInitStub, 0o755)
    let leaked = ''
    const noInitExit = await new Promise<string | undefined>((resolve) => {
      const proc = spawnClaudeProcess(
        { binary: noInitStub, cwd: root, env: process.env, model: 'default', effort: 'medium' },
        {
          onDelta: (chunk) => {
            leaked += chunk
          },
          onThinking: () => {},
          onTool: () => {},
          onDone: () => {},
          onError: () => {},
          onExit: resolve
        }
      )
      proc.send('hello')
    })
    assert.equal(leaked, '')
    assert.match(noInitExit ?? '', /without a valid init event/i)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('browser-only control requests allow only correlated YARC tools and deny everything else', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-claude-ctrl-'))
  try {
    const stub = join(root, 'fake-claude-ctrl')
    writeFileSync(
      stub,
      `#!/bin/sh
exec "${process.execPath}" -e '
const readline = require("node:readline");
const replies = [];
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "user") {
    console.log(JSON.stringify({ type: "system", subtype: "init", tools: ["mcp__${CLAUDE_MCP_SERVER_NAME}__read_page"] }));
    console.log(JSON.stringify({ type: "control_request", request_id: "unseen", request: { subtype: "can_use_tool", tool_use_id: "tu-missing", tool_name: "mcp__${CLAUDE_MCP_SERVER_NAME}__read_page", input: {} } }));
    console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "tu-yarc", name: "mcp__${CLAUDE_MCP_SERVER_NAME}__read_page" } } }));
    console.log(JSON.stringify({ type: "control_request", request_id: "yarc-ok", request: { subtype: "can_use_tool", tool_use_id: "tu-yarc", tool_name: "mcp__${CLAUDE_MCP_SERVER_NAME}__read_page", input: { tab_id: "t1" } } }));
    console.log(JSON.stringify({ type: "control_request", request_id: "yarc-dup", request: { subtype: "can_use_tool", tool_use_id: "tu-yarc", tool_name: "mcp__${CLAUDE_MCP_SERVER_NAME}__read_page", input: { tab_id: "t1" } } }));
    console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu-bash", name: "Bash" } } }));
    console.log(JSON.stringify({ type: "control_request", request_id: "bash-no", request: { subtype: "can_use_tool", tool_use_id: "tu-bash", tool_name: "Bash", input: { command: "id" } } }));
  } else if (msg.type === "control_response") {
    replies.push(msg.response.request_id + ":" + msg.response.response.behavior);
    if (replies.length === 4) {
      console.log(JSON.stringify({ type: "result", is_error: false, result: replies.join(",") }));
      process.exit(0);
    }
  }
});
'
`
    )
    chmodSync(stub, 0o755)
    let resultText = ''
    await new Promise<void>((resolve, reject) => {
      const proc = spawnClaudeProcess(
        { binary: stub, cwd: root, env: process.env, model: 'default', effort: 'medium', mcp: { url: 'http://127.0.0.1:9/mcp', token: 'secret-tok' } },
        {
          onDelta: (chunk) => {
            resultText += chunk
          },
          onThinking: () => {},
          onTool: () => {},
          onDone: () => resolve(),
          onError: (err) => reject(new Error(err)),
          onExit: () => {}
        }
      )
      proc.send('inspect page')
    })
    assert.equal(resultText, 'unseen:deny,yarc-ok:allow,yarc-dup:deny,bash-no:deny')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('runner checks required flags before starting, announces the binary path once, and surfaces auth guidance', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-claude-runner-'))
  try {
    const oldStub = join(root, 'old-claude')
    writeFileSync(oldStub, '#!/bin/sh\necho "Usage: claude --tools"\nexit 0\n')
    chmodSync(oldStub, 0o755)

    const runner = new AiChatRunner(join(root, 'user-data'))
    const notices: string[] = []
    const missingExit = await new Promise<string | undefined>((resolve) => {
      runner.spawn(
        { binary: oldStub, model: 'default', effort: 'medium' },
        {
          onDelta: () => {},
          onThinking: () => {},
          onTool: () => {},
          onNotice: (msg) => notices.push(msg),
          onDone: () => {},
          onError: () => {},
          onExit: resolve
        }
      )
    })
    assert.equal(notices.length, 1)
    assert.match(notices[0], new RegExp(oldStub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.match(missingExit ?? '', /--restricted/)
    assert.match(missingExit ?? '', /Update Claude Code/i)

    const authStub = join(root, 'auth-claude')
    const fullHelp = CLAUDE_REQUIRED_FLAGS.join(' ')
    writeFileSync(authStub, `#!/bin/sh\nif [ "$1" = "--help" ]; then echo "${fullHelp}"; exit 0; fi\necho "Please log in to continue" >&2\nexit 1\n`)
    chmodSync(authStub, 0o755)
    const authExit = await new Promise<string | undefined>((resolve) => {
      runner.spawn(
        { binary: authStub, model: 'default', effort: 'medium' },
        { onDelta: () => {}, onThinking: () => {}, onTool: () => {}, onDone: () => {}, onError: () => {}, onExit: resolve }
      )
    })
    assert.match(authExit ?? '', /claude auth login/i)
    assert.match(authExit ?? '', /API key or cloud provider/i)
    runner.disposeAll()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a stalled child that closes stdin is torn down cleanly and reports one exit error', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-claude-epipe-'))
  try {
    const stub = join(root, 'epipe-claude')
    writeFileSync(
      stub,
      `#!/bin/sh\nexec "${process.execPath}" -e "const fs=require('node:fs');try{fs.closeSync(0)}catch{};setInterval(()=>{},1000)"\n`
    )
    chmodSync(stub, 0o755)
    let exitCount = 0
    let exitMessage: string | undefined
    await new Promise<void>((resolve) => {
      const proc = spawnClaudeProcess(
        { binary: stub, cwd: root, env: process.env, model: 'default', effort: 'medium' },
        {
          onDelta: () => {},
          onThinking: () => {},
          onTool: () => {},
          onDone: () => {},
          onError: () => {},
          onExit: (msg) => {
            exitCount++
            exitMessage = msg
            resolve()
          }
        }
      )
      setTimeout(() => proc.send('x'.repeat(256 * 1024)), 80)
    })
    assert.equal(exitCount, 1)
    assert.match(exitMessage ?? '', /Failed to communicate with Claude Code/i)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
