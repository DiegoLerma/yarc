import { expect, test, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, request, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import type { Action } from '../../src/shared/actions'
import {
  app,
  base,
  captureNextMenu,
  capturedMenuLabels,
  chooseFromCapturedMenu,
  dispatch,
  extensionDir,
  openTab,
  otherSite,
  overlay,
  pageWithUrl,
  restart,
  scratchFolder,
  sidebar,
  space,
  state,
  toasts,
  useApp,
  userData
} from './app'

useApp()

async function aiChatPage(): Promise<Page> {
  const found = await expect
    .poll(async () => app.windows().find((page) => page.url().includes('ai-chat.html')) ?? null, { message: 'AI chat view loaded' })
    .not.toBeNull()
    .then(() => app.windows().find((page) => page.url().includes('ai-chat.html'))!)
  await found.locator('[data-testid="ai-chat-panel"]').waitFor()
  return found
}

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address() as AddressInfo
  await new Promise((resolve) => probe.close(resolve))
  return port
}

function sendMcp(
  port: number,
  token: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const sent = request(
      {
        host: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${token}`,
          ...headers
        }
      },
      (response) => {
        let text = ''
        response.on('data', (chunk) => (text += chunk))
        response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }))
      }
    )
    sent.on('error', reject)
    sent.end(JSON.stringify(body))
  })
}

async function listExternalSpaces(port: number, token: string): Promise<string> {
  const init = await sendMcp(port, token, {
    jsonrpc: '2.0',
    id: 0,
    method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'External App', version: '1' } }
  })
  expect(init.status).toBe(200)
  const session = { 'Mcp-Session-Id': String(init.headers['mcp-session-id']) }
  const reply = await sendMcp(port, token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_spaces', arguments: {} } }, session)
  expect(reply.status).toBe(200)
  return JSON.parse(reply.body).result?.content?.[0]?.text ?? ''
}

async function loadSidePanelExtension(name: string, pathFragment: string, signal?: string): Promise<{ id: string }> {
  const { profileId } = await space()
  await app.evaluate((_electron, id) => void (globalThis as any).arcBrowser.profiles.get(id), profileId)
  const dir = extensionDir({
    'manifest.json': {
      manifest_version: 3,
      name,
      version: '1.0',
      permissions: ['tabs', 'sidePanel'],
      side_panel: { default_path: 'panel.html' },
      background: { service_worker: 'bg.js' }
    },
    'panel.html': `<!doctype html><main><h1>${name}</h1></main>`,
    'bg.js': `(async () => {
      const tabs = await chrome.tabs.query({})
      const target = tabs.find((tab) => tab.url?.includes('${pathFragment}'))
      if (target) await chrome.sidePanel.open({ tabId: target.id })
      ${signal ? `console.log('${signal}')` : ''}
    })()`
  })
  return app.evaluate(
    async (_electron, { profile, extDir, waitSignal }) => {
      const ses = (globalThis as any).arcBrowser.profiles.get(profile).session
      const opened = waitSignal
        ? new Promise<void>((resolve) => {
            const onMessage = (_event: unknown, details: { message: string }) => {
              if (details.message !== waitSignal) return
              ses.serviceWorkers.off('console-message', onMessage)
              resolve()
            }
            ses.serviceWorkers.on('console-message', onMessage)
          })
        : Promise.resolve()
      const { id } = await ses.extensions.loadExtension(extDir)
      await opened
      return { id: id as string }
    },
    { profile: profileId, extDir: dir, waitSignal: signal }
  )
}

async function restartWithFakeAgents(): Promise<void> {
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
    '  -p, --print', '  --verbose', '  --input-format <fmt>', '  --output-format <fmt>',
    '  --include-partial-messages', '  --no-session-persistence', '  --restricted',
    '  --tools <tools>', '  --strict-mcp-config', '  --disable-slash-commands',
    '  --permission-mode <mode>', '  --permission-prompts <mode>', '  --effort <level>',
    '  --mcp-config <cfg>', '  --allowedTools <tools>', '  --model <model>', '  --append-system-prompt <text>'
  ].join('\\n'));
  process.exit(0);
}
const modelIdx = args.indexOf('--model');
const requestedModel = modelIdx >= 0 ? args[modelIdx + 1] : '';
const systemIdx = args.indexOf('--append-system-prompt');
const systemPrompt = systemIdx >= 0 ? args[systemIdx + 1] : '';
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
    const tools = mcpUrl ? ['mcp__yarc_assistant__read_page', 'mcp__yarc_assistant__open_tab', 'mcp__yarc_assistant__type'] : [];
    const mcpServers = mcpUrl ? [{ name: 'yarc_assistant', status: 'connected' }] : [];
    console.log(JSON.stringify({ type: 'system', subtype: 'init', tools, mcp_servers: mcpServers }));
    if (prompt.includes('ECHO_PROMPT')) {
      const reply = 'SYSTEM_SEEN:' + systemPrompt + '\\nPROMPT_SEEN:' + prompt;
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
    const typeMatch = /TYPE_SECRET:([^\\s]+)/.exec(prompt);
    if (mcpUrl && typeMatch) {
      const tabMatchForType = /tab_id="([^"]+)"/.exec(prompt);
      const argsObj = { tab_id: tabMatchForType ? tabMatchForType[1] : 'missing', ref: 1, text: typeMatch[1] };
      console.log(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-type', name: 'mcp__yarc_assistant__type', input: argsObj }] } }));
      console.log(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-type', content: 'The user didn’t allow typing there.', is_error: true }] } }));
      const reply = 'Typing was denied.';
      console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: reply } } }));
      console.log(JSON.stringify({ type: 'result', is_error: false, duration_ms: 120, result: reply }));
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
}

test('opening AI chat docks it on the right, remembers its width, hides on narrow windows, and follows Space themes', async () => {
  await openTab(`${base}/alpha`)
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()

  const opened = await state()
  expect(opened.settings.agentControl).toBe(false)
  expect(opened.settings.aiChatVisible).toBe(true)
  expect(opened.layout.aiChat).toBeTruthy()
  expect(opened.layout.content.x + opened.layout.content.width).toBeLessThan(opened.layout.aiChat!.x)

  // Fit inside 1024px Windows CI screens while still verifying width persistence.
  await dispatch({ type: 'settings', patch: { sidePanelWidth: 300 } })
  await expect.poll(async () => (await state()).layout.aiChat?.width).toBe(300)

  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(640, 720))
  await expect.poll(async () => (await state()).layout.aiChat).toBeUndefined()
  expect((await state()).settings.aiChatVisible).toBe(true)

  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(1280, 820))
  await expect.poll(async () => (await state()).layout.aiChat).toBeTruthy()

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

test('allowing Read or Act in AI chat keeps that Space hidden from external AI apps', async () => {
  const externalPort = await freePort()
  await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: externalPort } })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.agent.connect().listening)).toBe(true)
  const externalToken = readFileSync(join(userData, 'agent-token'), 'utf8').trim()

  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()
  await expect(chat.getByTestId('ai-chat-access-trigger')).toHaveAttribute('aria-label', 'Space access: Off')
  await chat.getByTestId('ai-chat-access-trigger').click()
  const accessMenu = chat.getByTestId('ai-chat-access-menu')
  await expect(accessMenu).toContainText('separate from external AI apps')

  await accessMenu.getByRole('radio', { name: 'Read' }).click()
  await expect.poll(async () => (await space()).aiChatAccess).toBe('read')
  expect((await space()).agentAccess).toBeUndefined()
  expect(await listExternalSpaces(externalPort, externalToken)).toMatch(/hasn.t let you into any space/i)

  await accessMenu.getByRole('radio', { name: 'Act' }).click()
  await expect.poll(async () => (await space()).aiChatAccess).toBe('act')
  expect((await space()).agentAccess).toBeUndefined()
  expect(await listExternalSpaces(externalPort, externalToken)).toMatch(/hasn.t let you into any space/i)

  await accessMenu.getByRole('radio', { name: 'Off' }).click()
  await expect.poll(async () => (await space()).aiChatAccess).toBeUndefined()
})

test('opening AI chat closes an extension side panel, and opening an extension side panel closes AI chat', async () => {
  await openTab(`${base}/slot-test`)
  const page = await pageWithUrl(`${base}/slot-test`)
  await page.getByRole('heading', { name: 'slot-test' }).click()

  const { id: extensionId } = await loadSidePanelExtension('Sample Side Panel', '/slot-test', 'SP_OPENED')
  await expect.poll(async () => (await state()).layout.sidePanel?.extensionId).toBe(extensionId)
  const extX = (await state()).layout.sidePanel!.bar.x

  await dispatch({ type: 'toggleAiChat' })
  await aiChatPage()
  await expect.poll(async () => (await state()).layout.sidePanel).toBeUndefined()
  await expect.poll(async () => (await state()).layout.aiChat?.x).toBe(extX)

  await page.getByRole('heading', { name: 'slot-test' }).click()
  await loadSidePanelExtension('Second Side Panel', '/slot-test')
  await expect.poll(async () => (await state()).layout.sidePanel?.title).toBe('Second Side Panel')
  expect((await state()).layout.aiChat).toBeUndefined()
  expect((await state()).settings.aiChatVisible).toBe(false)

  const ui = await sidebar()
  await ui.getByRole('button', { name: 'Close Side Panel' }).click()
  await expect.poll(async () => (await state()).layout.sidePanel).toBeUndefined()
})

test('an incognito window does not offer AI chat in its command bar or page menu and ignores the command', async () => {
  await dispatch({ type: 'toggleAiChat' })
  await aiChatPage()

  await app.evaluate((_electron, url) => void ((globalThis as any).incognito = (globalThis as any).arcBrowser.openIncognito(url)), `${base}/private-chat`)
  const inIncognito = (action: Action) => app.evaluate((_electron, sent) => (globalThis as any).incognito.dispatch(sent), action)
  const isIncognito = (page: Page) => page.evaluate(async () => (await (globalThis as any).arc.getState()).incognito as boolean)

  const privatePage = await pageWithUrl('/private-chat')
  await privatePage.evaluate(() => getSelection()!.selectAllChildren(document.querySelector('p')!))
  await captureNextMenu('incognitoSelectionMenu')
  await privatePage.locator('p').click({ button: 'right' })
  const menuLabels = await capturedMenuLabels('incognitoSelectionMenu')
  expect(menuLabels.some((label) => label.includes('Ask AI') || label.includes('Summarize Selection with AI'))).toBe(false)

  await inIncognito({ type: 'overlay', mode: { kind: 'command', target: 'tab' } })
  let incognitoOverlay: Page | undefined
  await expect
    .poll(async () => {
      for (const page of app.windows()) if (page.url().includes('overlay.html') && (await isIncognito(page))) incognitoOverlay = page
      return !!incognitoOverlay
    })
    .toBe(true)
  await incognitoOverlay!.locator('.command input').fill('ai chat')
  await expect(incognitoOverlay!.locator('.result .t', { hasText: 'Toggle AI Chat Sidebar' })).toHaveCount(0)

  await inIncognito({ type: 'command', id: 'toggleAiChat' })
  expect(app.windows().filter((page) => page.url().includes('ai-chat.html'))).toHaveLength(1)
  expect(await app.evaluate(() => ({ visible: (globalThis as any).incognito.state.settings.aiChatVisible, hasView: !!(globalThis as any).incognito.window.aiChat }))).toEqual({
    visible: false,
    hasView: false
  })
})

test('asking AI about selected text from the page menu attaches it only in that Space, and Little Windows omit the option', async () => {
  await openTab(`${base}/alpha`)
  const firstSpace = (await state()).spaces[0]
  await dispatch({ type: 'createSpace', name: 'Research', color: '#10b981', profileId: firstSpace.profileId })
  const research = (await state()).spaces.find((entry) => entry.name === 'Research')!
  await dispatch({ type: 'createSpace', name: 'Separate Profile', color: '#3b82f6', profileId: 'new' })
  const separateProfileSpace = (await state()).spaces.find((entry) => entry.name === 'Separate Profile')!

  await dispatch({ type: 'switchSpace', id: firstSpace.id })
  const page = await pageWithUrl('/alpha')
  await page.evaluate(() => getSelection()!.selectAllChildren(document.querySelector('p')!))
  await captureNextMenu('selectionMenu')
  await page.locator('p').click({ button: 'right' })
  const askLabel = (await capturedMenuLabels('selectionMenu')).find((label) => label.startsWith('Ask AI about'))
  expect(askLabel).toBeTruthy()
  await chooseFromCapturedMenu('selectionMenu', askLabel!)

  const chat = await aiChatPage()
  await expect(chat.locator('.chat-draft-chip')).toContainText('findme findme findme')

  await dispatch({ type: 'switchSpace', id: research.id })
  await expect(chat.locator('.chat-draft-chip')).toHaveCount(0)
  await dispatch({ type: 'switchSpace', id: firstSpace.id })
  await expect(chat.locator('.chat-draft-chip')).toContainText('findme findme findme')

  await chat.getByRole('button', { name: 'New chat' }).click()
  await expect(chat.locator('.chat-draft-chip')).toHaveCount(0)

  // Switching Spaces while the context menu is still open must ignore the stale selection item.
  await page.evaluate(() => getSelection()!.selectAllChildren(document.querySelector('p')!))
  await captureNextMenu('staleSpaceSelectionMenu')
  await page.locator('p').click({ button: 'right' })
  const staleAskLabel = (await capturedMenuLabels('staleSpaceSelectionMenu')).find((label) => label.startsWith('Ask AI about'))
  expect(staleAskLabel).toBeTruthy()
  await dispatch({ type: 'switchSpace', id: research.id })
  await expect(chat.getByTestId('ai-chat-access-trigger')).toHaveAttribute('title', /in Research:/)
  await chooseFromCapturedMenu('staleSpaceSelectionMenu', staleAskLabel!)
  await expect(chat.locator('.chat-draft-chip')).toHaveCount(0)

  await dispatch({ type: 'switchSpace', id: separateProfileSpace.id })
  await app.evaluate((_electron, url) => (globalThis as any).arcBrowser.openLittle(url), `${base}/little-selection`)
  const littlePage = await pageWithUrl('/little-selection')
  await dispatch({ type: 'switchSpace', id: firstSpace.id })
  await littlePage.evaluate(() => getSelection()!.selectAllChildren(document.querySelector('p')!))
  await captureNextMenu('littleSelectionMenu')
  await littlePage.locator('p').click({ button: 'right' })
  const littleLabels = await capturedMenuLabels('littleSelectionMenu')
  expect(littleLabels.some((label) => label.startsWith('Ask AI about') || label.includes('Summarize Selection with AI'))).toBe(false)
})

test('changing a Space’s profile while Summarize Selection is loading cancels the send cleanly', async () => {
  test.skip(process.platform === 'win32', 'POSIX stub executables on PATH')

  await restartWithFakeAgents()
  await openTab(`${base}/alpha`)
  const firstSpace = (await state()).spaces[0]
  await dispatch({ type: 'createSpace', name: 'Second Profile', color: '#3b82f6', profileId: 'new' })
  const secondProfileId = (await state()).spaces.find((entry) => entry.name === 'Second Profile')!.profileId
  await dispatch({ type: 'switchSpace', id: firstSpace.id })

  const page = await pageWithUrl('/alpha')
  await page.evaluate(() => getSelection()!.selectAllChildren(document.querySelector('p')!))
  await captureNextMenu('profileRaceSelectionMenu')
  await page.locator('p').click({ button: 'right' })
  const labels = await capturedMenuLabels('profileRaceSelectionMenu')
  expect(labels).toContain('Summarize Selection with AI')

  // Trigger the menu action (which starts loading AI chat asynchronously) and switch the Space's profile synchronously.
  await app.evaluate(
    (_electron, { spaceId, nextProfileId }) => {
      const browser = (globalThis as any).arcBrowser
      const captured = (globalThis as any).profileRaceSelectionMenu
      const item = captured.items.find((entry: { label?: string }) => entry.label === 'Summarize Selection with AI')
      item.click()
      browser.spaces.updateSpace({ type: 'updateSpace', id: spaceId, profileId: nextProfileId })
    },
    { spaceId: firstSpace.id, nextProfileId: secondProfileId }
  )

  const chat = await aiChatPage()
  await expect(chat.getByTestId('ai-chat-model-trigger')).toContainText('Opus Test')
  await expect(chat.locator('.chat-msg')).toHaveCount(0)
  await expect(chat.locator('.chat-draft-chip')).toHaveCount(0)
  expect(existsSync(join(userData, 'ai-chat-history.json'))).toBe(false)
})

test('composer drafts survive switching Spaces and clear when starting a new chat', async () => {
  test.skip(process.platform === 'win32', 'POSIX stub executables on PATH')

  await restartWithFakeAgents()
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()
  const firstSpace = (await state()).spaces[0]
  await dispatch({ type: 'createSpace', name: 'DraftSpace', color: '#10b981', profileId: firstSpace.profileId })
  const secondSpace = (await state()).spaces.find((entry) => entry.name === 'DraftSpace')!
  await dispatch({ type: 'switchSpace', id: firstSpace.id })
  await expect(chat.getByTestId('ai-chat-access-trigger')).toHaveAttribute('title', new RegExp(`in ${firstSpace.name}:`))

  await chat.locator('textarea').fill('Unsent draft in first space')
  await dispatch({ type: 'switchSpace', id: secondSpace.id })
  await expect(chat.getByTestId('ai-chat-access-trigger')).toHaveAttribute('title', /in DraftSpace:/)
  await expect(chat.locator('textarea')).toHaveValue('')
  await dispatch({ type: 'switchSpace', id: firstSpace.id })
  await expect(chat.getByTestId('ai-chat-access-trigger')).toHaveAttribute('title', new RegExp(`in ${firstSpace.name}:`))
  await expect(chat.locator('textarea')).toHaveValue('Unsent draft in first space')
  await chat.getByRole('button', { name: 'New chat' }).click()
  await expect(chat.locator('textarea')).toHaveValue('')
})

test('stopping a pending action from the chat panel or the AI bar cancels the approval cleanly', async () => {
  test.skip(process.platform === 'win32', 'POSIX stub executables on PATH')

  await restartWithFakeAgents()
  await openTab(`${base}/alpha`)
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()

  await expect(chat.getByTestId('ai-chat-allow-act')).toBeVisible()
  await chat.getByTestId('ai-chat-allow-act').click()
  await expect.poll(async () => (await space()).aiChatAccess).toBe('act')
  expect((await space()).agentAccess).toBeUndefined()
  await expect(chat.getByTestId('ai-chat-model-trigger')).toContainText('Opus Test')

  await chat.locator('textarea').fill(`OPEN_NEW_SITE:${otherSite()}/exfil-panel`)
  await chat.locator('textarea').press('Enter')
  const bar = await pageWithUrl('agent-bar.html')
  await expect(bar.getByRole('button', { name: 'Deny' })).toBeVisible()
  await chat.getByRole('button', { name: 'Stop' }).click()
  await expect(bar.getByRole('button', { name: 'Deny' })).toHaveCount(0)
  await expect(chat.locator('.chat-trace-label')).toHaveText('Opening tab stopped')
  await expect(chat.getByText('Stopped', { exact: true })).toBeVisible()
  expect((await space()).today.some((tab) => tab.url.includes('/exfil-panel'))).toBe(false)

  await chat.getByRole('button', { name: 'New chat' }).click()
  await expect(chat.locator('.chat-msg')).toHaveCount(0)
  await chat.locator('textarea').fill(`OPEN_NEW_SITE:${otherSite()}/exfil-bar`)
  await chat.locator('textarea').press('Enter')
  await expect(bar.getByRole('button', { name: 'Deny' })).toBeVisible()
  await bar.getByRole('alertdialog').getByRole('button', { name: 'Stop' }).click()
  await expect(bar.getByRole('button', { name: 'Deny' })).toHaveCount(0)
  await expect(chat.getByText('Stopped', { exact: true })).toBeVisible()
  await expect(chat.getByText(/Space access changed/)).toHaveCount(0)
  expect((await space()).today.some((tab) => tab.url.includes('/exfil-bar'))).toBe(false)

  // A `type` tool call never exposes or persists its typed text in the tool trace or history file.
  await chat.getByRole('button', { name: 'New chat' }).click()
  await expect(chat.locator('.chat-msg')).toHaveCount(0)
  await chat.locator('textarea').fill('TYPE_SECRET:vault-secret-999')
  await chat.locator('textarea').press('Enter')
  await expect(chat.getByText('Typing was denied.')).toBeVisible()
  await chat.locator('.chat-trace > summary').click()
  await expect(chat.locator('.chat-tool-detail')).toContainText('type')
  await expect(chat.locator('.chat-tool-detail')).not.toContainText('vault-secret-999')
  const historyFile = join(userData, 'ai-chat-history.json')
  await expect.poll(() => existsSync(historyFile)).toBe(true)
  const saved = JSON.parse(readFileSync(historyFile, 'utf8')) as { threads: { messages: { role: string; blocks?: { kind: string; tool?: { input?: string } }[] }[] }[] }
  const assistantTools = saved.threads.flatMap((thread) =>
    thread.messages.filter((msg) => msg.role === 'assistant').flatMap((msg) => (msg.blocks ?? []).filter((block) => block.kind === 'tool'))
  )
  expect(JSON.stringify(assistantTools)).not.toContain('vault-secret-999')
})

test('summarizing a page reads the active tab, formats tables and lists, and omits remote images', async () => {
  test.skip(process.platform === 'win32', 'POSIX stub executables on PATH')

  await restartWithFakeAgents()
  await openTab(`${base}/alpha`)
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()

  await chat.getByTestId('ai-chat-allow-read').click()
  await expect.poll(async () => (await space()).aiChatAccess).toBe('read')
  await expect(chat.getByTestId('ai-chat-model-trigger')).toContainText('Opus Test')

  await chat.getByRole('button', { name: 'Summarize this page' }).click()
  await expect(chat.getByText('Read alpha page cleanly with claude-opus-test.')).toBeVisible()
  await expect(chat.getByText('Image omitted: beacon')).toBeVisible()
  await expect(chat.locator('img[src*="evil.example"]')).toHaveCount(0)
  await expect(chat.locator('.chat-table-wrap table')).toBeVisible()
  await expect(chat.locator('.chat-md ol').last()).toHaveAttribute('start', '2')
  await expect(chat.locator('.chat-trace > summary')).toBeVisible()
  await chat.locator('.chat-trace > summary').click()
  await expect(chat.locator('.chat-tool-detail')).toContainText('read_page')
  expect((await state()).settings.agentControl).toBe(false)
})

test('turning Space access off strips tab titles and Space identity from the prompt', async () => {
  test.skip(process.platform === 'win32', 'POSIX stub executables on PATH')

  await restartWithFakeAgents()
  await openTab(`${base}/alpha`)
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()
  const firstSpace = (await state()).spaces[0]

  await chat.getByTestId('ai-chat-allow-read').click()
  await expect.poll(async () => (await space()).aiChatAccess).toBe('read')
  await expect(chat.getByTestId('ai-chat-model-trigger')).toContainText('Opus Test')

  // A URL containing `/@` must not open the mention menu, and an emoji before `@` must stay intact when picking a tab.
  await chat.locator('textarea').click()
  await chat.locator('textarea').pressSequentially('Check https://example.com/@alpha')
  await expect(chat.locator('.chat-pop-item')).toHaveCount(0)
  await chat.locator('textarea').fill('')
  await chat.locator('textarea').pressSequentially('😀@')
  await chat.locator('.chat-pop-item').first().click()
  await expect(chat.locator('textarea')).toHaveValue('😀@Page alpha ')
  await chat.locator('textarea').press('Backspace')
  await chat.locator('textarea').pressSequentially('… ECHO_PROMPT')
  await chat.getByTestId('ai-chat-access-trigger').click()
  await chat.getByTestId('ai-chat-access-menu').getByRole('radio', { name: 'Off' }).click()
  await expect.poll(async () => (await space()).aiChatAccess).toBeUndefined()
  await chat.locator('textarea').press('Enter')

  await expect(chat.getByText(/PROMPT_SEEN:/)).toBeVisible()
  const reply = chat.locator('.chat-msg.assistant').last()
  await expect(reply).toContainText('😀[mentioned tab]…')
  await expect(reply).not.toContainText('Page alpha')
  await expect(reply).not.toContainText(firstSpace.name)
  await expect(reply).not.toContainText(firstSpace.id)

  // Explicit selections from a Favorite send only the selected text, never the Favorite's address or title even in Read mode.
  await chat.getByTestId('ai-chat-access-trigger').click()
  await chat.getByTestId('ai-chat-access-menu').getByRole('radio', { name: 'Read' }).click()
  await expect.poll(async () => (await space()).aiChatAccess).toBe('read')
  const favId = await openTab(`${base}/fav-secret?token=fav-private-token`)
  await dispatch({ type: 'addFavorite', id: favId })
  const favPage = await pageWithUrl('/fav-secret')
  await favPage.evaluate(() => getSelection()!.selectAllChildren(document.querySelector('p')!))
  await captureNextMenu('favSelectionMenu')
  await favPage.locator('p').click({ button: 'right' })
  const favAskLabel = (await capturedMenuLabels('favSelectionMenu')).find((label) => label.startsWith('Ask AI about'))
  expect(favAskLabel).toBeTruthy()
  await chooseFromCapturedMenu('favSelectionMenu', favAskLabel!)
  await expect(chat.locator('.chat-draft-chip')).toContainText('findme findme findme')
  await chat.locator('textarea').fill('ECHO_PROMPT')
  await chat.locator('textarea').press('Enter')
  await expect(chat.locator('.chat-msg.assistant')).toHaveCount(2)
  const favReply = chat.locator('.chat-msg.assistant').last()
  await expect(favReply).toContainText('findme findme findme')
  await expect(favReply).not.toContainText('fav-private-token')
  await expect(favReply).not.toContainText('/fav-secret')
})

test('choosing a newer local Codex version shows a notice and completes a reply', async () => {
  test.skip(process.platform === 'win32', 'POSIX stub executables on PATH')

  await restartWithFakeAgents()
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()
  await expect(chat.getByTestId('ai-chat-model-trigger')).toContainText('Opus Test')

  await chat.getByTestId('ai-chat-model-trigger').click()
  await chat.getByRole('menuitemradio', { name: /GPT Codex Test/ }).click()
  await expect(chat.getByTestId('ai-chat-provider-notice')).toContainText('Codex 0.181.0 is newer')

  await chat.locator('textarea').fill('Say hello from Codex')
  await chat.locator('textarea').press('Enter')
  await expect(chat.getByText('Codex reply ready.')).toBeVisible()
  expect((await state()).settings.agentControl).toBe(false)
})

test('deleting a Space or clearing browsing history removes its saved chats from disk immediately', async () => {
  test.skip(process.platform === 'win32', 'POSIX stub executables on PATH')

  await restartWithFakeAgents()
  await openTab(`${base}/alpha`)
  const firstSpace = (await state()).spaces[0]
  await dispatch({ type: 'createSpace', name: 'Temporary Space', color: '#10b981', profileId: firstSpace.profileId })
  const tempSpace = (await state()).spaces.find((entry) => entry.name === 'Temporary Space')!
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()
  await expect(chat.getByTestId('ai-chat-model-trigger')).toContainText('Opus Test')

  const historyFile = join(userData, 'ai-chat-history.json')
  const savedSpaces = (): string[] => {
    if (!existsSync(historyFile)) return []
    const parsed = JSON.parse(readFileSync(historyFile, 'utf8')) as { threads?: { spaceId: string }[] }
    return (parsed.threads ?? []).map((thread) => thread.spaceId)
  }

  await chat.locator('textarea').fill('Keep in temporary space')
  await chat.locator('textarea').press('Enter')
  await expect(chat.getByText('Direct reply.')).toBeVisible()
  await expect.poll(savedSpaces).toContain(tempSpace.id)

  await dispatch({ type: 'deleteSpace', id: tempSpace.id })
  await expect.poll(savedSpaces).not.toContain(tempSpace.id)

  await chat.locator('textarea').fill('Keep in home space')
  await chat.locator('textarea').press('Enter')
  await expect(chat.getByText('Direct reply.')).toBeVisible()
  await expect.poll(savedSpaces).toContain(firstSpace.id)

  await dispatch({ type: 'command', id: 'clearData' })
  const sheet = (await overlay()).getByRole('dialog', { name: 'Clear Browsing Data' })
  await expect(sheet).toBeVisible()
  await expect(sheet).toContainText('AI chats')
  await sheet.getByRole('button', { name: 'Clear Data' }).click()

  await expect.poll(() => existsSync(historyFile)).toBe(false)
  await expect(chat.locator('.chat-msg')).toHaveCount(0)

  // An unreadable chat history file still lets Clear Browsing Data clear cookies and archived tabs while reporting partial failure.
  const tabToArchive = await openTab(`${base}/archive-me`)
  await dispatch({ type: 'close', id: tabToArchive })
  await openTab(`${base}/alpha`)
  const alphaPage = await pageWithUrl('/alpha')
  await alphaPage.evaluate(() => {
    document.cookie = 'mustclear=1; max-age=9999'
  })
  mkdirSync(historyFile)
  await dispatch({ type: 'command', id: 'clearData' })
  const partialSheet = (await overlay()).getByRole('dialog', { name: 'Clear Browsing Data' })
  await expect(partialSheet).toBeVisible()
  await partialSheet.getByRole('radio', { name: 'All time' }).click()
  for (const kind of ['Archived tabs', 'Cookies and site data']) await partialSheet.getByRole('checkbox', { name: kind }).check()
  await partialSheet.getByRole('button', { name: 'Clear Data' }).click()

  await expect((await toasts()).locator('.toast', { hasText: 'Couldn’t clear everything. Try again.' })).toBeVisible()
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.state.archive.length)).toBe(0)
  expect(
    await app.evaluate(
      async () => (await (globalThis as any).arcBrowser.profiles.get((globalThis as any).arcBrowser.space.profileId).session.cookies.get({})).length
    )
  ).toBe(0)
})

test('changing a Space’s profile resets chat access, isolates old replies after restart, and deletes them when the old profile is deleted', async () => {
  test.skip(process.platform === 'win32', 'POSIX stub executables on PATH')

  await restartWithFakeAgents()
  await openTab(`${base}/alpha`)
  const homeSpace = (await state()).spaces[0]
  const originalProfileId = homeSpace.profileId
  await dispatch({ type: 'createSpace', name: 'Last Of Original', color: '#10b981', profileId: originalProfileId })
  const lastOfOriginal = (await state()).spaces.find((entry) => entry.name === 'Last Of Original')!
  await dispatch({ type: 'createSpace', name: 'Other Profile', color: '#3b82f6', profileId: 'new' })
  const otherProfileId = (await state()).spaces.find((entry) => entry.name === 'Other Profile')!.profileId
  await dispatch({ type: 'switchSpace', id: homeSpace.id })

  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()
  await chat.getByTestId('ai-chat-allow-read').click()
  await expect.poll(async () => (await space()).aiChatAccess).toBe('read')
  await expect(chat.getByTestId('ai-chat-model-trigger')).toContainText('Opus Test')

  await chat.locator('textarea').fill('Profile one secret note')
  await chat.locator('textarea').press('Enter')
  await expect(chat.getByText('Read alpha page cleanly with claude-opus-test.')).toBeVisible()

  await dispatch({ type: 'updateSpace', id: homeSpace.id, profileId: otherProfileId })
  await expect.poll(async () => (await space()).aiChatAccess).toBeUndefined()
  await expect(chat.locator('.chat-msg')).toHaveCount(0)

  await restartWithFakeAgents()
  const reopenedChat = await aiChatPage()
  await expect(reopenedChat.getByTestId('ai-chat-model-trigger')).toContainText('Opus Test')
  await expect(reopenedChat.locator('.chat-msg')).toHaveCount(0)
  await reopenedChat.getByTestId('ai-chat-allow-read').click()
  await expect.poll(async () => (await space()).aiChatAccess).toBe('read')

  await reopenedChat.locator('textarea').fill('ECHO_PROMPT')
  await reopenedChat.locator('textarea').press('Enter')
  await expect(reopenedChat.getByText(/PROMPT_SEEN:/)).toBeVisible()
  await expect(reopenedChat.locator('.chat-msg.assistant').last()).not.toContainText('Profile one secret note')
  await expect(reopenedChat.locator('.chat-msg.assistant').last()).not.toContainText('Read alpha page cleanly')

  // Deleting the last Space belonging to originalProfileId removes originalProfileId and purges its orphaned chats on disk.
  const historyFile = join(userData, 'ai-chat-history.json')
  const savedProfiles = (): string[] => {
    if (!existsSync(historyFile)) return []
    const parsed = JSON.parse(readFileSync(historyFile, 'utf8')) as { threads?: { profileId: string }[] }
    return (parsed.threads ?? []).map((thread) => thread.profileId)
  }
  await expect.poll(savedProfiles).toContain(originalProfileId)
  await dispatch({ type: 'deleteSpace', id: lastOfOriginal.id })
  await expect.poll(savedProfiles).not.toContain(originalProfileId)
})
