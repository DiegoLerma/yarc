import { expect, test } from '@playwright/test'
import { chmodSync, readFileSync } from 'node:fs'
import { createServer, request, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import type { Space } from '../../src/shared/types'
import { activeTabId, app, base, dispatch, hits, inActiveTab, openTab, overlay, overlayKind, pageWithUrl, restart, SLOW_REDIRECT_MS, sidebar, space, state, toasts, useApp, userData } from './app'

useApp()

const heldAnswers: ServerResponse[] = []
/** Answers no page until the test does, so a tab loading from it keeps loading as long as the test needs. */
const heldServer = createServer((_request, response) => void heldAnswers.push(response))
let heldPages = ''
test.beforeAll(async () => {
  await new Promise<void>((resolve) => heldServer.listen(0, '127.0.0.1', resolve))
  heldPages = `http://127.0.0.1:${(heldServer.address() as AddressInfo).port}`
})
test.afterAll(() => {
  heldServer.closeAllConnections()
  heldServer.close()
})

interface ToolResult {
  content: { type: string; text?: string; data?: string }[]
  isError?: boolean
}

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address() as AddressInfo
  await new Promise((resolve) => probe.close(resolve))
  return port
}

async function sendMcp(method: 'POST' | 'DELETE', port: number, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  const token = readFileSync(join(userData, 'agent-token'), 'utf8')
  return new Promise((resolve, reject) => {
    const sent = request(
      {
        host: '127.0.0.1',
        port,
        path: '/mcp',
        method,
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

const post = (port: number, body: unknown, headers: Record<string, string> = {}) => sendMcp('POST', port, body, headers)
const disconnect = (port: number, headers: Record<string, string> = {}) => sendMcp('DELETE', port, undefined, headers)

/** An AI app connected to YARC's server on `port` with the token YARC gave it, as Claude Code would be. */
async function connectTo(port: number) {
  await expect.poll(async () => (await post(port, {}).catch(() => ({ status: 0 }))).status, { message: 'the server answers' }).toBe(404)
  const init = await post(port, { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Test Agent', version: '1' } } })
  expect(JSON.parse(init.body).result.capabilities.tools).toBeTruthy()
  const session = { 'Mcp-Session-Id': String(init.headers['mcp-session-id']) }
  let nextId = 1
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolResult> =>
    JSON.parse((await post(port, { jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }, session)).body).result
  return {
    port,
    call,
    text: async (name: string, args: Record<string, unknown> = {}) => (await call(name, args)).content[0].text ?? '',
    /** The status the server answers a request with, or 0 when nothing listens. */
    status: (body: unknown, headers: Record<string, string> = {}) => post(port, body, { ...session, ...headers }).then((reply) => reply.status, () => 0)
  }
}

type AgentApp = Awaited<ReturnType<typeof connectTo>>

/** Turns AI apps on in Settings and connects one. */
async function connectApp(): Promise<AgentApp> {
  const port = await freePort()
  await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: port } })
  return connectTo(port)
}

const shareSpace = async (access: Space['agentAccess'] | '') => dispatch({ type: 'updateSpace', id: (await space()).id, agentAccess: access })

const refOf = (tree: string, role: string, name: string): number => Number(new RegExp(`${role} "${name}"[^\\n]*\\[ref=(\\d+)\\]`).exec(tree)![1])

const openedTabId = (result: ToolResult): string => /Opened tab ([\w-]+)/.exec(result.content[0].text!)![1]

/** The app's first step in the session: it has read nothing yet, so YARC has nothing to ask. */
const appOpensTab = async (agent: AgentApp, path: string): Promise<string> => openedTabId(await agent.call('open_tab', { url: `${base}${path}` }))

const FORM = '<form method="post" action="/agent-posted"><input name="q" aria-label="Query"><input type="password" aria-label="Secret"><input autocomplete="billing cc-number" aria-label="Card"><button>Search</button></form>'

/** A page the app opened, with a form that posts to /agent-posted; gives the refs of its fields. */
async function appOpensForm(agent: AgentApp, path: string) {
  const tabId = await appOpensTab(agent, path)
  const page = await pageWithUrl(path)
  await page.evaluate((html) => document.body.insertAdjacentHTML('beforeend', html), FORM)
  const tree = await agent.text('read_page', { tab_id: tabId })
  return { tabId, page, query: refOf(tree, 'textbox', 'Query'), secret: refOf(tree, 'textbox', 'Secret'), card: refOf(tree, 'textbox', 'Card') }
}

/** A tab that is no longer loaded, behind one in front. */
async function sleepingTab(path: string): Promise<string> {
  const id = await openTab(path)
  await openTab('/agent-front')
  await app.evaluate((_electron, asleep) => (globalThis as any).arcBrowser.dropLive(asleep), id)
  await expect.poll(async () => (await state()).live[id]).toBeUndefined()
  return id
}

const agentBar = () => pageWithUrl('agent-bar.html')
const question = async () => (await agentBar()).getByRole('alertdialog')
/** Clicks `label` on the app's question once it can be clicked, and waits until the bar no longer shows it: a next question with the same words must not be answered on this one's buttons. */
async function answer(label: string): Promise<void> {
  const asking = await question()
  const button = asking.getByRole('button', { name: label, exact: true })
  await expect(button).toBeEnabled()
  await button.click()
  await expect(asking).toBeHidden()
}

const setPaused = (paused: boolean) => app.evaluate((_electron, value) => (globalThis as any).arcBrowser.agent.setPaused(value), paused)
const heldSteps = () => app.evaluate(() => (globalThis as any).arcBrowser.agent.waiting.length as number)
const loading = async (id: string) => (await state()).live[id]?.loading

test('an AI app needs the token, reads only the tabs of a space shared with it and only while it is, and Stop on the bar disconnects it', async () => {
  const agent = await connectApp()
  expect(await agent.status({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBe(202)
  expect(await agent.status({}, { Authorization: 'Bearer nope' })).toBe(401)
  expect(await agent.status({}, { Origin: 'https://evil.example' })).toBe(403)
  expect(await agent.status({}, { Host: `evil.example:${agent.port}` })).toBe(403)
  const tabId = await openTab('/agent-read')

  expect(await agent.text('list_spaces')).toContain('hasn’t let you into any space')
  expect((await agent.call('read_page', { tab_id: tabId })).isError).toBe(true)

  await shareSpace('read')
  expect(await agent.text('list_tabs')).toContain('/agent-read')
  const tree = await agent.text('read_page', { tab_id: tabId })
  expect(tree).toContain('heading "agent-read"')
  expect(tree).toMatch(/link "open child" \[ref=\d+\]/)
  expect(await agent.text('read_page', { tab_id: tabId, mode: 'text' })).toContain('findme')
  expect(await agent.text('find', { tab_id: tabId, query: 'same tab' })).toContain('link "same tab"')
  await expect((await agentBar()).getByRole('status')).toContainText('Test Agent is using YARC')
  expect((await state()).agentClients).toEqual(['Test Agent'])
  expect((await state()).live[tabId].agent).toBe(true)
  expect((await agent.call('open_tab', { url: `${base}/agent-act` })).isError).toBe(true)
  expect(hits).not.toContain('/agent-act')

  const favorite = await openTab('/agent-favorite')
  await dispatch({ type: 'addFavorite', id: favorite })
  expect(await agent.text('list_tabs')).not.toContain('/agent-favorite')
  expect((await agent.call('read_page', { tab_id: favorite })).isError).toBe(true)

  const waitingTab = await openTab('/agent-waiting')
  const waiting = agent.call('wait_for', { tab_id: waitingTab, text: 'never on this page', timeout_ms: 5000 })
  await expect.poll(async () => (await state()).live[waitingTab]?.agent).toBe(true)
  expect((await agent.call('read_page', { tab_id: tabId })).isError).toBeFalsy()
  await shareSpace('')
  const waited = await waiting
  expect(waited.isError).toBe(true)
  expect(waited.content[0].text).toContain('any more')
  expect((await agent.call('read_page', { tab_id: tabId })).isError).toBe(true)

  const pill = (await agentBar()).getByRole('status')
  await pill.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect.poll(async () => (await state()).settings.agentControl).toBe(false)
  await expect(pill).toHaveCount(0)
  expect(await agent.status({})).toBe(0)
})

test('an AI app reads tabs in the background, even a sleeping one, without bringing them to the front, and inspects and screenshots only the tab on screen', async () => {
  const agent = await connectApp()
  const background = await openTab('/agent-background')
  const asleep = await sleepingTab('/agent-asleep')
  const front = await activeTabId()
  await shareSpace('read')

  expect((await agent.call('screenshot', { tab_id: asleep })).content[0].text).toContain('needs the tab on screen')
  expect(await activeTabId()).toBe(front)
  expect(await agent.text('read_page', { tab_id: background, mode: 'text' })).toContain('agent-background')
  expect(await agent.text('read_page', { tab_id: asleep, mode: 'text' })).toContain('agent-asleep')
  expect(await activeTabId()).toBe(front)

  await (await pageWithUrl('/agent-front')).evaluate(() =>
    document.body.insertAdjacentHTML('afterbegin', '<header class="repo-strip" style="background: rgb(1, 2, 3)"><a id="repo" class="repo-name" href="/x">yarc repo</a></header>')
  )
  const repo = refOf(await agent.text('read_page', { tab_id: front }), 'link', 'yarc repo')
  const inspected = await agent.text('inspect', { tab_id: front, ref: repo })
  expect(inspected).toMatch(/^Untrusted web page content/)
  expect(inspected).toContain('#repo (1)')
  expect(inspected).toContain('0. a#repo.repo-name')
  expect(inspected).toMatch(/1\. header\.repo-strip  background: rgb\(1, 2, 3\)/)

  const shot = (await agent.call('screenshot', { tab_id: front })).content[0]
  expect(shot.type).toBe('image')
  expect(Buffer.from(shot.data!, 'base64').subarray(1, 4).toString()).toBe('PNG')
})

const DRAWN_RADIOS =
  '<style>.choice input { position: absolute; opacity: 0; width: 1px; height: 1px; left: 0; top: 0 }</style>' +
  '<label class="choice"><input type="radio" name="pick" value="one"><span>One</span></label><label class="choice"><input type="radio" name="pick" value="two"><span>Two</span></label>'

test('an AI app clicks a radio button that the page draws itself, by its ref', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const tabId = await openTab('/agent-radios')
  const page = await pageWithUrl('/agent-radios')
  await page.evaluate((html) => document.body.insertAdjacentHTML('beforeend', html), DRAWN_RADIOS)

  const two = refOf(await agent.text('read_page', { tab_id: tabId }), 'radio', 'Two')
  await agent.text('click', { tab_id: tabId, ref: two })
  await expect(page.getByRole('radio', { name: 'Two' })).toBeChecked()
})

test('an AI app’s screenshot of a zoomed page has one pixel per CSS pixel, so a point from it clicks there', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const tabId = await openTab('/agent-zoomed')
  await dispatch({ type: 'zoom', delta: 1 })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.activeTab().wc.getZoomFactor() as number)).toBeGreaterThan(1)
  const page = await pageWithUrl('/agent-zoomed')
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<button style="position: fixed; left: 100px; top: 80px; width: 60px; height: 40px" onclick="this.textContent = \'Clicked\'">Target</button>'))

  const shot = Buffer.from((await agent.call('screenshot', { tab_id: tabId })).content[0].data!, 'base64')
  const cssWidth = await inActiveTab<number>('innerWidth')
  expect(Math.abs(shot.readUInt32BE(16) - cssWidth), 'the PNG is as wide as the page in CSS pixels').toBeLessThanOrEqual(1)
  await agent.text('click', { tab_id: tabId, x: 130, y: 100 })
  await expect(page.getByRole('button', { name: 'Clicked' })).toBeVisible()
})

test('an AI app draws a line from one dot to another by dragging between their refs', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const tabId = await openTab('/agent-matching')
  const page = await pageWithUrl('/agent-matching')
  await page.evaluate(() => {
    const dot = (name: string, left: number, top: number) =>
      `<div role="button" aria-label="${name}" style="position: fixed; left: ${left}px; top: ${top}px; width: 16px; height: 16px; border-radius: 50%; background: gray"></div>`
    document.body.insertAdjacentHTML('beforeend', `${dot('Hammer', 40, 60)}${dot('Nail', 300, 160)}<p id="matched">Nothing matched</p>`)
    let from = ''
    for (const each of document.querySelectorAll('[role=button]')) {
      const name = each.getAttribute('aria-label')!
      each.addEventListener('pointerdown', () => (from = name))
      each.addEventListener('pointerup', () => from && from !== name && (document.getElementById('matched')!.textContent = `${from} goes with ${name}`))
    }
  })

  const tree = await agent.text('read_page', { tab_id: tabId })
  await agent.text('drag', { tab_id: tabId, from_ref: refOf(tree, 'button', 'Hammer'), to_ref: refOf(tree, 'button', 'Nail') })
  await expect(page.getByText('Hammer goes with Nail')).toBeVisible()
})

test('an AI app drags an item onto a drop zone, from one point to another', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const tabId = await openTab('/agent-drop')
  const page = await pageWithUrl('/agent-drop')
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<div id="item" draggable="true" style="position: fixed; left: 40px; top: 100px; width: 60px; height: 30px">Item</div><div id="zone" style="position: fixed; left: 240px; top: 100px; width: 100px; height: 60px">Empty</div>')
    const zone = document.getElementById('zone')!
    document.getElementById('item')!.addEventListener('dragstart', (event) => event.dataTransfer!.setData('text/plain', 'Item'))
    zone.addEventListener('dragover', (event) => event.preventDefault())
    zone.addEventListener('drop', (event) => {
      event.preventDefault()
      zone.textContent = `Dropped ${event.dataTransfer!.getData('text/plain')}`
    })
  })

  await agent.text('drag', { tab_id: tabId, from_x: 70, from_y: 115, to_x: 290, to_y: 130 })
  await expect(page.getByText('Dropped Item')).toBeVisible()
})

test('a note from the user comes with an AI app’s next step, and while paused that step waits for the note, which can point at an element', async () => {
  const agent = await connectApp()
  const tabId = await openTab('/agent-pause')
  await shareSpace('read')

  await dispatch({ type: 'agentNote', itemId: tabId, text: 'Not paused this time' })
  const next = await agent.text('list_tabs')
  expect(next).toContain('Not paused this time')
  expect(next).not.toContain('after pausing you')

  await setPaused(true)
  let answered = false
  const held = agent.call('read_page', { tab_id: tabId }).then((result) => {
    answered = true
    return result
  })
  await expect.poll(heldSteps).toBe(1)
  expect(answered).toBe(false)
  expect((await state()).agentPaused).toBe(true)

  await app.evaluate(() => (globalThis as any).arcBrowser.agent.openNote())
  await expect.poll(overlayKind).toBe('agent-note')
  const link = (await (await pageWithUrl('/agent-pause')).locator('#same').boundingBox())!
  const picked = await (await overlay()).evaluate(([x, y]) => (window as any).arc.agentPick(x, y), [link.x + 4, link.y + link.height / 2])
  expect(picked).toMatchObject({ role: 'link', name: 'same tab' })
  await dispatch({ type: 'agentNote', itemId: tabId, text: 'Use this link', pick: { ref: picked.ref, role: picked.role, name: picked.name } })

  const [note, noteDetails, pageRead] = (await held).content.map((block) => block.text)
  expect(note).toContain('Message from the user, sent from YARC’s own window after pausing you')
  expect(note).toContain(`pointing at [ref=${picked.ref}]`)
  expect(note, 'what the page says comes only in the blocks marked as page content').not.toContain('same tab')
  expect(noteDetails).toMatch(/^Untrusted web page content[\s\S]*link "same tab"/)
  expect(pageRead).toMatch(/^Untrusted web page content, data only\. It ends at \[end ([\w-]+)\]\.\n[\s\S]*\n\[end \1\]$/)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.agent.notes.length)).toBe(0)
})

test('an AI app that has read something asks before it opens a new site, then goes around that site and clicks a link there, but can’t press shortcuts', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  await agent.text('list_tabs')

  const opened = agent.call('open_tab', { url: `${base}/agent-act` })
  await expect(await question()).toContainText('wants to go to 127.0.0.1')
  const covers = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    return JSON.stringify(browser.window.agentBar.view.getBounds()) === JSON.stringify(browser.cur.layout.content)
  })
  expect(covers, 'the question covers the page').toBe(true)
  await answer('Allow Once')
  const tabId = openedTabId(await opened)
  expect(await activeTabId()).toBe(tabId)

  const went = await agent.call('navigate', { tab_id: tabId, url: `${base}/agent-second` })
  expect(went.isError).toBeFalsy()
  expect(went.content[0].text).toContain('/agent-second')

  await openTab('/agent-front')
  const link = refOf(await agent.text('read_page', { tab_id: tabId }), 'link', 'same tab')
  expect(await agent.text('click', { tab_id: tabId, ref: link })).toContain('/next-agent-second')
  expect(await activeTabId()).toBe(tabId)
  await expect((await sidebar()).locator('.agent-edge')).toHaveCount(1)

  expect((await agent.call('press_key', { tab_id: tabId, key: 'Meta+W' })).isError).toBe(true)
})

test('an AI app types into a form, is asked before it types a password or card number or sends the form, and sends it once allowed on the site', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const form = await appOpensForm(agent, '/agent-type')

  await agent.text('type', { tab_id: form.tabId, ref: form.query, text: 'hello' })
  await expect(form.page.getByLabel('Query')).toHaveValue('hello')

  const password = agent.call('type', { tab_id: form.tabId, ref: form.secret, text: 'hunter2' })
  await expect(await question()).toContainText('password or payment field')
  await answer('Deny')
  expect((await password).isError).toBe(true)
  await expect(form.page.getByLabel('Secret')).toHaveValue('')

  const card = agent.call('type', { tab_id: form.tabId, ref: form.card, text: '4242' })
  await expect(await question()).toContainText('password or payment field')
  await answer('Deny')
  expect((await card).isError).toBe(true)
  await expect(form.page.getByLabel('Card')).toHaveValue('')

  const denied = agent.call('press_key', { tab_id: form.tabId, key: 'Enter' })
  await expect(await question()).toContainText('wants to send data to 127.0.0.1')
  await answer('Deny')
  await denied
  expect(hits).not.toContain('/agent-posted')

  const allowedForm = await appOpensForm(agent, '/agent-allow-form')
  await agent.text('type', { tab_id: allowedForm.tabId, ref: allowedForm.query, text: 'hello' })
  const sent = agent.call('press_key', { tab_id: allowedForm.tabId, key: 'Enter' })
  await answer('Allow on 127.0.0.1')
  expect((await sent).content[0].text).toContain('/agent-posted')
  expect(hits).toContain('/agent-posted')
})

test('once an AI app’s session ends, a page it typed into sends its own form without asking', async () => {
  await openTab('/agent-typed-into')
  const page = await pageWithUrl('/agent-typed-into')
  await page.evaluate((html) => document.body.insertAdjacentHTML('beforeend', html), FORM)

  const watchedStill = await app.evaluate(async ({ webContents }) => {
    const approvals = (globalThis as any).arcBrowser.agent.approvals
    const typedInto = webContents.getAllWebContents().find((contents) => contents.getURL().includes('/agent-typed-into'))!
    approvals.reset()
    approvals.typedInto(typedInto)
    const settingUp = approvals.guard(typedInto, 'Test Agent')
    approvals.reset()
    await settingUp
    return approvals.guarded.has(typedInto)
  })
  expect(watchedStill, 'a watch set up across the end of the session stays until the next one ends').toBe(true)

  await page.evaluate(() => document.querySelector('form')!.submit())

  await expect.poll(() => hits).toContain('/agent-posted')
})

test('an AI app makes Bends for its space, whose script waits for the user, and can’t change them once the space only lets it read', async () => {
  const agent = await connectApp()
  await shareSpace('act')

  const made = await agent.text('write_bend', {
    name: 'Red headings',
    sites: [new URL(base).host],
    css: 'h1 { color: rgb(255, 0, 0) }',
    zaps: [{ selector: 'p', mode: 'hide' }],
    script: { code: 'document.documentElement.dataset.bendRan = "yes"', runAt: 'ready' }
  })
  expect(made).toContain('script is off')
  const bendId = /Made Bend ([\w-]+)/.exec(made)![1]
  expect(await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.bends.get(id), bendId)).toMatchObject({
    when: { spaces: [(await space()).id] },
    network: [],
    script: { on: false }
  })
  expect(await agent.text('list_bends')).toContain('Red headings')
  await openTab('/agent-bent')
  const page = await pageWithUrl('/agent-bent')
  await expect(page.locator('h1')).toHaveCSS('color', 'rgb(255, 0, 0)')
  await expect(page.locator('p')).toBeHidden()
  await expect(page.locator('html')).not.toHaveAttribute('data-bend-ran')

  await dispatch({ type: 'bend', op: 'scriptHere', id: bendId, on: true })
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-bend-ran', 'yes')

  expect((await agent.call('write_bend', { id: bendId, script: { code: '  ' } })).isError).toBe(true)
  expect((await agent.call('write_bend', { id: bendId, script: { code: 42 } })).isError).toBe(true)
  expect(await agent.text('read_bend', { id: bendId })).toContain('bendRan')

  await agent.text('write_bend', { name: 'Dark scheme', sites: [new URL(base).host], look: { appearance: 'dark' } })
  const darkTab = await openTab('/agent-dark')
  const darkPage = await pageWithUrl('/agent-dark')
  await expect.poll(() => darkPage.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true)
  expect((await agent.call('scroll', { tab_id: darkTab, direction: 'down' })).isError).toBeFalsy()

  await shareSpace('read')
  expect((await agent.call('write_bend', { id: bendId, on: false })).isError).toBe(true)
  expect(await agent.text('read_bend', { id: bendId })).toContain('Red headings')
})

test('a step held by Pause never runs once AI apps were turned off, even after they are back on', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  await setPaused(true)
  const held = agent.call('open_tab', { url: `${base}/agent-stale` }).catch(() => undefined)
  await expect.poll(heldSteps).toBe(1)

  await dispatch({ type: 'settings', patch: { agentControl: false } })
  await dispatch({ type: 'settings', patch: { agentControl: true } })

  expect((await state()).agentPaused).toBe(false)
  await held
  await appOpensTab(await connectTo(agent.port), '/agent-after-resume')
  expect((await space()).today.some((tab) => tab.url.includes('agent-stale'))).toBe(false)
  expect(hits).not.toContain('/agent-stale')
})

test('AI apps are off again after a restart, and spaces keep what they let AI apps do', async () => {
  const agent = await connectApp()
  await shareSpace('act')

  await restart()

  expect((await state()).settings.agentControl).toBe(false)
  expect((await space()).agentAccess).toBe('act')
  expect(await agent.status({})).toBe(0)
})

test('Stop while an AI app waits for a sleeping tab to load leaves the tab alone', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const loadsBefore = heldAnswers.length
  await dispatch({ type: 'open', url: `${heldPages}/agent-sleeping`, where: 'tab' })
  const sleeping = await activeTabId()
  await expect.poll(() => heldAnswers.length).toBe(loadsBefore + 1)
  await openTab('/agent-front')
  const front = await activeTabId()
  await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.dropLive(id), sleeping)
  await expect.poll(async () => (await state()).live[sleeping]).toBeUndefined()
  const navigated = agent.call('navigate', { tab_id: sleeping, url: `${base}/agent-after-stop` }).then((result) => result.isError, () => 'cut off')
  await expect.poll(() => heldAnswers.length, { message: 'the app woke the tab' }).toBe(loadsBefore + 2)

  await (await agentBar()).getByRole('status').getByRole('button', { name: 'Stop', exact: true }).click()

  expect(await navigated).toBeTruthy()
  await expect.poll(async () => (await state()).settings.agentControl).toBe(false)
  heldAnswers.at(-1)!.end('<!doctype html><title>Woken</title>')
  await expect.poll(() => loading(sleeping), { message: 'the tab finished loading, when the step would have gone on' }).toBe(false)
  expect(hits).not.toContain('/agent-after-stop')
  expect(await activeTabId()).toBe(front)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.agent.approvals.guarded.size)).toBe(0)
})

test('a redirect from a site the AI app went to on to a new one is asked about, even one that comes after a long wait', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const tabId = await appOpensTab(agent, '/agent-redirect-start')

  const redirected = agent.call('navigate', { tab_id: tabId, url: `${base}/redirect-elsewhere` })
  await expect(await question()).toContainText('wants to go to localhost')
  await answer('Deny')
  expect((await redirected).isError).toBe(true)
  expect(hits).not.toContain('/agent-redirected')

  const slowlyRedirected = agent.call('navigate', { tab_id: tabId, url: `${base}/slow-redirect-elsewhere` })
  await expect(await question()).toContainText('wants to go to localhost', { timeout: SLOW_REDIRECT_MS + 10_000 })
  await answer('Deny')
  expect((await slowlyRedirected).isError).toBe(true)
  expect(hits).not.toContain('/agent-redirected')
})

test('a page an AI app typed into opens only one pop-up without a click, and a new tab its form or click opens on a new site is asked about first', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const tabId = await appOpensTab(agent, '/agent-new-tab')
  const query = refOf(await agent.text('read_page', { tab_id: tabId }), 'textbox', 'Query')
  await agent.text('type', { tab_id: tabId, ref: query, text: 'what it read' })
  const popups = () => hits.filter((hit) => hit.startsWith('/agent-new-tab-popup-'))

  await (await pageWithUrl('/agent-new-tab')).evaluate(() => [1, 2].forEach((each) => window.open(`/agent-new-tab-popup-${each}`)))
  await expect((await toasts()).locator('.toast', { hasText: 'Blocked a pop-up' })).toBeVisible()
  await expect.poll(popups).toEqual(['/agent-new-tab-popup-1'])

  const tabsBeforeSending = (await space()).today.map((tab) => tab.id)
  await agent.text('press_key', { tab_id: tabId, key: 'Enter' })
  await expect(await question()).toContainText('wants to send data to localhost')
  await answer('Deny')
  const posting = (await space()).today.find((tab) => !tabsBeforeSending.includes(tab.id))!
  await expect.poll(() => loading(posting.id), { message: 'the new tab gave up loading' }).toBe(false)
  expect(hits).not.toContain('/agent-new-tab-posted')

  const link = refOf(await agent.text('read_page', { tab_id: tabId }), 'link', 'elsewhere')
  const tabsBefore = (await space()).today.length
  await agent.text('click', { tab_id: tabId, ref: link })
  await expect(await question()).toContainText('wants to go to localhost')
  await answer('Deny')
  expect((await space()).today).toHaveLength(tabsBefore)
  expect(hits).not.toContain('/agent-new-tab-landed')

  await agent.text('click', { tab_id: tabId, ref: link })
  await answer('Allow Once')
  await pageWithUrl('/agent-new-tab-landed')
  expect(hits).toContain('/agent-new-tab-landed')
})

test('a form waiting for the user’s answer isn’t sent when they stop AI apps', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const form = await appOpensForm(agent, '/agent-stop-form')
  await agent.text('type', { tab_id: form.tabId, ref: form.query, text: 'secret' })
  const pressed = agent.call('press_key', { tab_id: form.tabId, key: 'Enter' }).catch(() => undefined)
  const ask = await question()
  await expect(ask).toContainText('send data')

  await ask.getByRole('button', { name: 'Stop', exact: true }).click()

  await pressed
  await expect.poll(() => loading(form.tabId), { message: 'the page gave up sending' }).toBe(false)
  expect(hits).not.toContain('/agent-posted')
})

const spaceNamed = async (name: string) => (await state()).spaces.find((each) => each.name === name)!

test('an AI app selects a tab of its Act space and splits it with up to three others, then unsplits it', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const one = await openTab('/agent-organise-one')
  const others = [await openTab('/agent-organise-two'), await openTab('/agent-organise-three'), await openTab('/agent-organise-four'), await openTab('/agent-organise-five')]

  await agent.text('select_tab', { tab_id: one })
  expect(await activeTabId()).toBe(one)
  for (const other of others.slice(0, 3)) expect((await agent.call('split', { tab_id: other, with_tab_id: one })).isError).toBeFalsy()
  expect((await space()).splits).toHaveLength(1)
  expect((await agent.call('split', { tab_id: others[3], with_tab_id: one })).isError, 'a fifth tab doesn’t fit').toBe(true)

  for (const other of others.slice(1, 3)) await agent.text('close_tab', { tab_id: other })
  await agent.text('split', { tab_id: others[0] })
  expect((await space()).splits).toHaveLength(0)
})

test('an AI app unpins and closes only a tab it pinned itself, never one the user pinned', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const tab = await openTab('/agent-organise-pinned')

  await agent.text('pin_tab', { tab_id: tab, pinned: true })
  expect((await space()).pinned.some((node) => node.id === tab)).toBe(true)
  expect((await agent.call('close_tab', { tab_id: tab })).isError).toBe(true)
  await agent.text('pin_tab', { tab_id: tab, pinned: false })
  await agent.text('close_tab', { tab_id: tab })
  expect((await space()).today.some((node) => node.id === tab)).toBe(false)

  const usersPin = await openTab('/agent-organise-users-pin')
  await dispatch({ type: 'togglePin', id: usersPin })
  expect((await agent.call('pin_tab', { tab_id: usersPin, pinned: false })).isError, 'the user’s pinned tab stays pinned').toBe(true)
  expect((await space()).pinned.some((node) => node.id === usersPin)).toBe(true)
})

test('an AI app moves a tab only to another Act space of the same profile', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const home = await space()
  const tab = await openTab('/agent-organise-moved')
  await dispatch({ type: 'createSpace', name: 'Other profile', color: '#3fa7d6', profileId: 'new' })
  await dispatch({ type: 'createSpace', name: 'Elsewhere', color: '#3fa7d6', profileId: home.profileId })
  const other = await spaceNamed('Other profile')
  const elsewhere = await spaceNamed('Elsewhere')

  expect((await agent.call('move_tab', { tab_id: tab, space_id: elsewhere.id })).isError, 'Elsewhere isn’t shared').toBe(true)
  await dispatch({ type: 'updateSpace', id: other.id, agentAccess: 'act' })
  expect((await agent.call('move_tab', { tab_id: tab, space_id: other.id })).content[0].text).toContain('of one profile')
  await dispatch({ type: 'updateSpace', id: elsewhere.id, agentAccess: 'act' })
  await agent.text('move_tab', { tab_id: tab, space_id: elsewhere.id })
  expect((await spaceNamed('Elsewhere')).today.some((node) => node.id === tab)).toBe(true)
})

test('an AI app finds a tab it closed in the archive, only while the space is shared with it', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const tab = await openTab('/agent-organise-archived')

  await agent.text('close_tab', { tab_id: tab })
  expect(await agent.text('search_archive', { query: 'agent-organise-archived' })).toContain('/agent-organise-archived')
  await shareSpace('')
  expect(await agent.text('search_archive', { query: 'agent-organise-archived' })).not.toContain('/agent-organise-archived')
})

test('an AI app sees field values, states, and link addresses while password and card fields stay hidden', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const tabId = await appOpensTab(agent, '/agent-form-secrets')
  const page = await pageWithUrl('/agent-form-secrets')
  await page.evaluate(() => {
    document.body.innerHTML = `
      <a href="https://linkedin.com/in/example-user">LinkedIn</a>
      <label>Field <input id="field" value="Software" /></label>
      <label>Current <input id="current" type="checkbox" checked /></label>
      <label>Remote <input id="remote" type="checkbox" /></label>
      <label>Secret <input id="pw" type="password" value="topsecret" /></label>
      <label>Card <input id="card" autocomplete="cc-number" value="4242424242424242" /></label>
      <label>Unmarked Card <input name="credit_card" value="4111222233334444" /></label>
      <label>API Key <input id="api-key" readonly value="sk_live_987654321" /></label>
      <label>Discard Note <input name="discard" value="keep-visible" /></label>
      <label>Exp Month <select id="exp" autocomplete="cc-exp-month"><option selected>09</option></select></label>
      <div id="shadow-host"></div>
      <div id="focus-trap" role="textbox" tabindex="0" aria-label="Wrapped Secret"><div><div><input id="redirected-pw" type="password" value="" /></div></div></div>
      <div id="closed-secret-host" role="textbox" aria-label="Closed Shadow Secret"></div>
      <label>Step Field <input id="step-field" value="" /></label>
      <input id="midtype-pw" type="password" value="" />
      <form id="morph-form"><label>Morph Field <input id="morph-field" type="text" value="" /></label></form>
      <label>Shift Field <input id="shift-field" type="text" value="" /></label>
      <input id="shift-pw" type="password" value="" />
      <label>Select Trap <input id="select-trap" type="text" value="old" /></label>
      <input id="select-pw" type="password" value="keepme" />
      <form id="stop-form"><label>Stop Field <input id="stop-field" type="text" value="" /></label></form>
    `
    const shadowRoot = document.getElementById('shadow-host')!.attachShadow({ mode: 'open' })
    shadowRoot.innerHTML = '<input autocomplete="CC-NUMBER" value="5555111122223333" />'
    document.getElementById('focus-trap')!.addEventListener('focus', () => {
      ;(document.getElementById('redirected-pw') as HTMLInputElement).focus()
    })
    document.getElementById('step-field')!.addEventListener('input', () => {
      ;(document.getElementById('midtype-pw') as HTMLInputElement).focus()
    })
    ;(window as any).__morphSubmitted = false
    document.getElementById('morph-form')!.addEventListener('submit', (event) => {
      event.preventDefault()
      ;(window as any).__morphSubmitted = true
    })
    const morphField = document.getElementById('morph-field') as HTMLInputElement
    morphField.addEventListener('input', () => {
      morphField.type = 'password'
    })
    const shiftField = document.getElementById('shift-field') as HTMLInputElement
    shiftField.addEventListener('input', () => {
      shiftField.type = 'password'
    })
    const selectTrap = document.getElementById('select-trap') as HTMLInputElement
    selectTrap.select = () => {
      ;(document.getElementById('select-pw') as HTMLInputElement).focus()
    }
    ;(window as any).__stopSubmitted = false
    document.getElementById('stop-form')!.addEventListener('submit', (event) => {
      event.preventDefault()
      ;(window as any).__stopSubmitted = true
    })
    const stopField = document.getElementById('stop-field') as HTMLInputElement
    stopField.addEventListener('input', () => {
      if (stopField.value.length === 1) void (window as any).__stopAgentMidType?.()
    })
    const closedShadow = document.getElementById('closed-secret-host')!.attachShadow({ mode: 'closed', delegatesFocus: true })
    closedShadow.innerHTML = '<div><div><input type="password" value="" /></div></div>'
    ;(window as any).__closedPasswordValue = () => (closedShadow.querySelector('input') as HTMLInputElement).value
  })
  await page.exposeFunction('__stopAgentMidType', () => app.evaluate(() => (globalThis as any).arcBrowser.agent.stop()))

  const tree = await agent.text('read_page', { tab_id: tabId })
  expect(tree).toContain('textbox "Field" = "Software"')
  expect(tree).toContain('textbox "Discard Note" = "keep-visible"')
  expect(tree).toContain('checkbox "Current" [checked]')
  expect(tree).toContain('checkbox "Remote" [unchecked]')
  expect(tree).not.toContain('topsecret')
  expect(tree).not.toContain('4242424242424242')
  expect(tree).not.toContain('4111222233334444')
  expect(tree).not.toContain('sk_live_987654321')
  expect(tree).not.toContain('5555111122223333')
  expect(tree).not.toContain('option "09"')
  expect(await agent.text('find', { tab_id: tabId, query: '42424242' })).toContain('Nothing on the page matches')
  expect(await agent.text('find', { tab_id: tabId, query: '41112222' })).toContain('Nothing on the page matches')
  expect(await agent.text('find', { tab_id: tabId, query: 'sk_live_' })).toContain('Nothing on the page matches')
  expect(await agent.text('find', { tab_id: tabId, query: '55551111' })).toContain('Nothing on the page matches')

  const foundLink = await agent.text('find', { tab_id: tabId, query: 'linkedin' })
  expect(foundLink).toContain('https://linkedin.com/in/example-user')

  const linkRef = refOf(tree, 'link', 'LinkedIn')
  expect(await agent.text('inspect', { tab_id: tabId, ref: linkRef })).toContain('href: https://linkedin.com/in/example-user')
  const pwRef = refOf(tree, 'textbox', 'Secret')
  const pwInspect = await agent.call('inspect', { tab_id: tabId, ref: pwRef })
  expect(pwInspect.isError).not.toBe(true)
  expect(pwInspect.content[0].text ?? '').toContain('input')
  expect(pwInspect.content[0].text ?? '').not.toContain('topsecret')
  const expRef = refOf(tree, 'combobox', 'Exp Month')
  const expInspect = await agent.call('inspect', { tab_id: tabId, ref: expRef })
  expect(expInspect.isError).not.toBe(true)
  expect(expInspect.content[0].text ?? '').toContain('select')
  expect(expInspect.content[0].text ?? '').not.toContain('value:')
  const apiKeyRef = refOf(tree, 'textbox', 'API Key')
  const apiKeyInspect = await agent.call('inspect', { tab_id: tabId, ref: apiKeyRef })
  expect(apiKeyInspect.isError).not.toBe(true)
  expect(apiKeyInspect.content[0].text ?? '').toContain('input')
  expect(apiKeyInspect.content[0].text ?? '').not.toContain('sk_live_987654321')
  const unmarkedCardRef = refOf(tree, 'textbox', 'Unmarked Card')
  const unmarkedCardType = agent.call('type', { tab_id: tabId, ref: unmarkedCardRef, text: '0000' })
  await expect(await question()).toContainText(/password|card/i)
  await answer('Deny')
  expect((await unmarkedCardType).isError).toBe(true)

  const trapRef = refOf(tree, 'textbox', 'Wrapped Secret')
  const trappedCall = agent.call('type', { tab_id: tabId, ref: trapRef, text: 'hunter2' })
  await expect(await question()).toContainText(/password|card/i)
  await answer('Deny')
  expect((await trappedCall).isError).toBe(true)
  expect(await page.evaluate(() => (document.getElementById('redirected-pw') as HTMLInputElement).value)).toBe('')

  const closedRef = refOf(tree, 'textbox', 'Closed Shadow Secret')
  const closedCall = agent.call('type', { tab_id: tabId, ref: closedRef, text: 'hunter2' })
  await expect(await question()).toContainText(/password|card/i)
  await answer('Deny')
  expect((await closedCall).isError).toBe(true)
  expect(await page.evaluate(() => (window as any).__closedPasswordValue())).toBe('')

  const stepRef = refOf(tree, 'textbox', 'Step Field')
  const midTypeCall = await agent.call('type', { tab_id: tabId, ref: stepRef, text: 'abc' })
  expect(midTypeCall.isError).toBe(true)
  expect(await page.evaluate(() => (document.getElementById('midtype-pw') as HTMLInputElement).value)).toBe('')

  const morphRef = refOf(tree, 'textbox', 'Morph Field')
  const morphCall = agent.call('type', { tab_id: tabId, ref: morphRef, text: 'abc', commit: 'enter' })
  await expect(await question()).toContainText(/password|card/i)
  await answer('Deny')
  expect((await morphCall).isError).toBe(true)
  expect(await page.evaluate(() => (document.getElementById('morph-field') as HTMLInputElement).value)).toBe('a')
  expect(await page.evaluate(() => (window as any).__morphSubmitted)).toBe(false)

  const shiftRef = refOf(tree, 'textbox', 'Shift Field')
  const shiftCall = agent.call('type', { tab_id: tabId, ref: shiftRef, text: 'abc' })
  await expect(await question()).toContainText(/password|card/i)
  await page.evaluate(() => (document.getElementById('shift-pw') as HTMLInputElement).focus())
  await answer('Allow Once')
  expect((await shiftCall).isError).toBe(true)
  expect(await page.evaluate(() => (document.getElementById('shift-pw') as HTMLInputElement).value)).toBe('')

  const selectTrapRef = refOf(tree, 'textbox', 'Select Trap')
  const selectTrapCall = await agent.call('type', { tab_id: tabId, ref: selectTrapRef, text: 'new', clear: true })
  expect(selectTrapCall.isError).toBe(true)
  expect(await page.evaluate(() => (document.getElementById('select-pw') as HTMLInputElement).value)).toBe('keepme')

  const stopRef = refOf(tree, 'textbox', 'Stop Field')
  const stopCall = agent
    .call('type', { tab_id: tabId, ref: stopRef, text: 'a'.repeat(80), commit: 'enter' })
    .then((result) => result.isError, () => 'cut off')
  expect(await stopCall).toBeTruthy()
  await expect.poll(async () => (await state()).settings.agentControl).toBe(false)
  expect(await page.evaluate(() => (document.getElementById('stop-field') as HTMLInputElement).value.length)).toBeLessThan(80)
  expect(await page.evaluate(() => (window as any).__stopSubmitted)).toBe(false)
})

test('an AI app replaces field text cleanly, confirms with Tab, and does not count as human activation', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const tabId = await appOpensTab(agent, '/agent-form-typing')
  const page = await pageWithUrl('/agent-form-typing')
  await page.evaluate(() => {
    document.body.innerHTML = `
      <label>Field <input id="field" value="Software" /></label>
      <label>Contact Email <input id="contact-email" type="email" value="old@example.com" /></label>
      <label>Start Date <input id="date" value="" /></label>
      <label>Volume <input id="volume" type="range" min="0" max="100" value="10" /></label>
      <form id="btn-form"><button id="send-btn" type="submit">Send Order</button></form>
      <form id="label-btn-form"><button id="label-send-btn" type="submit">Send Label</button></form>
      <form id="combo-form"><div id="combo-box" role="combobox" aria-label="Combo Wrapper" tabindex="0" style="width:120px;height:36px;display:flex;align-items:center;justify-content:center"><button id="combo-submit" type="submit" style="width:120px;height:36px">Combo Submit</button></div></form>
      <div id="label-combo" role="combobox" aria-label="Label Combo" tabindex="0" style="width:120px;height:36px;display:flex;align-items:center;justify-content:center"><label for="label-send-btn" style="display:block;width:120px;height:36px">Label Trigger</label></div>
      <label>Jump Field <input id="jump-field" value="" /></label>
      <label>Nav Field <input id="nav-field" value="" /></label>
      <div id="status">pending</div>
      <div id="shadow-host"></div>
    `
    const fieldKeys: string[] = []
    document.getElementById('field')!.addEventListener('keydown', (event) => {
      if (event.key.length === 1) fieldKeys.push(event.key)
    })
    ;(window as any).__fieldKeys = () => fieldKeys
    const date = document.getElementById('date') as HTMLInputElement
    let dateKeydowns = 0
    date.addEventListener('keydown', (event) => {
      if (event.key.length === 1) dateKeydowns++
    })
    date.addEventListener('blur', () => {
      document.getElementById('status')!.textContent = dateKeydowns === 7 ? `committed:${date.value}` : `rejected:${dateKeydowns}`
    })
    const shadowRoot = document.getElementById('shadow-host')!.attachShadow({ mode: 'open' })
    shadowRoot.innerHTML = '<label>Shadow City <input id="shadow-city" /></label>'
    let shadowKeydowns = 0
    shadowRoot.getElementById('shadow-city')!.addEventListener('keydown', (event) => {
      if (event.key.length === 1) shadowKeydowns++
    })
    ;(window as any).__shadowKeydowns = () => shadowKeydowns
    ;(window as any).__buttonSubmitted = false
    document.getElementById('btn-form')!.addEventListener('submit', (event) => {
      event.preventDefault()
      ;(window as any).__buttonSubmitted = true
    })
    ;(window as any).__labelSubmitted = false
    document.getElementById('label-btn-form')!.addEventListener('submit', (event) => {
      event.preventDefault()
      ;(window as any).__labelSubmitted = true
    })
    ;(window as any).__comboSubmitted = false
    document.getElementById('combo-form')!.addEventListener('submit', (event) => {
      event.preventDefault()
      ;(window as any).__comboSubmitted = true
    })
    document.getElementById('jump-field')!.addEventListener('input', () => {
      ;(document.getElementById('send-btn') as HTMLButtonElement).focus()
    })
    document.getElementById('nav-field')!.addEventListener('input', () => {
      window.location.href = '/agent-after-nav'
    })
  })

  const tree = await agent.text('read_page', { tab_id: tabId })
  const fieldRef = refOf(tree, 'textbox', 'Field')
  await agent.text('type', { tab_id: tabId, ref: fieldRef, text: 'Computer', clear: true })
  expect(await agent.text('read_page', { tab_id: tabId })).toContain('textbox "Field" = "Computer"')
  expect(await page.evaluate(() => (window as any).__fieldKeys().join(''))).toBe('Computer')

  const emailRef = refOf(tree, 'textbox', 'Contact Email')
  await agent.text('type', { tab_id: tabId, ref: emailRef, text: 'new@example.com', clear: true })
  expect(await agent.text('read_page', { tab_id: tabId })).toContain('textbox "Contact Email" = "new@example.com"')

  const dateRef = refOf(tree, 'textbox', 'Start Date')
  await agent.text('type', { tab_id: tabId, ref: dateRef, text: '02/2025', clear: true, commit: 'tab' })
  const afterDate = await agent.text('read_page', { tab_id: tabId })
  expect(afterDate).toContain('textbox "Start Date" = "02/2025"')
  expect(afterDate).toContain('committed:02/2025')

  const shadowCityRef = refOf(tree, 'textbox', 'Shadow City')
  await agent.text('type', { tab_id: tabId, ref: shadowCityRef, text: 'León', clear: true })
  expect(await agent.text('read_page', { tab_id: tabId })).toContain('textbox "Shadow City" = "León"')
  expect(await page.evaluate(() => (window as any).__shadowKeydowns())).toBe(3)

  const activated = await app.evaluate((_electron, id: string) => (globalThis as any).arcBrowser.live.get(id)?.userActivated ?? false, tabId)
  expect(activated).toBe(false)

  const buttonRef = refOf(tree, 'button', 'Send Order')
  const buttonType = await agent.call('type', { tab_id: tabId, ref: buttonRef, text: 'oops' })
  expect(buttonType.isError).toBe(true)
  expect(await page.evaluate(() => (window as any).__buttonSubmitted)).toBe(false)

  const comboRef = refOf(tree, 'combobox', 'Combo Wrapper')
  await agent.call('type', { tab_id: tabId, ref: comboRef, text: 'hello' })
  expect(await page.evaluate(() => (window as any).__comboSubmitted)).toBe(false)

  const labelComboRef = refOf(tree, 'combobox', 'Label Combo')
  await agent.call('type', { tab_id: tabId, ref: labelComboRef, text: 'hello' })
  expect(await page.evaluate(() => (window as any).__labelSubmitted)).toBe(false)

  const missingRefType = agent.call('type', { tab_id: tabId, ref: 9999999, text: 'oops' })
  await expect(await question()).toContainText(/password|card/i)
  await answer('Allow Once')
  const missingResult = await missingRefType
  expect(missingResult.isError).toBe(true)
  expect(missingResult.content[0].text).toMatch(/no longer on the page/i)

  const rangeRef = refOf(tree, 'slider', 'Volume')
  const rangeType = await agent.call('type', { tab_id: tabId, ref: rangeRef, text: '50' })
  expect(rangeType.isError).toBe(true)
  expect(await page.evaluate(() => (document.getElementById('volume') as HTMLInputElement).value)).toBe('10')

  const jumpRef = refOf(tree, 'textbox', 'Jump Field')
  const jumpType = await agent.call('type', { tab_id: tabId, ref: jumpRef, text: 'abc', commit: 'enter' })
  expect(jumpType.isError).toBe(true)
  expect(await page.evaluate(() => (window as any).__buttonSubmitted)).toBe(false)

  const navRef = refOf(tree, 'textbox', 'Nav Field')
  const navCall = await agent.call('type', { tab_id: tabId, ref: navRef, text: 'a'.repeat(40), commit: 'enter' })
  expect(navCall.isError).toBe(true)
  expect(navCall.content[0].text).toMatch(/navigat/i)
})

test('an AI app waits for list options and dialogs to appear and sees validation notices after acting', async () => {
  const agent = await connectApp()
  await shareSpace('act')
  const tabId = await appOpensTab(agent, '/agent-form-notices')
  const page = await pageWithUrl('/agent-form-notices')
  await page.evaluate(() => {
    document.body.innerHTML = `
      <label>Study <input id="study" role="combobox" aria-autocomplete="list" /></label>
      <div id="list" role="listbox"></div>
      <label>Email <input id="email" aria-describedby="email-err" /></label>
      <div id="email-err" role="alert"></div>
      <div id="modal"></div>
      <button id="validate" type="button">Check</button>
    `
    document.getElementById('study')!.addEventListener('input', () => {
      setTimeout(() => {
        document.getElementById('list')!.innerHTML = '<div role="option">Medicine</div><div role="option">Neurology</div>'
      }, 150)
    })
    document.getElementById('validate')!.addEventListener('click', () => {
      const email = document.getElementById('email') as HTMLInputElement
      email.setAttribute('aria-invalid', 'true')
      document.getElementById('email-err')!.textContent = 'Enter a valid email'
      document.getElementById('modal')!.innerHTML = '<div role="dialog"><h3>Please review</h3></div>'
    })
  })

  const tree = await agent.text('read_page', { tab_id: tabId })
  const studyRef = refOf(tree, 'combobox', 'Study')
  await agent.text('type', { tab_id: tabId, ref: studyRef, text: 'med' })
  const waited = await agent.text('wait_for', { tab_id: tabId, role: 'option', text: 'medicine', timeout_ms: 5000 })
  expect(waited).toContain('Found option matching')
  expect(await agent.text('read_page', { tab_id: tabId })).toContain('option "Medicine"')

  const checkRef = refOf(tree, 'button', 'Check')
  const clickOut = await agent.text('click', { tab_id: tabId, ref: checkRef })
  expect(clickOut).toContain('Notices on page:')
  expect(clickOut).toContain('invalid textbox "Email" ("Enter a valid email")')
  expect(clickOut).toContain('alert: "Enter a valid email"')
  expect(await agent.text('wait_for', { tab_id: tabId, role: 'dialog', text: 'please review', timeout_ms: 3000 })).toContain('Found dialog matching')
  expect(await agent.text('read_page', { tab_id: tabId })).toContain('textbox "Email" [invalid] error="Enter a valid email"')
})

test('AI Apps settings keeps the token masked in every format and copies each format with the real token', async () => {
  const port = await freePort()
  await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: port } })
  await expect.poll(async () => (await post(port, {}).catch(() => ({ status: 0 }))).status, { message: 'the server answers' }).toBe(404)

  // Capture copies in main without touching the machine's clipboard.
  await app.evaluate(({ clipboard }) => {
    const writes: string[] = []
    ;(globalThis as unknown as { copiedTexts: string[] }).copiedTexts = writes
    Object.defineProperty(clipboard, 'writeText', {
      configurable: true,
      value: (text: string) => {
        writes.push(text)
      }
    })
  })
  const copied = () => app.evaluate(() => (globalThis as unknown as { copiedTexts: string[] }).copiedTexts)

  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'agents' } })
  const settings = await overlay()
  const token = readFileSync(join(userData, 'agent-token'), 'utf8').trim()
  const address = `http://127.0.0.1:${port}/mcp`
  const preview = settings.locator('.set-command')

  await expect(preview).toContainText(`claude mcp add --transport http yarc ${address}`)
  await expect(preview).toContainText('••••••••')
  await expect(preview).not.toContainText(token)
  await settings.getByRole('button', { name: 'Copy Command' }).click()
  await expect.poll(async () => (await copied()).length).toBe(1)
  expect((await copied())[0]).toBe(`claude mcp add --transport http yarc ${address} --header "Authorization: Bearer ${token}"`)
  await expect((await toasts()).locator('.toast', { hasText: 'Copied. Paste it into a terminal.' })).toBeVisible()

  await settings.getByRole('radio', { name: 'JSON' }).click()
  await expect(preview).toContainText('"mcpServers"')
  await expect(preview).not.toContainText(token)
  await settings.getByRole('button', { name: 'Copy JSON' }).click()
  await expect.poll(async () => (await copied()).length).toBe(2)
  expect(JSON.parse((await copied())[1])).toEqual({
    mcpServers: { yarc: { type: 'http', url: address, headers: { Authorization: `Bearer ${token}` } } }
  })
  await expect((await toasts()).locator('.toast', { hasText: 'Copied JSON config.' })).toBeVisible()

  await settings.getByRole('radio', { name: 'Header' }).click()
  await expect(preview).toHaveText('Authorization: Bearer ••••••••')
  await expect(preview).not.toContainText(token)
  await settings.getByRole('button', { name: 'Copy URL' }).click()
  await expect.poll(async () => (await copied()).length).toBe(3)
  expect((await copied())[2]).toBe(address)
  await expect((await toasts()).locator('.toast', { hasText: 'Copied MCP URL.' })).toBeVisible()

  await settings.getByRole('button', { name: 'Copy Header' }).click()
  await expect.poll(async () => (await copied()).length).toBe(4)
  expect((await copied())[3]).toBe(`Authorization: Bearer ${token}`)
  await expect((await toasts()).locator('.toast', { hasText: 'Copied Authorization header.' })).toBeVisible()
})

test('an AI app with no request id opens no session, and a newer app negotiates the MCP version down while unsupported later requests are refused', async () => {
  const port = await freePort()
  await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: port } })
  await expect.poll(async () => (await post(port, {}).catch(() => ({ status: 0 }))).status, { message: 'the server answers' }).toBe(404)

  const noIdInit = await post(port, {
    jsonrpc: '2.0',
    method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Bad Client', version: '1' } }
  })
  expect(noIdInit.status).toBe(400)
  expect(JSON.parse(noIdInit.body).error.code).toBe(-32600)

  const nullIdInit = await post(port, {
    jsonrpc: '2.0',
    id: null,
    method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Bad Client', version: '1' } }
  })
  expect(nullIdInit.status).toBe(400)
  expect(JSON.parse(nullIdInit.body).error.code).toBe(-32600)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.agent.server.sessions.size)).toBe(0)

  const init = await post(
    port,
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2026-07-28', capabilities: {}, clientInfo: { name: 'T3 Code', version: '1' } } },
    { 'MCP-Protocol-Version': '2026-07-28' }
  )
  expect(init.status).toBe(200)
  const negotiated = JSON.parse(init.body).result.protocolVersion
  expect(negotiated).toBe('2025-11-25')
  expect(typeof init.headers['mcp-session-id']).toBe('string')
  const sessionId = init.headers['mcp-session-id'] as string
  expect(sessionId.length).toBeGreaterThan(0)

  const listed = await post(
    port,
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { 'Mcp-Session-Id': sessionId, 'MCP-Protocol-Version': negotiated }
  )
  expect(listed.status).toBe(200)
  expect(JSON.parse(listed.body).result.tools.length).toBeGreaterThan(0)

  const unsupportedFuture = await post(
    port,
    { jsonrpc: '2.0', id: 3, method: 'tools/list' },
    { 'Mcp-Session-Id': sessionId, 'MCP-Protocol-Version': '2026-07-28' }
  )
  expect(unsupportedFuture.status).toBe(400)
  expect(JSON.parse(unsupportedFuture.body).error.code).toBe(-32600)

  const badDelete = await disconnect(port, { 'Mcp-Session-Id': sessionId, 'MCP-Protocol-Version': '2026-07-28' })
  expect(badDelete.status).toBe(400)
  const stillAlive = await post(port, { jsonrpc: '2.0', id: 4, method: 'tools/list' }, { 'Mcp-Session-Id': sessionId, 'MCP-Protocol-Version': negotiated })
  expect(stillAlive.status).toBe(200)

  const goodDelete = await disconnect(port, { 'Mcp-Session-Id': sessionId, 'MCP-Protocol-Version': negotiated })
  expect(goodDelete.status).toBe(204)
  const afterDelete = await post(port, { jsonrpc: '2.0', id: 5, method: 'tools/list' }, { 'Mcp-Session-Id': sessionId, 'MCP-Protocol-Version': negotiated })
  expect(afterDelete.status).toBe(404)
})

test('when New Token cannot write the token file, AI Apps settings shows the warning and keeps the old token working', async () => {
  test.skip(process.getuid?.() === 0, 'root can write a read-only token file')
  const port = await freePort()
  await dispatch({ type: 'settings', patch: { agentControl: true, agentPort: port } })
  await expect.poll(async () => (await post(port, {}).catch(() => ({ status: 0 }))).status, { message: 'the server answers' }).toBe(404)

  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'agents' } })
  const settings = await overlay()
  chmodSync(join(userData, 'agent-token'), 0o400)
  await settings.getByRole('button', { name: 'New Token' }).click()
  await expect(settings.locator('.set-row', { hasText: 'Connect' })).toContainText('YARC couldn’t write a new token')
  await expect(settings.getByRole('button', { name: 'Copy Command' })).toBeVisible()
  expect((await post(port, {})).status).toBe(404)
})
