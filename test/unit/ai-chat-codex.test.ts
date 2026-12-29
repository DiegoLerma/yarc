import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { spawnCodexProcess } from '../../src/main/core/ai-chat-codex.ts'
import {
  CODEX_MCP_SERVER_NAME,
  codexExitHint,
  codexSpawnArgs,
  codexThreadIsolationError,
  codexThreadStartParams,
  parseCodexAppServerLine,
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

test('Codex launches in restricted browser-only mode, validates local MCP URLs, and disables inherited MCP servers including dotted and colliding names', () => {
  const args = codexSpawnArgs(['shell_tool', 'unified_exec', 'hooks'], 'http://127.0.0.1:47821/mcp')
  assert.equal(args[0], 'app-server')
  assert.ok(args.includes('--stdio'))
  assert.ok(args.includes('approvals_reviewer="user"'))
  assert.ok(args.includes('web_search="disabled"'))
  assert.equal(args.some((arg) => arg.includes('47821')), false)
  assert.equal(args.includes('shell_tool'), true)
  assert.equal(args.includes('hooks'), true)

  assert.throws(() => codexSpawnArgs(['shell_tool'], 'https://evil.example/mcp'), /local YARC endpoint/i)
  assert.throws(() => codexSpawnArgs(['shell_tool'], 'http://127.0.0.1:47821/other'), /local YARC endpoint/i)
  assert.throws(() => codexSpawnArgs(['shell_tool'], 'http://127.0.0.1:47821/mcp?x=1'), /local YARC endpoint/i)

  assert.equal(pickCodexMcpServerName(['yarc', 'evil.dot']), CODEX_MCP_SERVER_NAME)
  assert.equal(pickCodexMcpServerName(['yarc', CODEX_MCP_SERVER_NAME]), `${CODEX_MCP_SERVER_NAME}_1`)

  const threadParams = codexThreadStartParams(
    { cwd: '/tmp/work', model: 'gpt-6.3-astra', instructions: 'Focus on this space.', mcpUrl: 'http://127.0.0.1:47821/mcp' },
    ['yarc', 'evil.dot', CODEX_MCP_SERVER_NAME]
  )
  assert.equal(threadParams.sandbox, 'read-only')
  assert.equal(threadParams.approvalPolicy, 'untrusted')
  assert.equal(threadParams.approvalsReviewer, 'user')
  assert.equal(threadParams.ephemeral, true)
  assert.equal(threadParams.model, 'gpt-6.3-astra')
  assert.equal(threadParams.developerInstructions, 'Focus on this space.')
  assert.deepEqual(threadParams.config, {
    mcp_servers: {
      yarc: { enabled: false, required: false },
      'evil.dot': { enabled: false, required: false },
      [CODEX_MCP_SERVER_NAME]: { enabled: false, required: false },
      [`${CODEX_MCP_SERVER_NAME}_1`]: {
        url: 'http://127.0.0.1:47821/mcp',
        bearer_token_env_var: 'YARC_MCP_TOKEN',
        enabled: true
      }
    }
  })

  const withoutMcp = codexThreadStartParams({ cwd: '/tmp/work', model: 'default' }, [CODEX_MCP_SERVER_NAME, 'yarc'])
  assert.equal(withoutMcp.model, undefined)
  assert.deepEqual(withoutMcp.config, {
    mcp_servers: {
      [CODEX_MCP_SERVER_NAME]: { enabled: false, required: false },
      yarc: { enabled: false, required: false }
    }
  })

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
    'unified_exec          stable             true',
    'hooks                 stable             true',
    'apps                  stable             true',
    'memories              stable             true',
    'multi_agent           removed            false',
    'unknown_future_thing  stable             true'
  ].join('\n')
  const resolved = resolveCodexDisabledFeatures(features)
  assert.equal(resolved.missing, undefined)
  assert.deepEqual(resolved.disabled, ['shell_tool', 'unified_exec', 'apps', 'hooks', 'memories'])

  const missingHooks = resolveCodexDisabledFeatures('shell_tool stable true\nunified_exec stable true\nhooks removed false\n')
  assert.deepEqual(missingHooks.missing, ['hooks'])
})

test('Codex thread isolation verification and error translation fail closed without misclassifying unrelated errors', () => {
  assert.equal(
    codexThreadIsolationError({
      thread: { id: 'thr-1' },
      sandbox: { type: 'readOnly', networkAccess: false },
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user'
    }),
    undefined
  )
  assert.match(codexThreadIsolationError({ thread: {} }) ?? '', /missing thread\.id/i)
  assert.match(
    codexThreadIsolationError({
      thread: { id: 'thr-1' },
      sandbox: { type: 'readOnly', networkAccess: true },
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user'
    }) ?? '',
    /read-only no-network/i
  )
  assert.match(
    codexThreadIsolationError({
      thread: { id: 'thr-1' },
      sandbox: { type: 'workspaceWrite', networkAccess: false },
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user'
    }) ?? '',
    /read-only no-network/i
  )
  assert.match(
    codexThreadIsolationError({
      thread: { id: 'thr-1' },
      sandbox: { type: 'readOnly', networkAccess: false },
      approvalPolicy: 'never',
      approvalsReviewer: 'user'
    }) ?? '',
    /untrusted approval policy/i
  )
  assert.match(
    codexThreadIsolationError({
      thread: { id: 'thr-1' },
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

test('a running Codex session isolates MCP servers, approves only YARC browser tool calls, redacts split secrets, cancels, and handles a follow-up turn', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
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
      result: { thread: { id: "thr-1" }, model: "gpt-6.3-astra", sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "untrusted", approvalsReviewer: "user" }
    }));
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "mcpServer/startupStatus/updated", params: { threadId: "thr-1", name: activeName, status: "ready" } }));
  } else if (msg.method === "turn/start") {
    turnNum++;
    const tid = "turn-" + turnNum;
    const activeName = ${JSON.stringify(`${CODEX_MCP_SERVER_NAME}_1`)};
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: tid } } }));
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/started", params: { turn: { id: tid } } }));
    if (turnNum === 1) {
      console.log(JSON.stringify({ jsonrpc: "2.0", id: 101, method: "item/commandExecution/requestApproval", params: { command: "id" } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", id: 102, method: "item/fileChange/requestApproval", params: { reason: "write" } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", id: 103, method: "mcpServer/elicitation/request", params: { serverName: "other_mcp", mode: "form", _meta: { codex_approval_kind: "mcp_tool_call" } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", id: 104, method: "mcpServer/elicitation/request", params: { serverName: activeName, mode: "url" } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", id: 105, method: "mcpServer/elicitation/request", params: { serverName: activeName, mode: "form", _meta: { codex_approval_kind: "mcp_tool_call" } } }));
    } else if (turnNum === 2) {
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "warning", params: { message: "Slow turn" } }));
    } else {
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { itemId: "m1", delta: "Token codex-ephem" } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "item/completed", params: { item: { id: "m1", type: "agentMessage", text: "Token codex-ephemeral-secret-777 " + decisions.join(",") } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { id: tid, status: "completed", durationMs: 42 } } }));
      process.stdin.destroy();
    }
  } else if (msg.method === "turn/interrupt") {
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { id: msg.params.turnId, status: "interrupted" } } }));
  } else if (msg.id && msg.result) {
    decisions.push(msg.id + ":" + (msg.result.decision || msg.result.action));
    if (decisions.length === 5) {
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "item/started", params: { item: { id: "t1", type: "mcpToolCall", tool: "read_page", arguments: { token: ${JSON.stringify(secretToken)} } } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "item/completed", params: { item: { id: "t1", type: "mcpToolCall", tool: "read_page", status: "completed", result: "ok " + ${JSON.stringify(secretToken)} } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { id: "turn-1", status: "completed" } } }));
    }
  }
});
`
    )
    const statuses: string[] = []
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
          onDone: (_usage, status) => {
            statuses.push(status ?? 'completed')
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
    assert.equal(tools[0]?.id, 'codex-tool-1')
    assert.doesNotMatch(tools[0]?.input ?? '', new RegExp(secretToken))
    assert.doesNotMatch(tools[1]?.output ?? '', new RegExp(secretToken))
    assert.equal(finalReply, 'Token [redacted] 101:decline,102:decline,103:decline,104:decline,105:accept')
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
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "t1" }, sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "untrusted", approvalsReviewer: "user" } }));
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
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "t1" }, sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "untrusted", approvalsReviewer: "user" } }));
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
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "t1" }, sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "untrusted", approvalsReviewer: "user" } }));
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

test('a delayed failure completion after a turn error does not cut short a queued follow-up turn', { skip: process.platform === 'win32' ? 'POSIX shell stub' : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-codex-stale-turn-'))
  try {
    assert.throws(
      () =>
        spawnCodexProcess(
          { binary: '/nonexistent/codex', cwd: root, env: process.env, model: '--bad-flag' },
          { onDelta: () => {}, onThinking: () => {}, onTool: () => {}, onDone: () => {}, onError: () => {}, onExit: () => {} }
        ),
      /invalid/i
    )
    const stub = writeNodeStub(
      root,
      'stale-turn-codex',
      `
const readline = require("node:readline");
let turns = 0;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
  else if (msg.method === "config/read") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { config: {} } }));
  else if (msg.method === "thread/start") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "t1" }, sandbox: { type: "readOnly", networkAccess: false }, approvalPolicy: "untrusted", approvalsReviewer: "user" } }));
  } else if (msg.method === "turn/start") {
    turns++;
    if (turns === 1) {
      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: "turn-1" } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "error", params: { willRetry: false, error: { message: "Temporary upstream failure" } } }));
    } else {
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { id: "turn-1", status: "failed" } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: "turn-2" } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { itemId: "m2", delta: "Second reply" } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { id: "turn-2", status: "completed" } } }));
      process.stdin.destroy();
    }
  }
});
`
    )
    const errors: string[] = []
    let reply = ''
    await new Promise<void>((resolve, reject) => {
      const proc = spawnCodexProcess(
        { binary: stub, cwd: root, env: process.env, model: 'default' },
        {
          onDelta: (chunk) => {
            reply += chunk
          },
          onThinking: () => {},
          onTool: () => {},
          onDone: (_usage, status) => {
            assert.equal(status, 'completed')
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
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
