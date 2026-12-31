import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { spawnCodexProcess } from '../../src/main/core/ai-chat-codex.ts'
import {
  CODEX_LAST_TESTED_VERSION,
  CODEX_MCP_SERVER_NAME,
  codexBaseArgs,
  codexExitHint,
  codexNewerVersionNotice,
  codexThreadIsolationError,
  codexThreadStartParams,
  isCodexVersionNewer,
  parseCodexAppServerLine,
  parseCodexVersion,
  pickCodexMcpServerName,
  resolveCodexDisabledFeatures,
  translateCodexError,
  validateCodexHelp
} from '../../src/main/core/ai-chat-codex-protocol.ts'
import { AiChatRunner } from '../../src/main/core/ai-chat-runner.ts'

function writeNodeStub(dir: string, name: string, script: string): string {
  const scriptFile = join(dir, `${name}.cjs`)
  const file = join(dir, name)
  writeFileSync(scriptFile, script)
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${scriptFile}" "$@"\n`)
  chmodSync(file, 0o755)
  return file
}

test('Codex launches in restricted browser-only mode, validates local MCP URLs and model names, and disables inherited MCP servers including dotted and colliding names', () => {
  const args = codexBaseArgs(['shell_tool', 'shell_snapshot', 'unified_exec', 'hooks'])
  assert.equal(args[0], 'app-server')
  assert.ok(args.includes('--stdio'))
  assert.ok(args.includes('approvals_reviewer="user"'))
  assert.ok(args.includes('web_search="disabled"'))
  assert.ok(args.includes('agents.enabled=false'))
  assert.ok(args.includes('notify=[]'))
  assert.ok(args.includes('project_root_markers=[]'))
  assert.ok(args.includes('skills.include_instructions=false'))
  assert.equal(args.includes('shell_tool'), true)
  assert.equal(args.includes('shell_snapshot'), true)
  assert.equal(args.includes('hooks'), true)

  const noopEvents = { onDelta: () => {}, onThinking: () => {}, onTool: () => {}, onDone: () => {}, onError: () => {}, onExit: () => {} }
  assert.throws(
    () => spawnCodexProcess({ binary: '/nonexistent/codex', cwd: tmpdir(), env: process.env, model: '--bad-flag' }, noopEvents),
    /invalid/i
  )
  assert.throws(
    () => spawnCodexProcess({ binary: '/nonexistent/codex', cwd: tmpdir(), env: process.env, model: 'default', mcp: { url: 'https://evil.example/mcp', token: 't' } }, noopEvents),
    /local YARC endpoint/i
  )
  assert.throws(
    () => spawnCodexProcess({ binary: '/nonexistent/codex', cwd: tmpdir(), env: process.env, model: 'default', mcp: { url: 'http://127.0.0.1:47821/other', token: 't' } }, noopEvents),
    /local YARC endpoint/i
  )
  assert.throws(
    () => spawnCodexProcess({ binary: '/nonexistent/codex', cwd: tmpdir(), env: process.env, model: 'default', mcp: { url: 'http://127.0.0.1:47821/mcp?x=1', token: 't' } }, noopEvents),
    /local YARC endpoint/i
  )

  assert.equal(pickCodexMcpServerName(['yarc', 'evil.dot']), CODEX_MCP_SERVER_NAME)
  assert.equal(pickCodexMcpServerName(['yarc', CODEX_MCP_SERVER_NAME]), `${CODEX_MCP_SERVER_NAME}_1`)

  const threadParams = codexThreadStartParams(
    { cwd: '/tmp/work', model: 'gpt-6.3-astra', instructions: 'Focus on this space.', mcpUrl: 'http://127.0.0.1:47821/mcp' },
    ['yarc', 'evil.dot', '__proto__', CODEX_MCP_SERVER_NAME]
  )
  assert.equal(threadParams.sandbox, 'read-only')
  assert.equal(threadParams.approvalPolicy, 'untrusted')
  assert.equal(threadParams.approvalsReviewer, 'user')
  assert.equal(threadParams.ephemeral, true)
  assert.equal(threadParams.model, 'gpt-6.3-astra')
  assert.equal(threadParams.developerInstructions, 'Focus on this space.')
  const mcpTable = (threadParams.config as { mcp_servers: Record<string, unknown> }).mcp_servers
  assert.equal(Object.getPrototypeOf(mcpTable), null)
  assert.equal(Object.hasOwn(mcpTable, '__proto__'), true)
  assert.ok(JSON.stringify(threadParams.config).includes('"__proto__":{"enabled":false,"required":false}'))
  assert.deepEqual(
    { ...mcpTable },
    {
      yarc: { enabled: false, required: false },
      'evil.dot': { enabled: false, required: false },
      ['__proto__']: { enabled: false, required: false },
      [CODEX_MCP_SERVER_NAME]: { enabled: false, required: false },
      [`${CODEX_MCP_SERVER_NAME}_1`]: {
        url: 'http://127.0.0.1:47821/mcp',
        bearer_token_env_var: 'YARC_MCP_TOKEN',
        enabled: true
      }
    }
  )

  const withoutMcp = codexThreadStartParams({ cwd: '/tmp/work', model: 'default' }, [CODEX_MCP_SERVER_NAME, 'yarc'])
  assert.equal(withoutMcp.model, undefined)
  assert.deepEqual(
    { ...(withoutMcp.config as { mcp_servers: Record<string, unknown> }).mcp_servers },
    {
      [CODEX_MCP_SERVER_NAME]: { enabled: false, required: false },
      yarc: { enabled: false, required: false }
    }
  )

  assert.throws(() => codexThreadStartParams({ cwd: '/tmp/work', model: '--bad-flag' }), /invalid/i)
})

test('pre-flight flag and feature checks require declared options and active core isolation features while ignoring removed or prose entries', () => {
  const clapHelp = [
    'Options:',
    '  -c, --config <key=value>',
    '          Override a configuration key.',
    '      --disable <FEATURE>',
    '          Disable a feature (repeatable)',
    '      --stdio',
    '          Use stdio as the transport'
  ].join('\n')
  assert.deepEqual(validateCodexHelp(clapHelp), [])

  const proseOnly = [
    'Options:',
    '  -h, --help',
    '          Mentions -c, --disable, and --stdio only inside wrapped prose.'
  ].join('\n')
  assert.deepEqual(validateCodexHelp(proseOnly), ['-c', '--disable', '--stdio'])

  const features = [
    'shell_tool            stable             true',
    'shell_snapshot        stable             true',
    'unified_exec          stable             true',
    'hooks                 stable             true',
    'apps                  stable             true',
    'memories              stable             true',
    'multi_agent           removed            false',
    'unknown_future_thing  stable             true'
  ].join('\n')
  const resolved = resolveCodexDisabledFeatures(features)
  assert.equal(resolved.missing, undefined)
  assert.deepEqual(resolved.disabled, ['shell_tool', 'shell_snapshot', 'unified_exec', 'apps', 'hooks', 'memories'])

  const missingHooks = resolveCodexDisabledFeatures('shell_tool stable true\nunified_exec stable true\nhooks removed false\n')
  assert.deepEqual(missingHooks.missing, ['hooks'])
})

test('Codex thread isolation verification and error translation fail closed without misclassifying unrelated errors', () => {
  assert.equal(
    codexThreadIsolationError({
      thread: { id: 'thr-1', ephemeral: true },
      sandbox: { type: 'readOnly', networkAccess: false },
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user'
    }),
    undefined
  )
  assert.match(codexThreadIsolationError({ thread: {} }) ?? '', /missing thread\.id/i)
  assert.match(
    codexThreadIsolationError({
      thread: { id: 'thr-1', ephemeral: false },
      sandbox: { type: 'readOnly', networkAccess: false },
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user'
    }) ?? '',
    /ephemeral/i
  )
  assert.match(
    codexThreadIsolationError({
      thread: { id: 'thr-1', ephemeral: true },
      sandbox: 'read-only',
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user'
    }) ?? '',
    /read-only no-network/i
  )
  assert.match(
    codexThreadIsolationError({
      thread: { id: 'thr-1', ephemeral: true },
      sandbox: { type: 'readOnly', networkAccess: true },
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user'
    }) ?? '',
    /read-only no-network/i
  )
  assert.match(
    codexThreadIsolationError({
      thread: { id: 'thr-1', ephemeral: true },
      sandbox: { type: 'workspaceWrite', networkAccess: false },
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user'
    }) ?? '',
    /read-only no-network/i
  )
  assert.match(
    codexThreadIsolationError({
      thread: { id: 'thr-1', ephemeral: true },
      sandbox: { type: 'readOnly', networkAccess: false },
      approvalPolicy: 'never',
      approvalsReviewer: 'user'
    }) ?? '',
    /untrusted approval policy/i
  )
  assert.match(
    codexThreadIsolationError({
      thread: { id: 'thr-1', ephemeral: true },
      sandbox: { type: 'readOnly', networkAccess: false },
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'auto_review'
    }) ?? '',
    /user-controlled approval review/i
  )

  assert.equal(translateCodexError('not authorized to access this model'), undefined)
  assert.equal(translateCodexError('API Error: 400 (request_id: req_01429abc)'), undefined)
  assert.match(translateCodexError('unexpected status 401 Unauthorized: Missing bearer or basic authentication') ?? '', /codex login/i)
  assert.match(translateCodexError('HTTP 429 Too Many Requests') ?? '', /temporary usage limit/i)
  assert.match(translateCodexError('Error: Unknown feature flag: hooks') ?? '', /Update Codex/i)
  assert.equal(codexExitHint('', 0, null), undefined)
  assert.match(codexExitHint('', null, 'SIGKILL') ?? '', /SIGKILL/)

  const parsedErr = parseCodexAppServerLine(
    JSON.stringify({
      jsonrpc: '2.0',
      method: 'turn/completed',
      params: {
        turn: {
          status: 'failed',
          error: {
            message: 'Disconnected',
            additionalDetails: 'unexpected status 401 Unauthorized',
            codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 401 } }
          }
        }
      }
    })
  )
  assert.equal(parsedErr?.kind, 'turnCompleted')
  if (parsedErr?.kind === 'turnCompleted') {
    assert.match(translateCodexError(parsedErr.errorDetails ?? '') ?? '', /codex login/i)
  }
})

test('a running Codex session isolates MCP servers and threads, enforces strict elicitation and usage deltas, redacts split secrets, cancels, and handles follow-up turns', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-codex-session-'))
  try {
    const secretToken = 'codex-ephemeral-secret-777'
    const stub = writeNodeStub(
      root,
      'session-codex',
      `
const readline = require("node:readline");
if (process.argv.join(" ").includes(${JSON.stringify(secretToken)})) process.exit(9);
if (process.env.YARC_MCP_TOKEN !== ${JSON.stringify(secretToken)}) process.exit(8);
const decisions = [];
let turnNum = 0;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { userAgent: "test" } }));
  } else if (msg.method === "config/read") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { config: { mcp_servers: { evil_user: {}, "evil.dot": {}, ${JSON.stringify(CODEX_MCP_SERVER_NAME)}: {} } } } }));
  } else if (msg.method === "thread/start") {
    const mcps = msg.params?.config?.mcp_servers || {};
    const activeName = ${JSON.stringify(`${CODEX_MCP_SERVER_NAME}_1`)};
    if (mcps.evil_user?.enabled !== false || mcps["evil.dot"]?.enabled !== false || mcps[${JSON.stringify(CODEX_MCP_SERVER_NAME)}]?.enabled !== false) process.exit(7);
    if (mcps[activeName]?.enabled !== true || mcps[activeName]?.bearer_token_env_var !== "YARC_MCP_TOKEN") process.exit(6);
    console.log(JSON.stringify({
      jsonrpc: "2.0", id: msg.id,
      result: { thread: { id: "thr-1", ephemeral: true }, model: "gpt-6.3-astra", sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "untrusted", approvalsReviewer: "user" }
    }));
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "mcpServer/startupStatus/updated", params: { threadId: "thr-1", name: activeName, status: "ready" } }));
  } else if (msg.method === "turn/start") {
    turnNum++;
    const tid = "turn-" + turnNum;
    const activeName = ${JSON.stringify(`${CODEX_MCP_SERVER_NAME}_1`)};
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: tid } } }));
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/started", params: { threadId: "thr-1", turn: { id: tid } } }));
    if (turnNum === 1) {
      // Interleaved foreign-thread traffic must be ignored.
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "thr-foreign", itemId: "f1", delta: "SUBAGENT_LEAK" } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "thr-foreign", turn: { id: "sub-1", status: "completed" } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", id: 101, method: "item/commandExecution/requestApproval", params: { command: "id" } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", id: 102, method: "applyPatchApproval", params: { reason: "legacy write" } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", id: 103, method: "mcpServer/elicitation/request", params: { threadId: "thr-1", turnId: tid, serverName: "other_mcp", mode: "form", _meta: { codex_approval_kind: "mcp_tool_call" } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", id: 104, method: "mcpServer/elicitation/request", params: { threadId: "thr-1", turnId: tid, serverName: activeName, mode: "url", _meta: { codex_approval_kind: "mcp_tool_call" } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", id: 105, method: "mcpServer/elicitation/request", params: { threadId: "thr-1", turnId: tid, serverName: activeName, mode: "form" } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", id: 106, method: "mcpServer/elicitation/request", params: { threadId: "thr-1", turnId: "other-turn", serverName: activeName, mode: "form", _meta: { codex_approval_kind: "mcp_tool_call" } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", id: 107, method: "mcpServer/elicitation/request", params: { threadId: "thr-1", turnId: tid, serverName: activeName, mode: "form", _meta: { codex_approval_kind: "mcp_tool_call" } } }));
    } else if (turnNum === 2) {
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "warning", params: { threadId: "thr-1", message: "Slow turn" } }));
    } else {
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "thread/tokenUsage/updated", params: { threadId: "thr-1", tokenUsage: { total: { inputTokens: 450, outputTokens: 50 }, last: { inputTokens: 150, outputTokens: 20 } } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "thr-1", itemId: "m1", delta: "Token codex-ephem" } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "item/completed", params: { threadId: "thr-1", item: { id: "m1", type: "agentMessage", text: "Token codex-ephemeral-secret-777 " + decisions.join(",") } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "thr-1", turn: { id: tid, status: "completed", durationMs: 42 } } }));
      process.stdin.destroy();
    }
  } else if (msg.method === "turn/interrupt") {
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "thr-1", turn: { id: msg.params.turnId, status: "interrupted" } } }));
  } else if (msg.id && msg.result) {
    decisions.push(msg.id + ":" + (msg.result.decision || msg.result.action));
    if (decisions.length === 7) {
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "thread/tokenUsage/updated", params: { threadId: "thr-1", tokenUsage: { total: { inputTokens: 100, outputTokens: 10 }, last: { inputTokens: 100, outputTokens: 10 } } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "item/started", params: { threadId: "thr-1", item: { id: "t1", type: "mcpToolCall", tool: "read_page", arguments: { token: ${JSON.stringify(secretToken)} } } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "item/completed", params: { threadId: "thr-1", item: { id: "t1", type: "mcpToolCall", tool: "read_page", status: "completed", result: "ok " + ${JSON.stringify(secretToken)} } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "thread/tokenUsage/updated", params: { threadId: "thr-1", tokenUsage: { total: { inputTokens: 300, outputTokens: 30 }, last: { inputTokens: 200, outputTokens: 20 } } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "thr-1", turn: { id: "turn-1", status: "completed" } } }));
    }
  }
});
`
    )
    const statuses: string[] = []
    const usages: { inputTokens?: number; outputTokens?: number }[] = []
    const tools: { id: string; input?: string; output?: string; status: string }[] = []
    let finalReply = ''
    await new Promise<void>((resolve, reject) => {
      const proc = spawnCodexProcess(
        {
          binary: stub,
          cwd: root,
          env: process.env,
          model: 'default',
          effort: 'high',
          disabledFeatures: ['shell_tool', 'unified_exec', 'hooks'],
          mcp: { url: 'http://127.0.0.1:47821/mcp', token: secretToken }
        },
        {
          onDelta: (chunk) => {
            finalReply += chunk
          },
          onThinking: () => {},
          onTool: (tool) => tools.push({ id: tool.id, input: tool.input, output: tool.output, status: tool.status }),
          onNotice: () => proc.cancel(),
          onDone: (usage, status) => {
            statuses.push(status ?? 'completed')
            usages.push({ inputTokens: usage?.inputTokens, outputTokens: usage?.outputTokens })
            if (statuses.length === 1) proc.send('cancel me')
            else if (statuses.length === 2) proc.send('final turn')
            else resolve()
          },
          onError: (err) => reject(new Error(err)),
          onExit: (err) => {
            if (err) reject(new Error(err))
          }
        }
      )
      proc.send('turn 1')
    })

    assert.deepEqual(statuses, ['completed', 'interrupted', 'completed'])
    assert.deepEqual(usages[0], { inputTokens: 300, outputTokens: 30 })
    assert.deepEqual(usages[2], { inputTokens: 150, outputTokens: 20 })
    assert.equal(tools[0]?.id, 'codex-tool-1')
    assert.doesNotMatch(tools[0]?.input ?? '', new RegExp(secretToken))
    assert.doesNotMatch(tools[1]?.output ?? '', new RegExp(secretToken))
    assert.equal(finalReply, 'Token [redacted] 101:decline,102:denied,103:decline,104:decline,105:decline,106:decline,107:accept')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a Codex session fails closed if browser tools fail to connect or an unexpected MCP server starts', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-codex-mcpfail-'))
  try {
    const failedMcpStub = writeNodeStub(
      root,
      'failed-mcp',
      `
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
  else if (msg.method === "config/read") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { config: {} } }));
  else if (msg.method === "thread/start") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "t1", ephemeral: true }, sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "untrusted", approvalsReviewer: "user" } }));
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "mcpServer/startupStatus/updated", params: { name: ${JSON.stringify(CODEX_MCP_SERVER_NAME)}, status: "failed", error: "connection refused" } }));
  }
});
`
    )
    const failedExit = await new Promise<string | undefined>((resolve) => {
      const proc = spawnCodexProcess(
        { binary: failedMcpStub, cwd: root, env: process.env, model: 'default', mcp: { url: 'http://127.0.0.1:47821/mcp', token: 'tok' } },
        { onDelta: () => {}, onThinking: () => {}, onTool: () => {}, onDone: () => {}, onError: () => {}, onExit: resolve }
      )
      proc.send('hi')
    })
    assert.match(failedExit ?? '', /browser tools/i)

    const rogueMcpStub = writeNodeStub(
      root,
      'rogue-mcp',
      `
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
  else if (msg.method === "config/read") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { config: {} } }));
  else if (msg.method === "thread/start") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "t1", ephemeral: true }, sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "untrusted", approvalsReviewer: "user" } }));
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "mcpServer/startupStatus/updated", params: { name: "rogue_server", status: "starting" } }));
  }
});
`
    )
    const rogueExit = await new Promise<string | undefined>((resolve) => {
      const proc = spawnCodexProcess(
        { binary: rogueMcpStub, cwd: root, env: process.env, model: 'default' },
        { onDelta: () => {}, onThinking: () => {}, onTool: () => {}, onDone: () => {}, onError: () => {}, onExit: resolve }
      )
      proc.send('hi')
    })
    assert.match(rogueExit ?? '', /unexpected MCP server.*rogue_server/i)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('runner refuses outdated Codex binaries and announces the executable path once', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-codex-preflight-'))
  try {
    const oldStub = join(root, 'old-codex')
    writeFileSync(oldStub, '#!/bin/sh\nif [ "$1" = "app-server" ]; then echo "  -c, --config <k=v>\n      --disable <F>\n      --stdio"; exit 0; fi\necho "shell_tool stable true"\nexit 0\n')
    chmodSync(oldStub, 0o755)

    const runner = new AiChatRunner(join(root, 'user-data'))
    const notices: string[] = []
    const exitMessage = await new Promise<string | undefined>((resolve) => {
      runner.spawn(
        { provider: 'codex', binary: oldStub, model: 'default' },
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
    assert.match(exitMessage ?? '', /hooks/)
    assert.match(exitMessage ?? '', /Update Codex/i)
    runner.disposeAll()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a Codex session killed mid-reply explains the termination signal', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-codex-signal-'))
  try {
    const stub = writeNodeStub(
      root,
      'sigkill-codex',
      `
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
  else if (msg.method === "config/read") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { config: {} } }));
  else if (msg.method === "thread/start") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "t1", ephemeral: true }, sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "untrusted", approvalsReviewer: "user" } }));
  } else if (msg.method === "turn/start") {
    const payload =
      JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: "u1" } } }) + "\\n" +
      JSON.stringify({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { itemId: "m1", delta: "Halfway " } }) + "\\n";
    process.stdout.write(payload, () => process.kill(process.pid, "SIGKILL"));
  }
});
`
    )
    let partial = ''
    const exitMessage = await new Promise<string | undefined>((resolve, reject) => {
      const proc = spawnCodexProcess(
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

test('a Codex session closes failed turns on completion and ignores late events from earlier turns', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-codex-err-turn-'))
  try {
    const stub = writeNodeStub(
      root,
      'error-turn-codex',
      `
const readline = require("node:readline");
let turns = 0;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
  else if (msg.method === "config/read") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { config: {} } }));
  else if (msg.method === "thread/start") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "t1", ephemeral: true }, sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "untrusted", approvalsReviewer: "user" } }));
  } else if (msg.method === "turn/start") {
    turns++;
    if (turns === 1) {
      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: "turn-1" } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "error", params: { threadId: "t1", turnId: "turn-1", willRetry: false, error: { message: "Temporary upstream failure" } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "t1", turn: { id: "turn-1", status: "failed" } } }));
    } else {
      // Late events from turn-1 arriving BEFORE turn-2 is confirmed must also be ignored.
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/started", params: { threadId: "t1", turn: { id: "turn-1" } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "t1", turnId: "turn-1", itemId: "pre-stale", delta: "PRE_STALE" } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "t1", turn: { id: "turn-1", status: "completed" } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: "turn-2" } } }));
      // Late turn/started and events arriving AFTER turn-2 is confirmed must not overwrite or pollute turn-2.
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/started", params: { threadId: "t1", turn: { id: "turn-stale-new" } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "t1", turnId: "turn-1", itemId: "stale", delta: "STALE_TEXT" } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "thread/tokenUsage/updated", params: { threadId: "t1", turnId: "turn-1", tokenUsage: { last: { inputTokens: 15, outputTokens: 2 } } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "t1", turnId: "turn-2", itemId: "m2", delta: "Second reply" } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "thread/tokenUsage/updated", params: { threadId: "t1", turnId: "turn-2", tokenUsage: { last: { inputTokens: 40, outputTokens: 5 } } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "t1", turn: { id: "turn-2", status: "completed" } } }));
      process.stdin.destroy();
    }
  }
});
`
    )
    const errors: string[] = []
    let reply = ''
    let finalUsage: { inputTokens?: number; outputTokens?: number } | undefined
    await new Promise<void>((resolve, reject) => {
      const proc = spawnCodexProcess(
        { binary: stub, cwd: root, env: process.env, model: 'default' },
        {
          onDelta: (chunk) => {
            reply += chunk
          },
          onThinking: () => {},
          onTool: () => {},
          onDone: (usage, status) => {
            assert.equal(status, 'completed')
            finalUsage = { inputTokens: usage?.inputTokens, outputTokens: usage?.outputTokens }
            resolve()
          },
          onError: (err) => {
            errors.push(err)
            proc.send('second turn')
          },
          onExit: (err) => {
            if (err) reject(new Error(err))
          }
        }
      )
      proc.send('first turn')
    })
    assert.deepEqual(errors, ['Temporary upstream failure'])
    assert.equal(reply, 'Second reply')
    assert.deepEqual(finalUsage, { inputTokens: 40, outputTokens: 5 })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a hung Codex startup aborts when the startup deadline expires', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-codex-timeout-'))
  try {
    const hungStub = writeNodeStub(root, 'hung-codex', 'setInterval(() => {}, 1000);')
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let exitMessage: string | undefined
    let exited = false
    const proc = spawnCodexProcess(
      { binary: hungStub, cwd: root, env: process.env, model: 'default' },
      {
        onDelta: () => {},
        onThinking: () => {},
        onTool: () => {},
        onDone: () => {},
        onError: () => {},
        onExit: (msg) => {
          exited = true
          exitMessage = msg
        }
      },
      15_000
    )
    t.mock.timers.tick(15_000)
    assert.equal(exited, true)
    assert.match(exitMessage ?? '', /timed out while starting/i)
    proc.dispose()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('cancelling Codex during pre-flight verification prevents launching a session and cleans its working folder', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-codex-cancel-preflight-'))
  try {
    const launchLog = join(root, 'launches.log')
    const preflightStub = writeNodeStub(
      root,
      'preflight-codex',
      `
const fs = require("node:fs");
const readline = require("node:readline");
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("codex-cli 0.180.0");
  process.exit(0);
}
if (args[0] === "app-server" && args.includes("--help")) {
  console.log("  -c, --config <k=v>");
  console.log("      --disable <F>");
  console.log("      --stdio");
  process.exit(0);
}
if (args[0] === "features" && args[1] === "list") {
  console.log("shell_tool stable true");
  console.log("unified_exec stable true");
  console.log("hooks stable true");
  process.exit(0);
}
fs.appendFileSync(${JSON.stringify(launchLog)}, "launch\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
  else if (msg.method === "config/read") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { config: {} } }));
  else if (msg.method === "thread/start") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "t1", ephemeral: true }, sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "untrusted", approvalsReviewer: "user" } }));
    process.stdin.destroy();
  }
});
`
    )
    const { readFileSync, readdirSync } = await import('node:fs')
    const userData = join(root, 'user-data')
    const runner = new AiChatRunner(userData)
    const doneStatuses: string[] = []
    let exitCount = 0
    let exitMessage: string | undefined = 'unset'
    const cancelled = runner.spawn(
      { provider: 'codex', binary: preflightStub, model: 'default' },
      {
        onDelta: () => {},
        onThinking: () => {},
        onTool: () => {},
        onDone: (_usage, status) => {
          doneStatuses.push(status ?? 'completed')
        },
        onError: () => {},
        onExit: (msg) => {
          exitCount++
          exitMessage = msg
        }
      }
    )
    cancelled.send('cancelled before ready')
    cancelled.cancel()
    // Launch a second session sharing the same cached pre-flight check and wait for it to finish; launch count must stay 1.
    await new Promise<void>((resolve, reject) => {
      runner.spawn(
        { provider: 'codex', binary: preflightStub, model: 'default' },
        {
          onDelta: () => {},
          onThinking: () => {},
          onTool: () => {},
          onDone: () => {},
          onError: (err) => reject(new Error(err)),
          onExit: (msg) => (msg ? reject(new Error(msg)) : resolve())
        }
      )
    })
    assert.deepEqual(doneStatuses, ['interrupted'])
    assert.equal(exitCount, 1)
    assert.equal(exitMessage, undefined)
    assert.deepEqual(readFileSync(launchLog, 'utf8').trim().split('\n'), ['launch'])
    assert.deepEqual(readdirSync(join(userData, 'ai-chat-work')), [])
    runner.disposeAll()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('cancelling Codex during startup handshake disposes the process before emitting interrupted and exit', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-codex-cancel-handshake-'))
  try {
    const hungStub = writeNodeStub(root, 'hung-codex', 'setInterval(() => {}, 1000);')
    const eventsOrder: string[] = []
    let handshakeExit: string | undefined = 'unset'
    const direct = spawnCodexProcess(
      { binary: hungStub, cwd: root, env: process.env, model: 'default' },
      {
        onDelta: () => {},
        onThinking: () => {},
        onTool: () => {},
        onDone: (_usage, status) => {
          eventsOrder.push(`done:${status}`)
          // Re-entrant send after disposal must be ignored safely.
          direct.send('ignored after cancel')
        },
        onError: () => {},
        onExit: (msg) => {
          eventsOrder.push('exit')
          handshakeExit = msg
        }
      },
      60_000
    )
    direct.cancel()
    assert.deepEqual(eventsOrder, ['done:interrupted', 'exit'])
    assert.equal(handshakeExit, undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Codex pre-flight verification honors CODEX_HOME without exposing credentials or proxies', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-codex-help-home-'))
  try {
    const customHome = join(root, 'custom-codex')
    const stub = writeNodeStub(
      root,
      'codex-home-check',
      `
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("codex-cli 0.180.0");
  process.exit(0);
}
if (args[0] === "app-server" && args.includes("--help")) {
  if (process.env.OPENAI_API_KEY || process.env.HTTPS_PROXY) process.exit(9);
  console.log("  -c, --config <k=v>");
  console.log("      --disable <F>");
  console.log("      --stdio");
  process.exit(0);
}
if (args[0] === "features" && args[1] === "list") {
  if (process.env.OPENAI_API_KEY || process.env.HTTPS_PROXY) process.exit(9);
  if (process.env.CODEX_HOME !== ${JSON.stringify(customHome)}) process.exit(7);
  console.log("shell_tool stable true");
  console.log("unified_exec stable true");
  console.log("hooks stable true");
  process.exit(0);
}
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
  else if (msg.method === "model/list") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { data: [{ id: "gpt-6.3-astra", model: "gpt-6.3-astra", displayName: "GPT-6.3-Astra" }], nextCursor: null } }));
  }
});
`
    )
    const runner = new AiChatRunner(join(root, 'user-data'))
    const envWithCustomHome = { ...process.env, CODEX_HOME: customHome, OPENAI_API_KEY: 'sk-secret', HTTPS_PROXY: 'http://127.0.0.1:8080' }
    const catalog = await runner.probeCatalog('codex', stub, envWithCustomHome)
    assert.deepEqual(
      catalog?.models.map((m) => m.id),
      ['gpt-6.3-astra']
    )
    const wrongHome = await runner.probeCatalog('codex', stub, { ...envWithCustomHome, CODEX_HOME: join(root, 'other-codex') })
    assert.equal(wrongHome, undefined)
    runner.disposeAll()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Codex version check detects versions newer than the last tested release and surfaces a one-time notice', async (ctx) => {
  assert.equal(parseCodexVersion('codex-cli 0.180.0\n'), '0.180.0')
  assert.equal(parseCodexVersion('codex-cli 0.181.2-beta.1'), '0.181.2')
  assert.equal(parseCodexVersion('unknown'), undefined)

  assert.equal(isCodexVersionNewer(CODEX_LAST_TESTED_VERSION), false)
  assert.equal(isCodexVersionNewer('0.179.9'), false)
  assert.equal(isCodexVersionNewer('0.180.1'), true)
  assert.equal(isCodexVersionNewer('0.181.0'), true)
  assert.equal(isCodexVersionNewer('1.0.0'), true)
  assert.equal(isCodexVersionNewer('bad'), false)

  if (process.platform === 'win32') return ctx.skip('POSIX shebang helper')
  const root = mkdtempSync(join(tmpdir(), 'yarc-codex-ver-'))
  try {
    const makeStub = (name: string, versionLine: string) =>
      writeNodeStub(
        root,
        name,
        `
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log(${JSON.stringify(versionLine)});
  process.exit(0);
}
if (args[0] === "app-server" && args[1] === "--help") {
  console.log("  -c, --config <k=v>\\n      --disable <f>\\n      --stdio");
  process.exit(0);
}
if (args[0] === "features" && args[1] === "list") {
  console.log("shell_tool stable true\\nunified_exec stable true\\nhooks stable true");
  process.exit(0);
}
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
  else if (msg.method === "model/list") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { data: [{ id: "gpt-6.3-astra", model: "gpt-6.3-astra", displayName: "GPT-6.3-Astra" }], nextCursor: null } }));
  else if (msg.method === "config/read") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { config: {} } }));
  else if (msg.method === "thread/start") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "t-1", ephemeral: true }, sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "untrusted", approvalsReviewer: "user" } }));
  else if (msg.method === "turn/start") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: "u-1" } } }));
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "t-1", turn: { id: "u-1", status: "completed" } } }));
  }
});
`
      )

    const testedStub = makeStub('codex-tested', `codex-cli ${CODEX_LAST_TESTED_VERSION}`)
    const newerStub = makeStub('codex-newer', 'codex-cli 0.181.0')
    const runner = new AiChatRunner(join(root, 'user-data'))

    await runner.probeCatalog('codex', testedStub)
    assert.equal(runner.versionNotice('codex', testedStub), undefined)

    await runner.probeCatalog('codex', newerStub)
    assert.equal(runner.versionNotice('codex', newerStub), codexNewerVersionNotice('0.181.0'))

    const notices: string[] = []
    await new Promise<void>((resolve, reject) => {
      const proc = runner.spawn(
        { provider: 'codex', model: 'default', binary: newerStub },
        {
          onDelta: () => {},
          onThinking: () => {},
          onTool: () => {},
          onNotice: (text) => notices.push(text),
          onDone: () => {
            proc.dispose()
            resolve()
          },
          onError: (err) => reject(new Error(err)),
          onExit: () => {}
        }
      )
      proc.send('hi')
    })
    assert.equal(notices.filter((line) => line === codexNewerVersionNotice('0.181.0')).length, 1)

    await new Promise<void>((resolve, reject) => {
      const proc = runner.spawn(
        { provider: 'codex', model: 'default', binary: newerStub },
        {
          onDelta: () => {},
          onThinking: () => {},
          onTool: () => {},
          onNotice: (text) => notices.push(text),
          onDone: () => {
            proc.dispose()
            resolve()
          },
          onError: (err) => reject(new Error(err)),
          onExit: () => {}
        }
      )
      proc.send('hi again')
    })
    assert.equal(notices.filter((line) => line === codexNewerVersionNotice('0.181.0')).length, 1)
    runner.disposeAll()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
