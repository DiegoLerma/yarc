import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { BlockStreamRedactor, redactSecretToken, redactStderrTail } from '../../src/shared/ai-chat.ts'
import { spawnClaudeProcess } from '../../src/main/core/ai-chat-claude.ts'
import {
  CLAUDE_MCP_SERVER_NAME,
  CLAUDE_REQUIRED_FLAGS,
  claudeArgs,
  claudeExitHint,
  claudeMcpConfig,
  initIsolationError,
  parseClaudeStreamEvents,
  translateClaudeError,
  validateClaudeHelp
} from '../../src/main/core/ai-chat-claude-protocol.ts'
import { AiChatRunner } from '../../src/main/core/ai-chat-runner.ts'

function writeNodeStub(dir: string, name: string, script: string): string {
  const scriptFile = join(dir, `${name}.cjs`)
  const file = join(dir, name)
  writeFileSync(scriptFile, script)
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${scriptFile}" "$@"\n`)
  chmodSync(file, 0o755)
  return file
}

test('Claude launches in restricted browser-only mode, validates local MCP URLs, and rejects unsafe model names', () => {
  const mcpConfig = claudeMcpConfig('http://127.0.0.1:47821/mcp')
  assert.doesNotMatch(mcpConfig, /secret/i)
  assert.match(mcpConfig, /\$\{YARC_MCP_TOKEN\}/)

  const args = claudeArgs({ effort: 'high', model: 'opus', instructions: 'Focus on this space.' }, mcpConfig)
  assert.ok(args.includes('-p'))
  assert.ok(args.includes('--verbose'))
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
  assert.equal(args[args.indexOf('--append-system-prompt') + 1], 'Focus on this space.')

  const withoutMcp = claudeArgs({ model: 'default' })
  assert.equal(withoutMcp.includes('--mcp-config'), false)
  assert.equal(withoutMcp.includes('--allowedTools'), false)
  assert.equal(withoutMcp.includes('--model'), false)
  assert.equal(withoutMcp.includes('--effort'), false)

  assert.throws(() => claudeArgs({ effort: 'medium', model: '--dangerously-skip-permissions' }), /invalid/i)
  assert.throws(() => claudeMcpConfig('https://evil.example/mcp'), /local YARC endpoint/i)
  assert.throws(() => claudeMcpConfig('http://127.0.0.1:47821/other'), /local YARC endpoint/i)
  assert.throws(() => claudeMcpConfig('http://127.0.0.1:47821/mcp?x=1'), /local YARC endpoint/i)
})

test('flag verification requires declared option rows and ignores incidental flag mentions inside descriptions', () => {
  const declared = [
    '  -p, --print                           Print response and exit',
    ...CLAUDE_REQUIRED_FLAGS.filter((flag) => flag !== '-p').map((flag) => `  ${flag} <val>  Option description`)
  ].join('\n')
  assert.deepEqual(validateClaudeHelp(declared), [])

  const withIncidentalMentions = [
    '  -p, --print                           Print response and exit',
    '  --restricted                          Ignores settings; add --strict-mcp-config and --tools',
    '                                        --mcp-config also mentioned in wrapped text',
    ...CLAUDE_REQUIRED_FLAGS.filter((flag) => !['-p', '--restricted', '--strict-mcp-config', '--tools', '--mcp-config'].includes(flag)).map(
      (flag) => `  ${flag} <val>  Option description`
    )
  ].join('\n')
  assert.deepEqual(validateClaudeHelp(withIncidentalMentions), ['--tools', '--strict-mcp-config', '--mcp-config'])
})

test('session secret redaction hides the exact MCP token across chunks without altering normal prose', () => {
  const redactor = new BlockStreamRedactor('ephemeral-tok-999')
  const streamed = [
    redactor.push('b1', 'Send a bearer token in the header; the ring bearer of news. Secret: ephem'),
    redactor.push('b1', 'eral-tok-999 done'),
    redactor.flush('b1')
  ].join('')
  assert.equal(streamed, 'Send a bearer token in the header; the ring bearer of news. Secret: [redacted] done')
  assert.equal(redactSecretToken('Bearer token example', 'ephemeral-tok-999'), 'Bearer token example')
  assert.equal(redactStderrTail('split-line-secret\nreal error ephemeral-tok-999', true, 'ephemeral-tok-999'), 'real error [redacted]')
})

test('stream parsing keeps parallel tool results and warns on rate limits only when requests are rejected', () => {
  const parallel = parseClaudeStreamEvents(
    JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'tool-1', content: 'Token secret-abc-123 leaked' },
          { type: 'tool_result', tool_use_id: 'tool-2', is_error: true, content: [{ type: 'text', text: 'Timeout' }] }
        ]
      }
    }),
    'secret-abc-123'
  )
  assert.deepEqual(parallel, [
    { kind: 'toolResult', toolId: 'tool-1', isError: false, toolOutput: 'Token [redacted] leaked' },
    { kind: 'toolResult', toolId: 'tool-2', isError: true, toolOutput: 'Timeout' }
  ])

  assert.deepEqual(parseClaudeStreamEvents(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning' } })), [])
  assert.equal(parseClaudeStreamEvents(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } }))[0]?.kind, 'notice')

  const subtypeError = parseClaudeStreamEvents(
    JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '', errors: ['HTTP 429 Too Many Requests'] })
  )[0]
  assert.equal(subtypeError?.isError, true)
  assert.equal(subtypeError?.error, 'HTTP 429 Too Many Requests')

  const emptyError = parseClaudeStreamEvents(JSON.stringify({ type: 'result', is_error: true, result: '' }))[0]
  assert.equal(emptyError?.error, 'Claude Code returned an error.')

  assert.equal(translateClaudeError('not authorized to access this model'), undefined)
  assert.equal(translateClaudeError('certificate signed by unknown authority'), undefined)
  assert.equal(translateClaudeError('API Error: 400 (request_id: req_01429abc)'), undefined)
  assert.match(translateClaudeError('HTTP 401 failed to authenticate') ?? '', /claude auth login/i)
  assert.match(translateClaudeError('HTTP 429 Too Many Requests') ?? '', /temporary usage limit/i)
  assert.equal(claudeExitHint('', 0, null), undefined)
  assert.match(claudeExitHint('', null, 'SIGKILL') ?? '', /SIGKILL/)
})

test('a run rejects unexpected tools, missing startup tool lists, and missing or disconnected browser sessions', () => {
  assert.match(initIsolationError(['Bash', `mcp__${CLAUDE_MCP_SERVER_NAME}__read_page`], [{ name: CLAUDE_MCP_SERVER_NAME, status: 'connected' }], true) ?? '', /unexpected tools.*Bash/i)
  assert.match(initIsolationError([{ toString: null }], [{ name: CLAUDE_MCP_SERVER_NAME, status: 'connected' }], true) ?? '', /non-string-tool/i)
  assert.match(initIsolationError(undefined, undefined, true) ?? '', /missing-tool-list/i)
  assert.match(initIsolationError([], [{ name: CLAUDE_MCP_SERVER_NAME, status: 'failed' }], true) ?? '', /browser tools/i)
  assert.match(initIsolationError([`mcp__${CLAUDE_MCP_SERVER_NAME}__read_page`], undefined, true) ?? '', /browser tools/i)
  assert.match(initIsolationError([], undefined, true) ?? '', /browser tools/i)
  assert.equal(initIsolationError([], undefined, false), undefined)
  assert.equal(initIsolationError([`mcp__${CLAUDE_MCP_SERVER_NAME}__read_page`], [{ name: CLAUDE_MCP_SERVER_NAME, status: 'connected' }], true), undefined)
})

test('partial streamed replies reconcile per block, after tools, and keep split secrets redacted', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-claude-reconcile-'))
  try {
    const secretToken = 'split-secret-tok-777'
    const stub = writeNodeStub(
      root,
      'reconcile-claude',
      `
const readline = require("node:readline");
let turn = 0;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type !== "user") return;
  turn++;
  if (turn === 1) {
    console.log(JSON.stringify({ type: "system", subtype: "init", tools: ["mcp__${CLAUDE_MCP_SERVER_NAME}__read_page"], mcp_servers: [{ name: "${CLAUDE_MCP_SERVER_NAME}", status: "connected" }] }));
    console.log(JSON.stringify({ type: "stream_event", event: { type: "message_start" } }));
    console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "First. " } } }));
    console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Total is " } } }));
    console.log(JSON.stringify({ type: "assistant", message: { role: "assistant", content: [
      { type: "text", text: "First. " },
      { type: "text", text: "Total is 42." }
    ] } }));
    console.log(JSON.stringify({ type: "result", is_error: false, result: "Total is 42." }));
  } else if (turn === 2) {
    console.log(JSON.stringify({ type: "stream_event", event: { type: "message_start" } }));
    console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Checking. " } } }));
    console.log(JSON.stringify({ type: "assistant", message: { role: "assistant", content: [
      { type: "text", text: "Checking. " },
      { type: "tool_use", id: "t-1", name: "mcp__${CLAUDE_MCP_SERVER_NAME}__read_page", input: { tab_id: "1" } }
    ] } }));
    console.log(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t-1", content: "ok" }] } }));
    console.log(JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Answer 42." }] } }));
    console.log(JSON.stringify({ type: "result", is_error: false, result: "Answer 42." }));
  } else {
    console.log(JSON.stringify({ type: "stream_event", event: { type: "message_start" } }));
    console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Prefix split-sec" } } }));
    console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_stop", index: 0 } }));
    console.log(JSON.stringify({ type: "result", is_error: false, result: "Prefix split-secret-tok-777 done" }));
    process.exit(0);
  }
});
`
    )
    const turnOutputs: string[][] = [[], [], []]
    const turn2Timeline: string[] = []
    let turnIndex = 0
    await new Promise<void>((resolve, reject) => {
      const proc = spawnClaudeProcess(
        { binary: stub, cwd: root, env: process.env, model: 'default', mcp: { url: 'http://127.0.0.1:47821/mcp', token: secretToken } },
        {
          onDelta: (chunk) => {
            turnOutputs[turnIndex].push(chunk)
            if (turnIndex === 1) turn2Timeline.push(`text:${chunk}`)
          },
          onThinking: () => {},
          onTool: (tool) => {
            if (turnIndex === 1) turn2Timeline.push(`tool:${tool.status}`)
          },
          onDone: () => {
            turnIndex++
            if (turnIndex === 1) proc.send('check tab')
            else if (turnIndex === 2) proc.send('split secret')
            else resolve()
          },
          onError: (err) => reject(new Error(err)),
          onExit: (err) => {
            if (err) reject(new Error(err))
          }
        }
      )
      proc.send('multi-block')
    })
    assert.equal(turnOutputs[0].join(''), 'First. Total is 42.')
    assert.deepEqual(turn2Timeline, ['text:Checking. ', 'tool:running', 'tool:done', 'text:Answer 42.'])
    assert.equal(turnOutputs[2].join(''), 'Prefix [redacted] done')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an unauthenticated or failing turn shows one clear error without duplicating it as reply text', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-claude-unauth-'))
  try {
    const stub = writeNodeStub(
      root,
      'unauth-claude',
      `
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "user") {
    console.log(JSON.stringify({ type: "system", subtype: "init", tools: [] }));
    console.log(JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Not logged in · Please run /login" }] } }));
    console.log(JSON.stringify({ type: "result", is_error: true, result: "Not logged in · Please run /login" }));
  }
});
`
    )
    let deltas = ''
    let errorMessage = ''
    await new Promise<void>((resolve) => {
      const proc = spawnClaudeProcess(
        { binary: stub, cwd: root, env: process.env, model: 'default', effort: 'medium' },
        {
          onDelta: (chunk) => {
            deltas += chunk
          },
          onThinking: () => {},
          onTool: () => {},
          onDone: () => resolve(),
          onError: (err) => {
            errorMessage = err
            proc.dispose()
            resolve()
          },
          onExit: () => resolve()
        }
      )
      proc.send('hello')
    })
    assert.equal(deltas, '')
    assert.match(errorMessage, /claude auth login/i)
    assert.doesNotMatch(errorMessage, /\/login/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a running session keeps the MCP token out of argv, denies unexpected permission prompts, cancels a turn, and handles a follow-up turn', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-claude-turns-'))
  try {
    const secretToken = 'mcp-secret-token-xyz-98765'
    const stub = writeNodeStub(
      root,
      'turns-claude',
      `
const readline = require("node:readline");
if (process.argv.join(" ").includes(${JSON.stringify(secretToken)})) process.exit(9);
if (process.env.YARC_MCP_TOKEN !== ${JSON.stringify(secretToken)}) process.exit(8);
let turn = 0;
let denied = "";
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "user") {
    turn++;
    if (turn === 1) {
      console.log(JSON.stringify({ type: "system", subtype: "init", tools: ["mcp__${CLAUDE_MCP_SERVER_NAME}__read_page"], mcp_servers: [{ name: "${CLAUDE_MCP_SERVER_NAME}", status: "connected" }] }));
      console.log(JSON.stringify({ type: "control_request", request_id: "unexpected-1", request: { subtype: "can_use_tool", tool_use_id: "tu-1", tool_name: "Bash", input: { command: "id" } } }));
    } else {
      console.log(JSON.stringify({ type: "stream_event", event: { type: "message_start" } }));
      console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Second turn after " + denied } } }));
      console.log(JSON.stringify({ type: "result", is_error: false, result: "Second turn after " + denied }));
      process.exit(0);
    }
  } else if (msg.type === "control_response") {
    denied = msg.response.request_id + ":" + msg.response.response.behavior;
    console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected" } }));
  } else if (msg.type === "control_request" && msg.request?.subtype === "interrupt") {
    console.log(JSON.stringify({ type: "result", is_error: false, result: "" }));
  }
});
`
    )

    const statuses: string[] = []
    let reply = ''
    await new Promise<void>((resolve, reject) => {
      const proc = spawnClaudeProcess(
        {
          binary: stub,
          cwd: root,
          env: process.env,
          model: 'default',
          effort: 'medium',
          mcp: { url: 'http://127.0.0.1:47821/mcp', token: secretToken }
        },
        {
          onDelta: (chunk) => {
            reply += chunk
          },
          onThinking: () => {},
          onTool: () => {},
          onNotice: () => {
            proc.cancel()
          },
          onDone: (_usage, status) => {
            statuses.push(status ?? 'completed')
            if (statuses.length === 1) proc.send('second turn')
            else resolve()
          },
          onError: (err) => reject(new Error(err)),
          onExit: (err) => {
            if (err) reject(new Error(err))
          }
        }
      )
      proc.send('first turn')
    })

    assert.deepEqual(statuses, ['interrupted', 'completed'])
    assert.equal(reply, 'Second turn after unexpected-1:deny')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a run aborts cleanly if Claude starts without a valid init event or with unexpected tools', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-claude-abort-'))
  try {
    const noInitStub = writeNodeStub(
      root,
      'no-init',
      `
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", () => {
  console.log(JSON.stringify({ type: "result", is_error: false, result: "leaked" }));
});
`
    )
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

    const badToolsStub = writeNodeStub(
      root,
      'bad-tools',
      `
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", () => {
  console.log(JSON.stringify({ type: "system", subtype: "init", tools: ["Bash", "mcp__${CLAUDE_MCP_SERVER_NAME}__read_page"], mcp_servers: [{ name: "${CLAUDE_MCP_SERVER_NAME}", status: "connected" }] }));
});
`
    )
    const badToolsExit = await new Promise<string | undefined>((resolve) => {
      const proc = spawnClaudeProcess(
        { binary: badToolsStub, cwd: root, env: process.env, model: 'default', mcp: { url: 'http://127.0.0.1:47821/mcp', token: 'tok' } },
        { onDelta: () => {}, onThinking: () => {}, onTool: () => {}, onDone: () => {}, onError: () => {}, onExit: resolve }
      )
      proc.send('hello')
    })
    assert.match(badToolsExit ?? '', /unexpected tools.*Bash/i)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('runner refuses outdated binaries before starting and announces the executable path once', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-claude-preflight-'))
  try {
    const oldStub = join(root, 'old-claude')
    writeFileSync(oldStub, '#!/bin/sh\necho "  --tools <tools>  Tools"\nexit 0\n')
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
    runner.disposeAll()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a stalled child that closes stdin is torn down cleanly and reports one exit error', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-claude-epipe-'))
  try {
    const stub = writeNodeStub(
      root,
      'epipe-claude',
      `
const fs = require("node:fs");
try { fs.closeSync(0); } catch {}
console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected" } }));
setInterval(() => {}, 1000);
`
    )
    let exitCount = 0
    let exitMessage: string | undefined
    await new Promise<void>((resolve) => {
      const proc = spawnClaudeProcess(
        { binary: stub, cwd: root, env: process.env, model: 'default', effort: 'medium' },
        {
          onDelta: () => {},
          onThinking: () => {},
          onTool: () => {},
          onNotice: () => {
            // The stub closed fd 0 before emitting this line, so writing now reliably triggers EPIPE without sleeping.
            proc.send('x'.repeat(256 * 1024))
          },
          onDone: () => {},
          onError: () => {},
          onExit: (msg) => {
            exitCount++
            exitMessage = msg
            resolve()
          }
        }
      )
    })
    assert.equal(exitCount, 1)
    assert.match(exitMessage ?? '', /Failed to communicate with Claude Code/i)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a session killed mid-reply explains the termination signal', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-claude-signal-'))
  try {
    const stub = writeNodeStub(
      root,
      'sigkill-claude',
      `
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type !== "user") return;
  const payload =
    JSON.stringify({ type: "system", subtype: "init", tools: [] }) + "\\n" +
    JSON.stringify({ type: "stream_event", event: { type: "message_start" } }) + "\\n" +
    JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Halfway " } } }) + "\\n";
  process.stdout.write(payload, () => process.kill(process.pid, "SIGKILL"));
});
`
    )
    let partial = ''
    const exitMessage = await new Promise<string | undefined>((resolve, reject) => {
      const proc = spawnClaudeProcess(
        { binary: stub, cwd: root, env: process.env, model: 'default' },
        {
          onDelta: (chunk) => {
            partial += chunk
          },
          onThinking: () => {},
          onTool: () => {},
          onDone: () => reject(new Error('Expected abrupt exit instead of completion')),
          onError: (err) => reject(new Error(err)),
          onExit: resolve
        }
      )
      proc.send('start')
    })
    assert.equal(partial, 'Halfway ')
    assert.match(exitMessage ?? '', /SIGKILL/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('separate per-block snapshots keep earlier text intact even when a later block starts with the same prefix', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-claude-per-block-'))
  try {
    const stub = writeNodeStub(
      root,
      'per-block-claude',
      `
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type !== "user") return;
  console.log(JSON.stringify({ type: "system", subtype: "init", tools: [] }));
  console.log(JSON.stringify({ type: "stream_event", event: { type: "message_start" } }));
  console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Yes" } } }));
  console.log(JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Yes" }] } }));
  console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Yes, and " } } }));
  console.log(JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Yes, and more" }] } }));
  console.log(JSON.stringify({ type: "result", is_error: false, result: "Yes, and more" }));
  process.stdin.destroy();
});
`
    )
    const byBlock = new Map<string, string>()
    await new Promise<void>((resolve, reject) => {
      const proc = spawnClaudeProcess(
        { binary: stub, cwd: root, env: process.env, model: 'default' },
        {
          onDelta: (chunk, blockId) => {
            const key = blockId ?? 'default'
            byBlock.set(key, `${byBlock.get(key) ?? ''}${chunk}`)
          },
          onThinking: () => {},
          onTool: () => {},
          onDone: () => {
            proc.dispose()
            resolve()
          },
          onError: (err) => reject(new Error(err)),
          onExit: (err) => {
            if (err) reject(new Error(err))
          }
        }
      )
      proc.send('hello')
    })
    assert.deepEqual([...byBlock.values()], ['Yes', 'Yes, and more'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
