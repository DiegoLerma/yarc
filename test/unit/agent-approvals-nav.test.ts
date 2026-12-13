import assert from 'node:assert/strict'
import { test } from 'node:test'
import { grantSite, loadAgentRuntime, makeFakePage, waitForMicrotaskCondition } from './agent-approvals-fixture.ts'

function makeScrollBrowser(page: import('electron').WebContents) {
  const state = {
    profiles: [{ id: 'p1', name: 'Default', favorites: [] }],
    spaces: [
      {
        id: 'space-a',
        name: 'A',
        profileId: 'p1',
        agentAccess: 'act',
        activeItemId: 'tab-1',
        today: [{ id: 'tab-1', url: 'https://start.test/', title: 'Start', lastActive: 0 }],
        pinned: [],
        splits: []
      }
    ],
    activeSpaceId: 'space-a'
  }
  const live = new Map([['tab-1', { wc: page, view: { getBounds: () => ({ width: 800 }) }, destroyed: false }]])
  return {
    state,
    live,
    wins: [],
    cur: { layout: { content: { x: 0, y: 0, width: 800, height: 600 } } },
    tabs: { newTab: () => ({ id: 'tab-2', url: '', title: '', lastActive: 0 }), close: () => {} },
    liveFor: (item: { id: string }) => live.get(item.id),
    activate: () => {},
    emitSoon: () => {}
  }
}

test('revoking an initiator after did-start-loading or scroll blocks the same-tab navigation before first interception', async () => {
  const { AgentApprovals, AgentTools } = await loadAgentRuntime()
  for (const trigger of ['inputSent', 'scroll'] as const) {
    for (const mode of ['shared-panel', 'shared-external', 'sole-panel', 'sole-external'] as const) {
      const commands: string[] = []
      let stopped = false
      let resolveReq!: () => void
      const reqDone = new Promise<void>((resolve) => { resolveReq = resolve })
      const { page, dbg } = makeFakePage((method) => {
        commands.push(method)
        if (method === 'Fetch.continueRequest' || method === 'Fetch.failRequest') resolveReq()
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
        await grantSite(approvals as never, 'https://early-post.test/go', survivorSpace)
        await approvals.guard(page, 'Survivor', survivorSpace)
        approvals.inputSent(page, survivorSpace)
      }
      if (trigger === 'scroll') {
        const host = { effectiveSpaceAccess: () => 'act' as const, canActInSpace: () => true, holdOnceAct: () => () => {} }
        const tools = new AgentTools(makeScrollBrowser(page) as never, approvals, () => host)
        const scope = initSpace ? { spaceId: initSpace, access: () => 'act' as const } : undefined
        await tools.run('scroll', { tab_id: 'tab-1', direction: 'down' }, 'Initiator', () => true, scope)
      } else {
        await approvals.guard(page, 'Initiator', initSpace)
        approvals.inputSent(page, initSpace)
      }
      page.emit('did-start-loading')
      if (revokePanel) approvals.denyForPanel('space-a')
      else approvals.resetExternal()
      if (!shared) {
        assert.equal(stopped, true)
        assert.equal(commands.includes('Fetch.disable'), false)
      }
      dbg.emit('message', {}, 'Fetch.requestPaused', {
        requestId: `${trigger}-${mode}`,
        request: { url: 'https://early-post.test/go', method: 'POST' },
        resourceType: 'Document'
      })
      await reqDone
      assert.equal(commands.at(-1), 'Fetch.failRequest')
      assert.equal(commands.includes('Fetch.continueRequest'), false)
      page.emit('did-stop-loading')
      if (!shared) await waitForMicrotaskCondition(() => commands.includes('Fetch.disable'))
    }
  }
})

test('a late approval after did-stop-loading or a failed continueRequest never pollutes visited sites or leaves a stale load entry', async () => {
  const { AgentApprovals } = await loadAgentRuntime()
  for (const who of ['panel', 'external'] as const) {
    const spaceId = who === 'panel' ? 'space-a' : undefined
    const promptFor = (approvals: InstanceType<typeof AgentApprovals>) => (spaceId ? approvals.forPanel(spaceId) : approvals.current)
    const revoke = (approvals: InstanceType<typeof AgentApprovals>) => (who === 'panel' ? approvals.denyForPanel('space-a') : approvals.resetExternal())

    // Case 1: did-stop-loading arrives while the user is still deciding, and Case 2: answer('once') races synchronously with did-stop-loading.
    for (const raceOrder of ['stopBeforeAnswer', 'answerThenSyncStop'] as const) {
      const commands: string[] = []
      let resolveFirst!: () => void
      let resolveFresh!: () => void
      let seen = 0
      const firstDone = new Promise<void>((resolve) => { resolveFirst = resolve })
      const freshDone = new Promise<void>((resolve) => { resolveFresh = resolve })
      const { page, dbg } = makeFakePage((method) => {
        commands.push(method)
        if (method === 'Fetch.continueRequest' || method === 'Fetch.failRequest') {
          if (++seen === 1) resolveFirst()
          else resolveFresh()
        }
      })
      const approvals = new AgentApprovals(() => {})
      approvals.read(spaceId)
      await approvals.guard(page, 'Actor', spaceId)
      approvals.inputSent(page, spaceId)
      dbg.emit('message', {}, 'Fetch.requestPaused', {
        requestId: `${who}-${raceOrder}-1`,
        request: { url: 'https://stale.test/go', method: 'GET' },
        resourceType: 'Document'
      })
      await waitForMicrotaskCondition(() => Boolean(promptFor(approvals)))
      const stalePromptId = promptFor(approvals)!.id
      if (raceOrder === 'stopBeforeAnswer') {
        page.emit('did-stop-loading')
        assert.equal(promptFor(approvals), undefined)
        approvals.answer(stalePromptId, 'once')
      } else {
        approvals.answer(stalePromptId, 'once')
        page.emit('did-stop-loading')
      }
      await firstDone
      assert.equal(commands.at(-1), 'Fetch.failRequest')
      assert.equal(commands.includes('Fetch.continueRequest'), false)

      const retry = approvals.allow({ url: 'https://stale.test/go', method: 'GET', navigation: true }, 'Actor', spaceId, false)
      assert.ok(promptFor(approvals))
      approvals.answer(promptFor(approvals)!.id, 'deny')
      assert.equal(await retry, false)

      revoke(approvals)
      assert.equal(commands.includes('Fetch.disable'), true)

      const freshSpace = who === 'panel' ? 'space-b' : undefined
      approvals.read(freshSpace)
      await approvals.guard(page, 'Fresh', freshSpace)
      approvals.inputSent(page, freshSpace)
      dbg.emit('message', {}, 'Fetch.requestPaused', {
        requestId: `${who}-${raceOrder}-2`,
        request: { url: 'https://fresh.test/go', method: 'GET' },
        resourceType: 'Document'
      })
      await waitForMicrotaskCondition(() => Boolean(freshSpace ? approvals.forPanel(freshSpace) : approvals.current))
      approvals.answer((freshSpace ? approvals.forPanel(freshSpace) : approvals.current)!.id, 'once')
      await freshDone
      assert.equal(commands.at(-1), 'Fetch.continueRequest')
      page.emit('did-stop-loading')
    }

    // Case 3: Fetch.continueRequest rejects because Chromium already cancelled the paused request before did-stop-loading.
    const commands: string[] = []
    let resolveContinue!: () => void
    const continueTried = new Promise<void>((resolve) => { resolveContinue = resolve })
    const { page, dbg } = makeFakePage((method) => {
      commands.push(method)
      if (method === 'Fetch.continueRequest') {
        resolveContinue()
        return Promise.reject(new Error('Invalid InterceptionId'))
      }
      return undefined
    })
    const approvals = new AgentApprovals(() => {})
    approvals.read(spaceId)
    await approvals.guard(page, 'Actor', spaceId)
    approvals.inputSent(page, spaceId)
    dbg.emit('message', {}, 'Fetch.requestPaused', {
      requestId: `${who}-cancelled`,
      request: { url: 'https://cancelled.test/go', method: 'GET' },
      resourceType: 'Document'
    })
    await waitForMicrotaskCondition(() => Boolean(promptFor(approvals)))
    approvals.answer(promptFor(approvals)!.id, 'once')
    await continueTried
    // Flush the rejected continueRequest handler so onFailed() releases the pending page-load entry before checking cleanup.
    await Promise.resolve()
    await Promise.resolve()
    const check = approvals.allow({ url: 'https://cancelled.test/go', method: 'GET', navigation: true }, 'Actor', spaceId, false)
    assert.ok(promptFor(approvals))
    approvals.answer(promptFor(approvals)!.id, 'deny')
    assert.equal(await check, false)
    revoke(approvals)
    assert.equal(commands.includes('Fetch.disable'), true)
  }
})

test('revoking access mid-await in scroll, drag, click, or press_key never dispatches follow-up input after Fetch.disable', async () => {
  const { AgentApprovals, AgentTools } = await loadAgentRuntime()
  const host = { effectiveSpaceAccess: () => 'act' as const, canActInSpace: () => true, holdOnceAct: () => () => {} }
  for (const who of ['panel', 'external'] as const) {
    const spaceId = who === 'panel' ? 'space-a' : undefined
    const scope = spaceId ? { spaceId, access: () => 'act' as const } : undefined
    const revoke = (approvals: InstanceType<typeof AgentApprovals>) => (who === 'panel' ? approvals.denyForPanel('space-a') : approvals.resetExternal())

    for (const action of ['scroll', 'drag', 'click', 'press_key'] as const) {
      const events: string[] = []
      let revoked = false
      let approvals!: InstanceType<typeof AgentApprovals>
      const { page } = makeFakePage(async (method, params) => {
        const label = method === 'Input.dispatchMouseEvent' || method === 'Input.dispatchKeyEvent' ? `${method}:${String(params?.type)}` : method
        events.push(label)
        if (action === 'scroll' && method === 'Page.getLayoutMetrics' && !revoked) {
          revoked = true
          revoke(approvals)
          return { cssVisualViewport: { clientWidth: 800, clientHeight: 600 } }
        }
        if (action === 'drag' && label === 'Input.dispatchMouseEvent:mouseMoved' && !revoked) {
          revoked = true
          revoke(approvals)
        }
        if (action === 'click' && label === 'Input.dispatchMouseEvent:mousePressed' && !revoked) {
          revoked = true
          revoke(approvals)
        }
        if (action === 'press_key' && (label === 'Input.dispatchKeyEvent:rawKeyDown' || label === 'Input.dispatchKeyEvent:keyDown') && !revoked) {
          revoked = true
          revoke(approvals)
        }
        return undefined
      })
      approvals = new AgentApprovals(() => {})
      const tools = new AgentTools(makeScrollBrowser(page) as never, approvals, () => host)
      const args =
        action === 'scroll'
          ? { tab_id: 'tab-1', direction: 'down' }
          : action === 'drag'
            ? { tab_id: 'tab-1', from_x: 10, from_y: 10, to_x: 90, to_y: 90 }
            : action === 'click'
              ? { tab_id: 'tab-1', x: 20, y: 20 }
              : { tab_id: 'tab-1', key: 'Enter' }
      await assert.rejects(() => tools.run(action, args, 'Actor', () => true, scope))
      const disableAt = events.indexOf('Fetch.disable')
      assert.ok(disableAt >= 0, `${who}/${action} should emit Fetch.disable`)
      const afterDisable = events.slice(disableAt + 1).filter((entry) => entry.startsWith('Input.'))
      assert.deepEqual(afterDisable, [], `${who}/${action} must not dispatch input after Fetch.disable`)
    }
  }
})

test('a pending continueRequest never pre-authorizes another tab and its failure never erases a confirmed visit', async () => {
  const { AgentApprovals } = await loadAgentRuntime()
  for (const who of ['panel', 'external'] as const) {
    const spaceId = who === 'panel' ? 'space-a' : undefined
    const promptFor = (approvals: InstanceType<typeof AgentApprovals>) => (spaceId ? approvals.forPanel(spaceId) : approvals.current)
    const revoke = (approvals: InstanceType<typeof AgentApprovals>) => (who === 'panel' ? approvals.denyForPanel('space-a') : approvals.resetExternal())

    const tab1Commands: string[] = []
    let rejectTab1Continue!: (error: Error) => void
    let tab1ContinueStarted!: () => void
    const tab1Started = new Promise<void>((resolve) => { tab1ContinueStarted = resolve })
    const { page: page1, dbg: dbg1 } = makeFakePage((method) => {
      tab1Commands.push(method)
      if (method === 'Fetch.continueRequest') {
        tab1ContinueStarted()
        return new Promise<void>((_resolve, reject) => { rejectTab1Continue = reject })
      }
      return undefined
    })

    const tab2Commands: string[] = []
    let resolveTab2Done!: () => void
    const tab2Done = new Promise<void>((resolve) => { resolveTab2Done = resolve })
    const { page: page2, dbg: dbg2 } = makeFakePage((method) => {
      tab2Commands.push(method)
      if (method === 'Fetch.continueRequest') resolveTab2Done()
      return undefined
    })

    const approvals = new AgentApprovals(() => {})
    approvals.read(spaceId)
    await approvals.guard(page1, 'Actor', spaceId)
    approvals.inputSent(page1, spaceId)
    await approvals.guard(page2, 'Actor', spaceId)
    approvals.inputSent(page2, spaceId)

    dbg1.emit('message', {}, 'Fetch.requestPaused', {
      requestId: `${who}-tab1`,
      request: { url: 'https://concurrent.test/a', method: 'GET' },
      resourceType: 'Document'
    })
    await waitForMicrotaskCondition(() => Boolean(promptFor(approvals)))
    approvals.answer(promptFor(approvals)!.id, 'once')
    await tab1Started

    dbg2.emit('message', {}, 'Fetch.requestPaused', {
      requestId: `${who}-tab2`,
      request: { url: 'https://concurrent.test/b', method: 'GET' },
      resourceType: 'Document'
    })
    await waitForMicrotaskCondition(() => Boolean(promptFor(approvals)))
    approvals.answer(promptFor(approvals)!.id, 'once')
    await tab2Done
    await Promise.resolve()
    await Promise.resolve()

    rejectTab1Continue(new Error('Invalid InterceptionId'))
    await Promise.resolve()
    await Promise.resolve()

    // Tab 2's confirmed visit must remain intact while Tab 1's failed navigation leaves no stale load entry.
    const thirdAllowed = await approvals.allow({ url: 'https://concurrent.test/c', method: 'GET', navigation: true }, 'Actor', spaceId, false)
    assert.equal(thirdAllowed, true)
    assert.equal(promptFor(approvals), undefined)

    page2.emit('did-stop-loading')
    revoke(approvals)
    await waitForMicrotaskCondition(() => tab1Commands.includes('Fetch.disable') && tab2Commands.includes('Fetch.disable'))
  }
})

test('revocation blocks press_key microtask keyUp, type focus/commit follow-ups, ref scrollIntoView, and synchronous continueRequest throws', async () => {
  const { AgentApprovals, AgentTools } = await loadAgentRuntime()
  const host = { effectiveSpaceAccess: () => 'act' as const, canActInSpace: () => true, holdOnceAct: () => () => {} }

  for (const who of ['panel', 'external'] as const) {
    const spaceId = who === 'panel' ? 'space-a' : undefined
    const scope = spaceId ? { spaceId, access: () => 'act' as const } : undefined
    const revoke = (approvals: InstanceType<typeof AgentApprovals>) => (who === 'panel' ? approvals.denyForPanel('space-a') : approvals.resetExternal())

    // 1. press_key microtask revocation right after keyDown (both 1-tick and 2-tick microtask windows) must never send keyUp after Fetch.disable.
    for (const delayTicks of [1, 2] as const) {
      const events: string[] = []
      const approvals = new AgentApprovals(() => {})
      const { page } = makeFakePage((method, params) => {
        const label = method === 'Input.dispatchKeyEvent' ? `${method}:${String(params?.type)}` : method
        events.push(label)
        if (label === 'Input.dispatchKeyEvent:rawKeyDown' || label === 'Input.dispatchKeyEvent:keyDown') {
          return Promise.resolve({}).then((res) => {
            if (delayTicks === 1) queueMicrotask(() => revoke(approvals))
            else queueMicrotask(() => queueMicrotask(() => revoke(approvals)))
            return res
          })
        }
        return undefined
      })
      const tools = new AgentTools(makeScrollBrowser(page) as never, approvals, () => host)
      await assert.rejects(() => tools.run('press_key', { tab_id: 'tab-1', key: 'Enter' }, 'Actor', () => true, scope))
      if (delayTicks === 1) {
        assert.equal(events.includes('Input.dispatchKeyEvent:keyUp'), false)
      } else {
        const disableAt = events.indexOf('Fetch.disable')
        assert.ok(disableAt >= 0)
        assert.deepEqual(events.slice(disableAt + 1).filter((entry) => entry.startsWith('Input.')), [])
      }
    }

    // 2. click and drag by ref revoked during DOM.getDocument must never send DOM.scrollIntoViewIfNeeded.
    for (const action of ['click', 'drag'] as const) {
      const events: string[] = []
      const approvals = new AgentApprovals(() => {})
      const { page } = makeFakePage((method) => {
        events.push(method)
        if (method === 'DOM.getDocument') revoke(approvals)
        return undefined
      })
      const tools = new AgentTools(makeScrollBrowser(page) as never, approvals, () => host)
      const args = action === 'click' ? { tab_id: 'tab-1', ref: 7 } : { tab_id: 'tab-1', from_ref: 7, to_ref: 8 }
      await assert.rejects(() => tools.run(action, args, 'Actor', () => true, scope))
      assert.equal(events.includes('DOM.scrollIntoViewIfNeeded'), false)
    }

    // 3. type revoked during focus mousePressed or commit Enter keyDown must never send mouseReleased or keyUp.
    for (const stage of ['focus', 'commit'] as const) {
      const events: string[] = []
      const approvals = new AgentApprovals(() => {})
      let revoked = false
      const { page } = makeFakePage((method, params) => {
        const label = method === 'Input.dispatchMouseEvent' || method === 'Input.dispatchKeyEvent' ? `${method}:${String(params?.type)}` : method
        events.push(label)
        if (method === 'DOM.describeNode') return { node: { nodeName: 'INPUT', attributes: ['type', 'text'], childNodeCount: 0 } }
        if (method === 'DOM.resolveNode') return { object: { objectId: 'obj-1' } }
        if (method === 'Runtime.evaluate') return { result: { objectId: 'doc-1' } }
        if (method === 'DOM.getContentQuads') return { quads: [[10, 10, 50, 10, 50, 30, 10, 30]] }
        if (method === 'DOM.getNodeForLocation') return { backendNodeId: 7 }
        if (method === 'Runtime.callFunctionOn') {
          if (params?.returnByValue === false) return { result: { objectId: 'obj-1' } }
          const fn = String(params?.functionDeclaration ?? '')
          if (fn.includes('editableShadowSelector')) return { result: { value: 'editable' } }
          if (fn.includes('initialDoc')) return { result: { value: 'same' } }
          return { result: { value: true } }
        }
        if (stage === 'focus' && label === 'Input.dispatchMouseEvent:mousePressed' && !revoked) {
          revoked = true
          revoke(approvals)
        }
        if (stage === 'commit' && (label === 'Input.dispatchKeyEvent:rawKeyDown' || label === 'Input.dispatchKeyEvent:keyDown') && params?.key === 'Enter' && !revoked) {
          revoked = true
          revoke(approvals)
        }
        return undefined
      })
      const tools = new AgentTools(makeScrollBrowser(page) as never, approvals, () => host)
      const args = stage === 'focus' ? { tab_id: 'tab-1', ref: 7, text: 'a' } : { tab_id: 'tab-1', ref: 7, text: '', commit: 'enter' }
      await assert.rejects(() => tools.run('type', args, 'Actor', () => true, scope))
      const disableAt = events.indexOf('Fetch.disable')
      assert.ok(disableAt >= 0)
      assert.deepEqual(events.slice(disableAt + 1).filter((entry) => entry.startsWith('Input.')), [])
    }

    // 4. Failing Fetch.continueRequest (sync throw or async reject), even if Fetch.failRequest also throws synchronously, must run onFailed() and keep future navigations unblocked.
    for (const continueMode of ['syncThrow', 'asyncReject'] as const) {
      const commands: string[] = []
      let failContinue = true
      let resolveNext!: () => void
      const nextDone = new Promise<void>((resolve) => { resolveNext = resolve })
      const { page, dbg } = makeFakePage()
      dbg.sendCommand = (method: string) => {
        commands.push(method)
        if (method === 'Fetch.continueRequest' && failContinue) {
          if (continueMode === 'syncThrow') throw new Error('Sync CDP failure')
          return Promise.reject(new Error('Async CDP failure'))
        }
        if (method === 'Fetch.failRequest' && failContinue) throw new Error('Sync failRequest failure')
        if (method === 'Fetch.continueRequest' && !failContinue) resolveNext()
        return Promise.resolve({})
      }
      const approvals = new AgentApprovals(() => {})
      approvals.read(spaceId)
      await approvals.guard(page, 'Actor', spaceId)
      approvals.inputSent(page, spaceId)
      dbg.emit('message', {}, 'Fetch.requestPaused', {
        requestId: `${who}-${continueMode}`,
        request: { url: 'https://sync-throw.test/go', method: 'GET' },
        resourceType: 'Document'
      })
      await waitForMicrotaskCondition(() => Boolean(spaceId ? approvals.forPanel(spaceId) : approvals.current))
      approvals.answer((spaceId ? approvals.forPanel(spaceId) : approvals.current)!.id, 'once')
      await waitForMicrotaskCondition(() => commands.includes('Fetch.failRequest'))
      revoke(approvals)
      assert.equal(commands.includes('Fetch.disable'), true)
      assert.ok(commands.indexOf('Fetch.failRequest') < commands.indexOf('Fetch.disable'))

      failContinue = false
      const freshSpace = who === 'panel' ? 'space-b' : undefined
      approvals.read(freshSpace)
      await approvals.guard(page, 'Fresh', freshSpace)
      approvals.inputSent(page, freshSpace)
      dbg.emit('message', {}, 'Fetch.requestPaused', {
        requestId: `${who}-${continueMode}-next`,
        request: { url: 'https://after-sync-throw.test/go', method: 'GET' },
        resourceType: 'Document'
      })
      await waitForMicrotaskCondition(() => Boolean(freshSpace ? approvals.forPanel(freshSpace) : approvals.current))
      approvals.answer((freshSpace ? approvals.forPanel(freshSpace) : approvals.current)!.id, 'once')
      await nextDone
      page.emit('did-stop-loading')
    }

    // 5. Revoking access while isSecretField inspects a password input must abort without creating an approval prompt or residual grant.
    {
      const approvals = new AgentApprovals(() => {})
      const { page } = makeFakePage((method) => {
        if (method === 'DOM.describeNode') {
          revoke(approvals)
          return { node: { nodeName: 'INPUT', attributes: ['type', 'password'], childNodeCount: 0 } }
        }
        return undefined
      })
      const tools = new AgentTools(makeScrollBrowser(page) as never, approvals, () => host)
      await assert.rejects(() => tools.run('type', { tab_id: 'tab-1', ref: 7, text: 'secret' }, 'Actor', () => true, scope))
      assert.equal(spaceId ? approvals.forPanel(spaceId) : approvals.current, undefined)
      const nextCheck = approvals.allow({ url: 'https://start.test/submit', method: 'POST', navigation: false }, 'Actor', spaceId, false)
      const nextPrompt = spaceId ? approvals.forPanel(spaceId) : approvals.current
      assert.ok(nextPrompt)
      approvals.answer(nextPrompt.id, 'deny')
      assert.equal(await nextCheck, false)
    }
  }
})
