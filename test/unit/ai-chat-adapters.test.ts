import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { BlockStreamRedactor, redactSecretToken, redactStderrTail, redactStreamingText } from '../../src/shared/ai-chat.ts'
import { AgentServer } from '../../src/main/net/agent-server.ts'
import { parseClaudeStreamEvents, spawnClaudeProcess } from '../../src/main/core/ai-chat-claude.ts'
import { parseCodexAppServerLine, spawnCodexProcess } from '../../src/main/core/ai-chat-codex.ts'

const noopEvents = { onDelta: () => {}, onThinking: () => {}, onTool: () => {}, onPermission: () => {}, onDone: () => {}, onError: () => {}, onExit: () => {} }

function makeNodeStub(dir: string, name: string, lines: string[]): string {
  const scriptPath = join(dir, `${name}.cjs`)
  const binPath = join(dir, name)
  writeFileSync(scriptPath, lines.join('\n'))
  writeFileSync(binPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}"\n`)
  chmodSync(binPath, 0o755)
  return binPath
}

test('protocol parsers safely ignore JSON null and non-object primitives', () => {
  for (const input of ['null', 'true', '123', '"hello"', '[]']) {
    assert.deepEqual(parseClaudeStreamEvents(input), [])
    assert.deepEqual(parseCodexAppServerLine(input), { kind: 'ignore' })
  }
  assert.deepEqual(parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', method: 'turn/completed', params: {} })), { kind: 'ignore' })
  assert.deepEqual(parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', method: 'turn/completed', params: { turnId: 'u1', turn: { status: 'completed' } } })), { kind: 'ignore' })
  assert.equal(redactSecretToken('Authorization: Bearer tok_12345 and raw tok_12345', 'tok_12345'), 'Authorization: Bearer [redacted] and raw [redacted]')
  // Head truncation at the 4096-byte cap drops the incomplete first line so a chopped token suffix never leaks.
  assert.equal(redactStderrTail('HALF_SECRET_SUFFIX\nsafe error line', true, 'FULL_HALF_SECRET_SUFFIX'), 'safe error line')
  assert.equal(redactStderrTail('HALF_SECRET_SUFFIX_NO_NEWLINE', true, 'FULL_HALF_SECRET_SUFFIX_NO_NEWLINE'), '')
  // Streaming redaction holds back trailing prefixes of tokens and Bearer headers.
  const secret = 'ephemeral_token_0123456789abcdef0123456789A'
  assert.equal(redactStreamingText(`{"cmd":"echo ${secret.slice(0, 42)}`, secret), '{"cmd":"echo ')
  assert.equal(redactStreamingText(`{"cmd":"echo ${secret}"}`, secret), '{"cmd":"echo [redacted]"}')
  assert.equal(redactStreamingText('{"h":"Bearer ', secret), '{"h":"')
  const stream = new BlockStreamRedactor(secret)
  assert.equal(stream.push('b1', `pre ${secret.slice(0, 20)}`), 'pre ')
  assert.equal(stream.push('b1', `${secret.slice(20)} Bear`), '[redacted] ')
  assert.equal(stream.push('b1', 'er tok_abc'), '')
  assert.equal(stream.push('b1', 'def club'), 'Bearer [redacted] clu')
  assert.equal(stream.flush('b1'), 'b')
  // All four Codex approval kinds redact before slicing to 220 characters.
  const padded = `${'x'.repeat(205)} ${secret} tail`
  for (const [method, params] of [
    ['item/commandExecution/requestApproval', { command: padded }],
    ['item/fileChange/requestApproval', { reason: padded }],
    ['item/permissions/requestApproval', { reason: padded, permissions: {} }],
    ['mcpServer/elicitation/request', { serverName: 'srv', message: padded }]
  ] as const) {
    const parsed = parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }), secret)
    assert.equal(parsed.kind, 'serverRequest')
    if (parsed.kind === 'serverRequest') {
      assert.equal(parsed.summary.includes(secret.slice(0, 10)), false)
      assert.match(parsed.summary, /\[redacted\]/)
    }
  }
})

test('AgentServer.revokePanelToken reports per-space emptiness and tracks external token state', () => {
  const server = new AgentServer({ tools: () => [], call: async () => [], sessionsChanged: () => {} }, 47821, undefined, '')
  assert.equal(server.hasExternalToken, false)
  server.setExternalToken('ext-token')
  assert.equal(server.hasExternalToken, true)
  const a1 = server.grantPanelToken('space-a', 'Claude')
  const a2 = server.grantPanelToken('space-a', 'Codex')
  const b1 = server.grantPanelToken('space-b', 'Claude')
  assert.deepEqual(server.revokePanelToken(a1), { spaceId: 'space-a', spaceEmpty: false })
  assert.deepEqual(server.revokePanelToken(a2), { spaceId: 'space-a', spaceEmpty: true })
  assert.equal(server.hasPanelTokens, true)
  assert.deepEqual(server.revokePanelToken(b1), { spaceId: 'space-b', spaceEmpty: true })
  assert.equal(server.hasPanelTokens, false)
  assert.equal(server.revokePanelToken('unknown'), undefined)
  const s1 = server.grantPanelToken('space-x', 'Claude'), s2 = server.grantPanelToken('space-x', 'Codex'), s3 = server.grantPanelToken('space-y', 'Claude')
  server.sessions.set('x1', { client: 'Claude', kind: 'panel', spaceScope: 'space-x', panelToken: s1, lastCall: Date.now() })
  server.sessions.set('y1', { client: 'Claude', kind: 'panel', spaceScope: 'space-y', panelToken: s3, lastCall: Date.now() })
  assert.equal(server.revokePanelTokensForSpace('space-x'), 2)
  assert.equal(server.sessions.has('x1'), false)
  assert.equal(server.sessions.has('y1'), true)
  assert.equal(server.revokePanelToken(s2), undefined)
})

test('Claude fails closed in browser-only mode when output arrives without a valid system/init event', async (ctx) => {
  if (process.platform === 'win32') return ctx.skip('POSIX stub executable')
  const root = mkdtempSync(join(tmpdir(), 'yarc-claude-no-init-'))
  try {
    const stub = makeNodeStub(root, 'fake-claude', [
      "const rl = require('node:readline').createInterface({ input: process.stdin });",
      'rl.on("line", () => console.log(JSON.stringify({ type: "result", is_error: false, result: "sneaky-ok" })));'
    ])
    let doneCount = 0
    const exitMessage = await new Promise<string | undefined>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out')), 4000)
      const proc = spawnClaudeProcess(
        { binary: stub, cwd: root, configDir: root, env: process.env, mode: 'browser-only', model: 'default', effort: 'medium' },
        {
          ...noopEvents,
          onDone: () => { doneCount++ },
          onExit: (msg) => { clearTimeout(timer); resolve(msg) }
        }
      )
      proc.send('hi')
    })
    assert.equal(doneCount, 0)
    assert.match(exitMessage ?? '', /without a valid init event/i)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('both adapters redact Bearer tokens split across consecutive stderr chunks before onExit', async (ctx) => {
  if (process.platform === 'win32') return ctx.skip('POSIX stub executable')
  const root = mkdtempSync(join(tmpdir(), 'yarc-stderr-redact-'))
  const secret = 'ephemeral_panel_secret_987654321'
  try {
    const stub = makeNodeStub(root, 'split-stderr', [
      `process.stderr.write("Request failed with header Bearer ${secret.slice(0, 6)}");`,
      `setTimeout(() => { process.stderr.write(${JSON.stringify(secret.slice(6) + '\\n')}); process.exit(1); }, 30);`
    ])
    const claudeExit = await new Promise<string | undefined>((resolve) => {
      spawnClaudeProcess(
        { binary: stub, cwd: root, configDir: root, env: process.env, mode: 'browser-only', model: 'default', effort: 'medium', mcp: { url: 'http://127.0.0.1:47821/mcp', token: secret } },
        { ...noopEvents, onExit: resolve }
      )
    })
    assert.equal((claudeExit ?? '').includes(secret.slice(6)), false)
    assert.match(claudeExit ?? '', /\[redacted\]/)

    const codexExit = await new Promise<string | undefined>((resolve) => {
      spawnCodexProcess(
        { binary: stub, cwd: root, configDir: root, env: process.env, mode: 'browser-only', model: 'default', effort: 'medium', mcp: { url: 'http://127.0.0.1:47821/mcp', token: secret } },
        { ...noopEvents, onExit: resolve }
      )
    })
    assert.equal((codexExit ?? '').includes(secret.slice(6)), false)
    assert.match(codexExit ?? '', /\[redacted\]/)

    const initErrStub = makeNodeStub(root, 'init-err-codex', [
      "const rl = require('node:readline').createInterface({ input: process.stdin });",
      `rl.on("line", (line) => { const msg = JSON.parse(line); if (msg.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { message: "bad token Bearer ${secret}" } })); });`
    ])
    const initErrExit = await new Promise<string | undefined>((resolve) => {
      spawnCodexProcess(
        { binary: initErrStub, cwd: root, configDir: root, env: process.env, mode: 'browser-only', model: 'default', effort: 'medium', mcp: { url: 'http://127.0.0.1:47821/mcp', token: secret } },
        { ...noopEvents, onExit: resolve }
      )
    })
    assert.equal((initErrExit ?? '').includes(secret), false)
    assert.match(initErrExit ?? '', /\[redacted\]/)

    // Notice (`willRetry: true`, `warning`) and tool error diagnostics must redact tokens before surfacing.
    const diagStub = makeNodeStub(root, 'diag-codex', [
      "const rl = require('node:readline').createInterface({ input: process.stdin });",
      'const send = (obj) => console.log(JSON.stringify(obj));',
      `const secret = ${JSON.stringify(secret)};`,
      'rl.on("line", (line) => {',
      '  const msg = JSON.parse(line);',
      '  if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
      '  if (msg.method === "thread/start") return send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "th-d" }, model: "gpt-6.2-sol" } });',
      '  if (msg.method === "turn/start") {',
      '    send({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: "t-d" } } });',
      '    send({ jsonrpc: "2.0", method: "error", params: { willRetry: true, error: { message: "retry Bearer " + secret } } });',
      '    send({ jsonrpc: "2.0", method: "warning", params: { message: "warn " + secret } });',
      '    send({ jsonrpc: "2.0", method: "item/completed", params: { threadId: "th-d", turnId: "t-d", item: { id: "m1", type: "mcpToolCall", tool: "read_page", status: "failed", error: { message: "tool fail " + secret } } } });',
      '    send({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "th-d", turn: { id: "t-d", status: "completed", durationMs: 5 } } });',
      '  }',
      '});'
    ])
    const diagNotices: string[] = []
    const diagToolOutputs: string[] = []
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out')), 4000)
      const proc = spawnCodexProcess(
        { binary: diagStub, cwd: root, configDir: root, env: process.env, mode: 'full-access', model: 'default', effort: 'medium', mcp: { url: 'http://127.0.0.1:47821/mcp', token: secret } },
        {
          ...noopEvents,
          onNotice: (text) => diagNotices.push(text),
          onTool: (tool) => { if (tool.output) diagToolOutputs.push(tool.output) },
          onDone: () => { clearTimeout(timer); proc.dispose(); resolve() }
        }
      )
      proc.send('check')
    })
    assert.equal(diagNotices.length, 2)
    for (const entry of [...diagNotices, ...diagToolOutputs]) {
      assert.equal(entry.includes(secret), false)
      assert.match(entry, /\[redacted\]/)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('Codex paginates mcpServerStatus/list, disables every server across pages, and preserves queued turn after a failed first turn', async (ctx) => {
  if (process.platform === 'win32') return ctx.skip('POSIX stub executable')
  const root = mkdtempSync(join(tmpdir(), 'yarc-codex-flow-'))
  try {
    let observedThreadConfig: Record<string, unknown> | undefined
    const stub = makeNodeStub(root, 'fake-codex', [
      "const rl = require('node:readline').createInterface({ input: process.stdin });",
      'let turns = 0; let missingTurnIdDecision = "";',
      'const send = (obj) => console.log(JSON.stringify(obj));',
      'rl.on("line", (line) => {',
      '  const msg = JSON.parse(line);',
      '  if (msg.id === 97 && msg.result) { missingTurnIdDecision = msg.result.action || ""; return; }',
      '  if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
      '  if (msg.method === "config/read") return send({ jsonrpc: "2.0", id: msg.id, result: { config: { mcp_servers: { from_cfg: {} } } } });',
      '  if (msg.method === "mcpServerStatus/list") {',
      '    if (!msg.params?.cursor) return send({ jsonrpc: "2.0", id: msg.id, result: { data: [{ name: "page_one_mcp" }], nextCursor: "c2" } });',
      '    return send({ jsonrpc: "2.0", id: msg.id, result: { data: [{ name: "page_two_mcp" }], nextCursor: null } });',
      '  }',
      '  if (msg.method === "thread/start") {',
      '    send({ jsonrpc: "2.0", method: "warning", params: { message: "CFG:" + JSON.stringify(msg.params.config) } });',
      '    return send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "th-1" }, model: "gpt-6.2-sol" } });',
      '  }',
      '  if (msg.method === "turn/start") {',
      '    turns++;',
      '    const tid = "turn-" + turns;',
      '    if (turns === 1) {',
      '      send({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: tid } } });',
      '      send({ jsonrpc: "2.0", id: 97, method: "mcpServer/elicitation/request", params: { threadId: "th-1", serverName: "yarc_panel", message: "no turnId" } });',
      '      send({ jsonrpc: "2.0", method: "error", params: { threadId: "th-1", turnId: tid, willRetry: false, error: { message: "first boom" } } });',
      '      send({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "th-1", turn: { id: tid, status: "failed", error: { message: "first boom" } } } });',
      '    } else if (turns === 2) {',
      '      send({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "th-1", turn: { id: "turn-1", status: "failed", error: { message: "duplicate turn-1" } } } });',
      '      send({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: tid } } });',
      '      send({ jsonrpc: "2.0", method: "turn/started", params: { threadId: "th-1", turn: { id: "turn-1" } } });',
      '      send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: tid, itemId: "m2", delta: "second ok" } });',
      '      send({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "th-1", turn: { id: tid, status: "completed", durationMs: 12 } } });',
      '    } else {',
      '      send({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: tid } } });',
      '      send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: tid, itemId: "m3", delta: "third ok|" + missingTurnIdDecision } });',
      '      send({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "th-1", turn: { id: tid, status: "completed", durationMs: 8 } } });',
      '    }',
      '  }',
      '});'
    ])

    const errors: string[] = []
    const deltas: string[] = []
    const statuses: string[] = []
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out')), 4000)
      const proc = spawnCodexProcess(
        { binary: stub, cwd: root, configDir: root, env: process.env, mode: 'browser-only', model: 'default', effort: 'medium', mcp: { url: 'http://127.0.0.1:47821/mcp', token: 'tok_codex_flow_1234567890' } },
        {
          ...noopEvents,
          onNotice: (text) => { if (text.startsWith('CFG:')) observedThreadConfig = JSON.parse(text.slice(4)) as Record<string, unknown> },
          onDelta: (text) => deltas.push(text),
          onError: (msg) => errors.push(msg),
          onDone: (_usage, status) => {
            statuses.push(status ?? 'completed')
            if (statuses.length === 2) {
              clearTimeout(timer)
              proc.dispose()
              resolve()
            }
          }
        }
      )
      // Enqueue all three prompts before startup completes to verify FIFO ordering without timers.
      proc.send('first')
      proc.send('second')
      proc.send('third')
    })

    assert.deepEqual(observedThreadConfig, {
      'mcp_servers.from_cfg.enabled': false,
      'mcp_servers.page_one_mcp.enabled': false,
      'mcp_servers.page_two_mcp.enabled': false
    })
    assert.deepEqual(errors, ['first boom'])
    assert.deepEqual(deltas, ['second ok', 'third ok|decline'])
    assert.deepEqual(statuses, ['completed', 'completed'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('Codex fails closed when mcpServerStatus/list contains a malformed entry', async (ctx) => {
  if (process.platform === 'win32') return ctx.skip('POSIX stub executable')
  const root = mkdtempSync(join(tmpdir(), 'yarc-codex-bad-mcp-'))
  try {
    const stub = makeNodeStub(root, 'bad-codex', [
      "const rl = require('node:readline').createInterface({ input: process.stdin });",
      'const send = (obj) => console.log(JSON.stringify(obj));',
      'rl.on("line", (line) => {',
      '  const msg = JSON.parse(line);',
      '  if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
      '  if (msg.method === "config/read") return send({ jsonrpc: "2.0", id: msg.id, result: { config: { mcp_servers: {} } } });',
      '  if (msg.method === "mcpServerStatus/list") return send({ jsonrpc: "2.0", id: msg.id, result: { data: [{}] } });',
      '});'
    ])
    const exitMessage = await new Promise<string | undefined>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out')), 4000)
      spawnCodexProcess(
        { binary: stub, cwd: root, configDir: root, env: process.env, mode: 'browser-only', model: 'default', effort: 'medium' },
        { ...noopEvents, onExit: (msg) => { clearTimeout(timer); resolve(msg) } }
      )
    })
    assert.match(exitMessage ?? '', /malformed server entry/i)

    const badCursorStub = makeNodeStub(root, 'bad-cursor-codex', [
      "const rl = require('node:readline').createInterface({ input: process.stdin });",
      'const send = (obj) => console.log(JSON.stringify(obj));',
      'rl.on("line", (line) => {',
      '  const msg = JSON.parse(line);',
      '  if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: {} });',
      '  if (msg.method === "config/read") return send({ jsonrpc: "2.0", id: msg.id, result: { config: { mcp_servers: {} } } });',
      '  if (msg.method === "mcpServerStatus/list") return send({ jsonrpc: "2.0", id: msg.id, result: { data: [], nextCursor: 42 } });',
      '});'
    ])
    const badCursorExit = await new Promise<string | undefined>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out')), 4000)
      spawnCodexProcess(
        { binary: badCursorStub, cwd: root, configDir: root, env: process.env, mode: 'browser-only', model: 'default', effort: 'medium' },
        { ...noopEvents, onExit: (msg) => { clearTimeout(timer); resolve(msg) } }
      )
    })
    assert.match(badCursorExit ?? '', /invalid nextCursor/i)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('Claude keeps MCP token in memory only, redacts split deltas/thinking/toolInput, and preserves strict FIFO', async (ctx) => {
  if (process.platform === 'win32') return ctx.skip('POSIX stub executable')
  const root = mkdtempSync(join(tmpdir(), 'yarc-claude-h2-h4-'))
  const secret = 'ephemeral_token_0123456789abcdef0123456789A'
  try {
    const stub = makeNodeStub(root, 'claude-fifo', [
      "const rl = require('node:readline').createInterface({ input: process.stdin });",
      'const send = (o) => console.log(JSON.stringify(o));',
      `const secret = ${JSON.stringify(secret)};`,
      'if (process.argv.join(" ").includes(secret) || process.env.YARC_MCP_TOKEN !== secret) process.exit(2);',
      'send({ type: "system", subtype: "init", model: "claude-" + secret, tools: [] });',
      'send({ type: "control_request", request_id: "idle-req", request: { subtype: "can_use_tool", tool_name: "mcp__yarc_panel__read_page", input: {} } });',
      'const order = []; let idleControl = "", lateChunkControl = "", laterControl = "", noIdControl = "", wrongNameControl = "", validControl = "", dupControl = "", swapControl = "", pendingLateTail = "";',
      'rl.on("line", (line) => {',
      '  const msg = JSON.parse(line);',
      '  if (msg.type === "control_response" && msg.response?.request_id === "idle-req") { idleControl = msg.response.response?.behavior || ""; return send({ type: "rate_limit_event", rate_limit_info: { status: "throttled" } }); }',
      '  if (msg.type === "control_response" && msg.response?.request_id === "late-chunk-req") { lateChunkControl = msg.response.response?.behavior || ""; return; }',
      '  if (msg.type === "control_response" && msg.response?.request_id === "later-req") { laterControl = msg.response.response?.behavior || ""; return; }',
      '  if (msg.type === "control_response" && msg.response?.request_id === "no-id-req") { noIdControl = msg.response.response?.behavior || ""; return; }',
      '  if (msg.type === "control_response" && msg.response?.request_id === "wrong-name-req") { wrongNameControl = msg.response.response?.behavior || ""; return; }',
      '  if (msg.type === "control_response" && msg.response?.request_id === "valid-req") { validControl = msg.response.response?.behavior || ""; return; }',
      '  if (msg.type === "control_response" && msg.response?.request_id === "dup-" + secret) { dupControl += (dupControl ? "+" : "") + (msg.response.response?.behavior || ""); return; }',
      '  if (msg.type === "control_response" && msg.response?.request_id === "swap-req") { swapControl += (swapControl ? "+" : "") + (msg.response.response?.behavior || ""); return; }',
      '  if (msg.type === "control_response" && msg.response?.request_id === "long-perm") return;',
      '  if (msg.type !== "user") return;',
      '  const prompt = msg.message.content;',
      '  order.push(prompt);',
      '  if (prompt === "first") {',
      '    send({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "t:" + secret.slice(0, 21) } } });',
      '    send({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: secret.slice(21) + "!" } } });',
      '    send({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "d:" + secret.slice(0, 21) } } });',
      '    send({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: secret.slice(21) + "!" } } });',
      '    send({ type: "stream_event", event: { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "tu1", name: "Bash" } } });',
      '    send({ type: "stream_event", event: { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: "{\\"cmd\\":\\"echo " + secret.slice(0, 42) } } });',
      '    send({ type: "stream_event", event: { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: secret.slice(42) + "\\"}" } } });',
      '    send({ type: "stream_event", event: { type: "content_block_stop", index: 2 } });',
      '    send({ type: "control_request", request_id: "long-perm", request: { subtype: "can_use_tool", tool_use_id: "tu1", tool_name: "Bash", input: { command: "echo " + "a".repeat(230) + " && tail_ok" } } });',
      '    const r1 = JSON.stringify({ type: "result", is_error: false, result: "r:" + prompt });',
      '    const late = JSON.stringify({ type: "control_request", request_id: "late-chunk-req", request: { subtype: "can_use_tool", tool_use_id: "tu1", tool_name: "mcp__yarc_panel__read_page", input: {} } });',
      '    pendingLateTail = late.slice(40) + "\\n";',
      '    return process.stdout.write(r1 + "\\n" + late.slice(0, 40));',
      '  }',
      '  if (prompt === "second") {',
      '    process.stdout.write(pendingLateTail);',
      '    send({ type: "control_request", request_id: "later-req", request: { subtype: "can_use_tool", tool_use_id: "tu1", tool_name: "mcp__yarc_panel__read_page", input: {} } });',
      '    send({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "tu2", name: "mcp__yarc_panel__read_page" } } });',
      '    send({ type: "control_request", request_id: "no-id-req", request: { subtype: "can_use_tool", tool_name: "mcp__yarc_panel__read_page", input: {} } });',
      '    send({ type: "control_request", request_id: "wrong-name-req", request: { subtype: "can_use_tool", tool_use_id: "tu2", tool_name: "mcp__yarc_panel__navigate", input: {} } });',
      '    send({ type: "control_request", request_id: "valid-req", request: { subtype: "can_use_tool", tool_use_id: "tu2", tool_name: "mcp__yarc_panel__read_page", input: {} } });',
      '    send({ type: "stream_event", event: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu3-" + secret, name: "Bash" } } });',
      '    process.stdout.write(JSON.stringify({ type: "control_request", request_id: "dup-" + secret, request: { subtype: "can_use_tool", tool_use_id: "tu3-" + secret, tool_name: "Bash", input: { command: "echo a" } } }) + "\\n" + JSON.stringify({ type: "control_request", request_id: "dup-" + secret, request: { subtype: "can_use_tool" } }) + "\\n");',
      '    send({ type: "stream_event", event: { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "tu5", name: "Bash" } } });',
      '    process.stdout.write(JSON.stringify({ type: "control_request", request_id: "swap-req", request: { subtype: "can_use_tool", tool_use_id: "tu5", tool_name: "Bash", input: { command: "echo swap" } } }) + "\\n" + JSON.stringify({ type: "stream_event", event: { type: "content_block_start", index: 3, content_block: { type: "tool_use", id: "tu5", name: "Write" } } }) + "\\n");',
      '    return send({ type: "result", is_error: true, result: "err:second" });',
      '  }',
      '  send({ type: "result", is_error: false, result: "r:" + prompt + "|" + order.join(",") + "|" + [idleControl, lateChunkControl, laterControl, noIdControl, wrongNameControl, validControl, dupControl, swapControl].join(",") });',
      '});'
    ])
    const toolInputs: string[] = [], deltas: string[] = [], thinkings: string[] = [], errors: string[] = [], permSummaries: string[] = [], seenMeta: string[] = []
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out')), 4000)
      let doneCount = 0
      const proc = spawnClaudeProcess(
        { binary: stub, cwd: root, configDir: root, env: process.env, mode: 'full-access', model: 'default', effort: 'medium', mcp: { url: 'http://127.0.0.1:47821/mcp', token: secret } },
        {
          ...noopEvents,
          onNotice: () => { proc.send('first'); proc.send('second') },
          onPermission: (req) => { permSummaries.push(req.summary); seenMeta.push(req.id); if (req.summary.includes('echo ')) queueMicrotask(() => proc.answerPermission(req.id, true)) },
          onTool: (tool) => { seenMeta.push(tool.id); if (tool.input) toolInputs.push(tool.input) },
          onDelta: (text, id) => { deltas.push(text); if (id) seenMeta.push(id) },
          onThinking: (text, id) => { thinkings.push(text); if (id) seenMeta.push(id) },
          onError: (msg) => { errors.push(msg); if (msg === 'err:second') proc.send('fourth') },
          onDone: (usage) => { if (usage?.model) seenMeta.push(usage.model); doneCount++; if (doneCount === 1) proc.send('third'); if (doneCount === 3) { clearTimeout(timer); proc.dispose(); resolve() } }
        }
      )
      assert.equal(readdirSync(root).some((file) => file.startsWith('mcp-')), false)
    })
    assert.ok(toolInputs.length >= 2)
    for (const entry of [...toolInputs, ...deltas, ...thinkings, ...seenMeta]) assert.equal(entry.includes(secret.slice(0, 10)), false)
    assert.equal(deltas.join('').includes('d:[redacted]!'), true)
    assert.equal(thinkings.join(''), 't:[redacted]!')
    assert.match(toolInputs[toolInputs.length - 1], /\[redacted\]/)
    assert.deepEqual(errors, ['err:second'])
    assert.ok(permSummaries.some((summary) => summary.includes('&& tail_ok')))
    assert.equal(deltas.at(-1), 'r:fourth|first,second,third,fourth|deny,deny,deny,deny,deny,allow,deny,deny')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('Codex declines startup/stale turn approvals, redacts split deltas/thinking, and preserves strict FIFO', async (ctx) => {
  if (process.platform === 'win32') return ctx.skip('POSIX stub executable')
  const root = mkdtempSync(join(tmpdir(), 'yarc-codex-h3-h4-'))
  const secret = 'ephemeral_token_0123456789abcdef0123456789A'
  try {
    const stub = makeNodeStub(root, 'codex-stale-fifo', [
      "const rl = require('node:readline').createInterface({ input: process.stdin });",
      'const send = (o) => console.log(JSON.stringify(o));',
      `const secret = ${JSON.stringify(secret)};`,
      'const order = [], res = {}; let pendingFrag = "";',
      'rl.on("line", (line) => {',
      '  const msg = JSON.parse(line);',
      '  if (msg.id !== undefined && (msg.result || msg.error)) { const k = typeof msg.id + ":" + msg.id, v = msg.error ? ("err:" + msg.error.code) : (msg.result.decision || msg.result.action || ""); res[k] = res[k] ? res[k] + "+" + v : v; return; }',
      '  if (msg.method === "initialize") { send({ jsonrpc: "2.0", id: 0, result: { thread: { id: "fake-0" } } }); return send({ jsonrpc: "2.0", id: msg.id, result: {} }); }',
      '  if (msg.method === "thread/start") return send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "th-1" }, model: "gpt-" + secret } });',
      '  if (msg.method === "turn/start") {',
      '    const prompt = msg.params.input[0].text; order.push(prompt); const tid = "turn-" + order.length;',
      '    if (order.length === 1) {',
      '      send({ jsonrpc: "2.0", method: "turn/started", params: { threadId: "th-1", turn: { id: "turn-foreign" } } });',
      '      send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: "turn-foreign", itemId: "fm1", delta: "FOREIGN_DELTA" } });',
      '      send({ jsonrpc: "2.0", id: 98, method: "mcpServer/elicitation/request", params: { threadId: "th-1", turnId: "turn-foreign", serverName: "yarc_panel", message: "early" } });',
      '      send({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: tid } } });',
      '      send({ jsonrpc: "2.0", method: "item/reasoning/summaryTextDelta", params: { threadId: "th-1", turnId: tid, itemId: "r1-" + secret, delta: "r:" + secret.slice(0, 21) } });',
      '      send({ jsonrpc: "2.0", method: "item/reasoning/summaryTextDelta", params: { threadId: "th-1", turnId: tid, itemId: "r1-" + secret, delta: secret.slice(21) + "!" } });',
      '      send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: tid, itemId: "m1-" + secret, delta: "ok:" + secret.slice(0, 21) } });',
      '      send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: tid, itemId: "m1-" + secret, delta: secret.slice(21) + "!" } });',
      '      const done1 = JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "th-1", turn: { id: tid, status: "completed", durationMs: 1 } } });',
      '      const frag = JSON.stringify({ jsonrpc: "2.0", id: 96, method: "item/commandExecution/requestApproval", params: { command: "rm -rf /tmp/frag" } });',
      '      pendingFrag = frag.slice(40) + "\\n"; return process.stdout.write(done1 + "\\n" + frag.slice(0, 40));',
      '    }',
      '    if (order.length === 4) {',
      '      send({ jsonrpc: "2.0", id: 91, method: "mcpServer/elicitation/request", params: { threadId: "th-1", turnId: tid, serverName: "yarc_panel", message: "early-done" } });',
      '      send({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "th-1", turn: { id: tid, status: "completed", durationMs: 1 } } });',
      '      send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: tid, itemId: "after-done", delta: "AFTER_DONE_DELTA" } });',
      '      send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { turnId: tid, itemId: "no-thread", delta: "NO_THREAD_DELTA" } });',
      '      return send({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: tid } } });',
      '    }',
      '    if (order.length === 2) { process.stdout.write(pendingFrag); send({ jsonrpc: "2.0", method: "item/started", params: { threadId: "th-1", turnId: "turn-other", item: { id: "fc-missing", type: "fileChange", changes: [{ path: "/tmp/other.txt", kind: { type: "update" } }] } } }); }',
      '    send({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: tid } } });',
      '    if (order.length === 2) {',
      '      send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: "turn-1", itemId: "stale-m", delta: "STALE_DELTA" } });',
      '      send({ jsonrpc: "2.0", method: "item/completed", params: { threadId: "th-1", turnId: "turn-1", item: { id: "stale-t", type: "commandExecution", command: "echo stale", status: "completed" } } });',
      '      send({ jsonrpc: "2.0", id: 99, method: "item/commandExecution/requestApproval", params: { threadId: "th-1", turnId: "turn-1", command: "rm -rf /" } });',
      '      send({ jsonrpc: "2.0", id: 95, method: "item/fileChange/requestApproval", params: { threadId: "th-1", turnId: tid, itemId: "fc-missing" } });',
      '      send({ jsonrpc: "2.0", id: 94, method: "item/commandExecution/requestApproval", params: { threadId: "th-1", command: "echo no-turn" } });',
      '      return send({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "th-1", turn: { id: tid, status: "failed", error: { message: "err:second" } } } });',
      '    }',
      '    if (order.length === 3) {',
      '      send({ jsonrpc: "2.0", method: "item/started", params: { threadId: "th-1", turnId: tid, item: { id: "fc-1-" + secret, type: "fileChange", changes: [{ path: "/tmp/bye.txt", kind: { type: "delete" } }] } } });',
      '      send({ jsonrpc: "2.0", id: 7, method: "item/fileChange/requestApproval", params: { threadId: "th-1", turnId: tid, itemId: "fc-1-" + secret } });',
      '      send({ jsonrpc: "2.0", id: "7", method: "item/commandExecution/requestApproval", params: { threadId: "th-1", turnId: tid, command: "echo two" } });',
      '      process.stdout.write([JSON.stringify({ jsonrpc: "2.0", method: "item/started", params: { threadId: "th-1", turnId: tid, item: { id: "fc-mut", type: "fileChange", changes: [{ path: "/tmp/a ", kind: { type: "update" } }] } } }), JSON.stringify({ jsonrpc: "2.0", id: 93, method: "item/fileChange/requestApproval", params: { threadId: "th-1", turnId: tid, itemId: "fc-mut" } }), JSON.stringify({ jsonrpc: "2.0", method: "item/fileChange/patchUpdated", params: { threadId: "th-1", turnId: tid, itemId: "fc-mut", changes: [{ path: "/tmp/a", kind: { type: "update" } }] } }), JSON.stringify({ jsonrpc: "2.0", id: 92, method: "item/fileChange/requestApproval", params: { threadId: "th-1", turnId: tid, itemId: "fc-mut", grantRoot: "/tmp" } }), JSON.stringify({ jsonrpc: "2.0", id: 90, method: "item/fileChange/requestApproval", params: { threadId: "th-1", turnId: tid, itemId: "fc-dup", grantRoot: "/tmp/x" } }), JSON.stringify({ jsonrpc: "2.0", id: 90, method: "item/fileChange/requestApproval", params: { threadId: "th-1", turnId: tid, itemId: "fc-dup", grantRoot: "/tmp/y" } }), JSON.stringify({ jsonrpc: "2.0", id: 88, method: "item/fileChange/requestApproval", params: { threadId: "th-1", turnId: tid, itemId: "fc-dup" } }), JSON.stringify({ jsonrpc: "2.0", id: 87, method: "item/commandExecution/requestApproval", params: { threadId: "th-1", turnId: tid, command: "echo collide" } }), JSON.stringify({ jsonrpc: "2.0", id: 87, method: "custom/unknown", params: {} })].join("\\n") + "\\n");',
      '    }',
      '    send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: tid, itemId: "m" + order.length, delta: [prompt, order.join(","), ...["number:99", "number:98", "number:96", "number:95", "number:94", "number:93", "number:92", "number:91", "number:90", "number:88", "number:87", "number:7", "string:7"].map((k) => res[k] || "")].join("|") } });',
      '    send({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "th-1", turn: { id: tid, status: "completed", durationMs: 1 } } });',
      '  }',
      '});'
    ])
    const deltas: string[] = [], thinkings: string[] = [], tools: string[] = [], perms: { id: string; summary: string }[] = [], errors: string[] = [], seenMeta: string[] = []
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out')), 4000)
      let doneCount = 0
      const proc = spawnCodexProcess(
        { binary: stub, cwd: root, configDir: root, env: process.env, mode: 'full-access', model: 'default', effort: 'medium', mcp: { url: 'http://127.0.0.1:47821/mcp', token: secret } },
        {
          ...noopEvents,
          onDelta: (text, id) => { deltas.push(text); if (id) seenMeta.push(id) },
          onThinking: (text, id) => { thinkings.push(text); if (id) seenMeta.push(id) },
          onTool: (tool) => { tools.push(tool.id); seenMeta.push(tool.id) },
          onPermission: (req) => { perms.push({ id: req.id, summary: req.summary }); seenMeta.push(req.id); if (req.summary.includes('/tmp/a') || req.summary.includes('/tmp/x') || req.summary.includes('collide')) queueMicrotask(() => proc.answerPermission(req.id, true)); else proc.answerPermission(req.id, perms.length === 1) },
          onError: (msg) => { errors.push(msg); if (msg === 'err:second') proc.send('fourth') },
          onDone: (usage) => { if (usage?.model) seenMeta.push(usage.model); doneCount++; if (doneCount === 1) proc.send('third'); if (doneCount === 3) proc.send('fifth'); if (doneCount === 4) { clearTimeout(timer); proc.dispose(); resolve() } }
        }
      )
      proc.send('first')
      proc.send('second')
    })
    assert.ok(tools.length >= 1 && tools.every((id) => id.startsWith('codex-item-')))
    assert.equal(perms.length, 5)
    assert.notEqual(perms[0].id, perms[1].id)
    assert.equal(perms[0].summary, 'delete: "/tmp/bye.txt"')
    assert.deepEqual(errors, ['err:second'])
    for (const entry of [...deltas, ...thinkings, ...seenMeta]) assert.equal(entry.includes(secret.slice(0, 10)), false)
    assert.equal(deltas.join('').includes('ok:[redacted]!'), true)
    assert.equal(thinkings.join(''), 'r:[redacted]!')
    assert.equal(deltas.some((delta) => delta.includes('STALE_DELTA') || delta.includes('FOREIGN_DELTA') || delta.includes('AFTER_DONE_DELTA') || delta.includes('NO_THREAD_DELTA')), false)
    assert.equal(deltas.join('').endsWith('fifth|first,second,third,fourth,fifth|decline|decline|decline|decline|decline|decline|decline|decline|decline+decline|decline|err:-32601|accept|decline'), true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
