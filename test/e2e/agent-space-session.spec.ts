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

const openSpaceSession = (spaceId: string): Promise<{ address: string; token: string }> =>
  app.evaluate((_electron, id) => (globalThis as any).arcBrowser.agent.openSpaceSession(id), spaceId)

const setAiChatAccess = (spaceId: string, access: '' | 'read' | 'act'): Promise<void> =>
  app.evaluate(
    (_electron, { id, level }) => {
      const browser = (globalThis as any).arcBrowser
      const target = browser.store.space(id)
      if (!target) return
      const prev = target.aiChatAccess
      target.aiChatAccess = level === 'read' || level === 'act' ? level : undefined
      if (!target.aiChatAccess && prev) browser.agent?.closeSpaceSession(id)
      else if (prev === 'act' && target.aiChatAccess === 'read') browser.agent?.resetSpaceApprovals(id)
      browser.changed()
    },
    { id: spaceId, level: access }
  )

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
  await expect(openSpaceSession(home.id)).rejects.toThrow(/not shared/i)
  await expect(openSpaceSession('missing-space-id')).rejects.toThrow(/not shared/i)

  await setAiChatAccess(home.id, 'read')
  const access = await openSpaceSession(home.id)
  const sessionPort = portOf(access.address)
  expect(sessionPort).not.toBe(externalPort)

  expect(await app.evaluate(() => (globalThis as any).arcBrowser.agent.connect().listening)).toBe(false)
  expect(await sendMcp(externalPort, diskToken, {}).then((reply) => reply.status, () => 0)).toBe(0)
  expect((await sendMcp(sessionPort, diskToken, { jsonrpc: '2.0', id: 0, method: 'initialize', params: {} })).status).toBe(401)

  const session = await connectClient(sessionPort, access.token, 'Spoofed Name')
  const spaces = JSON.parse(await session.text('list_spaces'))
  expect(spaces).toHaveLength(1)
  expect(spaces[0].id).toBe(home.id)

  const shownClients = await app.evaluate(() => (globalThis as any).arcBrowser.agent.barState()?.clients ?? [])
  expect(shownClients).toEqual(['YARC Assistant'])

  await setAiChatAccess(home.id, '')
  await expect.poll(async () => session.status({ jsonrpc: '2.0', id: 9, method: 'ping' })).toBe(0)

  await setAiChatAccess(home.id, 'read')
  const raced = await app.evaluate(async (_electron, id) => {
    const agent = (globalThis as any).arcBrowser.agent
    const first = agent.openSpaceSession(id)
    const second = agent.openSpaceSession(id)
    agent.stop()
    const results = await Promise.allSettled([first, second])
    return {
      reasons: results.map((entry) => (entry.status === 'rejected' ? String(entry.reason) : 'resolved')),
      barAfterStop: agent.barState()
    }
  }, home.id)
  expect(raced.reasons).toEqual([expect.stringMatching(/no longer shared/i), expect.stringMatching(/no longer shared/i)])
  expect(raced.barAfterStop).toBeUndefined()
})

test('a space session sees only its own space, blocks shared-profile history and global Bends, and cannot cross spaces', async () => {
  const spaceA = await space()
  const tabA = await openTab('/space-a')
  const closedA = await openTab('/closed-a')
  await dispatch({ type: 'close', id: closedA })

  await dispatch({ type: 'createSpace', name: 'Other', color: '#336699', profileId: spaceA.profileId })
  const spaceB = await space()
  const tabB = await openTab('/space-b')
  const closedB = await openTab('/closed-b')
  await dispatch({ type: 'close', id: closedB })

  await setAiChatAccess(spaceA.id, 'act')
  await setAiChatAccess(spaceB.id, 'act')

  await app.evaluate(
    (_electron, ids) => {
      const browser = (globalThis as any).arcBrowser
      const baseBend = { bend: 1, by: '', on: true, sites: ['example.com'], look: {}, zaps: [], css: '', network: [] }
      browser.bends.replace({ ...baseBend, id: 'bend-global', name: 'Global', when: { spaces: [], appearance: 'any', frames: false, incognito: false }, order: 0 })
      browser.bends.replace({ ...baseBend, id: 'bend-both', name: 'Shared', when: { spaces: [ids.spaceAId, ids.spaceBId], appearance: 'any', frames: false, incognito: false }, order: 1 })
      browser.bends.replace({ ...baseBend, id: 'bend-only-b', name: 'Only B', when: { spaces: [ids.spaceBId], appearance: 'any', frames: false, incognito: false }, order: 2 })
    },
    { spaceAId: spaceA.id, spaceBId: spaceB.id }
  )

  const access = await openSpaceSession(spaceA.id)
  const session = await connectClient(portOf(access.address), access.token)

  expect(JSON.parse(await session.text('list_spaces')).map((entry: { id: string }) => entry.id)).toEqual([spaceA.id])
  const listedTabs = await session.text('list_tabs')
  expect(listedTabs).toContain(tabA)
  expect(listedTabs).not.toContain(tabB)

  expect((await session.call('read_page', { tab_id: tabB })).isError).toBe(true)

  const archiveText = await session.text('search_archive', { query: 'closed' })
  expect(archiveText).toContain('/closed-a')
  expect(archiveText).not.toContain('/closed-b')

  expect(await session.text('search_history', { query: 'space' })).toMatch(/every space/i)

  expect((await session.call('move_tab', { tab_id: tabA, space_id: spaceB.id })).isError).toBe(true)
  expect((await session.call('open_tab', { url: `${base}/nope`, space_id: spaceB.id })).isError).toBe(true)

  const bendsText = await session.text('list_bends')
  expect(bendsText).toContain('bend-global')
  expect(bendsText).toContain('bend-both')
  expect(bendsText).not.toContain('bend-only-b')

  const sharedBend = await session.text('read_bend', { id: 'bend-both' })
  expect(sharedBend).toContain(spaceA.id)
  expect(sharedBend).not.toContain(spaceB.id)

  expect((await session.call('write_bend', { id: 'bend-global', css: 'body {}' })).isError).toBe(true)
  expect((await session.call('write_bend', { id: 'bend-both', css: 'body {}' })).isError).toBe(true)
  expect((await session.call('write_bend', { name: 'Wrong Space', space_id: spaceB.id, sites: ['example.com'], css: 'body {}' })).isError).toBe(true)

  const made = await session.call('write_bend', { name: 'Own Bend', sites: ['example.com'], css: 'body { color: red; }' })
  expect(made.isError).not.toBe(true)
  const ownBendSpaces = await app.evaluate(() => (globalThis as any).arcBrowser.bends.all().find((entry: { name: string }) => entry.name === 'Own Bend')?.when.spaces)
  expect(ownBendSpaces).toEqual([spaceA.id])
})

test('reading in one space requires asking in another and after revoke, while site grants stay isolated per bucket', async () => {
  const spaceA = await space()
  const tabA = await openTab('/secret-a')
  await dispatch({ type: 'createSpace', name: 'Other', color: '#336699', profileId: spaceA.profileId })
  const spaceB = await space()
  await setAiChatAccess(spaceA.id, 'act')
  await setAiChatAccess(spaceB.id, 'act')

  const accessA = await openSpaceSession(spaceA.id)
  const sessionA = await connectClient(portOf(accessA.address), accessA.token)
  const accessB = await openSpaceSession(spaceB.id)
  const sessionB = await connectClient(portOf(accessB.address), accessB.token)

  // Space A reads a page; Space B never reads anything.
  await sessionA.text('read_page', { tab_id: tabA })

  // Shared hasRead: Space B still asks before opening a new site.
  const firstB = sessionB.call('open_tab', { url: `${otherSite()}/from-b-1` })
  await answerBar('Allow on localhost')
  expect((await firstB).isError).not.toBe(true)

  // Space B's site grant lets Space B open another URL on localhost without asking again.
  expect((await sessionB.call('open_tab', { url: `${otherSite()}/from-b-2` })).isError).not.toBe(true)

  // Bucket isolation: Space B's site grant does not carry into Space A.
  const fromA = sessionA.call('open_tab', { url: `${otherSite()}/from-a-denied` })
  await answerBar('Deny')
  expect((await fromA).isError).toBe(true)

  // Revoking and recreating Space B drops its site grant while keeping hasRead across the run.
  await setAiChatAccess(spaceB.id, '')
  await expect.poll(async () => sessionB.status({ jsonrpc: '2.0', id: 7, method: 'ping' })).toBe(0)
  await setAiChatAccess(spaceB.id, 'act')
  const accessB2 = await openSpaceSession(spaceB.id)
  const sessionB2 = await connectClient(portOf(accessB2.address), accessB2.token)

  const afterRecreate = sessionB2.call('open_tab', { url: `${otherSite()}/from-b-recreated` })
  await answerBar('Deny')
  expect((await afterRecreate).isError).toBe(true)
})

test('a pending approval is denied immediately when a space downgrades Act to Read or is revoked', async () => {
  const home = await space()
  const tabId = await openTab('/pending-approval')
  await setAiChatAccess(home.id, 'act')

  const access = await openSpaceSession(home.id)
  const session = await connectClient(portOf(access.address), access.token)
  await session.text('read_page', { tab_id: tabId })

  // Act → Read denies the waiting question while keeping the live read session open.
  const pendingDowngrade = session.call('open_tab', { url: `${otherSite()}/denied-on-downgrade` })
  const asking = (await agentBar()).getByRole('alertdialog')
  await expect(asking).toBeVisible()
  await setAiChatAccess(home.id, 'read')
  await expect(asking).toBeHidden()
  expect((await pendingDowngrade).isError).toBe(true)
  expect((await session.call('read_page', { tab_id: tabId })).isError).not.toBe(true)

  // Setting the space to Nothing denies a waiting question and closes the session.
  await setAiChatAccess(home.id, 'act')
  const pendingRevoke = session
    .call('open_tab', { url: `${otherSite()}/denied-on-revoke` })
    .then((reply) => ({ isError: !!reply.isError }), () => ({ isError: true }))
  await expect(asking).toBeVisible()
  await setAiChatAccess(home.id, '')
  await expect(asking).toBeHidden()
  expect((await pendingRevoke).isError).toBe(true)
  expect((await space()).today.some((tab) => tab.url.includes('/denied-on-'))).toBe(false)
  await expect.poll(async () => session.status({ jsonrpc: '2.0', id: 12, method: 'ping' })).toBe(0)
})

test('typed tabs stay locked across debugger detach, external resets keep space guards intact, and moving an idle tab releases it', async () => {
  const spaceA = await space()
  await dispatch({ type: 'createSpace', name: 'Other', color: '#336699', profileId: spaceA.profileId })
  const spaceB = await space()
  await dispatch({ type: 'switchSpace', id: spaceA.id })
  await dispatch({ type: 'updateSpace', id: spaceA.id, agentAccess: 'act' })
  await dispatch({ type: 'updateSpace', id: spaceB.id, agentAccess: 'act' })
  await setAiChatAccess(spaceA.id, 'act')
  await setAiChatAccess(spaceB.id, 'act')

  const externalPort = await freePort()
  await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: externalPort } })
  await expect.poll(async () => (await app.evaluate(() => (globalThis as any).arcBrowser.agent.connect().listening))).toBe(true)
  const externalToken = readFileSync(join(userData, 'agent-token'), 'utf8').trim()
  const external = await connectClient(externalPort, externalToken, 'External App')

  const accessA = await openSpaceSession(spaceA.id)
  const sessionA = await connectClient(portOf(accessA.address), accessA.token)
  const accessB = await openSpaceSession(spaceB.id)
  const sessionB = await connectClient(portOf(accessB.address), accessB.token)

  const tabA = await openTab('/shared-tab')
  const pageA = await pageWithUrl('/shared-tab')
  await pageA.evaluate(
    (other) => {
      document.body.innerHTML = `<input aria-label="Note" /><button>Touch</button><a target="_blank" href="${other}/popup-ok">Pop</a>`
    },
    otherSite()
  )

  const tree = await sessionA.text('read_page', { tab_id: tabA })
  const inputRef = refOf(tree, 'textbox', 'Note')
  const touchRef = refOf(tree, 'button', 'Touch')
  const popRef = refOf(tree, 'link', 'Pop')

  // External types into tabA; even after a debugger detach, Space A cannot take over and drop the typed-into check.
  expect((await external.call('type', { tab_id: tabA, ref: inputRef, text: 'hello' })).isError).not.toBe(true)
  const blockedBeforeDetach = await sessionA.call('click', { tab_id: tabA, ref: touchRef })
  expect(blockedBeforeDetach.isError).toBe(true)
  expect(blockedBeforeDetach.content[0].text).toMatch(/another ai session/i)

  await app.evaluate((_electron, itemId) => {
    const wc = (globalThis as any).arcBrowser.live.get(itemId).wc
    if (wc.debugger.isAttached()) wc.debugger.detach()
  }, tabA)
  const blockedAfterDetach = await sessionA.call('click', { tab_id: tabA, ref: touchRef })
  expect(blockedAfterDetach.isError).toBe(true)
  expect(blockedAfterDetach.content[0].text).toMatch(/another ai session/i)

  // Turning off external apps releases tabA; Space A can now guard and act in it.
  await dispatch({ type: 'settings', patch: { agentControl: false } })
  await expect.poll(async () => sendMcp(externalPort, externalToken, {}).then((reply) => reply.status, () => 0)).toBe(0)
  expect((await sessionA.call('click', { tab_id: tabA, ref: touchRef })).isError).not.toBe(true)

  // Rotating external token and turning external apps back off must not lift Space A's guard: a popup still asks first.
  await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: externalPort } })
  await expect.poll(async () => (await app.evaluate(() => (globalThis as any).arcBrowser.agent.connect().listening))).toBe(true)
  await app.evaluate(() => (globalThis as any).arcBrowser.agent.newToken())
  await dispatch({ type: 'settings', patch: { agentControl: false } })
  await expect.poll(async () => sendMcp(externalPort, externalToken, {}).then((reply) => reply.status, () => 0)).toBe(0)

  const popupClick = sessionA.call('click', { tab_id: tabA, ref: popRef })
  await answerBar('Allow Once')
  expect((await popupClick).isError).not.toBe(true)
  await expect.poll(async () => (await state()).spaces.find((candidate) => candidate.id === spaceA.id)?.today.some((tab) => tab.url.endsWith('/popup-ok'))).toBe(true)

  // Moving a tab during Space A's echo window keeps Space A's guard active, while moving an idle guarded tab releases it immediately.
  await dispatch({ type: 'moveToSpace', id: tabA, spaceId: spaceB.id })
  const busyAfterMove = await sessionB.call('click', { tab_id: tabA, ref: touchRef })
  expect(busyAfterMove.isError).toBe(true)
  expect(busyAfterMove.content[0].text).toMatch(/another ai session/i)

  await dispatch({ type: 'switchSpace', id: spaceA.id })
  const idleTab = await openTab('/idle-move')
  const idlePage = await pageWithUrl('/idle-move')
  await idlePage.evaluate(() => {
    document.body.innerHTML = '<button>Touch</button>'
  })
  const idleTouchRef = refOf(await sessionA.text('read_page', { tab_id: idleTab }), 'button', 'Touch')
  expect((await sessionA.call('scroll', { tab_id: idleTab, direction: 'down' })).isError).not.toBe(true)
  await dispatch({ type: 'moveToSpace', id: idleTab, spaceId: spaceB.id })
  expect((await sessionB.call('click', { tab_id: idleTab, ref: idleTouchRef })).isError).not.toBe(true)
})

test('Tell notes go only to external apps, deleting a space closes only its session, and Stop closes every session', async () => {
  const spaceA = await space()
  await dispatch({ type: 'createSpace', name: 'Backup', color: '#336699', profileId: spaceA.profileId })
  const spaceB = await space()
  await dispatch({ type: 'switchSpace', id: spaceA.id })
  await dispatch({ type: 'updateSpace', id: spaceA.id, agentAccess: 'act' })
  await dispatch({ type: 'updateSpace', id: spaceB.id, agentAccess: 'act' })
  await setAiChatAccess(spaceA.id, 'act')
  await setAiChatAccess(spaceB.id, 'act')

  const externalPort = await freePort()
  await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: externalPort } })
  await expect.poll(async () => (await app.evaluate(() => (globalThis as any).arcBrowser.agent.connect().listening))).toBe(true)
  const externalToken = readFileSync(join(userData, 'agent-token'), 'utf8').trim()
  const external = await connectClient(externalPort, externalToken, 'External App')

  const accessA = await openSpaceSession(spaceA.id)
  const sessionA = await connectClient(portOf(accessA.address), accessA.token)
  const accessB = await openSpaceSession(spaceB.id)
  const sessionB = await connectClient(portOf(accessB.address), accessB.token)

  const tabA = await openTab('/notes-tab')
  await app.evaluate((_electron, itemId) => (globalThis as any).arcBrowser.agent.addNote(itemId, 'Only for external'), tabA)
  expect(await sessionA.text('read_page', { tab_id: tabA })).not.toContain('Only for external')
  expect(await external.text('read_page', { tab_id: tabA })).toContain('Only for external')

  await dispatch({ type: 'deleteSpace', id: spaceB.id })
  await expect.poll(async () => sessionB.status({ jsonrpc: '2.0', id: 88, method: 'ping' })).toBe(0)
  expect((await sessionA.call('list_spaces')).isError).not.toBe(true)

  const bar = await agentBar()
  await bar.getByRole('button', { name: 'Stop' }).click()
  await expect.poll(async () => sessionA.status({ jsonrpc: '2.0', id: 99, method: 'ping' })).toBe(0)
  await expect.poll(async () => external.status({ jsonrpc: '2.0', id: 100, method: 'ping' })).toBe(0)
})
