import { createServer } from 'node:net'
import { expect, test } from '@playwright/test'
import { app, base, dispatch, openTab, state, useApp } from './app'

useApp({ YARC_AI_CHAT_MOCK: '1' })

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number }
      srv.close(() => resolve(port))
    })
  })
}

async function aiChatPage() {
  const found = await expect
    .poll(async () => app.windows().find((page) => page.url().includes('ai-chat.html')) ?? null, { message: 'AI chat view loaded' })
    .not.toBeNull()
    .then(() => app.windows().find((page) => page.url().includes('ai-chat.html'))!)
  await found.locator('[data-testid="ai-chat-panel"]').waitFor()
  return found
}

test('request_access upgrades Read to Act and restarts a busy chat into Files & terminal, and Allow on this page drains same-tab subdomains only', async () => {
  await dispatch({ type: 'settings', patch: { agentPort: await freePort() } })
  const tabA = await openTab(`${base}/alpha`)
  const tabB = await openTab(`${base}/beta`)
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()
  const before = await state()
  const spaceId = before.spaces[0].id
  const spaceName = before.spaces[0].name

  // 1) Explicit request_access({ level: 'act' }) renders quote, hides Allow once, applies 500ms lock, and upgrades Space access on click.
  const actCall = app.evaluate(
    async (_electron, targetSpace) => {
      const browser = (globalThis as any).arcBrowser
      const ctx = { client: 'Claude Code (Panel)', kind: 'panel', spaceScope: targetSpace, clientWaiting: () => true }
      const out = await browser.agent.call('request_access', { level: 'act', reason: 'Click the security alert' }, ctx)
      return out.map((entry: any) => entry.text ?? '').join('\n')
    },
    spaceId
  )

  const actCard = chat.getByTestId('ai-chat-act-upgrade')
  await expect(actCard).toBeVisible()
  await expect(actCard).toContainText('Claude says: “Click the security alert”')
  await expect(actCard.getByRole('button', { name: 'Allow once' })).toHaveCount(0)
  const actAllowBtn = actCard.getByRole('button', { name: `Allow in ${spaceName}` })
  await expect(actAllowBtn).toBeEnabled()
  await actAllowBtn.click()
  expect(await actCall).toMatch(/Approved/i)
  await expect(actCard).toBeHidden()

  // 2) Explicit request_access({ level: 'computer' }) during an active turn restarts the runner in full-access and continues in the same assistant message.
  const compCall = app.evaluate(
    async (_electron, { targetSpace, activeTabId }) => {
      const browser = (globalThis as any).arcBrowser
      const aiChat = browser.aiChat.impl ?? browser.aiChat
      aiChat.ensureReady()
      const thread = aiChat.threadFor(targetSpace)
      const assistantMsg = {
        id: 'live-upgrade-msg',
        role: 'assistant',
        text: 'Need terminal access first.',
        createdAt: Date.now(),
        provider: 'claude',
        pending: true,
        tools: [{ id: 's1-req', name: 'request_access', status: 'running' }],
        blocks: [
          { id: 's1-pre', kind: 'text', text: 'Need terminal access first.' },
          { id: 's1-req', kind: 'tool', tool: { id: 's1-req', name: 'request_access', status: 'running' } }
        ]
      }
      thread.messages.push({ id: 'live-upgrade-user', role: 'user', text: 'Check DNS from terminal', createdAt: Date.now() }, assistantMsg)
      thread.busy = true
      thread.activeAssistantId = assistantMsg.id
      thread.lastAction = { kind: 'send', text: 'Check DNS from terminal', mentions: [], tabId: activeTabId }
      aiChat.schedulePush(targetSpace, true)
      const ctx = { client: 'Claude Code (Panel)', kind: 'panel', spaceScope: targetSpace, clientWaiting: () => true }
      const out = await browser.agent.call('request_access', { level: 'computer', reason: 'Run dig for DNS' }, ctx)
      return out.map((entry: any) => entry.text ?? '').join('\n')
    },
    { targetSpace: spaceId, activeTabId: tabA }
  )

  const compCard = chat.getByTestId('ai-chat-computer-upgrade')
  await expect(compCard).toBeVisible()
  await expect(compCard).toContainText('Claude Code settings')
  await expect(compCard).toContainText('Claude says: “Run dig for DNS”')
  const compAllowBtn = compCard.getByRole('button', { name: 'Include files & terminal' })
  await expect(compAllowBtn).toBeEnabled()
  await compAllowBtn.click()
  expect(await compCall).toMatch(/Approved/i)
  await expect(compCard).toBeHidden()
  // Simulated full-access runner resumes and appends into the same assistant turn.
  await expect(chat.getByText('Summary verified without errors.')).toBeVisible()
  await expect(chat.getByTestId('ai-chat-access-trigger')).toHaveAttribute('aria-label', /Files & terminal/)

  // 3) Allow on this page shows accurate queue count ("1 of 3") and drains only same-tab background requests.
  const queued = app.evaluate(
    async (_electron, { targetSpace, idA, idB, origin }) => {
      const browser = (globalThis as any).arcBrowser
      const wcA = browser.live.get(idA).wc
      const wcB = browser.live.get(idB).wc
      const host = new URL(origin).hostname
      const ctxA = { page: wcA, origin, site: host }
      const ctxB = { page: wcB, origin, site: host }
      const p1 = browser.agent.approvals.allow({ url: 'https://api-one.example.test/v1', method: 'POST', navigation: false }, 'Claude Code (Panel)', targetSpace, host, ctxA)
      const p2 = browser.agent.approvals.allow({ url: 'https://api-two.example.test/v1', method: 'POST', navigation: false }, 'Claude Code (Panel)', targetSpace, host, ctxA)
      const pB = browser.agent.approvals.allow({ url: 'https://api-two.example.test/v1', method: 'POST', navigation: false }, 'Claude Code (Panel)', targetSpace, host, ctxB)
      return { tabA: await Promise.all([p1, p2]), tabB: await pB }
    },
    { targetSpace: spaceId, idA: tabA, idB: tabB, origin: base }
  )

  const pageCard = chat.getByTestId('ai-chat-page-approval')
  await expect(pageCard).toBeVisible()
  await expect(pageCard).toContainText('1 of 3')
  const allowPageBtn = pageCard.getByRole('button', { name: 'Allow on this page' })
  await expect(allowPageBtn).toBeEnabled()
  await allowPageBtn.click()

  // Tab B's request must remain pending and require its own answer.
  await expect(pageCard).toBeVisible()
  await expect(pageCard).toContainText('api-two.example.test')
  await pageCard.getByRole('button', { name: 'Not now' }).click()
  await expect(pageCard).toBeHidden()
  expect(await queued).toEqual({ tabA: [true, true], tabB: false })
})
