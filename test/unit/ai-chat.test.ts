import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DEFAULT_AI_CHAT_RECIPES, PROVIDER_EFFORTS, PROVIDER_MODELS, expandAiChatPrompt } from '../../src/shared/ai-chat.ts'
import { AI_CHAT_WIDTH, aiChatWidthWithin, dockedAiChatLayout } from '../../src/shared/ai-chat-layout.ts'
import { claudeArgs, isAllowedYarcTool, parseClaudeStreamEvents, spawnClaudeProcess, unexpectedInitTools } from '../../src/main/core/ai-chat-claude.ts'
import { CODEX_PANEL_MCP_NAME, codexSpawnArgs, codexThreadStartParams, parseCodexAppServerLine, spawnCodexProcess } from '../../src/main/core/ai-chat-codex.ts'
import { findBinary } from '../../src/main/core/ai-chat-runner.ts'
import { AgentServer, authorizeRequest, objectSchema } from '../../src/main/net/agent-server.ts'

test('docked AI chat layout splits page and panel and hides temporarily when the window is too narrow', () => {
  const wide = dockedAiChatLayout({ x: 260, y: 32, width: 900, height: 700 }, 380, false)
  assert.deepEqual(wide.panel, { x: 780, y: 32, width: 380, height: 700 })
  assert.deepEqual(wide.page, { x: 260, y: 32, width: 514, height: 700 })

  const onLeft = dockedAiChatLayout({ x: 8, y: 32, width: 900, height: 700 }, 380, true)
  assert.deepEqual(onLeft.panel, { x: 8, y: 32, width: 380, height: 700 })
  assert.deepEqual(onLeft.page, { x: 394, y: 32, width: 514, height: 700 })

  const narrow = dockedAiChatLayout({ x: 260, y: 32, width: 560, height: 700 }, 380, false)
  assert.equal(narrow.panel, undefined)
  assert.deepEqual(narrow.page, { x: 260, y: 32, width: 560, height: 700 })
  assert.equal(aiChatWidthWithin(1400, 999), AI_CHAT_WIDTH.max)
  assert.equal(aiChatWidthWithin(1400, 120), AI_CHAT_WIDTH.min)
})

test('slash recipes expand locally and prompts sent to an agent never start with a slash', () => {
  const summary = expandAiChatPrompt('/summarize focus on pricing', DEFAULT_AI_CHAT_RECIPES)
  assert.match(summary, /Summarize the active page/)
  assert.match(summary, /focus on pricing/)
  assert.equal(summary.startsWith('/'), false)

  const unknown = expandAiChatPrompt('/browser open https://example.com', DEFAULT_AI_CHAT_RECIPES)
  assert.equal(unknown.startsWith('/'), false)
  assert.match(unknown, /\/browser open/)
})

test('ephemeral panel tokens authorize only their scoped space and never open external access', () => {
  const panelTokens = new Map([['panel-secret-token', { spaceId: 'space-work', clientLabel: 'Claude Code (Panel)' }]])
  const baseHeaders = { host: '127.0.0.1:47821' }

  const ok = authorizeRequest({ ...baseHeaders, authorization: 'Bearer panel-secret-token' }, 47821, undefined, panelTokens)
  assert.equal(ok.refused, undefined)
  assert.equal(ok.kind, 'panel')
  assert.equal(ok.spaceScope, 'space-work')

  const externalDenied = authorizeRequest({ ...baseHeaders, authorization: 'Bearer external-user-token' }, 47821, undefined, panelTokens)
  assert.equal(externalDenied.refused, 401)

  const originDenied = authorizeRequest({ ...baseHeaders, origin: 'https://evil.example', authorization: 'Bearer panel-secret-token' }, 47821, undefined, panelTokens)
  assert.equal(originDenied.refused, 403)
})

test('Claude stream parser verifies browser-only tool allowlist and parses stream events and control requests', () => {
  assert.equal(isAllowedYarcTool('mcp__yarc_panel__read_page'), true)
  assert.equal(isAllowedYarcTool('mcp__yarc__read_page'), false)
  assert.equal(isAllowedYarcTool('Bash'), false)
  assert.deepEqual(unexpectedInitTools(['mcp__yarc_panel__read_page', 'Bash', 'Read'], 'browser-only', true), ['Bash', 'Read'])
  assert.deepEqual(unexpectedInitTools(['mcp__yarc_panel__read_page'], 'browser-only', false), ['mcp__yarc_panel__read_page'])
  assert.deepEqual(unexpectedInitTools(['mcp__yarc_panel__read_page', 'Bash'], 'full-access', true), [])

  const delta = parseClaudeStreamEvents(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } } }))[0]
  assert.deepEqual(delta, { kind: 'delta', text: 'Hello', index: 0 })

  const thinking = parseClaudeStreamEvents(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Analyzing…' } } }))[0]
  assert.deepEqual(thinking, { kind: 'thinking', text: 'Analyzing…', index: 0 })

  const done = parseClaudeStreamEvents(JSON.stringify({ type: 'result', is_error: false, duration_ms: 1400, usage: { input_tokens: 50, output_tokens: 18 }, result: 'OK' }))[0]
  assert.equal(done.kind, 'done')
  assert.deepEqual(done.usage, { durationMs: 1400, inputTokens: 50, outputTokens: 18 })

  const control = parseClaudeStreamEvents(
    JSON.stringify({ type: 'control_request', request_id: 'req-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } })
  )[0]
  assert.equal(control.kind, 'controlRequest')
  assert.equal(control.toolName, 'Bash')
  assert.equal(control.requestId, 'req-1')

  // Multiple parallel tool_result blocks in a single user message must all resolve (never leave tools spinning).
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

  // Assistant snapshot reconciles non-streamed text/tool blocks.
  const snap = parseClaudeStreamEvents(
    JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Final summary' }] }
    })
  )[0]
  assert.equal(snap.kind, 'assistantSnapshot')
  assert.deepEqual(snap.snapshotBlocks, [{ kind: 'text', text: 'Final summary' }])
})

test('Codex app-server JSON-RPC parser handles streaming deltas, approvals, tools, usage, and turn completion', () => {
  const delta = parseCodexAppServerLine(
    JSON.stringify({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: 't1', turnId: 'u1', itemId: 'msg-1', delta: 'Hello ' } })
  )
  assert.deepEqual(delta, { kind: 'agentDelta', itemId: 'msg-1', delta: 'Hello ' })

  const reason = parseCodexAppServerLine(
    JSON.stringify({ jsonrpc: '2.0', method: 'item/reasoning/summaryTextDelta', params: { itemId: 'r-1', delta: 'Analyzing résumé' } })
  )
  assert.deepEqual(reason, { kind: 'reasoningDelta', itemId: 'r-1', delta: 'Analyzing résumé' })

  const approval = parseCodexAppServerLine(
    JSON.stringify({ jsonrpc: '2.0', id: 77, method: 'item/commandExecution/requestApproval', params: { command: 'git status' } })
  )
  assert.deepEqual(approval, {
    kind: 'serverRequest',
    id: 77,
    method: 'item/commandExecution/requestApproval',
    approvalKind: 'decision',
    toolName: 'Bash',
    summary: 'git status'
  })

  const permApproval = parseCodexAppServerLine(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 78,
      method: 'item/permissions/requestApproval',
      params: { reason: 'Allow network', permissions: { network: { enabled: true } } }
    })
  )
  assert.deepEqual(permApproval, {
    kind: 'serverRequest',
    id: 78,
    method: 'item/permissions/requestApproval',
    approvalKind: 'permissions',
    toolName: 'Permissions',
    summary: 'Allow network',
    requestedPermissions: { network: { enabled: true } }
  })

  const mcpStart = parseCodexAppServerLine(
    JSON.stringify({ jsonrpc: '2.0', method: 'item/started', params: { item: { id: 'm-1', type: 'mcpToolCall', tool: 'read_page', status: 'inProgress', arguments: { tab_id: 'tab-1' } } } })
  )
  assert.equal(mcpStart.kind, 'tool')
  if (mcpStart.kind === 'tool') {
    assert.equal(mcpStart.toolName, 'read_page')
    assert.equal(mcpStart.toolStatus, 'running')
  }

  const usage = parseCodexAppServerLine(
    JSON.stringify({ jsonrpc: '2.0', method: 'thread/tokenUsage/updated', params: { tokenUsage: { last: { inputTokens: 310, outputTokens: 84 } } } })
  )
  assert.deepEqual(usage, { kind: 'tokenUsage', usage: { inputTokens: 310, outputTokens: 84 } })

  const done = parseCodexAppServerLine(
    JSON.stringify({ jsonrpc: '2.0', method: 'turn/completed', params: { turn: { id: 'u1', status: 'interrupted', durationMs: 920 } } })
  )
  assert.deepEqual(done, { kind: 'turnCompleted', status: 'interrupted', durationMs: 920, error: undefined })

  const mcpAsk = parseCodexAppServerLine(
    JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'mcpServer/elicitation/request', params: { serverName: 'yarc', message: 'Allow read access' } })
  )
  assert.deepEqual(mcpAsk, {
    kind: 'serverRequest',
    id: 12,
    method: 'mcpServer/elicitation/request',
    approvalKind: 'elicitation',
    toolName: 'yarc',
    summary: 'Allow read access',
    mcpServer: 'yarc'
  })

  const unknownReq = parseCodexAppServerLine(JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'custom/unknownRequest', params: {} }))
  assert.deepEqual(unknownReq, { kind: 'unknownRequest', id: 99, method: 'custom/unknownRequest' })

  const browserArgs = codexSpawnArgs({ mode: 'browser-only', mcp: { url: 'http://127.0.0.1:47821/mcp', token: 'tok' } })
  assert.ok(browserArgs.includes('approvals_reviewer="user"'))
  assert.ok(browserArgs.includes('web_search="disabled"'))
  assert.ok(browserArgs.includes(`mcp_servers.${CODEX_PANEL_MCP_NAME}.enabled=true`))
  assert.ok(browserArgs.includes('shell_tool'))
  assert.ok(browserArgs.includes('unified_exec'))
  assert.ok(browserArgs.includes('multi_agent'))
  assert.ok(browserArgs.includes('view_image'))

  const fullArgs = codexSpawnArgs({ mode: 'full-access' })
  assert.ok(fullArgs.includes('approvals_reviewer="user"'))
  assert.equal(fullArgs.includes('shell_tool'), false)
  assert.equal(fullArgs.includes('web_search="disabled"'), false)

  const retryErr = parseCodexAppServerLine(
    JSON.stringify({ jsonrpc: '2.0', method: 'error', params: { willRetry: true, error: { message: 'Temporary network blip' } } })
  )
  assert.deepEqual(retryErr, { kind: 'notice', text: 'Temporary network blip' })

  const fatalErr = parseCodexAppServerLine(
    JSON.stringify({ jsonrpc: '2.0', method: 'error', params: { willRetry: false, error: { message: 'Auth expired' } } })
  )
  assert.deepEqual(fatalErr, { kind: 'error', text: 'Auth expired' })

  const browserThread = codexThreadStartParams(
    { cwd: '/tmp', mode: 'browser-only', model: 'default', systemPrompt: 'Browser only', mcp: { url: 'http://127.0.0.1:47821/mcp', token: 'tok' } },
    [CODEX_PANEL_MCP_NAME, 'yarc', 'linear', 'superhuman-mail']
  )
  assert.equal(browserThread.approvalsReviewer, 'user')
  assert.equal(browserThread.approvalPolicy, 'untrusted')
  assert.equal(browserThread.sandbox, 'read-only')
  assert.deepEqual(browserThread.config, {
    'mcp_servers.yarc.enabled': false,
    'mcp_servers.linear.enabled': false,
    'mcp_servers.superhuman-mail.enabled': false
  })

  const directThread = codexThreadStartParams(
    { cwd: '/tmp', mode: 'browser-only', model: 'default', systemPrompt: 'Direct without MCP' },
    [CODEX_PANEL_MCP_NAME, 'yarc', 'linear']
  )
  assert.deepEqual(directThread.config, {
    [`mcp_servers.${CODEX_PANEL_MCP_NAME}.enabled`]: false,
    'mcp_servers.yarc.enabled': false,
    'mcp_servers.linear.enabled': false
  })

  const fullThread = codexThreadStartParams({ cwd: '/tmp', mode: 'full-access', model: 'default', systemPrompt: '' })
  assert.equal(fullThread.approvalPolicy, 'untrusted')
  assert.equal(fullThread.approvalsReviewer, 'user')

  for (const provider of ['claude', 'codex'] as const) {
    assert.ok(PROVIDER_MODELS[provider].length >= 4)
    assert.ok(PROVIDER_EFFORTS[provider].includes('high'))
  }
})

test('findBinary resolves native Codex .exe from npm-installed Windows packages without spawning .cmd shims', () => {
  const root = mkdtempSync(join(tmpdir(), 'yarc-codex-win-'))
  try {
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
    const nestedExe = join(
      nestedDir,
      'node_modules',
      '@openai',
      'codex',
      'node_modules',
      '@openai',
      'codex-win32-arm64',
      'vendor',
      'aarch64-pc-windows-msvc',
      'codex',
      'codex.exe'
    )
    mkdirSync(join(nestedDir, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-arm64', 'vendor', 'aarch64-pc-windows-msvc', 'codex'), {
      recursive: true
    })
    writeFileSync(nestedExe, '')
    assert.equal(findBinary('codex', nestedDir, 'win32', 'arm64'), nestedExe)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Codex cancel during startup (before threadId is ready) synchronously disposes the stalled process and notifies onExit once', () => {
  let exitCount = 0
  let doneCount = 0
  const proc = spawnCodexProcess(
    {
      binary: process.execPath,
      cwd: tmpdir(),
      configDir: tmpdir(),
      env: process.env,
      mode: 'browser-only',
      model: 'default',
      effort: 'medium',
      systemPrompt: 'test'
    },
    {
      onDelta: () => {},
      onThinking: () => {},
      onTool: () => {},
      onPermission: () => {},
      onDone: () => {
        doneCount++
      },
      onError: () => {},
      onExit: () => {
        exitCount++
      }
    }
  )
  proc.cancel()
  assert.equal(exitCount, 1)
  assert.equal(doneCount, 0)
  // Second cancel or dispose must not emit a duplicate onExit.
  proc.cancel()
  proc.dispose()
  assert.equal(exitCount, 1)
})

test('Claude adapter tears down and notifies onExit once when a child closes stdin but stays alive', async (ctx) => {
  if (process.platform === 'win32') return ctx.skip('POSIX shebang helper')
  const root = mkdtempSync(join(tmpdir(), 'yarc-stdin-epipe-'))
  try {
    const stub = join(root, 'fake-claude')
    writeFileSync(
      stub,
      `#!/bin/sh\nexec "${process.execPath}" -e "const fs=require('node:fs');try{fs.closeSync(0)}catch{};setInterval(()=>{},1000)"\n`
    )
    chmodSync(stub, 0o755)
    let exitCount = 0
    let exitMessage: string | undefined
    const exited = new Promise<void>((resolve) => {
      const proc = spawnClaudeProcess(
        {
          binary: stub,
          cwd: root,
          configDir: root,
          env: process.env,
          mode: 'browser-only',
          model: 'default',
          effort: 'medium',
          systemPrompt: 'test'
        },
        {
          onDelta: () => {},
          onThinking: () => {},
          onTool: () => {},
          onPermission: () => {},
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
    await exited
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal(exitCount, 1)
    assert.match(exitMessage ?? '', /Failed to communicate with Claude Code/i)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('claudeArgs configures stdio permission prompts in full-access and disables prompts in browser-only', () => {
  const browser = claudeArgs({ mode: 'browser-only', effort: 'medium', model: 'default', systemPrompt: 'sys' }, '/tmp/mcp.json')
  assert.ok(browser.includes('--tools') && browser[browser.indexOf('--tools') + 1] === '')
  assert.ok(browser.includes('--strict-mcp-config'))
  assert.equal(browser[browser.indexOf('--permission-mode') + 1], 'manual')
  assert.equal(browser[browser.indexOf('--permission-prompts') + 1], 'none')
  assert.equal(browser.includes('--permission-prompt-tool'), false)
  assert.equal(browser[browser.indexOf('--allowedTools') + 1], 'mcp__yarc_panel__*')

  const full = claudeArgs({ mode: 'full-access', effort: 'high', model: 'opus', systemPrompt: 'sys' }, '/tmp/mcp.json')
  assert.equal(full.includes('--tools'), false)
  assert.equal(full.includes('--strict-mcp-config'), false)
  assert.equal(full[full.indexOf('--permission-mode') + 1], 'manual')
  assert.equal(full[full.indexOf('--permission-prompts') + 1], 'host')
  assert.equal(full[full.indexOf('--permission-prompt-tool') + 1], 'stdio')
  assert.equal(full[full.indexOf('--model') + 1], 'opus')
})

test('AgentServer exposes panel-only tools exclusively to panel sessions and rejects external callers', async () => {
  const publicTools = [{ name: 'list_spaces', description: 'List', inputSchema: objectSchema({}) }]
  const panelTools = [...publicTools, { name: 'request_access', description: 'Ask', inputSchema: objectSchema({}) }]
  const calls: string[] = []
  const port = 49152 + Math.floor(Math.random() * 10000)
  const externalToken = 'a'.repeat(40)
  const server = new AgentServer(
    {
      tools: (kind) => (kind === 'panel' ? panelTools : publicTools),
      call: async (name, _args, ctx) => {
        calls.push(`${ctx.kind}:${name}`)
        return [{ type: 'text', text: 'ok' }]
      },
      sessionsChanged: () => {}
    },
    port,
    externalToken,
    'test'
  )
  await server.listen()
  try {
    const panelToken = server.grantPanelToken('space-1', 'Claude Code (Panel)')
    const rpc = async (token: string, sessionId: string | undefined, payload: object) => {
      const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
      if (sessionId) headers['Mcp-Session-Id'] = sessionId
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers, body: JSON.stringify(payload) })
      return { status: res.status, sessionId: res.headers.get('mcp-session-id') ?? undefined, body: await res.json() as any }
    }

    const extInit = await rpc(externalToken, undefined, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    const extList = await rpc(externalToken, extInit.sessionId, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.deepEqual(extList.body.result.tools.map((tool: { name: string }) => tool.name), ['list_spaces'])
    const extCall = await rpc(externalToken, extInit.sessionId, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'request_access', arguments: {} } })
    assert.equal(extCall.body.error.code, -32602)

    const panelInit = await rpc(panelToken, undefined, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    const panelList = await rpc(panelToken, panelInit.sessionId, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.deepEqual(panelList.body.result.tools.map((tool: { name: string }) => tool.name), ['list_spaces', 'request_access'])
    const panelCall = await rpc(panelToken, panelInit.sessionId, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'request_access', arguments: {} } })
    assert.equal(panelCall.body.result.content[0].text, 'ok')
    assert.deepEqual(calls, ['panel:request_access'])

    assert.equal(server.hasPanelTokensForSpace('space-1'), true)
    assert.equal(server.revokePanelToken(panelToken), 'space-1')
    assert.equal(server.hasPanelTokensForSpace('space-1'), false)
  } finally {
    server.close()
  }
})
