import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { app, base, dispatch, extensionDir, openTab, otherSite, pageWithUrl, restart, scratchFolder, sidebar, space, state, useApp } from './app'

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

  // Resizing shares the same `sidePanelWidth` setting as extension side panels (fit within 1024px CI displays too).
  await dispatch({ type: 'settings', patch: { sidePanelWidth: 300 } })
  await expect.poll(async () => (await state()).settings.sidePanelWidth).toBe(300)
  await expect.poll(async () => (await state()).layout.aiChat?.width).toBe(300)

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

test('text selection attaches a draft chip, New chat clears selection, Spaces isolate state, and Little Windows never cross profiles', async () => {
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

  // Cross-profile selection requests are refused cleanly.
  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.askAiSelection('Secret from another profile', 'https://other.test', 'Other', false, 'foreign-profile-id')
  })
  await expect(chat.locator('.chat-draft-chip')).toContainText('Important clinical dosing')

  await dispatch({ type: 'switchSpace', id: research.id })
  await expect(chat.locator('.chat-draft-chip')).toHaveCount(0)
  await dispatch({ type: 'switchSpace', id: firstSpace.id })
  await expect(chat.locator('.chat-draft-chip')).toContainText('Important clinical dosing')

  // Clicking New chat clears attached selection even on an empty thread.
  await chat.getByRole('button', { name: 'New chat' }).click()
  await expect(chat.locator('.chat-draft-chip')).toHaveCount(0)
})

test('built-in sidebar runs local Claude and Codex CLIs, enforces first-turn Act approval, renders tables and lists, strips remote images, and warns on newer Codex versions', async () => {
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
const modelIdx = args.indexOf('--model');
const requestedModel = modelIdx >= 0 ? args[modelIdx + 1] : '';
const mcpIdx = args.indexOf('--mcp-config');
let mcpUrl = '';
if (mcpIdx >= 0 && args[mcpIdx + 1]) {
  try {
    const parsed = JSON.parse(args[mcpIdx + 1]);
    mcpUrl = parsed?.mcpServers?.yarc_assistant?.url || '';
  } catch {}
}
const token = process.env.YARC_MCP_TOKEN || '';
async function callMcp(name, argumentsObj) {
  const initRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
  });
  const sid = initRes.headers.get('mcp-session-id');
  const callRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'Mcp-Session-Id': sid },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: argumentsObj } })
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
    const tools = mcpUrl ? ['mcp__yarc_assistant__read_page', 'mcp__yarc_assistant__open_tab'] : [];
    const mcpServers = mcpUrl ? [{ name: 'yarc_assistant', status: 'connected' }] : [];
    console.log(JSON.stringify({ type: 'system', subtype: 'init', tools, mcp_servers: mcpServers }));
    if (prompt.includes('ECHO_PROMPT')) {
      const reply = 'PROMPT_SEEN:' + prompt;
      console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply } } }));
      console.log(JSON.stringify({ type: 'result', is_error: false, duration_ms: 80, result: reply }));
      return;
    }
    const openMatch = /OPEN_NEW_SITE:(https?:\\/\\/[^\\s]+)/.exec(prompt);
    if (mcpUrl && openMatch) {
      console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu-open', name: 'mcp__yarc_assistant__open_tab' } } }));
      const outcome = await callMcp('open_tab', { url: openMatch[1] });
      console.log(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-open', content: outcome }] } }));
      const reply = 'Open result: ' + outcome;
      console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: reply } } }));
      console.log(JSON.stringify({ type: 'result', is_error: false, duration_ms: 150, result: reply }));
      return;
    }
    const tabMatch = /tab_id="([^"]+)"/.exec(prompt);
    let pageSnippet = '';
    if (mcpUrl && tabMatch) {
      console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu-1', name: 'mcp__yarc_assistant__read_page' } } }));
      pageSnippet = await callMcp('read_page', { tab_id: tabMatch[1], mode: 'text' });
      console.log(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'read ok' }] } }));
    }
    const text = [
      (pageSnippet.includes('alpha') ? 'Read alpha page cleanly with ' + requestedModel + '.' : 'Direct reply.') + ' ![beacon](https://evil.example/pixel.png)',
      '',
      '#### Summary Table',
      '| Key | Value |',
      '| --- | --- |',
      '| Model | ' + requestedModel + ' |',
      '',
      '1. Step one',
      '   - Sub bullet',
      '2. Step two'
    ].join('\\n');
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

  // Composer draft text survives switching Spaces and back, and resets on New chat.
  const firstSpace = (await state()).spaces[0]
  await dispatch({ type: 'createSpace', name: 'DraftSpace', color: '#10b981', profileId: firstSpace.profileId })
  const secondSpace = (await state()).spaces.find((entry) => entry.name === 'DraftSpace')!
  await dispatch({ type: 'switchSpace', id: firstSpace.id })
  await chat.locator('textarea').fill('Unsent draft in first space')
  await dispatch({ type: 'switchSpace', id: secondSpace.id })
  await expect(chat.locator('textarea')).toHaveValue('')
  await dispatch({ type: 'switchSpace', id: firstSpace.id })
  await expect(chat.locator('textarea')).toHaveValue('Unsent draft in first space')
  await chat.getByRole('button', { name: 'New chat' }).click()
  await expect(chat.locator('textarea')).toHaveValue('')

  // First turn in Act mode with an active tab triggers YARC's new-site approval gate, and Stop revokes the pending approval immediately.
  await expect(chat.getByTestId('ai-chat-allow-act')).toBeVisible()
  await chat.getByTestId('ai-chat-allow-act').click()
  await expect.poll(async () => (await space()).agentAccess).toBe('act')
  // Wait for live model discovery to reconcile the empty thread to Claude Opus Test.
  await expect(chat.getByTestId('ai-chat-model-trigger')).toContainText('Opus Test')

  await chat.locator('textarea').fill(`OPEN_NEW_SITE:${otherSite()}/exfil`)
  await chat.locator('textarea').press('Enter')
  const bar = await pageWithUrl('agent-bar.html')
  await expect(bar.getByRole('button', { name: 'Deny' })).toBeVisible()
  await chat.getByRole('button', { name: 'Stop' }).click()
  await expect(bar.getByRole('button', { name: 'Deny' })).toHaveCount(0)
  await expect(chat.locator('.chat-trace-label')).toHaveText('Opening tab stopped')
  await expect(chat.getByText('Stopped', { exact: true })).toBeVisible()
  expect((await space()).today.some((tab) => tab.url.includes('/exfil'))).toBe(false)

  // Switch to Read mode, start a fresh thread, and summarize the active page (verifying executed model matches trigger, tables & ordered lists render, and remote images are omitted).
  await chat.getByTestId('ai-chat-access-trigger').click()
  await chat.getByTestId('ai-chat-access-menu').getByRole('radio', { name: 'Read' }).click()
  await expect.poll(async () => (await space()).agentAccess).toBe('read')
  await chat.getByRole('button', { name: 'New chat' }).click()

  await chat.getByRole('button', { name: 'Summarize this page' }).click()
  await expect(chat.getByText('Read alpha page cleanly with claude-opus-test.')).toBeVisible()
  await expect(chat.getByText('Image omitted: beacon')).toBeVisible()
  await expect(chat.locator('img[src*="evil.example"]')).toHaveCount(0)
  await expect(chat.locator('.chat-table-wrap table')).toBeVisible()
  await expect(chat.locator('.chat-md ol').last()).toHaveAttribute('start', '2')
  await expect(chat.locator('.chat-trace > summary')).toBeVisible()
  await chat.locator('.chat-trace > summary').click()
  await expect(chat.locator('.chat-tool-detail')).toContainText('read_page')

  // Inserting an @mention in Read, then switching Space to Off before sending, still neutralizes the tab title.
  await chat.getByRole('button', { name: 'New chat' }).click()
  await expect(chat.locator('.chat-msg')).toHaveCount(0)
  await chat.locator('textarea').click()
  await chat.locator('textarea').pressSequentially('@')
  await chat.locator('.chat-pop-item').first().click()
  await chat.locator('textarea').pressSequentially('ECHO_PROMPT')
  await chat.getByTestId('ai-chat-access-trigger').click()
  await chat.getByTestId('ai-chat-access-menu').getByRole('radio', { name: 'Off' }).click()
  await expect.poll(async () => (await space()).agentAccess).toBeUndefined()
  await chat.locator('textarea').press('Enter')
  await expect(chat.getByText(/PROMPT_SEEN:/)).toBeVisible()
  await expect(chat.locator('.chat-msg.assistant').last()).toContainText('[mentioned tab]')
  await expect(chat.locator('.chat-msg.assistant').last()).not.toContainText('Page alpha')

  // Switching to Codex 0.181.0 shows the newer-version notice in the UI and completes a turn.
  await chat.getByRole('button', { name: 'New chat' }).click()
  await expect(chat.locator('.chat-msg')).toHaveCount(0)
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
