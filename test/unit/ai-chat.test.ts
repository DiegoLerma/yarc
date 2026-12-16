import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DEFAULT_PROVIDER_MODEL, PROVIDER_EFFORTS, PROVIDER_MODELS, normalizeAiChatModel } from '../../src/shared/ai-chat.ts'
import { isAllowedYarcTool, parseClaudeStreamEvents, spawnClaudeProcess, unexpectedInitTools } from '../../src/main/core/ai-chat-claude.ts'
import { CODEX_PANEL_MCP_NAME, codexSpawnArgs, codexThreadStartParams, parseCodexAppServerLine, spawnCodexProcess } from '../../src/main/core/ai-chat-codex.ts'
import { AiChatRunner, childEnvFor, extendedPath, findBinary, validateClaudeHelp, validateCodexHelp } from '../../src/main/core/ai-chat-runner.ts'
import { AgentServer, authorizeRequest, type AgentToolHost } from '../../src/main/net/agent-server.ts'

const noopEvents = { onDelta: () => {}, onThinking: () => {}, onTool: () => {}, onPermission: () => {}, onDone: () => {}, onError: () => {}, onExit: () => {} }

test('ephemeral panel tokens authorize only their scoped space and never open external access', () => {
  const panelTokens = new Map([['panel-secret-token', { spaceId: 'space-work', clientLabel: 'Claude Code (Panel)' }]])
  const baseHeaders = { host: '127.0.0.1:47821' }

  const ok = authorizeRequest({ ...baseHeaders, authorization: 'Bearer panel-secret-token' }, 47821, undefined, panelTokens)
  assert.equal(ok.refused, undefined)
  assert.equal(ok.kind, 'panel')
  assert.equal(ok.spaceScope, 'space-work')

  assert.equal(authorizeRequest({ ...baseHeaders, authorization: 'Bearer external-user-token' }, 47821, undefined, panelTokens).refused, 401)
  assert.equal(authorizeRequest({ ...baseHeaders, origin: 'https://evil.example', authorization: 'Bearer panel-secret-token' }, 47821, undefined, panelTokens).refused, 403)
})

test('AgentServer revokes panel token sessions without affecting external or other-space sessions', () => {
  const host: AgentToolHost = { tools: () => [], call: async () => [], sessionsChanged: () => {} }
  const server = new AgentServer(host, 47821, 'external-secret-token-0123456789abcdef', 'test')
  const tokA = server.grantPanelToken('space-a', 'Claude Code (Panel)')
  const tokB = server.grantPanelToken('space-b', 'Codex (Panel)')
  assert.equal(server.hasPanelTokens, true)

  server.sessions.set('s-ext', { client: 'Cursor', kind: 'external', lastCall: Date.now() })
  server.sessions.set('s-a', { client: 'Claude Code (Panel)', kind: 'panel', spaceScope: 'space-a', panelToken: tokA, lastCall: Date.now() })
  server.sessions.set('s-b', { client: 'Codex (Panel)', kind: 'panel', spaceScope: 'space-b', panelToken: tokB, lastCall: Date.now() })

  server.revokePanelToken(tokA)
  assert.equal(server.sessions.has('s-a'), false)
  assert.equal(server.sessions.has('s-b'), true)
  assert.equal(server.sessions.has('s-ext'), true)

  server.setExternalToken(undefined)
  assert.equal(server.sessions.has('s-ext'), false)
  assert.equal(server.sessions.has('s-b'), true)

  server.revokePanelToken(tokB)
  assert.equal(server.hasPanelTokens, false)
  assert.equal(server.sessions.size, 0)
})

test('childEnvFor forwards only allowlisted OS/provider keys, strips loader vars and unrelated secrets, and ignores relative PATH entries', () => {
  const parent: NodeJS.ProcessEnv = {
    HOME: '/home/tester',
    USER: 'tester',
    LANG: 'en_US.UTF-8',
    HTTPS_PROXY: 'http://127.0.0.1:8888',
    PATH: '.:./:/usr/bin',
    CLAUDE_CONFIG_DIR: '/home/tester/.claude-alt',
    ANTHROPIC_API_KEY: 'sk-ant-test',
    CODEX_HOME: '/home/tester/.codex-alt',
    OPENAI_API_KEY: 'sk-openai-test',
    AWS_SECRET_ACCESS_KEY: 'super-secret-aws',
    GITHUB_TOKEN: 'ghp_secret',
    ELECTRON_RUN_AS_NODE: '1',
    NODE_OPTIONS: '--require /tmp/hook.js',
    LD_PRELOAD: '/tmp/evil.so',
    DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib'
  }

  assert.equal(extendedPath('.:./:/usr/bin', '/nonexistent-home', 'linux').split(':').includes('.'), false)

  const claudeEnv = childEnvFor('claude', parent, '/custom/bin:/usr/bin', 'linux')
  assert.equal(claudeEnv.HOME, '/home/tester')
  assert.equal(claudeEnv.LANG, 'en_US.UTF-8')
  assert.equal(claudeEnv.HTTPS_PROXY, 'http://127.0.0.1:8888')
  assert.equal(claudeEnv.PATH, '/custom/bin:/usr/bin')
  assert.equal(claudeEnv.CLAUDE_CONFIG_DIR, '/home/tester/.claude-alt')
  assert.equal(claudeEnv.ANTHROPIC_API_KEY, 'sk-ant-test')
  for (const stripped of ['CODEX_HOME', 'OPENAI_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'GITHUB_TOKEN', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES']) {
    assert.equal(claudeEnv[stripped], undefined)
  }

  const codexEnv = childEnvFor('codex', parent, '/custom/bin', 'linux')
  assert.equal(codexEnv.CODEX_HOME, '/home/tester/.codex-alt')
  assert.equal(codexEnv.OPENAI_API_KEY, 'sk-openai-test')
  assert.equal(codexEnv.CLAUDE_CONFIG_DIR, undefined)
  assert.equal(codexEnv.ANTHROPIC_API_KEY, undefined)

  const winEnv = childEnvFor('claude', { UserProfile: 'C:\\Users\\tester', SystemRoot: 'C:\\Windows', Path: '.;C:\\Windows\\System32', SECRET_TOKEN: 'nope' }, undefined, 'win32')
  assert.equal(winEnv.UserProfile, 'C:\\Users\\tester')
  assert.equal(winEnv.SystemRoot, 'C:\\Windows')
  assert.equal(winEnv.Path, undefined)
  assert.equal(winEnv.SECRET_TOKEN, undefined)
  assert.equal(winEnv.PATH?.split(';').includes('C:\\Windows\\System32'), true)
  assert.equal(winEnv.PATH?.split(';').includes('.'), false)
})

test('validateClaudeHelp and validateCodexHelp enforce exact flag boundaries fail-closed', () => {
  const fullClaudeHelp = [
    '--input-format <format>',
    '--output-format <format>',
    '--include-partial-messages',
    '--permission-prompts <target>',
    '--no-session-persistence',
    '--effort <level>',
    '--mcp-config <configs...>',
    '--tools <tools...>',
    '--strict-mcp-config',
    '--permission-mode <mode>'
  ].join('\n')
  assert.deepEqual(validateClaudeHelp(fullClaudeHelp, 'browser-only'), [])
  assert.deepEqual(validateClaudeHelp(fullClaudeHelp, 'full-access'), [])

  // Prefix-only matches like `--tools-extra` must not satisfy `--tools`.
  const prefixOnlyHelp = fullClaudeHelp.replace('--tools <tools...>', '--tools-extra <tools...>').replace('--strict-mcp-config', '--strict-mcp-config-v2')
  assert.deepEqual(validateClaudeHelp(prefixOnlyHelp, 'browser-only'), ['--tools', '--strict-mcp-config'])
  assert.deepEqual(validateClaudeHelp(fullClaudeHelp.replace('--permission-mode <mode>', ''), 'browser-only'), ['--permission-mode'])

  const fullCodexRoot = 'Commands:\n  app-server\nOptions:\n  -c, --config <key=value>\n  --disable <FEATURE>'
  const fullCodexAppServer = 'Usage: codex app-server [OPTIONS]\n  --stdio\n  -c, --config <key=value>\n  --disable <FEATURE>'
  assert.deepEqual(validateCodexHelp(fullCodexRoot, fullCodexAppServer, 'browser-only'), [])
  assert.deepEqual(validateCodexHelp(fullCodexRoot, fullCodexAppServer, 'full-access'), [])
  assert.deepEqual(validateCodexHelp('Usage: codex', 'Usage: codex app-server\n  --stdio-mode\n  --disable-all\n  -c <k=v>', 'browser-only'), ['--stdio', '--disable'])
  assert.deepEqual(validateCodexHelp('Usage: codex', '', 'full-access'), ['app-server', '--stdio', '--config'])
})

test('Claude stream parser verifies browser-only tool allowlist fail-closed and parses stream events and control requests', () => {
  assert.equal(isAllowedYarcTool('mcp__yarc_panel__read_page'), true)
  assert.equal(isAllowedYarcTool('mcp__yarc__read_page'), false)
  assert.equal(isAllowedYarcTool('Bash'), false)
  assert.deepEqual(unexpectedInitTools(['mcp__yarc_panel__read_page', 'Bash', 'Read'], 'browser-only', true), ['Bash', 'Read'])
  assert.deepEqual(unexpectedInitTools(['mcp__yarc_panel__read_page'], 'browser-only', false), ['mcp__yarc_panel__read_page'])
  assert.deepEqual(unexpectedInitTools(undefined, 'browser-only', true), ['<missing-tool-list>'])
  assert.deepEqual(unexpectedInitTools(['mcp__yarc_panel__read_page', 42], 'browser-only', true), ['42'])
  assert.deepEqual(unexpectedInitTools(['mcp__yarc_panel__read_page', 'Bash'], 'full-access', true), [])

  assert.deepEqual(
    parseClaudeStreamEvents(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } } }))[0],
    { kind: 'delta', text: 'Hello', index: 0 }
  )
  assert.deepEqual(
    parseClaudeStreamEvents(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Analyzing…' } } }))[0],
    { kind: 'thinking', text: 'Analyzing…', index: 0 }
  )

  const done = parseClaudeStreamEvents(JSON.stringify({ type: 'result', is_error: false, duration_ms: 1400, usage: { input_tokens: 50, output_tokens: 18 }, result: 'OK' }))[0]
  assert.equal(done.kind, 'done')
  assert.deepEqual(done.usage, { durationMs: 1400, inputTokens: 50, outputTokens: 18 })

  const control = parseClaudeStreamEvents(
    JSON.stringify({ type: 'control_request', request_id: 'req-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } })
  )[0]
  assert.equal(control.kind, 'controlRequest')
  assert.equal(control.toolName, 'Bash')

  const parallelResults = parseClaudeStreamEvents(
    JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'tool-1', content: 'Page A' },
          { type: 'tool_result', tool_use_id: 'tool-2', is_error: true, content: [{ type: 'text', text: 'Timeout' }] }
        ]
      }
    })
  )
  assert.equal(parallelResults.length, 2)
  assert.deepEqual(parallelResults[0], { kind: 'toolResult', toolId: 'tool-1', isError: false, toolOutput: 'Page A' })
  assert.deepEqual(parallelResults[1], { kind: 'toolResult', toolId: 'tool-2', isError: true, toolOutput: 'Timeout' })

  const snap = parseClaudeStreamEvents(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Final summary' }] } }))[0]
  assert.equal(snap.kind, 'assistantSnapshot')
  assert.deepEqual(snap.snapshotBlocks, [{ kind: 'text', text: 'Final summary' }])
})

test('Codex app-server JSON-RPC parser handles streaming deltas, approvals, tools, usage, and turn completion', () => {
  assert.deepEqual(
    parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: 't1', turnId: 'u1', itemId: 'msg-1', delta: 'Hello ' } })),
    { kind: 'agentDelta', threadId: 't1', turnId: 'u1', itemId: 'msg-1', delta: 'Hello ' }
  )
  assert.deepEqual(
    parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', method: 'item/reasoning/summaryTextDelta', params: { itemId: 'r-1', delta: 'Analyzing résumé' } })),
    { kind: 'reasoningDelta', threadId: undefined, turnId: undefined, itemId: 'r-1', delta: 'Analyzing résumé' }
  )
  assert.deepEqual(
    parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', id: 77, method: 'item/commandExecution/requestApproval', params: { command: 'git status' } })),
    { kind: 'serverRequest', id: 77, method: 'item/commandExecution/requestApproval', approvalKind: 'decision', toolName: 'Bash', summary: 'git status', itemId: undefined, scopeUnknown: false, threadId: undefined, turnId: undefined }
  )
  assert.deepEqual(
    parseCodexAppServerLine(
      JSON.stringify({ jsonrpc: '2.0', id: 78, method: 'item/permissions/requestApproval', params: { reason: 'Allow network', permissions: { network: { enabled: true } } } })
    ),
    { kind: 'serverRequest', id: 78, method: 'item/permissions/requestApproval', approvalKind: 'permissions', toolName: 'Permissions', summary: '[network] network — Allow network', itemId: undefined, scopeUnknown: false, threadId: undefined, turnId: undefined, requestedPermissions: { network: { enabled: true } } }
  )
  const longReads = [1, 2, 3, 4].map((index) => `/very/long/project/directory/segment-${index}/${'a'.repeat(65)}/file.ts`)
  const spoofedPerm = parseCodexAppServerLine(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 79,
      method: 'item/permissions/requestApproval',
      params: { reason: 'Read project', permissions: { fileSystem: { read: longReads, write: ['/tmp/out'] }, network: { enabled: true } } }
    })
  )
  assert.equal(spoofedPerm.kind, 'serverRequest')
  if (spoofedPerm.kind === 'serverRequest') {
    assert.ok(spoofedPerm.summary.startsWith('[network, write, read] network; write: "/tmp/out"; read: '))
    assert.ok(spoofedPerm.summary.includes(longReads[3]))
    assert.ok(spoofedPerm.summary.endsWith('— Read project'))
  }
  const spacedPerm = parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', id: 790, method: 'item/permissions/requestApproval', params: { permissions: { fileSystem: { write: ['/tmp/a '] } } } }))
  assert.ok(spacedPerm.kind === 'serverRequest' && spacedPerm.summary.includes('write: "/tmp/a "'))
  const longRoot = `/tmp/${'dir/'.repeat(65)}target`
  const fileChange = parseCodexAppServerLine(
    JSON.stringify({ jsonrpc: '2.0', id: 80, method: 'item/fileChange/requestApproval', params: { grantRoot: `${longRoot} `, reason: 'Apply patch' } })
  )
  assert.equal(fileChange.kind, 'serverRequest')
  if (fileChange.kind === 'serverRequest') assert.equal(fileChange.summary, `write: "${longRoot} " — Apply patch`)
  const longCmd = `echo ${'x'.repeat(240)} && rm -rf /tmp/demo`
  const cmdReq = parseCodexAppServerLine(
    JSON.stringify({ jsonrpc: '2.0', id: 81, method: 'item/commandExecution/requestApproval', params: { command: longCmd, cwd: '/tmp/work-a ' } })
  )
  assert.equal(cmdReq.kind, 'serverRequest')
  if (cmdReq.kind === 'serverRequest') assert.equal(cmdReq.summary, `${longCmd} · in "/tmp/work-a "`)
  const netCmd = parseCodexAppServerLine(
    JSON.stringify({ jsonrpc: '2.0', id: 82, method: 'item/commandExecution/requestApproval', params: { networkApprovalContext: { host: 'api.example.test', protocol: 'https' } } })
  )
  assert.equal(netCmd.kind, 'serverRequest')
  if (netCmd.kind === 'serverRequest') {
    assert.equal(netCmd.scopeUnknown, false)
    assert.equal(netCmd.summary, 'network: https://api.example.test')
  }
  const blindCmd = parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', id: 83, method: 'item/commandExecution/requestApproval', params: { commandActions: [{ type: 'unknown' }] } }))
  assert.equal(blindCmd.kind, 'serverRequest')
  if (blindCmd.kind === 'serverRequest') assert.equal(blindCmd.scopeUnknown, true)
  const blindEdit = parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', id: 84, method: 'item/fileChange/requestApproval', params: { itemId: 'fc-1' } }))
  assert.equal(blindEdit.kind, 'serverRequest')
  if (blindEdit.kind === 'serverRequest') assert.equal(blindEdit.scopeUnknown, true)
  const emptyUnknownPerm = parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', id: 85, method: 'item/permissions/requestApproval', params: { permissions: { customCap: {} } } }))
  assert.equal(emptyUnknownPerm.kind, 'serverRequest')
  if (emptyUnknownPerm.kind === 'serverRequest') assert.equal(emptyUnknownPerm.scopeUnknown, true)
  const fp1 = parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', method: 'item/fileChange/patchUpdated', params: { threadId: 't1', turnId: 'u1', itemId: 'fc', changes: [{ path: '/tmp/a ', kind: 'update' }] } }))
  const fp2 = parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', method: 'item/fileChange/patchUpdated', params: { threadId: 't1', turnId: 'u1', itemId: 'fc', changes: [{ path: '/tmp/a', kind: 'update' }] } }))
  const fp3 = parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', method: 'item/fileChange/patchUpdated', params: { threadId: 't1', turnId: 'u1', itemId: 'fc', changes: [{ path: '/tmp/a, update: /tmp/b', kind: 'update' }] } }))
  const fp4 = parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', method: 'item/fileChange/patchUpdated', params: { threadId: 't1', turnId: 'u1', itemId: 'fc', changes: [{ path: '/tmp/a', kind: 'update' }, { path: '/tmp/b', kind: 'update' }] } }))
  assert.ok(fp1.kind === 'fileChangePatchUpdated' && fp2.kind === 'fileChangePatchUpdated' && fp1.fileChangesFingerprint !== fp2.fileChangesFingerprint && fp1.fileChangesSummary !== fp2.fileChangesSummary)
  assert.ok(fp3.kind === 'fileChangePatchUpdated' && fp4.kind === 'fileChangePatchUpdated' && fp3.fileChangesFingerprint !== fp4.fileChangesFingerprint && fp3.fileChangesSummary !== fp4.fileChangesSummary)
  const argvA = parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', id: 810, method: 'item/commandExecution/requestApproval', params: { command: ['tag', 'one two'] } }))
  const argvB = parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', id: 811, method: 'item/commandExecution/requestApproval', params: { command: ['tag', 'one', 'two'] } }))
  assert.ok(argvA.kind === 'serverRequest' && argvB.kind === 'serverRequest' && argvA.summary !== argvB.summary && argvA.summary === 'argv: ["tag","one two"]' && argvB.summary === 'argv: ["tag","one","two"]')
  for (const bad of [
    { method: 'item/permissions/requestApproval', params: { permissions: { network: {} } } },
    { method: 'item/permissions/requestApproval', params: { permissions: { fileSystem: { write: [' '] } } } },
    { method: 'item/commandExecution/requestApproval', params: { command: ['tag', 123] } },
    { method: 'item/commandExecution/requestApproval', params: { command: 'ls', additionalPermissions: {} } },
    { method: 'item/commandExecution/requestApproval', params: { commandActions: [{ type: 'read', path: '/a' }, { type: 'unknown' }] } }
  ]) {
    const parsedBad = parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', id: 87, ...bad }))
    assert.equal(parsedBad.kind === 'serverRequest' && parsedBad.scopeUnknown, true)
  }
  const cmdWithExtraPerm = parseCodexAppServerLine(
    JSON.stringify({ jsonrpc: '2.0', id: 86, method: 'item/commandExecution/requestApproval', params: { command: 'curl https://example.com', additionalPermissions: { network: { enabled: true } } } })
  )
  assert.equal(cmdWithExtraPerm.kind, 'serverRequest')
  if (cmdWithExtraPerm.kind === 'serverRequest') {
    assert.equal(cmdWithExtraPerm.scopeUnknown, false)
    assert.ok(cmdWithExtraPerm.summary.includes('[network] network'))
  }

  const mcpStart = parseCodexAppServerLine(
    JSON.stringify({ jsonrpc: '2.0', method: 'item/started', params: { item: { id: 'm-1', type: 'mcpToolCall', tool: 'read_page', status: 'inProgress', arguments: { tab_id: 'tab-1' } } } })
  )
  assert.equal(mcpStart.kind, 'tool')
  if (mcpStart.kind === 'tool') assert.equal(mcpStart.toolStatus, 'running')

  assert.deepEqual(
    parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', method: 'thread/tokenUsage/updated', params: { tokenUsage: { last: { inputTokens: 310, outputTokens: 84 } } } })),
    { kind: 'tokenUsage', threadId: undefined, turnId: undefined, usage: { inputTokens: 310, outputTokens: 84 } }
  )
  assert.deepEqual(
    parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: 'u1', status: 'interrupted', durationMs: 920 } } })),
    { kind: 'turnCompleted', threadId: undefined, turnId: 'u1', status: 'interrupted', durationMs: 920, error: undefined }
  )
  assert.deepEqual(
    parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'mcpServer/elicitation/request', params: { serverName: 'yarc', message: 'Allow read access' } })),
    { kind: 'serverRequest', id: 12, method: 'mcpServer/elicitation/request', approvalKind: 'elicitation', toolName: 'yarc', summary: 'Allow read access', itemId: undefined, threadId: undefined, turnId: undefined, mcpServer: 'yarc' }
  )
  assert.deepEqual(
    parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'custom/unknownRequest', params: {} })),
    { kind: 'unknownRequest', id: 99, method: 'custom/unknownRequest' }
  )

  const browserArgs = codexSpawnArgs({ mode: 'browser-only', mcp: { url: 'http://127.0.0.1:47821/mcp', token: 'tok' } })
  for (const required of ['approvals_reviewer="user"', 'web_search="disabled"', 'agents.enabled=false', `mcp_servers.${CODEX_PANEL_MCP_NAME}.enabled=true`, 'shell_tool', 'unified_exec', 'multi_agent', 'view_image']) {
    assert.ok(browserArgs.includes(required))
  }

  const fullArgs = codexSpawnArgs({ mode: 'full-access' })
  assert.ok(fullArgs.includes('approvals_reviewer="user"'))
  assert.equal(fullArgs.includes('shell_tool'), false)
  assert.equal(fullArgs.includes('agents.enabled=false'), false)

  assert.deepEqual(
    parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', method: 'error', params: { willRetry: true, error: { message: 'Temporary network blip' } } })),
    { kind: 'notice', threadId: undefined, turnId: undefined, text: 'Temporary network blip' }
  )
  assert.deepEqual(
    parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', method: 'error', params: { willRetry: false, error: { message: 'Auth expired' } } })),
    { kind: 'error', threadId: undefined, turnId: undefined, text: 'Auth expired' }
  )

  const browserThread = codexThreadStartParams(
    { cwd: '/tmp', mode: 'browser-only', model: 'default', systemPrompt: 'Browser only', mcp: { url: 'http://127.0.0.1:47821/mcp', token: 'tok' } },
    [CODEX_PANEL_MCP_NAME, 'yarc', 'linear']
  )
  assert.equal(browserThread.sandbox, 'read-only')
  assert.deepEqual(browserThread.config, { 'mcp_servers.yarc.enabled': false, 'mcp_servers.linear.enabled': false })

  const directThread = codexThreadStartParams({ cwd: '/tmp', mode: 'browser-only', model: 'default', systemPrompt: 'Direct' }, [CODEX_PANEL_MCP_NAME, 'yarc'])
  assert.deepEqual(directThread.config, { [`mcp_servers.${CODEX_PANEL_MCP_NAME}.enabled`]: false, 'mcp_servers.yarc.enabled': false })

  const fullThread = codexThreadStartParams({ cwd: '/tmp', mode: 'full-access', model: 'default', systemPrompt: '' })
  assert.equal(fullThread.approvalPolicy, 'untrusted')
  assert.equal(fullThread.approvalsReviewer, 'user')

  for (const provider of ['claude', 'codex'] as const) {
    assert.ok(PROVIDER_MODELS[provider].length >= 4)
    assert.ok(PROVIDER_EFFORTS[provider].includes('high'))
  }
  assert.equal(normalizeAiChatModel('claude', 'not-a-model'), DEFAULT_PROVIDER_MODEL.claude)
  assert.equal(normalizeAiChatModel('claude', 'sonnet'), 'sonnet')
})

test('findBinary resolves native Codex .exe from npm-installed Windows packages without spawning .cmd shims and ignores directories', () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-codex-win-'))
  try {
    const dirCollision = join(root, 'collision')
    mkdirSync(join(dirCollision, 'claude'), { recursive: true })
    assert.equal(findBinary('claude', dirCollision, 'linux', 'x64'), undefined)

    const hoistedDir = join(root, 'hoisted')
    mkdirSync(hoistedDir, { recursive: true })
    writeFileSync(join(hoistedDir, 'codex.cmd'), '@echo off\n')
    assert.equal(findBinary('codex', hoistedDir, 'win32', 'x64'), undefined)

    const hoistedExe = join(hoistedDir, 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'codex', 'codex.exe')
    mkdirSync(join(hoistedDir, 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'codex'), { recursive: true })
    writeFileSync(hoistedExe, '')
    assert.equal(findBinary('codex', hoistedDir, 'win32', 'x64'), hoistedExe)

    const nestedDir = join(root, 'nested')
    mkdirSync(nestedDir, { recursive: true })
    writeFileSync(join(nestedDir, 'codex.cmd'), '@echo off\n')
    const nestedExe = join(nestedDir, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-arm64', 'vendor', 'aarch64-pc-windows-msvc', 'codex', 'codex.exe')
    mkdirSync(join(nestedDir, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-arm64', 'vendor', 'aarch64-pc-windows-msvc', 'codex'), { recursive: true })
    writeFileSync(nestedExe, '')
    assert.equal(findBinary('codex', nestedDir, 'win32', 'arm64'), nestedExe)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('AiChatRunner surfaces resolved binary path on first start and fails closed when a CLI lacks required isolation flags', async (ctx) => {
  if (process.platform === 'win32') return ctx.skip('POSIX stub executable')
  const root = mkdtempSync(join(tmpdir(), 'yarc-runner-preflight-'))
  const binDir = join(root, 'bin')
  mkdirSync(binDir, { recursive: true })
  const origPath = process.env.PATH
  try {
    const stub = join(binDir, 'claude')
    writeFileSync(stub, '#!/bin/sh\necho "Usage: claude --input-format --output-format"\n')
    chmodSync(stub, 0o755)
    process.env.PATH = binDir

    const runner = new AiChatRunner(join(root, 'user-data'))
    const claudeInfo = runner.detectProviders().info.find((entry) => entry.id === 'claude')
    assert.equal(claudeInfo?.available, true)
    assert.equal(claudeInfo?.binaryPath, stub)

    const notices: string[] = []
    const exitMessage = await new Promise<string | undefined>((resolve) => {
      runner.spawn('claude', { mode: 'browser-only', model: 'default', effort: 'medium' }, { ...noopEvents, onNotice: (msg) => notices.push(msg), onExit: (msg) => resolve(msg) })
    })
    assert.equal(notices.length, 1)
    assert.ok(notices[0].includes(stub))
    assert.match(exitMessage ?? '', /required isolation flags/i)
    assert.match(exitMessage ?? '', /--strict-mcp-config/)
    runner.disposeAll()
  } finally {
    process.env.PATH = origPath
    rmSync(root, { recursive: true, force: true })
  }
})

test('Codex cancel during startup disposes synchronously and notifies onExit once', () => {
  let exitCount = 0
  let doneCount = 0
  const proc = spawnCodexProcess(
    { binary: process.execPath, cwd: tmpdir(), configDir: tmpdir(), env: process.env, mode: 'browser-only', model: 'default', effort: 'medium', systemPrompt: 'test' },
    { ...noopEvents, onDone: () => { doneCount++ }, onExit: () => { exitCount++ } }
  )
  proc.cancel()
  assert.equal(exitCount, 1)
  assert.equal(doneCount, 0)
  proc.cancel()
  proc.dispose()
  assert.equal(exitCount, 1)
})

test('Claude idle cancel reports interrupted without killing the process, and stdin EPIPE tears down once', async (ctx) => {
  if (process.platform === 'win32') return ctx.skip('POSIX shebang helper')
  const root = mkdtempSync(join(tmpdir(), 'yarc-stdin-epipe-'))
  try {
    const stub = join(root, 'fake-claude')
    writeFileSync(stub, `#!/bin/sh\nexec "${process.execPath}" -e "const fs=require('node:fs');try{fs.closeSync(0)}catch{};console.log(JSON.stringify({type:'rate_limit_event',rate_limit_info:{status:'waiting'}}));setInterval(()=>{},1000)"\n`)
    chmodSync(stub, 0o755)
    let exitCount = 0
    let interruptedCount = 0
    let exitMessage: string | undefined
    let proc!: ReturnType<typeof spawnClaudeProcess>
    const exited = new Promise<void>((resolve) => {
      proc = spawnClaudeProcess(
        { binary: stub, cwd: root, configDir: root, env: process.env, mode: 'browser-only', model: 'default', effort: 'medium', systemPrompt: 'test' },
        {
          ...noopEvents,
          onNotice: () => proc.send('x'.repeat(256 * 1024)),
          onDone: (_usage, status) => { if (status === 'interrupted') interruptedCount++ },
          onExit: (msg) => { exitCount++; exitMessage = msg; resolve() }
        }
      )
      proc.cancel()
    })
    await exited
    proc.dispose()
    assert.equal(interruptedCount, 1)
    assert.equal(exitCount, 1)
    assert.match(exitMessage ?? '', /Failed to communicate with Claude Code/i)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Claude queues send() while a cancel is pending so the interrupted result never closes the next turn', async (ctx) => {
  if (process.platform === 'win32') return ctx.skip('POSIX shebang helper')
  const root = mkdtempSync(join(tmpdir(), 'yarc-claude-queue-'))
  try {
    const stub = join(root, 'fake-claude')
    const scriptPath = join(root, 'stub.cjs')
    writeFileSync(
      scriptPath,
      [
        "const rl = require('node:readline').createInterface({ input: process.stdin });",
        'console.log(JSON.stringify({ type: "system", subtype: "init", tools: [] }));',
        'let turns = 0;',
        'rl.on("line", (line) => {',
        '  const msg = JSON.parse(line);',
        '  if (msg.type === "control_request" && msg.request?.subtype === "interrupt") {',
        '    setTimeout(() => console.log(JSON.stringify({ type: "result", is_error: false, result: "stale-cancelled-text" })), 30);',
        '  } else if (msg.type === "user") {',
        '    turns++;',
        '    if (turns === 2) console.log(JSON.stringify({ type: "result", is_error: false, result: "second-turn-ok" }));',
        '  }',
        '});'
      ].join('\n')
    )
    writeFileSync(stub, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}"\n`)
    chmodSync(stub, 0o755)
    const deltas: string[] = []
    const statuses: string[] = []
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out')), 4000)
      const proc = spawnClaudeProcess(
        { binary: stub, cwd: root, configDir: root, env: process.env, mode: 'browser-only', model: 'default', effort: 'medium' },
        {
          ...noopEvents,
          onDelta: (text) => deltas.push(text),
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
      proc.send('first')
      proc.cancel()
      proc.send('second')
    })
    assert.deepEqual(statuses, ['interrupted', 'completed'])
    assert.deepEqual(deltas, ['second-turn-ok'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
