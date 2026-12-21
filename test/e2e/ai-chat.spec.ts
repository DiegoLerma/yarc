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

test('AI chat sidebar opens beside the page, hides on narrow windows without losing preference, and summarizes immediately in read mode without opening external AI Apps', async () => {
  await dispatch({ type: 'settings', patch: { agentPort: await freePort() } })
  await openTab(`${base}/alpha`)
  await dispatch({ type: 'summarizePage' })

  const chat = await aiChatPage()
  await expect(chat.getByTestId('ai-chat-model-trigger')).toContainText('Opus 5.5')
  await expect(chat.getByText('[Simulated Claude Code · opus · medium]')).toBeVisible()
  await expect(chat.getByText('Summary verified without errors.')).toBeVisible()
  const replyUserSelect = await chat.locator('.chat-md').first().evaluate((el) => getComputedStyle(el).userSelect)
  expect(replyUserSelect).toBe('text')
  await expect(chat.locator('.chat-trace > summary')).toBeVisible()
  await chat.locator('.chat-trace > summary').click()
  await expect(chat.locator('.chat-thinking')).toBeVisible()
  await expect(chat.locator('.chat-tool-detail')).toContainText('read_page')

  const afterDirect = await state()
  expect(afterDirect.settings.agentControl).toBe(false)
  expect(afterDirect.spaces[0].agentAccess).toBeUndefined()
  expect(afterDirect.settings.aiChatVisible).toBe(true)
  expect(afterDirect.layout.aiChat).toBeTruthy()
  expect(afterDirect.layout.content.x + afterDirect.layout.content.width).toBeLessThan(afterDirect.layout.aiChat!.x)

  await app.evaluate(() => {
    const win = (globalThis as any).arcBrowser.window.win
    win.setContentSize(640, 720)
  })
  await expect.poll(async () => (await state()).layout.aiChat).toBeUndefined()
  expect((await state()).settings.aiChatVisible).toBe(true)

  await app.evaluate(() => {
    const win = (globalThis as any).arcBrowser.window.win
    win.setContentSize(1280, 820)
  })
  await expect.poll(async () => (await state()).layout.aiChat).toBeTruthy()
})

test('AI chat supports @tab mentions, slash recipes, provider switching, and text selection actions', async () => {
  await dispatch({ type: 'settings', patch: { agentPort: await freePort() } })
  await openTab(`${base}/one`)
  await openTab(`${base}/two`)
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()

  await chat.getByTestId('ai-chat-model-trigger').click()
  await chat.getByRole('menuitemradio', { name: /Claude Opus/ }).click()
  await chat.getByTestId('ai-chat-effort-trigger').click()
  await chat.getByRole('menuitemradio', { name: /^High/ }).click()

  const input = chat.locator('textarea')
  await input.fill('Compare @one')
  await expect(chat.getByRole('listbox', { name: 'Space tabs' })).toBeVisible()
  await chat.getByRole('listbox', { name: 'Space tabs' }).locator('button').first().click()
  await expect(input).toHaveValue('Compare @Page one ')
  await input.pressSequentially('with @two')
  await expect(chat.getByRole('listbox', { name: 'Space tabs' })).toBeVisible()
  await chat.getByRole('listbox', { name: 'Space tabs' }).locator('button').first().click()
  await expect(input).toHaveValue('Compare @Page one with @Page two ')
  await input.press('Enter')
  await expect(chat.locator('.chat-inline-mention')).toHaveCount(2)
  await expect(chat.getByText('[Simulated Claude Code · opus · high]')).toBeVisible()

  const tabsBeforeFollow = await state()
  const spaceId = tabsBeforeFollow.spaces[0].id
  const tabOneId = tabsBeforeFollow.spaces[0].today.find((item) => item.url.endsWith('/one'))!.id
  const tabTwoId = tabsBeforeFollow.spaces[0].today.find((item) => item.url.endsWith('/two'))!.id
  expect(tabsBeforeFollow.spaces[0].activeItemId).toBe(tabTwoId)

  await chat.getByTestId('ai-chat-follow-toggle').click()
  await expect(chat.getByTestId('ai-chat-follow-toggle')).toHaveAttribute('aria-pressed', 'true')
  await app.evaluate(
    async (_electron, { targetSpace, targetTab }) => {
      const browser = (globalThis as any).arcBrowser
      const ctx = { client: 'Claude Code (Panel)', kind: 'panel', spaceScope: targetSpace, clientWaiting: () => true }
      await browser.agent.call('read_page', { tab_id: targetTab, mode: 'text' }, ctx)
    },
    { targetSpace: spaceId, targetTab: tabOneId }
  )
  expect((await state()).spaces[0].activeItemId).toBe(tabOneId)

  await input.fill('/compare')
  await expect(chat.getByRole('listbox', { name: 'Recipes' })).toBeVisible()
  await input.press('Enter')
  await input.press('Enter')
  await expect(chat.getByText('[Simulated Claude Code · opus · high]').nth(1)).toBeVisible()

  await expect(chat.locator('.chat-head-name')).toContainText('Compare @Page one')
  await chat.getByRole('button', { name: 'New chat' }).click()
  await chat.getByTestId('ai-chat-model-trigger').click()
  await expect(chat.getByTestId('ai-chat-model-menu')).not.toContainText('Partial')
  await expect(chat.getByTestId('ai-chat-model-menu')).not.toContainText('Browser only')
  await chat.getByRole('menuitemradio', { name: /GPT-6\.2 Sol/ }).click()
  await expect(chat.getByTestId('ai-chat-access-trigger')).toHaveAttribute('aria-label', /Read · Browser only/)
  await chat.getByTestId('ai-chat-effort-trigger').click()
  await chat.getByRole('menuitemradio', { name: /^Extra high/ }).click()
  await input.fill('Test with Codex')
  await input.press('Enter')
  await expect(chat.getByText('[Simulated Codex · gpt-6.2-sol · xhigh]')).toBeVisible()

  await chat.getByTitle('Space chat history').click()
  await expect(chat.getByTestId('ai-chat-history')).toBeVisible()
  await expect(chat.getByTestId('ai-chat-history').locator('.chat-history-item')).toHaveCount(2)
  await chat.getByTitle('Space chat history').click()

  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    browser.askAiSelection('Important clinical dosing note.', 'https://example.test/doc', 'Guide', false)
  })
  await expect(chat.locator('.chat-draft-chip')).toContainText('Important clinical dosing')
})

test('AI chat is refused in incognito windows', async () => {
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

test('panel MCP context is strictly isolated to its scoped space even when another space is also readable', async () => {
  const firstTab = await openTab(`${base}/alpha`)
  const before = await state()
  const spaceA = before.spaces[0]
  await dispatch({ type: 'createSpace', name: 'Work', color: '#4f46e5', profileId: spaceA.profileId })
  const tabB = await openTab(`${base}/beta`)
  const after = await state()
  const spaceB = after.spaces.find((entry) => entry.name === 'Work')!
  await dispatch({ type: 'switchSpace', id: spaceA.id })

  const check = await app.evaluate(
    async (_electron, { spaceAId, spaceBId, tabBId }) => {
      const browser = (globalThis as any).arcBrowser
      for (const entry of browser.state.spaces) {
        if (entry.id === spaceAId || entry.id === spaceBId) entry.agentAccess = 'read'
      }
      const ctx = { client: 'Claude Code (Panel)', kind: 'panel', spaceScope: spaceAId, clientWaiting: () => true }
      const listed = await browser.agent.call('list_tabs', {}, ctx)
      const listedText = listed.map((entry: any) => entry.text ?? '').join('\n')
      let crossReadError = ''
      try {
        await browser.agent.call('read_page', { tab_id: tabBId }, ctx)
      } catch (err: any) {
        crossReadError = String(err?.message ?? err)
      }
      return { listedText, crossReadError }
    },
    { spaceAId: spaceA.id, spaceBId: spaceB.id, tabBId: tabB }
  )
  expect(check.listedText).toContain(firstTab)
  expect(check.listedText).not.toContain(tabB)
  expect(check.crossReadError).toMatch(/not in|no|can’t|cannot|shared|space/i)
})

test('panel Act tool on default read Space prompts inline upgrade card and executes once approved without touching external agentAccess', async () => {
  await dispatch({ type: 'settings', patch: { agentPort: await freePort() } })
  const tabId = await openTab(`${base}/alpha`)
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()
  const before = await state()
  const spaceId = before.spaces[0].id

  const pendingCall = app.evaluate(
    async (_electron, { spaceId: targetSpace, tabId: targetTab }) => {
      const browser = (globalThis as any).arcBrowser
      const ctx = { client: 'Claude Code (Panel)', kind: 'panel', spaceScope: targetSpace, clientWaiting: () => true }
      const out = await browser.agent.call('select_tab', { tab_id: targetTab }, ctx)
      return out.map((entry: any) => entry.text ?? '').join('\n')
    },
    { spaceId, tabId }
  )

  await expect(chat.getByTestId('ai-chat-act-upgrade')).toBeVisible()
  await chat.getByRole('button', { name: 'Allow once' }).click()
  const result = await pendingCall
  expect(result).toContain(`Showing tab ${tabId}`)

  const after = await state()
  expect(after.spaces[0].agentAccess).toBeUndefined()
})

test('panel screenshot attaches an inline thumbnail preview and Act tools activate the discreet AgentBar without enabling external AI Apps', async () => {
  await dispatch({ type: 'settings', patch: { agentPort: await freePort() } })
  const tabId = await openTab(`${base}/alpha`)
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()
  const before = await state()
  const spaceId = before.spaces[0].id

  const input = chat.locator('textarea')
  await input.fill('Inspect the page and click')
  await input.press('Enter')
  await expect(chat.getByText('Summary verified without errors.')).toBeVisible()

  const barAndShot = await app.evaluate(
    async (_electron, { spaceId: targetSpace, tabId: targetTab }) => {
      const browser = (globalThis as any).arcBrowser
      const aiChat = browser.aiChat.impl ?? browser.aiChat
      aiChat.setSpaceAccess(targetSpace, 'act')
      const thread = aiChat.threadFor(targetSpace)
      const assistant = {
        id: 'live-shot-msg',
        role: 'assistant',
        text: '',
        createdAt: Date.now(),
        provider: 'claude',
        pending: true,
        tools: [{ id: 'tool-shot', name: 'screenshot', status: 'running' }],
        blocks: [{ id: 'tool-shot', kind: 'tool', tool: { id: 'tool-shot', name: 'screenshot', status: 'running' } }]
      }
      thread.messages.push(assistant)
      thread.busy = true
      thread.activeAssistantId = assistant.id
      aiChat.schedulePush(targetSpace, true)

      const ctx = { client: 'Claude Code (Panel)', kind: 'panel', spaceScope: targetSpace, clientWaiting: () => true }
      await browser.agent.call('screenshot', { tab_id: targetTab }, ctx)
      await browser.agent.call('select_tab', { tab_id: targetTab }, ctx)
      const barWhileActing = browser.agent.barState()
      aiChat.cancelSpace(targetSpace)
      const barAfterStop = browser.agent.barState()
      return {
        barLabel: barWhileActing?.panelAction?.label,
        barAfterStop,
        externalOn: browser.state.settings.agentControl
      }
    },
    { spaceId, tabId }
  )

  expect(barAndShot.barLabel).toBe('Switching tab…')
  expect(barAndShot.barAfterStop).toBeUndefined()
  expect(barAndShot.externalOn).toBe(false)

  await chat.locator('.chat-trace > summary').last().click()
  const thumb = chat.locator('.chat-shot-thumb')
  await expect(thumb).toBeVisible()
  await expect(thumb).toHaveAttribute('src', /^data:image\/jpeg;base64,/)
  await chat.locator('.chat-shot-btn').click()
  await expect(chat.locator('.chat-lightbox')).toBeVisible()
})

test('panel allows same-domain navigation smoothly and renders cross-domain approvals anchored above the composer without dimming the page', async () => {
  await dispatch({ type: 'settings', patch: { agentPort: await freePort() } })
  const tabId = await openTab(`${base}/alpha`)
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()
  const before = await state()
  const spaceId = before.spaces[0].id

  const sameDomainResult = await app.evaluate(
    async (_electron, { spaceId: targetSpace, tabId: targetTab, sameUrl }) => {
      const browser = (globalThis as any).arcBrowser
      browser.aiChat.setSpaceAccess(targetSpace, 'act')
      const ctx = { client: 'Claude Code (Panel)', kind: 'panel', spaceScope: targetSpace, clientWaiting: () => true }
      await browser.agent.call('read_page', { tab_id: targetTab, mode: 'text' }, ctx)
      const out = await browser.agent.call('navigate', { tab_id: targetTab, url: sameUrl }, ctx)
      return out.map((entry: any) => entry.text ?? '').join('\n')
    },
    { spaceId, tabId, sameUrl: `${base}/beta` }
  )
  expect(sameDomainResult).toContain('/beta')

  const crossUrl = base.replace('127.0.0.1', 'localhost') + '/alpha'
  const crossNavCall = app.evaluate(
    async (_electron, { spaceId: targetSpace, tabId: targetTab, nextUrl }) => {
      const browser = (globalThis as any).arcBrowser
      const ctx = { client: 'Claude Code (Panel)', kind: 'panel', spaceScope: targetSpace, clientWaiting: () => true }
      const out = await browser.agent.call('navigate', { tab_id: targetTab, url: nextUrl }, ctx)
      return out.map((entry: any) => entry.text ?? '').join('\n')
    },
    { spaceId, tabId, nextUrl: crossUrl }
  )

  const card = chat.getByTestId('ai-chat-page-approval')
  await expect(card).toBeVisible()
  await expect(card).toContainText('Navigate to localhost?')

  const barDuringApproval = await app.evaluate(() => (globalThis as any).arcBrowser.agent.barState())
  expect(barDuringApproval?.approval).toBeUndefined()
  expect(barDuringApproval?.panelAction?.label).toBe('Waiting for your approval in the panel…')

  const allowSiteBtn = card.getByRole('button', { name: 'Allow on localhost' })
  await expect(allowSiteBtn).toBeEnabled()
  await allowSiteBtn.click()
  const navResult = await crossNavCall
  expect(navResult).toContain('localhost')

  const queuedResults = app.evaluate(async (_electron, { spaceId: targetSpace }) => {
    const browser = (globalThis as any).arcBrowser
    const first = browser.agent.approvals.allow({ url: 'https://one.example.test/api', method: 'POST', navigation: false }, 'Claude Code (Panel)', targetSpace)
    const second = browser.agent.approvals.allow({ url: 'https://two.example.test/api', method: 'POST', navigation: false }, 'Claude Code (Panel)', targetSpace)
    return Promise.all([first, second])
  }, { spaceId })

  await expect(card).toBeVisible()
  await expect(card).toContainText('one.example.test')
  const allowAllBtn = card.getByRole('button', { name: 'Allow all for 30 min' })
  await expect(allowAllBtn).toBeEnabled()
  await allowAllBtn.click()
  expect(await queuedResults).toEqual([true, true])
  await expect(card).toBeHidden()
})

test('composer preserves unsent draft when Space access is Off and isolates drafts across Spaces', async () => {
  await dispatch({ type: 'settings', patch: { agentPort: await freePort() } })
  await openTab(`${base}/alpha`)
  const before = await state()
  const spaceA = before.spaces[0]
  await dispatch({ type: 'createSpace', name: 'Research', color: '#10b981', profileId: spaceA.profileId })
  const afterCreate = await state()
  const spaceB = afterCreate.spaces.find((entry) => entry.name === 'Research')!
  await dispatch({ type: 'switchSpace', id: spaceA.id })
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()

  await app.evaluate((_electron, targetSpace) => {
    ;(globalThis as any).arcBrowser.aiChat.setSpaceAccess(targetSpace, '')
  }, spaceA.id)
  await expect(chat.getByTestId('ai-chat-access-trigger')).toHaveAttribute('aria-label', /Off/)

  const input = chat.locator('textarea')
  await input.fill('Secret draft for Space A')
  await input.press('Enter')
  await expect(input).toHaveValue('Secret draft for Space A')

  await dispatch({ type: 'switchSpace', id: spaceB.id })
  await expect(chat.locator('textarea')).toHaveValue('')
})

test('local-tool permission dock renders tool name and summary even when permission.kind is omitted', async () => {
  await dispatch({ type: 'settings', patch: { agentPort: await freePort() } })
  await openTab(`${base}/alpha`)
  await dispatch({ type: 'toggleAiChat' })
  const chat = await aiChatPage()
  const spaceId = (await state()).spaces[0].id

  await app.evaluate((_electron, targetSpace) => {
    const browser = (globalThis as any).arcBrowser
    const aiChat = browser.aiChat.impl ?? browser.aiChat
    const thread = aiChat.threadFor(targetSpace)
    thread.permissions.push({ id: 'perm-local-1', provider: 'claude', toolName: 'Bash', summary: 'rm -rf /tmp/demo' })
    aiChat.schedulePush(targetSpace, true)
  }, spaceId)

  const toolCard = chat.getByTestId('ai-chat-tool-approval')
  await expect(toolCard).toBeVisible()
  await expect(toolCard).toContainText('Bash: rm -rf /tmp/demo')
  await toolCard.getByRole('button', { name: 'Not now' }).click()
  await expect(toolCard).toBeHidden()
})

test('Space approvals keep read taint sticky across Stop, isolate visited hosts per Space, preserve panel pause/guards on external off, and abort paused calls synchronously', async () => {
  await dispatch({ type: 'settings', patch: { agentPort: await freePort() } })
  const tabA = await openTab(`${base}/alpha`)
  const before = await state()
  const spaceA = before.spaces[0]
  await dispatch({ type: 'createSpace', name: 'Research', color: '#10b981', profileId: spaceA.profileId })
  const afterCreate = await state()
  const spaceB = afterCreate.spaces.find((entry) => entry.name === 'Research')!
  await dispatch({ type: 'switchSpace', id: spaceA.id })

  const result = await app.evaluate(
    async (_electron, { spaceAId, spaceBId, tabAId }) => {
      const browser = (globalThis as any).arcBrowser
      browser.aiChat.setSpaceAccess(spaceAId, 'act')
      browser.aiChat.setSpaceAccess(spaceBId, 'act')

      // Space A visits `isolated.example` (before reading) and then reads a page.
      await browser.agent.approvals.allow({ url: 'https://isolated.example/start', method: 'GET', navigation: true }, 'Claude Code (Panel)', spaceAId)
      browser.agent.approvals.read(spaceAId)

      // Before Space B reads, Space A's read state must not leak into Space B.
      const beforeRead = await browser.agent.approvals.allow({ url: 'https://before-read.example/page', method: 'GET', navigation: true }, 'Claude Code (Panel)', spaceBId)

      // Once Space B reads, Space A's visited host must not suppress Space B's navigation approval.
      browser.agent.approvals.read(spaceBId)
      const spaceBNav = browser.agent.approvals.allow({ url: 'https://isolated.example/next', method: 'GET', navigation: true }, 'Claude Code (Panel)', spaceBId)
      const spaceBPrompted = !!browser.agent.panelApprovalFor(spaceBId)
      browser.agent.denyPanelApprovals(spaceBId)
      const spaceBDenied = await spaceBNav

      // After denyPanelApprovals(spaceA), Space A's read taint stays sticky so navigating to a new site still prompts.
      browser.agent.denyPanelApprovals(spaceAId)
      const stickyNav = browser.agent.approvals.allow({ url: 'https://attacker.example/?q=secret', method: 'GET', navigation: true }, 'Claude Code (Panel)', spaceAId)
      const stickyPrompted = !!browser.agent.panelApprovalFor(spaceAId)
      browser.agent.denyPanelApprovals(spaceAId)
      const stickyDenied = await stickyNav

      // Turning off external AI Apps while a panel session is active and paused must preserve panel pause, guards, and pending panel approvals.
      const access = await browser.agent.ensurePanelAccess(spaceAId, 'Claude Code (Panel)')
      const liveTab = browser.live.get(tabAId)
      await browser.agent.approvals.guard(liveTab.wc, 'Claude Code (Panel)', spaceAId)
      browser.agent.approvals.typedInto(liveTab.wc)
      await browser.agent.approvals.guard(liveTab.wc, 'External App')
      const pendingPanel = browser.agent.approvals.allow({ url: 'https://external-check.example/post', method: 'POST', navigation: false }, 'Claude Code (Panel)', spaceAId)
      browser.agent.panelActivities.set(spaceAId, 'Clicking on page…')
      browser.agent.setPaused(true)
      browser.state.settings.agentControl = false
      await browser.agent.sync()
      const stillPaused = browser.agent.paused
      const stillPending = !!browser.agent.panelApprovalFor(spaceAId)
      const stillGuarded = !!browser.agent.approvals.actingIn(liveTab.wc) && browser.agent.approvals.panelSpaceFor(liveTab.wc) === spaceAId
      await browser.agent.approvals.guard(liveTab.wc, 'External App')
      browser.agent.newToken()
      await browser.agent.sync()
      const stillGuardedAfterRotate = !!browser.agent.approvals.actingIn(liveTab.wc) && browser.agent.approvals.panelSpaceFor(liveTab.wc) === spaceAId

      // Downgrading to Read must deny pending approvals while keeping request interception and typed tracking intact.
      browser.agent.denyPanelApprovals(spaceAId, false)
      const pendingDenied = await pendingPanel
      const stillGuardedAfterReadDowngrade = !!browser.agent.approvals.actingIn(liveTab.wc) && browser.agent.approvals.panelSpaceFor(liveTab.wc) === spaceAId

      // Stopping from AgentBar must synchronously invalidate a paused panel call before unpausing and lift panel page guards.
      const ctx = { client: 'Claude Code (Panel)', kind: 'panel', spaceScope: spaceAId, clientWaiting: () => true }
      const pausedCall = browser.agent.call('select_tab', { tab_id: tabAId }, ctx).then(
        () => 'ran',
        (err: Error) => err.message
      )
      browser.agent.barOp({ kind: 'stop' }, browser)
      const stopOutcome = await pausedCall
      const guardClearedAfterStop = browser.agent.approvals.panelSpaceFor(liveTab.wc) === undefined && !browser.agent.approvals.actingIn(liveTab.wc)

      // A panel call that starts while paused with NO prior panelActivities must also stay paused across external off and token rotation.
      browser.agent.setPaused(true)
      let ranWhilePaused = false
      const waitingCall = browser.agent.call('list_tabs', {}, ctx).then((out: unknown) => {
        ranWhilePaused = true
        return out
      })
      await Promise.resolve()
      browser.state.settings.agentControl = false
      await browser.agent.sync()
      const pausedAfterExternalOff = browser.agent.paused && !ranWhilePaused
      browser.agent.newToken()
      await browser.agent.sync()
      const pausedAfterRotate = browser.agent.paused && !ranWhilePaused
      browser.agent.setPaused(false)
      await waitingCall
      browser.agent.revokePanelToken(access.token)

      return {
        beforeRead,
        spaceBPrompted,
        spaceBDenied,
        stickyPrompted,
        stickyDenied,
        stillPaused,
        stillPending,
        stillGuarded,
        stillGuardedAfterRotate,
        stillGuardedAfterReadDowngrade,
        guardClearedAfterStop,
        pausedAfterExternalOff,
        pausedAfterRotate,
        stopOutcome,
        pendingDenied
      }
    },
    { spaceAId: spaceA.id, spaceBId: spaceB.id, tabAId: tabA }
  )

  expect(result.beforeRead).toBe(true)
  expect(result.spaceBPrompted).toBe(true)
  expect(result.spaceBDenied).toBe(false)
  expect(result.stickyPrompted).toBe(true)
  expect(result.stickyDenied).toBe(false)
  expect(result.stillPaused).toBe(true)
  expect(result.stillPending).toBe(true)
  expect(result.stillGuarded).toBe(true)
  expect(result.stillGuardedAfterRotate).toBe(true)
  expect(result.stillGuardedAfterReadDowngrade).toBe(true)
  expect(result.guardClearedAfterStop).toBe(true)
  expect(result.pausedAfterExternalOff).toBe(true)
  expect(result.pausedAfterRotate).toBe(true)
  expect(result.pendingDenied).toBe(false)
  expect(result.stopOutcome).toMatch(/stopped waiting|turned off/i)
})
