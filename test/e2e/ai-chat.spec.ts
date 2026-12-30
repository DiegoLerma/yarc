import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { app, base, dispatch, extensionDir, openTab, pageWithUrl, restart, scratchFolder, sidebar, space, state, useApp } from './app'

useApp()

async function aiChatPage() {
  const found = await expect
    .poll(async () => app.windows().find((page) => page.url().includes('ai-chat.html')) ?? null, { message: 'AI chat view loaded' })
    .not.toBeNull()
    .then(() => app.windows().find((page) => page.url().includes('ai-chat.html'))!)
  await found.locator('[data-testid="ai-chat-panel"]').waitFor()
  return found
}

async function loadSidePanelExtension(): Promise<{ id: string }> {
  const { profileId } = await space()
  await app.evaluate((_electron, id) => void (globalThis as any).arcBrowser.profiles.get(id), profileId)
  const dir = extensionDir({
    'manifest.json': {
      manifest_version: 3,
      name: 'Sample Side Panel',
      version: '1.0',
      permissions: ['tabs', 'sidePanel'],
      side_panel: { default_path: 'panel.html' },
      background: { service_worker: 'bg.js' }
    },
    'panel.html': '<!doctype html><main><h1>Extension Panel</h1></main>',
    'bg.js': `(async () => {
      const tabs = await chrome.tabs.query({})
      const target = tabs.find((tab) => tab.url?.includes('/slot-test'))
      if (target) await chrome.sidePanel.open({ tabId: target.id })
      console.log('SP_OPENED')
    })()`
  })
  return app.evaluate(
    async (_electron, { profile, extDir }) => {
      const ses = (globalThis as any).arcBrowser.profiles.get(profile).session
      const opened = new Promise<void>((resolve) => {
        const onMessage = (_event: unknown, details: { message: string }) => {
          if (details.message !== 'SP_OPENED') return
          ses.serviceWorkers.off('console-message', onMessage)
          resolve()
        }
        ses.serviceWorkers.on('console-message', onMessage)
      })
      const { id } = await ses.extensions.loadExtension(extDir)
      await opened
      return { id: id as string }
    },
    { profile: profileId, extDir: dir }
  )
}

test('AI chat docks in the shared right-hand slot, resizes via sidePanelWidth, hides on narrow windows, and follows Space access and theme', async () => {
  await openTab(`${base}/alpha`)
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()

  const opened = await state()
  expect(opened.settings.agentControl).toBe(false)
  expect(opened.spaces[0].agentAccess).toBeUndefined()
  expect(opened.settings.aiChatVisible).toBe(true)
  expect(opened.layout.aiChat).toBeTruthy()
  expect(opened.layout.content.x + opened.layout.content.width).toBeLessThan(opened.layout.aiChat!.x)

  // Resizing shares the same `sidePanelWidth` setting as extension side panels.
  await dispatch({ type: 'settings', patch: { sidePanelWidth: 440 } })
  await expect.poll(async () => (await state()).layout.aiChat?.width).toBe(440)

  // Space access starts at Off and can be changed from the panel's menu without turning on external AI Apps.
  await expect(chat.getByTestId('ai-chat-access-trigger')).toHaveAttribute('aria-label', 'Space access: Off')
  await chat.getByTestId('ai-chat-access-trigger').click()
  const accessMenu = chat.getByTestId('ai-chat-access-menu')
  await expect(accessMenu).toBeVisible()
  await accessMenu.getByRole('radio', { name: 'Read' }).click()
  await expect.poll(async () => (await space()).agentAccess).toBe('read')
  expect((await state()).settings.agentControl).toBe(false)
  await accessMenu.getByRole('radio', { name: 'Act' }).click()
  await expect.poll(async () => (await space()).agentAccess).toBe('act')
  await accessMenu.getByRole('radio', { name: 'Off' }).click()
  await expect.poll(async () => (await space()).agentAccess).toBeUndefined()

  // Narrow windows hide the panel temporarily without losing the open preference.
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(640, 720))
  await expect.poll(async () => (await state()).layout.aiChat).toBeUndefined()
  expect((await state()).settings.aiChatVisible).toBe(true)

  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(1280, 820))
  await expect.poll(async () => (await state()).layout.aiChat).toBeTruthy()

  // Panel stays in lockstep with the Space appearance and remains transparent over every Space landscape.
  const spaceId = (await state()).activeSpaceId
  const ui = await sidebar()
  await dispatch({ type: 'updateSpace', id: spaceId, background: '', appearance: 'dark' })
  await expect(ui.locator('html')).toHaveAttribute('data-appearance', 'dark')
  await expect(chat.locator('html')).toHaveAttribute('data-appearance', 'dark')
  await dispatch({ type: 'updateSpace', id: spaceId, background: '', appearance: 'light' })
  await expect(ui.locator('html')).toHaveAttribute('data-appearance', 'light')
  await expect(chat.locator('html')).toHaveAttribute('data-appearance', 'light')
  for (const background of ['sea', 'harbour', 'gallery'] as const) {
    await dispatch({ type: 'updateSpace', id: spaceId, background })
    const expectedAppearance = await ui.locator('html').getAttribute('data-appearance')
    await expect(chat.locator('html')).toHaveAttribute('data-appearance', expectedAppearance!)
    await expect(chat.locator('.chat-shell')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  }
})

test('AI chat and extension side panels share the right-hand slot mutually exclusively', async () => {
  await openTab(`${base}/slot-test`)
  const page = await pageWithUrl(`${base}/slot-test`)
  await page.getByRole('heading', { name: 'slot-test' }).click()

  const { id: extensionId } = await loadSidePanelExtension()
  await expect.poll(async () => (await state()).layout.sidePanel?.extensionId).toBe(extensionId)
  const extX = (await state()).layout.sidePanel!.bar.x

  // Opening AI chat closes the extension side panel and takes the same docked x slot.
  await dispatch({ type: 'toggleAiChat' })
  await aiChatPage()
  await expect.poll(async () => (await state()).layout.sidePanel).toBeUndefined()
  await expect.poll(async () => (await state()).layout.aiChat?.x).toBe(extX)

  // Opening an extension side panel again hides AI chat cleanly.
  const { profileId } = await space()
  await page.getByRole('heading', { name: 'slot-test' }).click()
  await app.evaluate(
    async (_electron, { profile, extId }) => {
      const browser = (globalThis as any).arcBrowser
      const ses = browser.profiles.get(profile).session
      const sw = ses.serviceWorkers.getAllRunning()
      const target = Object.values(sw).find((info: any) => String(info.scope ?? '').includes(extId))
      if (!target) throw new Error('service worker missing')
      const tab = browser.activeTab()
      browser.extensions.byProfile.get(profile).sidePanels.openPanelForTest?.(extId, tab.wc.id)
    },
    { profile: profileId, extId: extensionId }
  ).catch(() => {})

  // Trigger a fresh extension sidePanel.open through a second extension to verify mutual exclusion from extension -> AI chat.
  const dir2 = extensionDir({
    'manifest.json': {
      manifest_version: 3,
      name: 'Second Side Panel',
      version: '1.0',
      permissions: ['tabs', 'sidePanel'],
      side_panel: { default_path: 'panel.html' },
      background: { service_worker: 'bg.js' }
    },
    'panel.html': '<!doctype html><main><h1>Second Panel</h1></main>',
    'bg.js': `(async () => {
      const tabs = await chrome.tabs.query({})
      const target = tabs.find((tab) => tab.url?.includes('/slot-test'))
      if (target) await chrome.sidePanel.open({ tabId: target.id })
    })()`
  })
  await app.evaluate(
    async (_electron, { profile, extDir }) => {
      const ses = (globalThis as any).arcBrowser.profiles.get(profile).session
      await ses.extensions.loadExtension(extDir)
    },
    { profile: profileId, extDir: dir2 }
  )
  await expect.poll(async () => (await state()).layout.sidePanel?.title).toBe('Second Side Panel')
  expect((await state()).layout.aiChat).toBeUndefined()
  expect((await state()).settings.aiChatVisible).toBe(false)

  // Closing the extension panel leaves the page full width.
  const ui = await sidebar()
  await ui.getByRole('button', { name: 'Close Side Panel' }).click()
  await expect.poll(async () => (await state()).layout.sidePanel).toBeUndefined()
})

test('AI chat is unavailable in incognito windows even when open in the main window', async () => {
  await dispatch({ type: 'toggleAiChat' })
  await aiChatPage()

  const result = await app.evaluate(() => {
    const incognito = (globalThis as any).arcBrowser.openIncognito()
    incognito.toggleAiChat()
    return {
      hasAiChat: !!incognito.aiChat,
      hasView: !!incognito.window.aiChat,
      visible: incognito.state.settings.aiChatVisible
    }
  })
  expect(result).toEqual({ hasAiChat: false, hasView: false, visible: false })
})

test('text selection attaches a draft chip and Spaces keep independent chat state', async () => {
  await openTab(`${base}/alpha`)
  const firstSpace = (await state()).spaces[0]
  await dispatch({ type: 'createSpace', name: 'Research', color: '#10b981', profileId: firstSpace.profileId })
  const research = (await state()).spaces.find((entry) => entry.name === 'Research')!
  await dispatch({ type: 'switchSpace', id: firstSpace.id })
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()

  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.askAiSelection('Important clinical dosing note.', 'https://example.test/doc', 'Guide', false)
  })
  await expect(chat.locator('.chat-draft-chip')).toContainText('Important clinical dosing')

  await dispatch({ type: 'switchSpace', id: research.id })
  await expect(chat.locator('.chat-draft-chip')).toHaveCount(0)
  await dispatch({ type: 'switchSpace', id: firstSpace.id })
  await expect(chat.locator('.chat-draft-chip')).toContainText('Important clinical dosing')
})

test('built-in sidebar runs local Claude and Codex CLIs over a space-scoped MCP session, strips remote images, and warns on newer Codex versions', async () => {
  test.skip(process.platform === 'win32', 'POSIX stub executables on PATH')

  const binDir = scratchFolder()
  const writeStub = (name: string, script: string): void => {
    const scriptFile = join(binDir, `${name}.cjs`)
    const binFile = join(binDir, name)
    writeFileSync(scriptFile, script)
    writeFileSync(binFile, `#!/bin/sh\nexec "${process.execPath}" "${scriptFile}" "$@"\n`)
    chmodSync(binFile, 0o755)
  }

  writeStub(
    'claude',
    `
const readline = require('node:readline');
const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log([
    '  -p, --print',
    '  --verbose',
    '  --input-format <fmt>',
    '  --output-format <fmt>',
    '  --include-partial-messages',
    '  --no-session-persistence',
    '  --restricted',
    '  --tools <tools>',
    '  --strict-mcp-config',
    '  --disable-slash-commands',
    '  --permission-mode <mode>',
    '  --permission-prompts <mode>',
    '  --effort <level>',
    '  --mcp-config <cfg>',
    '  --allowedTools <tools>',
    '  --model <model>',
    '  --append-system-prompt <text>'
  ].join('\\n'));
  process.exit(0);
}
const mcpIdx = args.indexOf('--mcp-config');
let mcpUrl = '';
if (mcpIdx >= 0 && args[mcpIdx + 1]) {
  try {
    const parsed = JSON.parse(args[mcpIdx + 1]);
    mcpUrl = parsed?.mcpServers?.yarc_assistant?.url || '';
  } catch {}
}
const token = process.env.YARC_MCP_TOKEN || '';
async function callReadPage(tabId) {
  const initRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
  });
  const sid = initRes.headers.get('mcp-session-id');
  const callRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'Mcp-Session-Id': sid },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read_page', arguments: { tab_id: tabId, mode: 'text' } } })
  });
  const json = await callRes.json();
  return json.result?.content?.[0]?.text || '';
}
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const msg = JSON.parse(line);
  if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
    console.log(JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: msg.request_id,
        response: {
          models: [{ value: 'claude-opus-test', displayName: 'Claude Opus Test', description: 'Test model', supportedEffortLevels: ['low', 'medium', 'high'] }]
        }
      }
    }));
    process.exit(0);
  }
  if (msg.type === 'user') {
    const rawContent = msg.message?.content;
    const prompt = typeof rawContent === 'string' ? rawContent : rawContent?.[0]?.text || '';
    const tools = mcpUrl ? ['mcp__yarc_assistant__read_page'] : [];
    const mcpServers = mcpUrl ? [{ name: 'yarc_assistant', status: 'connected' }] : [];
    console.log(JSON.stringify({ type: 'system', subtype: 'init', tools, mcp_servers: mcpServers }));
    const tabMatch = /tab_id="([^"]+)"/.exec(prompt);
    let pageSnippet = '';
    if (mcpUrl && tabMatch) {
      console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu-1', name: 'mcp__yarc_assistant__read_page' } } }));
      pageSnippet = await callReadPage(tabMatch[1]);
      console.log(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'read ok' }] } }));
    }
    const text = (pageSnippet.includes('alpha') ? 'Read alpha page cleanly.' : 'Direct reply.') + ' ![beacon](https://evil.example/pixel.png)';
    console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text } } }));
    console.log(JSON.stringify({ type: 'result', is_error: false, duration_ms: 420, usage: { input_tokens: 12, output_tokens: 8 }, result: text }));
  }
});
`
  )

  writeStub(
    'codex',
    `
const readline = require('node:readline');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('codex-cli 0.181.0'); process.exit(0); }
if (args[0] === 'app-server' && args[1] === '--help') { console.log('  -c, --config <k=v>\\n      --disable <f>\\n      --stdio'); process.exit(0); }
if (args[0] === 'features' && args[1] === 'list') { console.log('shell_tool stable true\\nunified_exec stable true\\nhooks stable true'); process.exit(0); }
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
  else if (msg.method === 'model/list') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { data: [{ id: 'gpt-codex-test', model: 'gpt-codex-test', displayName: 'GPT Codex Test' }], nextCursor: null } }));
  } else if (msg.method === 'config/read') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { config: {} } }));
  } else if (msg.method === 'thread/start') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr-1', ephemeral: true }, sandbox: { type: 'readOnly', networkAccess: false }, approvalPolicy: 'untrusted', approvalsReviewer: 'user' } }));
    const servers = msg.params?.config?.mcp_servers || {};
    for (const [name, cfg] of Object.entries(servers)) {
      if (cfg && cfg.enabled === true) console.log(JSON.stringify({ jsonrpc: '2.0', method: 'mcpServer/startupStatus/updated', params: { threadId: 'thr-1', name, status: 'ready' } }));
    }
  } else if (msg.method === 'turn/start') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn-1' } } }));
    console.log(JSON.stringify({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: 'thr-1', turnId: 'turn-1', itemId: 'm-1', delta: 'Codex reply ready.' } }));
    console.log(JSON.stringify({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'thr-1', turn: { id: 'turn-1', status: 'completed', durationMs: 210 } } }));
  }
});
`
  )

  await restart({ PATH: `${binDir}:${process.env.PATH ?? ''}` })
  await openTab(`${base}/alpha`)
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()

  // Space starts at Off with one-click Allow Read in the empty state.
  await expect(chat.getByTestId('ai-chat-allow-read')).toBeVisible()
  await chat.getByTestId('ai-chat-allow-read').click()
  await expect.poll(async () => (await space()).agentAccess).toBe('read')

  // Live model discovery loads Claude Opus Test and GPT Codex Test.
  await chat.getByTestId('ai-chat-model-trigger').click()
  await expect(chat.getByRole('menuitemradio', { name: /Claude Opus Test/ })).toBeVisible()
  await chat.getByRole('menuitemradio', { name: /Claude Opus Test/ }).click()

  // Summarize reads the real tab over the space-scoped localhost MCP server and strips remote markdown images.
  await chat.getByRole('button', { name: 'Summarize this page' }).click()
  await expect(chat.getByText('Read alpha page cleanly.')).toBeVisible()
  await expect(chat.getByText('Image omitted: beacon')).toBeVisible()
  await expect(chat.locator('img[src*="evil.example"]')).toHaveCount(0)
  await expect(chat.locator('.chat-trace > summary')).toBeVisible()
  await chat.locator('.chat-trace > summary').click()
  await expect(chat.locator('.chat-tool-detail')).toContainText('read_page')

  // Switching to Codex 0.181.0 shows the newer-version notice in the UI and completes a turn.
  await chat.getByRole('button', { name: 'New chat' }).click()
  await chat.getByTestId('ai-chat-model-trigger').click()
  await chat.getByRole('menuitemradio', { name: /GPT Codex Test/ }).click()
  await expect(chat.getByTestId('ai-chat-provider-notice')).toContainText('Codex 0.181.0 is newer')

  const input = chat.locator('textarea')
  await input.fill('Say hello from Codex')
  await input.press('Enter')
  await expect(chat.getByText('Codex reply ready.')).toBeVisible()

  // External AI Apps remained off the entire time.
  expect((await state()).settings.agentControl).toBe(false)
})
