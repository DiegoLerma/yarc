import assert from 'node:assert/strict'
import { test } from 'node:test'
import { grantSite, loadAgentRuntime, makeFakePage, waitForMicrotaskCondition } from './agent-approvals-fixture.ts'

test('revoking an AI session before or during request interception blocks navigation and never carries over visited sites', async () => {
  const { AgentApprovals } = await loadAgentRuntime()
  const approvals = new AgentApprovals(() => {})
  const { page } = makeFakePage()
  approvals.read('space-a'); approvals.read(undefined)
  await approvals.guard(page, 'Panel A', 'space-a')
  approvals.inputSent(page, 'space-a'); approvals.inputSent(page, undefined)
  const nav = approvals.allowForPage(page, { url: 'https://target.test/a', method: 'GET', navigation: true }, 'Panel A')
  const panelPrompt = approvals.forPanel('space-a')
  assert.ok(panelPrompt)
  approvals.resetExternal()
  approvals.answer(panelPrompt.id, 'once')
  assert.equal(await nav, false)
  approvals.read(undefined)
  const extRetry = approvals.allow({ url: 'https://target.test/a', method: 'GET', navigation: true }, 'External', undefined, false)
  assert.ok(approvals.current && approvals.current.panelSpaceId === undefined)
  approvals.answer(approvals.current.id, 'deny')
  assert.equal(await extRetry, false)

  for (const revokeWho of ['panel', 'external'] as const) {
    for (const revokeWhen of ['beforeIntercept', 'beforeRelease'] as const) {
      const commands: string[] = []
      let resolveDecided!: () => void
      const decided = new Promise<void>((resolve) => { resolveDecided = resolve })
      const { page: sharedPage, dbg } = makeFakePage((method) => { if (method === 'Fetch.continueRequest' || method === 'Fetch.failRequest') { commands.push(method); resolveDecided() } })
      const sharedApprovals = new AgentApprovals(() => {})
      sharedApprovals.read('space-a'); sharedApprovals.read(undefined)
      await sharedApprovals.guard(sharedPage, 'Panel A', 'space-a')
      sharedApprovals.inputSent(sharedPage, 'space-a'); sharedApprovals.inputSent(sharedPage, undefined)
      const prePromise = sharedApprovals.allowForNavigation(sharedPage, { url: 'https://shared.test/go', method: 'GET', navigation: true }, 'Initiator', revokeWho === 'panel' ? 'space-a' : undefined)
      await waitForMicrotaskCondition(() => Boolean(sharedApprovals.current)); sharedApprovals.answer(sharedApprovals.current!.id, 'once')
      await waitForMicrotaskCondition(() => Boolean(sharedApprovals.current)); sharedApprovals.answer(sharedApprovals.current!.id, 'once')
      const release = await prePromise
      const revoke = () => (revokeWho === 'panel' ? sharedApprovals.denyForPanel('space-a') : sharedApprovals.resetExternal())
      if (revokeWhen === 'beforeIntercept') revoke()
      dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'req-1', request: { url: 'https://shared.test/go', method: 'GET' }, resourceType: 'Document' })
      if (revokeWhen === 'beforeRelease') { await Promise.resolve(); await Promise.resolve(); revoke() }
      await decided; release?.()
      assert.deepEqual(commands, ['Fetch.failRequest'])
      const survivorSpace = revokeWho === 'panel' ? undefined : 'space-a'
      const retry = sharedApprovals.allow({ url: 'https://shared.test/go', method: 'GET', navigation: true }, 'Survivor', survivorSpace, false)
      const prompt = survivorSpace ? sharedApprovals.forPanel(survivorSpace) : sharedApprovals.current
      assert.ok(prompt, `survivor should not inherit visited after ${revokeWho}/${revokeWhen}`)
      sharedApprovals.answer(prompt.id, 'deny'); assert.equal(await retry, false)
    }
  }

  const pageTwo = makeFakePage().page
  approvals.read('space-a'); approvals.read(undefined)
  await approvals.guard(pageTwo, 'Panel A', 'space-a')
  approvals.inputSent(pageTwo, 'space-a')
  const pre = approvals.allowForNavigation(pageTwo, { url: 'https://target.test/b#hash', method: 'GET', navigation: true }, 'Panel A', 'space-a')
  approvals.answer(approvals.forPanel('space-a')!.id, 'once')
  const release = await pre
  approvals.inputSent(pageTwo, undefined)
  const intercepted = approvals.allowForPage(pageTwo, { url: 'https://target.test/b', method: 'GET', navigation: true }, 'Panel A')
  assert.equal(approvals.forPanel('space-a'), undefined)
  approvals.answer(approvals.current!.id, 'deny')
  assert.equal(await intercepted, false)
  release?.()
  const panelRetry = approvals.allow({ url: 'https://target.test/b', method: 'GET', navigation: true }, 'Panel A', 'space-a', false)
  assert.ok(approvals.forPanel('space-a'))
  approvals.answer(approvals.forPanel('space-a')!.id, 'deny')
  assert.equal(await panelRetry, false)
})

test('pre-approving a navigation rejects if another AI session intervenes during the final step', async () => {
  const { AgentApprovals } = await loadAgentRuntime()
  const approvals = new AgentApprovals(() => {})
  const { page } = makeFakePage()
  approvals.read(undefined)
  await approvals.guard(page, 'Panel A', 'space-a')
  approvals.inputSent(page, 'space-a')
  const auth = approvals.authorizeNavigation(page, { url: 'https://join.test/x', method: 'GET', navigation: true }, 'Panel A', 'space-a', true)
  await Promise.resolve()
  approvals.inputSent(page, undefined)
  assert.equal(await auth, undefined)
})

test('a tab opened by an AI session that moves to another space or profile before loading is closed without loading', async () => {
  const { AgentApprovals, AgentTools } = await loadAgentRuntime()
  const makeHarness = (moveWhen: 'beforeShow' | 'duringGuard' | 'none', newId: string, spaces: { id: string; agentAccess: string; today: { id: string; url: string; title: string; lastActive: number }[] }[]) => {
    const state = { profiles: [{ id: 'p1', name: 'Default', favorites: [] }, { id: 'p2', name: 'Work', favorites: [] }], spaces: spaces.map((entry) => ({ ...entry, name: entry.id, profileId: 'p1', pinned: [], splits: [] })), activeSpaceId: 'space-a' }
    const moveTab = (tabId: string) => { const idx = state.spaces[0].today.findIndex((entry) => entry.id === tabId); if (idx >= 0) state.spaces[1].today.push(state.spaces[0].today.splice(idx, 1)[0]) }
    let shown = false, loaded = false, closed = false, opened = false
    let resolveClosed!: () => void
    const closedDone = new Promise<void>((resolve) => { resolveClosed = resolve })
    const { page: newPage } = makeFakePage((method) => { if (moveWhen === 'duringGuard' && method === 'Fetch.enable') moveTab(newId) })
    ;(newPage as unknown as { loadURL: () => Promise<void> }).loadURL = async () => { loaded = true }
    const live = new Map([[newId, { wc: newPage, view: { getBounds: () => ({ width: 800 }) }, destroyed: false }]])
    const browser = {
      state, live, wins: [], cur: { layout: { content: { x: 0, y: 0, width: 800, height: 600 } } },
      tabs: {
        newTab: (url: string, opts: { spaceId: string }) => {
          opened = true
          const item = { id: newId, url, title: '', lastActive: 0 }
          state.spaces.find((entry) => entry.id === opts.spaceId)!.today.push(item)
          if (moveWhen === 'beforeShow') moveTab(newId)
          return item
        },
        close: (id: string) => { if (id === newId) { closed = true; resolveClosed() } }
      },
      liveFor: (item: { id: string }) => live.get(item.id), activate: () => { shown = true }, emitSoon: () => {}
    }
    return { browser, state, live, closedDone, stats: () => ({ shown, loaded, closed, opened }) }
  }
  for (const moveWhen of ['beforeShow', 'duringGuard'] as const) {
    for (const scope of [undefined, { spaceId: 'space-a', access: () => 'act' as const }]) {
      const approvals = new AgentApprovals(() => {})
      const { browser, stats } = makeHarness(moveWhen, 'new-1', [{ id: 'space-a', agentAccess: 'act', today: [] }, { id: 'space-b', agentAccess: 'act', today: [] }])
      await assert.rejects(() => new AgentTools(browser as never, approvals).run('open_tab', { url: 'https://moved.test/x', space_id: 'space-a' }, 'Client', () => true, scope))
      assert.equal(stats().loaded, false); assert.equal(stats().closed, true)
      if (moveWhen === 'beforeShow') assert.equal(stats().shown, false)
    }
  }
  for (const scope of [undefined, { spaceId: 'space-a', access: () => 'act' as const }]) {
    const approvals = new AgentApprovals(() => {})
    approvals.read(scope?.spaceId)
    const { browser, state, stats } = makeHarness('none', 'new-1', [{ id: 'space-a', agentAccess: 'act', today: [] }])
    const runPromise = new AgentTools(browser as never, approvals).run('open_tab', { url: 'https://profile-swap.test/x', space_id: 'space-a' }, 'Client', () => true, scope)
    const prompt = scope ? approvals.forPanel(scope.spaceId) : approvals.current
    assert.ok(prompt); state.spaces[0].profileId = 'p2'; approvals.answer(prompt.id, 'once')
    await assert.rejects(() => runPromise)
    assert.equal(stats().opened, false); assert.equal(stats().shown, false); assert.equal(stats().loaded, false)
  }
  const approvalsHeld = new AgentApprovals(() => {}), { page: openerPage } = makeFakePage()
  const { browser, live, closedDone, stats } = makeHarness('duringGuard', 'popup-1', [{ id: 'space-a', agentAccess: 'off', today: [{ id: 'opener-1', url: 'https://a.test', title: 'A', lastActive: 0 }] }, { id: 'space-b', agentAccess: 'act', today: [] }])
  live.set('opener-1', { wc: openerPage, view: { getBounds: () => ({ width: 800 }) }, destroyed: false })
  const host = { effectiveSpaceAccess: (id: string) => (id === 'space-a' ? 'act' as const : undefined), canActInSpace: (id: string) => id === 'space-a', holdOnceAct: () => () => {} }
  const heldTools = new AgentTools(browser as never, approvalsHeld, () => host)
  await approvalsHeld.guard(openerPage, 'Panel A', 'space-a')
  approvalsHeld.inputSent(openerPage, 'space-a')
  assert.equal(heldTools.openedByApp('opener-1', openerPage, 'https://popup.test/x'), true)
  await closedDone
  assert.equal(stats().loaded, false); assert.equal(stats().closed, true)
})

test('revoking the sole AI session keeps Fetch interception active until the in-flight navigation fails and finishes', async () => {
  const { AgentApprovals } = await loadAgentRuntime()
  for (const who of ['panel', 'external'] as const) {
    const commands: string[] = []
    let stopped = false
    let resolveFailed!: () => void
    const failed = new Promise<void>((resolve) => { resolveFailed = resolve })
    const { page, dbg } = makeFakePage((method) => { commands.push(method); if (method === 'Fetch.failRequest') resolveFailed() })
    ;(page as unknown as { stop: () => void }).stop = () => { stopped = true }
    const approvals = new AgentApprovals(() => {})
    const spaceId = who === 'panel' ? 'space-a' : undefined
    approvals.read(spaceId)
    await approvals.guard(page, 'Sole', spaceId)
    approvals.inputSent(page, spaceId)
    const pre = approvals.allowForNavigation(page, { url: 'https://sole.test/go', method: 'GET', navigation: true }, 'Sole', spaceId)
    await waitForMicrotaskCondition(() => Boolean(spaceId ? approvals.forPanel(spaceId) : approvals.current))
    approvals.answer((spaceId ? approvals.forPanel(spaceId) : approvals.current)!.id, 'once')
    const release = await pre
    if (who === 'panel') approvals.denyForPanel('space-a')
    else approvals.resetExternal()
    assert.equal(stopped, true)
    assert.equal(commands.includes('Fetch.disable'), false)
    dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'sole-1', request: { url: 'https://sole.test/go', method: 'GET' }, resourceType: 'Document' })
    await failed
    assert.equal(commands.includes('Fetch.continueRequest'), false)
    release?.()
    await waitForMicrotaskCondition(() => commands.includes('Fetch.disable'))
  }
})

function makePopupBrowser(openerPage: import('electron').WebContents, popupPage: import('electron').WebContents) {
  const state = { profiles: [{ id: 'p1', name: 'Default', favorites: [] }], spaces: [{ id: 'space-a', name: 'A', profileId: 'p1', agentAccess: 'act', today: [{ id: 'opener-1', url: 'https://a.test', title: 'A', lastActive: 0 }], pinned: [], splits: [] }], activeSpaceId: 'space-a' }
  const live = new Map([['opener-1', { wc: openerPage, view: { getBounds: () => ({ width: 800 }) }, destroyed: false }], ['popup-1', { wc: popupPage, view: { getBounds: () => ({ width: 800 }) }, destroyed: false }]])
  return {
    state, live, wins: [], cur: { layout: { content: { x: 0, y: 0, width: 800, height: 600 } } },
    tabs: { newTab: (url: string) => { const item = { id: 'popup-1', url, title: '', lastActive: 0 }; state.spaces[0].today.push(item); return item }, close: () => {} },
    liveFor: (item: { id: string }) => live.get(item.id), activate: () => {}, emitSoon: () => {}
  }
}

test('revoking the initiator of a POST form popup blocks the submission even when another AI session already has a site grant', async () => {
  const { AgentApprovals, AgentTools } = await loadAgentRuntime()
  for (const initiator of ['panel', 'external'] as const) {
    const commands: string[] = []
    let resolveLoad!: () => void
    let resolveDecided!: () => void
    const loadStarted = new Promise<void>((resolve) => { resolveLoad = resolve })
    const decided = new Promise<void>((resolve) => { resolveDecided = resolve })
    const { page: openerPage } = makeFakePage()
    const { page: popupPage, dbg: popupDbg } = makeFakePage((method) => { if (method === 'Fetch.continueRequest' || method === 'Fetch.failRequest') { commands.push(method); resolveDecided() } })
    ;(popupPage as unknown as { loadURL: () => Promise<void> }).loadURL = async () => { resolveLoad(); await decided }
    const approvals = new AgentApprovals(() => {})
    const survivorSpace = initiator === 'panel' ? undefined : 'space-a'
    const initSpace = initiator === 'panel' ? 'space-a' : undefined
    approvals.read('space-a'); approvals.read(undefined)
    await grantSite(approvals as never, 'https://form.test/submit', survivorSpace)
    await approvals.guard(openerPage, 'Survivor', survivorSpace); approvals.inputSent(openerPage, survivorSpace)
    await approvals.guard(openerPage, 'Initiator', initSpace); approvals.inputSent(openerPage, initSpace)
    const host = { effectiveSpaceAccess: () => 'act' as const, canActInSpace: () => true, holdOnceAct: () => () => {} }
    assert.equal(new AgentTools(makePopupBrowser(openerPage, popupPage) as never, approvals, () => host).openedByApp('opener-1', openerPage, 'https://form.test/submit', { contentType: 'application/x-www-form-urlencoded', data: [] }), true)
    await loadStarted
    if (initiator === 'panel') approvals.denyForPanel('space-a')
    else approvals.resetExternal()
    popupDbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'post-1', request: { url: 'https://form.test/submit', method: 'POST' }, resourceType: 'Document' })
    await decided
    assert.deepEqual(commands, ['Fetch.failRequest'])
  }
})

test('revocation stays enforced after slow loads (>10s), across POST redirect chains, and for external scroll initiators', async () => {
  const { AgentApprovals, AgentTools } = await loadAgentRuntime()

  // 1. Slow navigation (>10s): provenance survives past the 10s prompt-skip window until loadURL settles.
  const realNow = Date.now
  let fakeNow = realNow()
  Date.now = () => fakeNow
  try {
    for (const who of ['panel', 'external'] as const) {
      const commands: string[] = []
      let stopped = false, resolveFailed!: () => void
      const failed = new Promise<void>((resolve) => { resolveFailed = resolve })
      const { page, dbg } = makeFakePage((method) => { commands.push(method); if (method === 'Fetch.failRequest') resolveFailed() })
      ;(page as unknown as { stop: () => void }).stop = () => { stopped = true }
      const approvals = new AgentApprovals(() => {})
      const spaceId = who === 'panel' ? 'space-a' : undefined
      approvals.read(spaceId)
      await approvals.guard(page, 'Slow', spaceId)
      approvals.inputSent(page, spaceId)
      const pre = approvals.allowForNavigation(page, { url: 'https://slow.test/go', method: 'GET', navigation: true }, 'Slow', spaceId)
      await waitForMicrotaskCondition(() => Boolean(spaceId ? approvals.forPanel(spaceId) : approvals.current))
      approvals.answer((spaceId ? approvals.forPanel(spaceId) : approvals.current)!.id, 'once')
      const release = await pre
      assert.equal(typeof release, 'function')
      fakeNow += 11_000
      if (who === 'panel') approvals.denyForPanel('space-a')
      else approvals.resetExternal()
      assert.equal(stopped, true)
      assert.equal(commands.includes('Fetch.disable'), false)
      dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'slow-1', request: { url: 'https://slow.test/go', method: 'GET' }, resourceType: 'Document' })
      await failed
      assert.equal(commands.includes('Fetch.continueRequest'), false)
      release?.()
      await waitForMicrotaskCondition(() => commands.includes('Fetch.disable'))
    }
  } finally {
    Date.now = realNow
  }

  // 2. Redirect chain (POST /step1 -> 307 POST /step2): revoking initiator between hops blocks /step2 and keeps guard on for sole actor.
  for (const mode of ['shared-panel', 'shared-external', 'sole-panel', 'sole-external'] as const) {
    const commands: string[] = []
    let step = 0, resolveStep1!: () => void, resolveStep2!: () => void, stopped = false
    const step1Done = new Promise<void>((resolve) => { resolveStep1 = resolve })
    const step2Done = new Promise<void>((resolve) => { resolveStep2 = resolve })
    const { page, dbg } = makeFakePage((method) => {
      commands.push(method)
      if (method === 'Fetch.continueRequest' || method === 'Fetch.failRequest') {
        if (++step === 1) resolveStep1()
        else resolveStep2()
      }
    })
    ;(page as unknown as { stop: () => void }).stop = () => { stopped = true }
    const approvals = new AgentApprovals(() => {})
    const revokePanel = mode.endsWith('panel')
    const shared = mode.startsWith('shared')
    const initSpace = revokePanel ? 'space-a' : undefined
    const survivorSpace = revokePanel ? undefined : 'space-a'
    approvals.read(initSpace)
    if (shared) {
      approvals.read(survivorSpace)
      await grantSite(approvals as never, 'https://hop1.test/post', survivorSpace)
      await grantSite(approvals as never, 'https://hop2.test/post', survivorSpace)
      await approvals.guard(page, 'Survivor', survivorSpace); approvals.inputSent(page, survivorSpace)
    }
    await approvals.guard(page, 'Initiator', initSpace); approvals.inputSent(page, initSpace)
    const actors = approvals.snapshotPageActors(page, 'Initiator', initSpace)
    const release = approvals.attachPreApprovedNavigation(page, 'https://hop1.test/post', 'POST', actors, false)
    dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'hop-1', request: { url: 'https://hop1.test/post', method: 'POST' }, resourceType: 'Document' })
    await waitForMicrotaskCondition(() => Boolean(initSpace ? approvals.forPanel(initSpace) : approvals.current))
    approvals.answer((initSpace ? approvals.forPanel(initSpace) : approvals.current)!.id, 'once')
    await step1Done
    assert.equal(commands.at(-1), 'Fetch.continueRequest')
    if (revokePanel) approvals.denyForPanel('space-a')
    else approvals.resetExternal()
    if (!shared) { assert.equal(stopped, true); assert.equal(commands.includes('Fetch.disable'), false) }
    dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'hop-2', request: { url: 'https://hop2.test/post', method: 'POST' }, resourceType: 'Document' })
    await step2Done
    assert.equal(commands.at(-1), 'Fetch.failRequest')
    release()
    page.emit('did-stop-loading')
    if (!shared) await waitForMicrotaskCondition(() => commands.includes('Fetch.disable'))
  }

  // 3. External initiator whose last action was scroll (lastInput = 0) on a panel-shared tab is still bound to openHeld POST.
  const commands: string[] = []
  let resolveLoad!: () => void, resolveDecided!: () => void
  const loadStarted = new Promise<void>((resolve) => { resolveLoad = resolve })
  const decided = new Promise<void>((resolve) => { resolveDecided = resolve })
  const { page: openerPage } = makeFakePage()
  const { page: popupPage, dbg: popupDbg } = makeFakePage((method) => {
    if (method === 'Fetch.continueRequest' || method === 'Fetch.failRequest') { commands.push(method); resolveDecided() }
  })
  ;(popupPage as unknown as { loadURL: () => Promise<void> }).loadURL = async () => { resolveLoad(); await decided }
  const approvals = new AgentApprovals(() => {})
  approvals.read('space-a'); approvals.read(undefined)
  await grantSite(approvals as never, 'https://scroll-form.test/send', 'space-a')
  await approvals.guard(openerPage, 'Panel A', 'space-a'); approvals.inputSent(openerPage, 'space-a')
  // External only scrolled (guard without inputSent): actingIn() reports External, lastPanelSpace is undefined.
  await approvals.guard(openerPage, 'External', undefined)
  const tools = new AgentTools(makePopupBrowser(openerPage, popupPage) as never, approvals)
  assert.equal(tools.openedByApp('opener-1', openerPage, 'https://scroll-form.test/send', { contentType: 'application/x-www-form-urlencoded', data: [] }), true)
  await loadStarted
  approvals.resetExternal()
  popupDbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'scroll-post', request: { url: 'https://scroll-form.test/send', method: 'POST' }, resourceType: 'Document' })
  await decided
  assert.deepEqual(commands, ['Fetch.failRequest'])
})

test('delayed redirects or POST setup still prompt original participants, and overlapping navigations isolate pre-approvals and redirects', async () => {
  const { AgentApprovals } = await loadAgentRuntime()

  // 1. After >10s delay, both delayed POST setup and delayed GET redirect still prompt original participants and fail closed on deny.
  const realNow = Date.now
  let fakeNow = realNow()
  Date.now = () => fakeNow
  try {
    for (const [method, url, skipPrompt] of [['POST', 'https://delayed.test/post', false], ['GET', 'https://delayed-redir.test/next', true]] as const) {
      const commands: string[] = []
      let resolveFailed!: () => void
      const failed = new Promise<void>((resolve) => { resolveFailed = resolve })
      const { page, dbg } = makeFakePage((cmd) => { if (cmd === 'Fetch.continueRequest' || cmd === 'Fetch.failRequest') { commands.push(cmd); resolveFailed() } })
      const approvals = new AgentApprovals(() => {})
      approvals.read('space-a')
      await approvals.guard(page, 'Panel A', 'space-a')
      approvals.inputSent(page, 'space-a')
      const actors = approvals.snapshotPageActors(page, 'Panel A', 'space-a')
      const release = approvals.attachPreApprovedNavigation(page, 'https://delayed.test/start', method, actors, skipPrompt)
      fakeNow += 11_000
      dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: `delayed-${method}`, request: { url, method }, resourceType: 'Document' })
      await waitForMicrotaskCondition(() => Boolean(approvals.forPanel('space-a')))
      approvals.answer(approvals.forPanel('space-a')!.id, 'deny')
      await failed
      assert.deepEqual(commands, ['Fetch.failRequest'])
      release()
    }
  } finally {
    Date.now = realNow
  }

  // 2. Overlapping explicit loadURL + page-initiated POST redirect: finishing explicit loadURL before revoking POST initiator still blocks 307 POST.
  for (const initiator of ['panel', 'external'] as const) {
    const commands: string[] = []
    let step = 0, resolveStep1!: () => void, resolveStep2!: () => void
    const step1Done = new Promise<void>((resolve) => { resolveStep1 = resolve })
    const step2Done = new Promise<void>((resolve) => { resolveStep2 = resolve })
    const { page, dbg } = makeFakePage((method) => {
      if (method === 'Fetch.continueRequest' || method === 'Fetch.failRequest') {
        commands.push(method)
        if (++step === 1) resolveStep1()
        else resolveStep2()
      }
    })
    const approvals = new AgentApprovals(() => {})
    const initSpace = initiator === 'panel' ? 'space-a' : undefined
    const survivorSpace = initiator === 'panel' ? undefined : 'space-a'
    approvals.read('space-a'); approvals.read(undefined)
    await grantSite(approvals as never, 'https://click-hop1.test/send', survivorSpace)
    await grantSite(approvals as never, 'https://click-hop2.test/send', survivorSpace)
    await approvals.guard(page, 'Survivor', survivorSpace); approvals.inputSent(page, survivorSpace)
    const releaseExplicit = approvals.attachPreApprovedNavigation(page, 'https://earlier.test/page', 'GET', approvals.snapshotPageActors(page, 'Survivor', survivorSpace), true)
    await approvals.guard(page, 'Initiator', initSpace); approvals.inputSent(page, initSpace)
    dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'click-1', request: { url: 'https://click-hop1.test/send', method: 'POST' }, resourceType: 'Document' })
    await waitForMicrotaskCondition(() => Boolean(initSpace ? approvals.forPanel(initSpace) : approvals.current))
    approvals.answer((initSpace ? approvals.forPanel(initSpace) : approvals.current)!.id, 'once')
    await step1Done
    assert.deepEqual(commands, ['Fetch.continueRequest'])
    releaseExplicit()
    if (initiator === 'panel') approvals.denyForPanel('space-a')
    else approvals.resetExternal()
    dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'click-2', request: { url: 'https://click-hop2.test/send', method: 'POST' }, resourceType: 'Document' })
    await step2Done
    assert.deepEqual(commands, ['Fetch.continueRequest', 'Fetch.failRequest'])
    page.emit('did-stop-loading')
  }

  // 3. Approving a POST form on another domain never grants prompt-skip for an overlapping explicit GET pre-approval.
  const commands: string[] = []
  let step = 0, resolvePost!: () => void, resolveGet!: () => void
  const postDone = new Promise<void>((resolve) => { resolvePost = resolve }), getDone = new Promise<void>((resolve) => { resolveGet = resolve })
  const { page, dbg } = makeFakePage((method) => { if (method === 'Fetch.continueRequest' || method === 'Fetch.failRequest') { commands.push(method); if (++step === 1) resolvePost(); else resolveGet() } })
  const approvals = new AgentApprovals(() => {})
  approvals.read('space-a'); approvals.read(undefined)
  await approvals.guard(page, 'Panel A', 'space-a'); approvals.inputSent(page, 'space-a')
  const releaseGet = approvals.attachPreApprovedNavigation(page, 'https://first.test/a', 'GET', approvals.snapshotPageActors(page, 'Panel A', 'space-a'), true)
  await approvals.guard(page, 'External', undefined); approvals.inputSent(page, undefined)
  dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'other-post', request: { url: 'https://other.test/b', method: 'POST' }, resourceType: 'Document' })
  await waitForMicrotaskCondition(() => Boolean(approvals.forPanel('space-a')))
  approvals.answer(approvals.forPanel('space-a')!.id, 'once')
  await waitForMicrotaskCondition(() => Boolean(approvals.current && approvals.current.panelSpaceId === undefined))
  approvals.answer(approvals.current!.id, 'once')
  await postDone
  dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'first-get', request: { url: 'https://first.test/a', method: 'GET' }, resourceType: 'Document' })
  await waitForMicrotaskCondition(() => Boolean(approvals.current && approvals.current.panelSpaceId === undefined))
  approvals.answer(approvals.current!.id, 'deny')
  await getDone
  assert.deepEqual(commands, ['Fetch.continueRequest', 'Fetch.failRequest'])
  releaseGet()
  page.emit('did-stop-loading')
})
