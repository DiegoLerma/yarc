import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { createServer, request, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { app, base, dispatch, openTab, otherSite, pageWithUrl, space, state, useApp, userData } from './app'

useApp()

interface ToolResult {
  content: { type: string; text?: string }[]
  isError?: boolean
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
  body?: unknown,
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
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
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
    sent.end(body !== undefined ? JSON.stringify(body) : undefined)
  })
}

async function connectClient(port: number, token: string, clientName = 'Test Client') {
  const init = await sendMcp(port, token, {
    jsonrpc: '2.0',
    id: 0,
    method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: clientName, version: '1' } }
  })
  expect(init.status).toBe(200)
  const session = { 'Mcp-Session-Id': String(init.headers['mcp-session-id']) }
  let nextId = 1
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolResult> => {
    const reply = await sendMcp(port, token, { jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }, session)
    expect(reply.status).toBe(200)
    return JSON.parse(reply.body).result
  }
  return {
    port,
    token,
    call,
    text: async (name: string, args: Record<string, unknown> = {}) => (await call(name, args)).content[0].text ?? '',
    status: (body: unknown, overrideToken?: string) =>
      sendMcp(port, overrideToken ?? token, body, session).then((reply) => reply.status, () => 0)
  }
}

const panelAccess = (spaceId: string): Promise<{ address: string; token: string }> =>
  app.evaluate((_electron, id) => (globalThis as any).arcBrowser.agent.ensurePanelAccess(id), spaceId)

const portOf = (address: string): number => Number(new URL(address).port)
const agentBar = () => pageWithUrl('agent-bar.html')
const refOf = (tree: string, role: string, name: string): number => Number(new RegExp(`${role} "${name}"[^\\n]*\\[ref=(\\d+)\\]`).exec(tree)![1])

async function answerBar(label: string): Promise<void> {
  const asking = (await agentBar()).getByRole('alertdialog')
  const button = asking.getByRole('button', { name: label, exact: true })
  await expect(button).toBeEnabled()
  await button.click()
  await expect(asking).toBeHidden()
}

test('a space session refuses the saved external token while external AI apps are off, and closes when sharing ends', async () => {
  const externalPort = await freePort()
  await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: externalPort } })
  await expect.poll(async () => (await app.evaluate(() => (globalThis as any).arcBrowser.agent.connect().listening))).toBe(true)
  const diskToken = readFileSync(join(userData, 'agent-token'), 'utf8').trim()

  await dispatch({ type: 'settings', patch: { agentControl: false } })
  await expect.poll(async () => sendMcp(externalPort, diskToken, {}).then((reply) => reply.status, () => 0)).toBe(0)

  const home = await space()
  await expect(panelAccess(home.id)).rejects.toThrow(/not shared/i)
  await expect(panelAccess('missing-space-id')).rejects.toThrow(/not shared/i)

  await dispatch({ type: 'updateSpace', id: home.id, agentAccess: 'read' })
  const access = await panelAccess(home.id)
  const panelPort = portOf(access.address)
  expect(panelPort).not.toBe(externalPort)

  expect(await app.evaluate(() => (globalThis as any).arcBrowser.agent.connect().listening)).toBe(false)
  expect(await sendMcp(externalPort, diskToken, {}).then((reply) => reply.status, () => 0)).toBe(0)
  expect((await sendMcp(panelPort, diskToken, { jsonrpc: '2.0', id: 0, method: 'initialize', params: {} })).status).toBe(401)

  const panel = await connectClient(panelPort, access.token, 'Spoofed Name')
  const spaces = JSON.parse(await panel.text('list_spaces'))
  expect(spaces).toHaveLength(1)
  expect(spaces[0].id).toBe(home.id)

  const shownClients = await app.evaluate(() => (globalThis as any).arcBrowser.agent.barState()?.clients ?? [])
  expect(shownClients).toEqual(['YARC Assistant'])

  await dispatch({ type: 'updateSpace', id: home.id, agentAccess: '' })
  await expect.poll(async () => panel.status({ jsonrpc: '2.0', id: 9, method: 'ping' })).toBe(0)

  await dispatch({ type: 'updateSpace', id: home.id, agentAccess: 'read' })
  const raced = await app.evaluate(async (_electron, id) => {
    const agent = (globalThis as any).arcBrowser.agent
    const first = agent.ensurePanelAccess(id)
    const second = agent.ensurePanelAccess(id)
    agent.stop()
    const results = await Promise.allSettled([first, second])
    return {
      reasons: results.map((entry) => (entry.status === 'rejected' ? String(entry.reason) : 'resolved')),
      activeSessions: agent.panelSessions.size
    }
  }, home.id)
  expect(raced.reasons).toEqual([expect.stringMatching(/no longer shared/i), expect.stringMatching(/no longer shared/i)])
  expect(raced.activeSessions).toBe(0)
})

test('a space session sees only its own space, blocks shared-profile history and global Bends, and cannot cross spaces', async () => {
  const spaceA = await space()
  const tabA = await openTab('/panel-space-a')
  const closedA = await openTab('/panel-closed-a')
  await dispatch({ type: 'close', id: closedA })

  await dispatch({ type: 'createSpace', name: 'Other', color: '#336699', profileId: spaceA.profileId })
  const spaceB = await space()
  const tabB = await openTab('/panel-space-b')
  const closedB = await openTab('/panel-closed-b')
  await dispatch({ type: 'close', id: closedB })

  await dispatch({ type: 'updateSpace', id: spaceA.id, agentAccess: 'act' })
  await dispatch({ type: 'updateSpace', id: spaceB.id, agentAccess: 'act' })

  await app.evaluate(
    (_electron, ids) => {
      const browser = (globalThis as any).arcBrowser
      const baseBend = { bend: 1, by: '', on: true, sites: ['example.com'], look: {}, zaps: [], css: '', network: [] }
      browser.bends.replace({ ...baseBend, id: 'bend-global', name: 'Global', when: { spaces: [], appearance: 'any', frames: false, incognito: false }, order: 0 })
      browser.bends.replace({ ...baseBend, id: 'bend-both', name: 'Shared', when: { spaces: [ids.a, ids.b], appearance: 'any', frames: false, incognito: false }, order: 1 })
      browser.bends.replace({ ...baseBend, id: 'bend-only-b', name: 'Only B', when: { spaces: [ids.b], appearance: 'any', frames: false, incognito: false }, order: 2 })
    },
    { a: spaceA.id, b: spaceB.id }
  )

  const access = await panelAccess(spaceA.id)
  const panel = await connectClient(portOf(access.address), access.token)

  expect(JSON.parse(await panel.text('list_spaces')).map((entry: { id: string }) => entry.id)).toEqual([spaceA.id])
  const listedTabs = await panel.text('list_tabs')
  expect(listedTabs).toContain(tabA)
  expect(listedTabs).not.toContain(tabB)

  const readB = await panel.call('read_page', { tab_id: tabB })
  expect(readB.isError).toBe(true)

  const archiveText = await panel.text('search_archive', { query: 'panel-closed' })
  expect(archiveText).toContain('/panel-closed-a')
  expect(archiveText).not.toContain('/panel-closed-b')

  expect(await panel.text('search_history', { query: 'panel-space' })).toMatch(/every space/i)

  const moveOther = await panel.call('move_tab', { tab_id: tabA, space_id: spaceB.id })
  expect(moveOther.isError).toBe(true)

  const openOther = await panel.call('open_tab', { url: `${base}/panel-nope`, space_id: spaceB.id })
  expect(openOther.isError).toBe(true)

  const bendsText = await panel.text('list_bends')
  expect(bendsText).toContain('bend-global')
  expect(bendsText).toContain('bend-both')
  expect(bendsText).not.toContain('bend-only-b')

  const sharedBend = await panel.text('read_bend', { id: 'bend-both' })
  expect(sharedBend).toContain(spaceA.id)
  expect(sharedBend).not.toContain(spaceB.id)

  expect((await panel.call('write_bend', { id: 'bend-global', css: 'body {}' })).isError).toBe(true)
  expect((await panel.call('write_bend', { id: 'bend-both', css: 'body {}' })).isError).toBe(true)
  expect((await panel.call('write_bend', { name: 'Wrong Space', space_id: spaceB.id, sites: ['example.com'], css: 'body {}' })).isError).toBe(true)

  const made = await panel.call('write_bend', { name: 'Own Bend', sites: ['example.com'], css: 'body { color: red; }' })
  expect(made.isError).not.toBe(true)
  const ownBendSpaces = await app.evaluate(() => (globalThis as any).arcBrowser.bends.all().find((entry: { name: string }) => entry.name === 'Own Bend')?.when.spaces)
  expect(ownBendSpaces).toEqual([spaceA.id])
})

test('external and space sessions stay isolated across tabs, notes, approvals, token rotation, space deletion, and Stop', async () => {
  const spaceA = await space()
  await dispatch({ type: 'createSpace', name: 'Backup', color: '#336699', profileId: spaceA.profileId })
  const spaceB = await space()
  await dispatch({ type: 'switchSpace', id: spaceA.id })
  await dispatch({ type: 'updateSpace', id: spaceA.id, agentAccess: 'act' })
  await dispatch({ type: 'updateSpace', id: spaceB.id, agentAccess: 'act' })

  const externalPort = await freePort()
  await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: externalPort } })
  await expect.poll(async () => (await app.evaluate(() => (globalThis as any).arcBrowser.agent.connect().listening))).toBe(true)
  const externalToken = readFileSync(join(userData, 'agent-token'), 'utf8').trim()
  const external = await connectClient(externalPort, externalToken, 'External App')

  const accessA = await panelAccess(spaceA.id)
  const panelA = await connectClient(portOf(accessA.address), accessA.token)

  const tabA = await openTab('/panel-shared-tab')
  const pageA = await pageWithUrl('/panel-shared-tab')
  await pageA.evaluate(
    (other) => {
      document.body.innerHTML = `<button>Touch</button><a target="_blank" href="${other}/panel-popup">Pop</a>`
    },
    otherSite()
  )

  await app.evaluate((_electron, itemId) => (globalThis as any).arcBrowser.agent.addNote(itemId, 'Only for external'), tabA)
  const panelRead = await panelA.text('read_page', { tab_id: tabA })
  expect(panelRead).not.toContain('Only for external')

  const externalRead = await external.text('read_page', { tab_id: tabA })
  expect(externalRead).toContain('Only for external')

  const touchRef = refOf(panelRead, 'button', 'Touch')
  expect((await external.call('click', { tab_id: tabA, ref: touchRef })).isError).not.toBe(true)

  const blocked = await panelA.call('click', { tab_id: tabA, ref: touchRef })
  expect(blocked.isError).toBe(true)
  expect(blocked.content[0].text).toMatch(/another ai session/i)

  // Detaching the tab's debugger (as DevTools does) releases the external bucket's guard; once the space session takes over, resetting external must not lift the space session's guard.
  await app.evaluate((_electron, itemId) => {
    const wc = (globalThis as any).arcBrowser.live.get(itemId).wc
    if (wc.debugger.isAttached()) wc.debugger.detach()
  }, tabA)
  expect((await panelA.call('click', { tab_id: tabA, ref: touchRef })).isError).not.toBe(true)

  await app.evaluate(() => (globalThis as any).arcBrowser.agent.newToken())
  await expect.poll(async () => external.status({ jsonrpc: '2.0', id: 77, method: 'ping' })).toBe(401)
  expect((await panelA.call('list_spaces')).isError).not.toBe(true)

  await dispatch({ type: 'settings', patch: { agentControl: false } })
  await expect.poll(async () => sendMcp(externalPort, externalToken, {}).then((reply) => reply.status, () => 0)).toBe(0)

  const panelStillGuarded = await app.evaluate(
    (_electron, params) => {
      const browser = (globalThis as any).arcBrowser
      const wc = browser.live.get(params.tabId).wc
      return browser.agent.panelSessions.get(params.spaceId).approvals.owns(wc)
    },
    { tabId: tabA, spaceId: spaceA.id }
  )
  expect(panelStillGuarded).toBe(true)

  const popRef = refOf(await panelA.text('read_page', { tab_id: tabA }), 'link', 'Pop')
  const popupClick = panelA.call('click', { tab_id: tabA, ref: popRef })
  await answerBar('Allow Once')
  expect((await popupClick).isError).not.toBe(true)
  await expect.poll(async () => (await state()).spaces.find((candidate) => candidate.id === spaceA.id)?.today.some((tab) => tab.url.endsWith('/panel-popup'))).toBe(true)

  // Downgrading Act → Read lifts guards but keeps hasRead on the live session, so re-enabling Act still asks before opening a new site even without another read.
  await dispatch({ type: 'updateSpace', id: spaceA.id, agentAccess: 'read' })
  expect((await panelA.call('click', { tab_id: tabA, ref: touchRef })).isError).toBe(true)
  await dispatch({ type: 'updateSpace', id: spaceA.id, agentAccess: 'act' })
  const afterDowngrade = panelA.call('open_tab', { url: `${otherSite()}/after-downgrade` })
  await answerBar('Allow Once')
  expect((await afterDowngrade).isError).not.toBe(true)
  await dispatch({ type: 'updateSpace', id: spaceA.id, agentAccess: 'read' })
  expect((await panelA.call('read_page', { tab_id: tabA })).isError).not.toBe(true)

  const accessB = await panelAccess(spaceB.id)
  const panelB = await connectClient(portOf(accessB.address), accessB.token)
  await dispatch({ type: 'deleteSpace', id: spaceB.id })
  await expect.poll(async () => panelB.status({ jsonrpc: '2.0', id: 88, method: 'ping' })).toBe(0)

  const bar = await agentBar()
  await bar.getByRole('button', { name: 'Stop' }).click()
  await expect.poll(async () => panelA.status({ jsonrpc: '2.0', id: 99, method: 'ping' })).toBe(0)
})
