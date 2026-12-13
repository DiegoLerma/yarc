import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadAgentRuntime, makeFakePage, waitForMicrotaskCondition } from './agent-approvals-fixture.ts'

test('stopping a session drains paused requests safely across loading, non-loading, sync-stop, and detach error states', async () => {
  const { AgentApprovals } = await loadAgentRuntime()
  for (const who of ['panel', 'external'] as const) {
    const spaceId = who === 'panel' ? 'space-a' : undefined
    const revoke = (approvals: InstanceType<typeof AgentApprovals>) => (who === 'panel' ? approvals.denyForPanel('space-a') : approvals.resetExternal())

    // 1. Active load where failRequest fails: holds Fetch.disable until did-stop-loading, rejects new paused requests while draining, and handles both async stop and sync stop().
    for (const stopStyle of ['asyncStop', 'syncStop', 'finishedMidFail'] as const) {
      for (const failMode of ['syncThrow', 'asyncReject'] as const) {
        const failedIds: string[] = []
        let loading = true
        let disableTried = false
        let stopped = false
        let rejectPendingFail!: (err: Error) => void
        const { page, dbg } = makeFakePage()
        ;(page as unknown as { isLoading: () => boolean }).isLoading = () => loading
        ;(page as unknown as { stop: () => void }).stop = () => {
          stopped = true
          if (stopStyle === 'syncStop') {
            loading = false
            page.emit('did-stop-loading')
          }
        }
        dbg.sendCommand = (method: string, params?: Record<string, unknown>) => {
          if (method === 'Fetch.failRequest') {
            const id = String(params?.requestId ?? '')
            failedIds.push(id)
            if (id.endsWith('-during-drain')) return Promise.resolve({})
            if (stopStyle === 'finishedMidFail') return new Promise<void>((_res, rej) => { rejectPendingFail = rej })
            if (failMode === 'syncThrow') throw new Error('Sync failRequest error')
            return Promise.reject(new Error('Async failRequest error'))
          }
          if (method === 'Fetch.disable') disableTried = true
          return Promise.resolve({})
        }
        const approvals = new AgentApprovals(() => {})
        approvals.read(spaceId)
        await approvals.guard(page, 'Actor', spaceId)
        approvals.inputSent(page, spaceId)
        dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: `${who}-${stopStyle}-1`, request: { url: 'https://lift.test/a', method: 'GET' }, resourceType: 'Document' })
        if (stopStyle !== 'finishedMidFail') {
          dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: `${who}-${stopStyle}-2`, request: { url: 'https://lift.test/b', method: 'GET' }, resourceType: 'Document' })
        }
        await waitForMicrotaskCondition(() => Boolean(spaceId ? approvals.forPanel(spaceId) : approvals.current))

        revoke(approvals)
        assert.equal(spaceId ? approvals.forPanel(spaceId) : approvals.current, undefined)

        if (stopStyle === 'finishedMidFail') {
          loading = false
          page.emit('did-stop-loading')
          rejectPendingFail(new Error('Invalid InterceptionId'))
          await waitForMicrotaskCondition(() => disableTried)
          assert.equal((dbg.isAttached as () => boolean)(), false)
        } else if (stopStyle === 'syncStop') {
          await waitForMicrotaskCondition(() => disableTried)
          assert.equal(stopped, true)
          assert.equal((dbg.isAttached as () => boolean)(), false)
        } else {
          await waitForMicrotaskCondition(() => stopped)
          assert.deepEqual(failedIds, [`${who}-${stopStyle}-1`, `${who}-${stopStyle}-2`])
          assert.equal(disableTried, false)
          assert.equal((dbg.isAttached as () => boolean)(), true)
          // Any request paused while waiting for stop must still be failed immediately instead of hanging.
          dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: `${who}-during-drain`, request: { url: 'https://lift.test/c', method: 'XHR' }, resourceType: 'XHR' })
          assert.equal(failedIds.includes(`${who}-during-drain`), true)
          loading = false
          page.emit('did-stop-loading')
          await waitForMicrotaskCondition(() => disableTried)
          assert.equal((dbg.isAttached as () => boolean)(), false)
        }
      }
    }

    // 2. Non-loading page (e.g. cancelled background XHR returning Invalid InterceptionId) must release Fetch.disable immediately instead of hanging network requests.
    {
      let disableTried = false
      const { page, dbg } = makeFakePage()
      dbg.sendCommand = (method: string) => {
        if (method === 'Fetch.failRequest') return Promise.reject(new Error('Invalid InterceptionId'))
        if (method === 'Fetch.disable') disableTried = true
        return Promise.resolve({})
      }
      const approvals = new AgentApprovals(() => {})
      approvals.read(spaceId)
      await approvals.guard(page, 'Actor', spaceId)
      approvals.inputSent(page, spaceId)
      dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: `${who}-xhr`, request: { url: 'https://xhr.test/api', method: 'POST' }, resourceType: 'XHR' })
      await waitForMicrotaskCondition(() => Boolean(spaceId ? approvals.forPanel(spaceId) : approvals.current))
      revoke(approvals)
      await waitForMicrotaskCondition(() => disableTried)
      assert.equal((dbg.isAttached as () => boolean)(), false)
    }

    // 3. Re-installing a guard while an earlier lift() is still draining serializes behind the first drain so Fetch.disable or stop() never crosses sessions.
    {
      const events: string[] = []
      let resolveFirstFail!: () => void
      let failCall = 0
      const { page, dbg } = makeFakePage()
      dbg.sendCommand = (method: string) => {
        events.push(method)
        if (method === 'Fetch.failRequest' && ++failCall === 1) {
          return new Promise<void>((resolve) => { resolveFirstFail = resolve })
        }
        return Promise.resolve({})
      }
      const approvals = new AgentApprovals(() => {})
      approvals.read(spaceId)
      await approvals.guard(page, 'First', spaceId)
      approvals.inputSent(page, spaceId)
      dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: `${who}-serial-1`, request: { url: 'https://serial.test/1', method: 'GET' }, resourceType: 'Document' })
      await waitForMicrotaskCondition(() => Boolean(spaceId ? approvals.forPanel(spaceId) : approvals.current))

      revoke(approvals)
      const secondGuard = approvals.guard(page, 'Second', spaceId)
      await Promise.resolve()
      await Promise.resolve()
      // Second session must not enable or disable Fetch while first session's failRequest is still unconfirmed.
      assert.deepEqual(events, ['Fetch.enable', 'Fetch.failRequest'])

      resolveFirstFail()
      assert.equal(await secondGuard, true)
      assert.deepEqual(events, ['Fetch.enable', 'Fetch.failRequest', 'Fetch.disable', 'Fetch.enable'])
      revoke(approvals)
      assert.equal((dbg.isAttached as () => boolean)(), false)
    }

    // 4. Transient detach() failure keeps ownership so a later session can still guard the tab.
    {
      const { page, dbg } = makeFakePage()
      let failDetach = true
      const originalDetach = dbg.detach as () => void
      dbg.detach = () => {
        if (failDetach) throw new Error('Transient detach failure')
        originalDetach()
      }
      const approvals = new AgentApprovals(() => {})
      assert.equal(await approvals.guard(page, 'First', spaceId), true)
      revoke(approvals)
      assert.equal((dbg.isAttached as () => boolean)(), true)
      assert.equal(await approvals.guard(page, 'Second', spaceId), true)
      failDetach = false
      revoke(approvals)
      assert.equal((dbg.isAttached as () => boolean)(), false)
    }

    // 5. Requests arriving during drain AND failRequests started by an earlier user denial must all confirm before Fetch.disable or reinstall.
    {
      const events: string[] = []
      const pendingFails = new Map<string, () => void>()
      const { page, dbg } = makeFakePage()
      dbg.sendCommand = (method: string, params?: Record<string, unknown>) => {
        const id = String(params?.requestId ?? '')
        events.push(id ? `${method}:${id}` : method)
        if (method === 'Fetch.failRequest') {
          return new Promise<void>((resolve) => { pendingFails.set(id, resolve) })
        }
        return Promise.resolve({})
      }
      const approvals = new AgentApprovals(() => {})
      approvals.read(spaceId)
      await approvals.guard(page, 'First', spaceId)
      approvals.inputSent(page, spaceId)
      dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'req-a', request: { url: 'https://drain-order.test/a', method: 'GET' }, resourceType: 'Document' })
      await waitForMicrotaskCondition(() => Boolean(spaceId ? approvals.forPanel(spaceId) : approvals.current))

      revoke(approvals)
      const secondGuard = approvals.guard(page, 'Second', spaceId)
      dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'req-b', request: { url: 'https://drain-order.test/b', method: 'GET' }, resourceType: 'Document' })
      assert.equal(pendingFails.has('req-a'), true)
      assert.equal(pendingFails.has('req-b'), true)

      pendingFails.get('req-a')!()
      await Promise.resolve()
      await Promise.resolve()
      assert.equal(events.includes('Fetch.disable'), false)

      pendingFails.get('req-b')!()
      assert.equal(await secondGuard, true)
      assert.deepEqual(events, ['Fetch.enable', 'Fetch.failRequest:req-a', 'Fetch.failRequest:req-b', 'Fetch.disable', 'Fetch.enable'])
      revoke(approvals)
    }

    // 6. User denies a request and immediately stops before Fetch.failRequest resolves: Fetch.disable waits for confirmation.
    {
      const events: string[] = []
      let resolveDeniedFail!: () => void
      const { page, dbg } = makeFakePage()
      dbg.sendCommand = (method: string) => {
        events.push(method)
        if (method === 'Fetch.failRequest') return new Promise<void>((resolve) => { resolveDeniedFail = resolve })
        return Promise.resolve({})
      }
      const approvals = new AgentApprovals(() => {})
      approvals.read(spaceId)
      await approvals.guard(page, 'Actor', spaceId)
      approvals.inputSent(page, spaceId)
      dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'req-denied', request: { url: 'https://deny-race.test/a', method: 'GET' }, resourceType: 'Document' })
      await waitForMicrotaskCondition(() => Boolean(spaceId ? approvals.forPanel(spaceId) : approvals.current))
      approvals.answer((spaceId ? approvals.forPanel(spaceId) : approvals.current)!.id, 'deny')
      await waitForMicrotaskCondition(() => events.includes('Fetch.failRequest'))

      revoke(approvals)
      await Promise.resolve()
      await Promise.resolve()
      assert.equal(events.includes('Fetch.disable'), false)
      assert.equal((dbg.isAttached as () => boolean)(), true)

      resolveDeniedFail()
      await waitForMicrotaskCondition(() => events.includes('Fetch.disable'))
      assert.equal((dbg.isAttached as () => boolean)(), false)
    }

    // 7. A hung Fetch.failRequest unblocks immediately on debugger detach so a later guard never stalls indefinitely.
    {
      const { page, dbg } = makeFakePage()
      let hangFail = true
      dbg.sendCommand = (method: string) => {
        if (method === 'Fetch.failRequest' && hangFail) return new Promise<void>(() => {})
        return Promise.resolve({})
      }
      const approvals = new AgentApprovals(() => {})
      approvals.read(spaceId)
      await approvals.guard(page, 'First', spaceId)
      approvals.inputSent(page, spaceId)
      dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'req-hung', request: { url: 'https://hung.test/a', method: 'GET' }, resourceType: 'Document' })
      await waitForMicrotaskCondition(() => Boolean(spaceId ? approvals.forPanel(spaceId) : approvals.current))

      revoke(approvals)
      const secondGuard = approvals.guard(page, 'Second', spaceId)
      hangFail = false
      ;(dbg.detach as () => void)()
      dbg.emit('detach')
      assert.equal(await secondGuard, true)
      revoke(approvals)
    }

    // 8. A request arriving during the stop wait must also confirm Fetch.failRequest after did-stop-loading before Fetch.disable or reinstall.
    {
      const events: string[] = []
      let loading = true
      let stopped = false
      let resolveReqB!: () => void
      const { page, dbg } = makeFakePage()
      ;(page as unknown as { isLoading: () => boolean }).isLoading = () => loading
      ;(page as unknown as { stop: () => void }).stop = () => { stopped = true; events.push('stop') }
      dbg.sendCommand = (method: string, params?: Record<string, unknown>) => {
        const id = String(params?.requestId ?? '')
        events.push(id ? `${method}:${id}` : method)
        if (method === 'Fetch.failRequest' && id === 'req-a') return Promise.reject(new Error('fail A'))
        if (method === 'Fetch.failRequest' && id === 'req-b') return new Promise<void>((resolve) => { resolveReqB = resolve })
        return Promise.resolve({})
      }
      const approvals = new AgentApprovals(() => {})
      approvals.read(spaceId)
      await approvals.guard(page, 'First', spaceId)
      approvals.inputSent(page, spaceId)
      dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'req-a', request: { url: 'https://stop-drain.test/a', method: 'GET' }, resourceType: 'Document' })
      await waitForMicrotaskCondition(() => Boolean(spaceId ? approvals.forPanel(spaceId) : approvals.current))

      revoke(approvals)
      const secondGuard = approvals.guard(page, 'Second', spaceId)
      await waitForMicrotaskCondition(() => stopped)
      dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'req-b', request: { url: 'https://stop-drain.test/b', method: 'GET' }, resourceType: 'Document' })
      loading = false
      page.emit('did-stop-loading')
      await Promise.resolve()
      await Promise.resolve()
      assert.equal(events.includes('Fetch.disable'), false)

      resolveReqB()
      assert.equal(await secondGuard, true)
      assert.deepEqual(events, ['Fetch.enable', 'Fetch.failRequest:req-a', 'stop', 'Fetch.failRequest:req-b', 'Fetch.disable', 'Fetch.enable'])
      revoke(approvals)
    }

    // 9. An earlier user-denied request whose Fetch.failRequest failed (syncThrow or asyncReject) keeps unconfirmedFail so a later revoke stops the active load before Fetch.disable.
    for (const failMode of ['syncThrow', 'asyncReject'] as const) {
      let loading = true
      let stopped = false
      let disableTried = false
      let failAttempted = false
      const { page, dbg } = makeFakePage()
      ;(page as unknown as { isLoading: () => boolean }).isLoading = () => loading
      ;(page as unknown as { stop: () => void }).stop = () => { stopped = true }
      dbg.sendCommand = (method: string) => {
        if (method === 'Fetch.failRequest') {
          failAttempted = true
          if (failMode === 'syncThrow') throw new Error('Sync denied failRequest error')
          return Promise.reject(new Error('Async denied failRequest error'))
        }
        if (method === 'Fetch.disable') disableTried = true
        return Promise.resolve({})
      }
      const approvals = new AgentApprovals(() => {})
      approvals.read(spaceId)
      await approvals.guard(page, 'Actor', spaceId)
      approvals.inputSent(page, spaceId)
      dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: `prior-deny-${failMode}`, request: { url: 'https://prior-deny.test/a', method: 'GET' }, resourceType: 'Document' })
      await waitForMicrotaskCondition(() => Boolean(spaceId ? approvals.forPanel(spaceId) : approvals.current))
      approvals.answer((spaceId ? approvals.forPanel(spaceId) : approvals.current)!.id, 'deny')
      await waitForMicrotaskCondition(() => failAttempted)
      await Promise.resolve()
      await Promise.resolve()

      revoke(approvals)
      await waitForMicrotaskCondition(() => stopped)
      assert.equal(disableTried, false)
      assert.equal((dbg.isAttached as () => boolean)(), true)
      loading = false
      page.emit('did-stop-loading')
      await waitForMicrotaskCondition(() => disableTried)
      assert.equal((dbg.isAttached as () => boolean)(), false)
    }
  }
})

test('drain timeout rejects re-installation while cancellations stay unconfirmed and repeated guard cycles do not accumulate destroyed listeners', async (context) => {
  const { AgentApprovals } = await loadAgentRuntime()
  context.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    for (const who of ['panel', 'external'] as const) {
      const spaceId = who === 'panel' ? 'space-a' : undefined
      const revoke = (approvals: InstanceType<typeof AgentApprovals>) => (who === 'panel' ? approvals.denyForPanel('space-a') : approvals.resetExternal())
      const events: string[] = []
      let loading = true
      let stopped = false
      let resolveReqB!: () => void
      const { page, dbg } = makeFakePage()
      ;(page as unknown as { isLoading: () => boolean }).isLoading = () => loading
      ;(page as unknown as { stop: () => void }).stop = () => { stopped = true; events.push('stop') }
      dbg.sendCommand = (method: string, params?: Record<string, unknown>) => {
        const id = String(params?.requestId ?? '')
        events.push(id ? `${method}:${id}` : method)
        if (method === 'Fetch.failRequest' && id === 'req-a') return Promise.reject(new Error('fail A'))
        if (method === 'Fetch.failRequest' && id === 'req-b') return new Promise<void>((resolve) => { resolveReqB = resolve })
        return Promise.resolve({})
      }
      const approvals = new AgentApprovals(() => {})
      approvals.read(spaceId)
      await approvals.guard(page, 'First', spaceId)
      approvals.inputSent(page, spaceId)
      dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'req-a', request: { url: 'https://timeout-drain.test/a', method: 'GET' }, resourceType: 'Document' })
      await waitForMicrotaskCondition(() => Boolean(spaceId ? approvals.forPanel(spaceId) : approvals.current))

      revoke(approvals)
      const secondGuard = approvals.guard(page, 'Second', spaceId)
      await waitForMicrotaskCondition(() => stopped)
      dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: 'req-b', request: { url: 'https://timeout-drain.test/b', method: 'GET' }, resourceType: 'Document' })

      // Timer expires before req-b confirms: Fetch.disable must NOT run and re-installation must fail closed.
      context.mock.timers.tick(1500)
      assert.equal(await secondGuard, false)
      assert.equal(await approvals.guard(page, 'Third', spaceId), false)
      assert.equal(events.includes('Fetch.disable'), false)

      // Once the load finishes and req-b finally confirms, cleanup completes and a later session can guard again.
      loading = false
      page.emit('did-stop-loading')
      resolveReqB()
      await waitForMicrotaskCondition(() => events.includes('Fetch.disable'))
      assert.equal((dbg.isAttached as () => boolean)(), false)
      assert.equal(await approvals.guard(page, 'Fourth', spaceId), true)
      revoke(approvals)
    }
  } finally {
    context.mock.timers.reset()
  }

  // Repeated guard/revoke cycles on the same tab keep a single destroyed listener instead of leaking one per cycle.
  const { page } = makeFakePage()
  const approvals = new AgentApprovals(() => {})
  for (let cycle = 0; cycle < 15; cycle++) {
    assert.equal(await approvals.guard(page, 'Actor', 'space-a'), true)
    approvals.denyForPanel('space-a')
  }
  assert.equal((page as unknown as { listenerCount: (ev: string) => number }).listenerCount('destroyed'), 1)
})

test('stopping all sessions while a guard install waits on drain never re-enables Fetch, while a surviving concurrent caller still installs cleanly', async () => {
  const { AgentApprovals } = await loadAgentRuntime()
  for (const who of ['panel', 'external'] as const) {
    const spaceId = who === 'panel' ? 'space-a' : undefined
    const otherSpace = who === 'panel' ? undefined : 'space-a'
    const revoke = (approvals: InstanceType<typeof AgentApprovals>) => (who === 'panel' ? approvals.denyForPanel('space-a') : approvals.resetExternal())

    // Case 1: only caller waiting behind drain is stopped before drain completes -> never runs Fetch.enable and leaves debugger detached.
    {
      const events: string[] = []
      let resolveFirstFail!: () => void
      const { page, dbg } = makeFakePage()
      dbg.sendCommand = (method: string) => {
        events.push(method)
        if (method === 'Fetch.failRequest') return new Promise<void>((resolve) => { resolveFirstFail = resolve })
        return Promise.resolve({})
      }
      const approvals = new AgentApprovals(() => {})
      approvals.read(spaceId)
      await approvals.guard(page, 'First', spaceId)
      approvals.inputSent(page, spaceId)
      dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: `${who}-stop-all`, request: { url: 'https://stop-all.test/a', method: 'GET' }, resourceType: 'Document' })
      await waitForMicrotaskCondition(() => Boolean(spaceId ? approvals.forPanel(spaceId) : approvals.current))

      revoke(approvals)
      const secondGuard = approvals.guard(page, 'Second', spaceId)
      approvals.reset()
      resolveFirstFail()

      assert.equal(await secondGuard, false)
      assert.deepEqual(events, ['Fetch.enable', 'Fetch.failRequest', 'Fetch.disable'])
      assert.equal((dbg.isAttached as () => boolean)(), false)
    }

    // Case 2: two callers share the pending install behind drain; revoking only one preserves installation for the surviving caller.
    {
      const events: string[] = []
      let resolveFirstFail!: () => void
      const { page, dbg } = makeFakePage()
      dbg.sendCommand = (method: string) => {
        events.push(method)
        if (method === 'Fetch.failRequest') return new Promise<void>((resolve) => { resolveFirstFail = resolve })
        return Promise.resolve({})
      }
      const approvals = new AgentApprovals(() => {})
      approvals.read(spaceId)
      await approvals.guard(page, 'First', spaceId)
      approvals.inputSent(page, spaceId)
      dbg.emit('message', {}, 'Fetch.requestPaused', { requestId: `${who}-survive`, request: { url: 'https://survive.test/a', method: 'GET' }, resourceType: 'Document' })
      await waitForMicrotaskCondition(() => Boolean(spaceId ? approvals.forPanel(spaceId) : approvals.current))

      revoke(approvals)
      const revokedGuard = approvals.guard(page, 'Revoked', spaceId)
      const survivingGuard = approvals.guard(page, 'Survivor', otherSpace)
      revoke(approvals)
      resolveFirstFail()

      assert.equal(await revokedGuard, false)
      assert.equal(await survivingGuard, true)
      assert.deepEqual(events, ['Fetch.enable', 'Fetch.failRequest', 'Fetch.disable', 'Fetch.enable'])
      assert.equal((dbg.isAttached as () => boolean)(), true)
      approvals.reset()
      assert.equal((dbg.isAttached as () => boolean)(), false)
    }
  }
})
