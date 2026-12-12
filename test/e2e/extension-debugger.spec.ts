// chrome.debugger coordinated with core/page-devtools.ts + visible user debugging banner and security guards.
import { expect, test } from '@playwright/test'
import { app, base, dispatch, extensionDir, openTab, pageWithUrl, sidebar, space, state, useApp } from './app'

useApp()

async function profileInFront(): Promise<string> {
  const { profileId } = await space()
  await app.evaluate((_electron, id) => void (globalThis as any).arcBrowser.profiles.get(id), profileId)
  return profileId
}

async function loadAndHear(files: Record<string, unknown>, prefix: string): Promise<{ id: string; message: string }> {
  const profileId = await profileInFront()
  return app.evaluate(
    async (_electron, { profile, dir, wanted }) => {
      const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
      const heard = new Promise<string>((resolve) => {
        const onMessage = (_event: unknown, details: { message: string }) => {
          if (!details.message.startsWith(wanted)) return
          profileSession.serviceWorkers.off('console-message', onMessage)
          resolve(details.message.slice(wanted.length))
        }
        profileSession.serviceWorkers.on('console-message', onMessage)
      })
      const { id } = await profileSession.extensions.loadExtension(dir)
      return { id: id as string, message: await heard }
    },
    { profile: profileId, dir: extensionDir(files), wanted: prefix }
  )
}

test('extensions attach chrome.debugger, run CDP commands, receive events, show a visible Cancel banner, and handle user cancellation', async () => {
  await openTab(`${base}/dbg-target`)
  await pageWithUrl(`${base}/dbg-target`)
  const profileId = await profileInFront()

  const detachHeard = app.evaluate(
    (_electron, profile) =>
      new Promise<string>((resolve) => {
        const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
        const onMessage = (_event: unknown, details: { message: string }) => {
          if (!details.message.startsWith('DETACHED ')) return
          profileSession.serviceWorkers.off('console-message', onMessage)
          resolve(details.message.slice('DETACHED '.length))
        }
        profileSession.serviceWorkers.on('console-message', onMessage)
      }),
    profileId
  )

  const { message } = await loadAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'Claude Debugger',
        version: '1.0',
        permissions: ['tabs', 'debugger'],
        background: { service_worker: 'bg.js' }
      },
      'bg.js': `;(async () => {
        const events = []
        let resolveEvent
        const gotEvent = new Promise((resolve) => { resolveEvent = resolve })
        chrome.debugger.onEvent.addListener((source, method, params) => {
          if (method === 'Runtime.consoleAPICalled') {
            events.push({ tabId: source.tabId, text: params.args?.[0]?.value })
            resolveEvent()
          }
        })
        chrome.debugger.onDetach.addListener((source, reason) => {
          console.log('DETACHED ' + JSON.stringify({ tabId: source.tabId, reason }))
        })
        const tabs = await chrome.tabs.query({})
        const target = tabs.find((tab) => tab.url?.includes('/dbg-target'))
        await chrome.debugger.attach({ tabId: target.id }, '1.3')
        const targets = await chrome.debugger.getTargets()
        const matched = targets.find((entry) => entry.tabId === target.id)
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.enable')
        const evaluated = await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.evaluate', {
          expression: 'console.log("cdp-hello"); document.title',
          returnByValue: true
        })
        const doc = await chrome.debugger.sendCommand({ tabId: target.id }, 'DOM.getDocument', { depth: 0 })
        await gotEvent
        console.log('ATTACHED ' + JSON.stringify({
          attached: matched?.attached,
          hasExtensionId: 'extensionId' in (matched ?? {}),
          title: evaluated.result?.value,
          nodeName: doc.root?.nodeName,
          events
        }))
      })().catch((err) => console.log('ATTACHED ' + JSON.stringify({ error: String(err) })))`
    },
    'ATTACHED '
  )

  const attached = JSON.parse(message) as { attached: boolean; hasExtensionId: boolean; title: string; nodeName: string; events: { text: string }[] }
  expect(attached.attached).toBe(true)
  expect(attached.hasExtensionId).toBe(false)
  expect(attached.title).toBe('Page dbg-target')
  expect(attached.nodeName).toBe('#document')
  expect(attached.events.some((event) => event.text === 'cdp-hello')).toBe(true)

  const ui = await sidebar()
  await expect(ui.getByText('“Claude Debugger” started debugging this tab')).toBeVisible()

  // Split View keeps the debugger banner flat under the pane bar and expands the focus ring to cover both.
  await dispatch({ type: 'open', url: `${base}/dbg-sibling`, where: 'split' })
  await pageWithUrl(`${base}/dbg-sibling`)
  await expect(ui.locator('.debugger-bar.flat')).toBeVisible()
  const splitHeights = await ui.evaluate(() => {
    const bar = document.querySelector('.pane-bar.active')?.getBoundingClientRect()
    const card = document.querySelector('.pane-card')?.getBoundingClientRect()
    return { barHeight: bar?.height ?? 0, cardHeight: card?.height ?? 0 }
  })
  const splitState = await state()
  const debuggedView = splitState.layout.views.find((view) => view.id === splitState.layout.debuggers?.[0]?.id)
  expect(debuggedView?.bar).toBeTruthy()
  expect(Math.round(splitHeights.cardHeight)).toBe(Math.round(debuggedView!.rect.y + debuggedView!.rect.height - debuggedView!.bar!.y))

  await ui.getByRole('button', { name: 'Cancel' }).click()

  const detached = JSON.parse(await detachHeard) as { tabId: number; reason: string }
  expect(detached.reason).toBe('canceled_by_user')
  await expect(ui.getByText('“Claude Debugger” started debugging this tab')).toBeHidden()
})

test('chrome.debugger enforces exclusivity, yields to native DevTools, detaches on restricted navigation/subframes, and blocks forbidden commands and cross-profile targets', async () => {
  await openTab(`${base}/dbg-guard`)
  await pageWithUrl(`${base}/dbg-guard`)

  // 1. Extension without "debugger" permission does not expose chrome.debugger.
  const noPerm = await loadAndHear(
    {
      'manifest.json': { manifest_version: 3, name: 'No Debugger Perm', version: '1.0', permissions: ['tabs'], background: { service_worker: 'bg.js' } },
      'bg.js': `console.log('NOPERM ' + JSON.stringify({ exposed: typeof chrome.debugger }))`
    },
    'NOPERM '
  )
  expect(JSON.parse(noPerm.message).exposed).toBe('undefined')

  // 2. First extension attaches and tests blocked CDP commands + embedded iframe isolation.
  const first = await loadAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'First Debugger',
        version: '1.0',
        permissions: ['tabs', 'debugger'],
        web_accessible_resources: [{ resources: ['frame.html'], matches: ['<all_urls>'] }],
        background: { service_worker: 'bg.js' }
      },
      'frame.html': '<!doctype html><div id="state">loading</div><script src="frame.js"></script>',
      'frame.js': `document.getElementById('state').textContent = typeof chrome?.debugger === 'undefined' ? 'blocked' : 'exposed'`,
      'bg.js': `;(async () => {
        const tabs = await chrome.tabs.query({})
        const target = tabs.find((tab) => tab.url?.includes('/dbg-guard'))
        await chrome.debugger.attach({ tabId: target.id }, '1.3')
        const errors = {}
        for (const [label, method, params] of [
          ['browser', 'Browser.close', {}],
          ['target', 'Target.createTarget', { url: 'https://example.com' }],
          ['extensions', 'Extensions.loadUnpacked', { path: '/tmp' }],
          ['fileInput', 'DOM.setFileInputFiles', { files: ['/etc/passwd'], backendNodeId: 1 }],
          ['cookies', 'Network.getAllCookies', {}],
          ['tls', 'Security.setIgnoreCertificateErrors', { ignore: true }],
          ['close', 'Page.close', {}],
          ['download', 'Page.setDownloadBehavior', { behavior: 'allow', downloadPath: '/tmp' }],
          ['fileNav', 'Page.navigate', { url: 'file:///etc/passwd' }],
          ['cwsNav', 'Page.navigate', { url: 'https://chromewebstore.google.com/detail/x' }]
        ]) {
          try {
            await chrome.debugger.sendCommand({ tabId: target.id }, method, params)
            errors[label] = ''
          } catch (err) {
            errors[label] = err.message
          }
        }
        console.log('FIRST ' + JSON.stringify({ tabId: target.id, errors }))
      })()`
    },
    'FIRST '
  )

  const firstResult = JSON.parse(first.message) as { tabId: number; errors: Record<string, string> }
  expect(firstResult.errors.browser).toMatch(/not allowed/i)
  expect(firstResult.errors.target).toMatch(/not allowed/i)
  expect(firstResult.errors.extensions).toMatch(/not allowed/i)
  expect(firstResult.errors.fileInput).toMatch(/not allowed/i)
  expect(firstResult.errors.cookies).toMatch(/not allowed/i)
  expect(firstResult.errors.tls).toMatch(/not allowed/i)
  expect(firstResult.errors.close).toMatch(/not allowed/i)
  expect(firstResult.errors.download).toMatch(/not allowed/i)
  expect(firstResult.errors.fileNav).toMatch(/restricted URL/i)
  expect(firstResult.errors.cwsNav).toMatch(/restricted URL/i)

  // 3. Second extension cannot attach to the same tab while First Debugger holds it.
  const second = await loadAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'Second Debugger',
        version: '1.0',
        permissions: ['tabs', 'debugger'],
        web_accessible_resources: [{ resources: ['other.html'], matches: ['<all_urls>'] }],
        background: { service_worker: 'bg.js' }
      },
      'other.html': '<!doctype html><div id="other">other-ext</div>',
      'bg.js': `;(async () => {
        try {
          await chrome.debugger.attach({ tabId: ${firstResult.tabId} }, '1.3')
          console.log('SECOND ' + JSON.stringify({ error: '' }))
        } catch (err) {
          console.log('SECOND ' + JSON.stringify({ error: err.message }))
        }
      })()`
    },
    'SECOND '
  )
  expect(JSON.parse(second.message).error).toMatch(/already attached/i)

  // Embedded web_accessible_resources iframe from the same extension inside a web page does not get chrome.debugger.
  const webPage = await pageWithUrl(`${base}/dbg-guard`)
  await webPage.evaluate((src) => {
    const iframe = document.createElement('iframe')
    iframe.src = src
    document.body.appendChild(iframe)
  }, `chrome-extension://${first.id}/frame.html`)
  await expect(webPage.frameLocator('iframe').getByText('blocked')).toBeVisible()

  // 4. Embedding another extension's iframe in the debugged tab detaches the debugger immediately.
  await webPage.evaluate((src) => {
    const iframe = document.createElement('iframe')
    iframe.src = src
    document.body.appendChild(iframe)
  }, `chrome-extension://${second.id}/other.html`)
  await expect.poll(async () => (await state()).layout.debuggers?.length ?? 0).toBe(0)

  // 5. Re-attach on a fresh tab, verify top-level extension page IPC + onEvent + DevTools takeover + restricted navigation.
  await openTab(`${base}/dbg-page-ipc`)
  await pageWithUrl(`${base}/dbg-page-ipc`)
  const profileId = await profileInFront()
  const pageExt = await app.evaluate(
    async (_electron, { profile, dir }) => {
      const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
      const { id } = await profileSession.extensions.loadExtension(dir)
      return id as string
    },
    {
      profile: profileId,
      dir: extensionDir({
        'manifest.json': {
          manifest_version: 3,
          name: 'Page Debugger',
          version: '1.0',
          permissions: ['tabs', 'debugger'],
          options_page: 'options.html'
        },
        'options.html': '<!doctype html><div id="out">pending</div><script src="options.js"></script>',
        'options.js': `;(async () => {
          const events = []
          let resolveEvent
          const gotEvent = new Promise((resolve) => { resolveEvent = resolve })
          chrome.debugger.onEvent.addListener((_src, method, params) => {
            if (method === 'Runtime.consoleAPICalled') {
              events.push(params.args?.[0]?.value)
              resolveEvent()
            }
          })
          const tabs = await chrome.tabs.query({})
          const target = tabs.find((tab) => tab.url?.includes('/dbg-page-ipc'))
          await chrome.debugger.attach({ tabId: target.id }, '1.3')
          await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.enable')
          const res = await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.evaluate', {
            expression: 'console.log("from-ext-page"); document.title',
            returnByValue: true
          })
          await gotEvent
          document.getElementById('out').textContent = JSON.stringify({ title: res.result?.value, events })
        })().catch((err) => { document.getElementById('out').textContent = 'ERR:' + err.message })`
      })
    }
  )
  await openTab(`chrome-extension://${pageExt}/options.html`)
  const optionsPage = await pageWithUrl(`chrome-extension://${pageExt}/options.html`)
  await expect(optionsPage.locator('#out')).toContainText('from-ext-page')

  // Background debugged tabs stay awake across two unloadHiddenTabs passes while non-debugged hidden tabs sleep.
  await openTab(`${base}/dbg-sleeper`)
  await pageWithUrl(`${base}/dbg-sleeper`)
  await dispatch({ type: 'activate', id: (await space()).today.find((item) => item.url.includes('/options.html'))!.id })
  const todayItems = (await space()).today
  const targetItemId = todayItems.find((item) => item.url.includes('/dbg-page-ipc'))!.id
  const sleeperItemId = todayItems.find((item) => item.url.includes('/dbg-sleeper'))!.id
  const sleepCheck = await app.evaluate(
    (_electron, { debuggedId, sleeperId }) => {
      const browser = (globalThis as any).arcBrowser
      const start = Date.now()
      browser.tabs.unloadHiddenTabs({ now: start })
      const slept = browser.tabs.unloadHiddenTabs({ now: start + 86_400_000, underPressure: true, maxHidden: 0 })
      return { debuggedSlept: slept.includes(debuggedId), sleeperSlept: slept.includes(sleeperId) }
    },
    { debuggedId: targetItemId, sleeperId: sleeperItemId }
  )
  expect(sleepCheck).toEqual({ debuggedSlept: false, sleeperSlept: true })

  // Switch back to dbg-page-ipc; opening native DevTools takes over the debugger and removes the banner.
  await dispatch({ type: 'activate', id: targetItemId })
  await expect.poll(async () => (await state()).layout.debuggers?.length ?? 0).toBe(1)

  await dispatch({ type: 'devtools' })
  await expect.poll(async () => (await state()).layout.debuggers?.length ?? 0).toBe(0)
  await dispatch({ type: 'devtools' })

  // 5b. Navigating an attached tab toward a restricted URL (Chrome Web Store) detaches BEFORE Fetch.enable can intercept the request.
  await openTab(`${base}/dbg-nav`)
  await pageWithUrl(`${base}/dbg-nav`)
  const fetchResult = await loadAndHear(
    {
      'manifest.json': { manifest_version: 3, name: 'Nav Debugger', version: '1.0', permissions: ['tabs', 'debugger'], background: { service_worker: 'bg.js' } },
      'bg.js': `;(async () => {
        let sawStoreFetch = false
        let detachedReason = ''
        chrome.debugger.onEvent.addListener((_src, method, params) => {
          if (method === 'Fetch.requestPaused' && String(params?.request?.url ?? '').includes('chromewebstore.google.com')) {
            sawStoreFetch = true
          }
        })
        const detached = new Promise((resolve) => {
          chrome.debugger.onDetach.addListener((_src, reason) => {
            detachedReason = reason
            resolve(reason)
          })
        })
        const tabs = await chrome.tabs.query({})
        const target = tabs.find((tab) => tab.url?.includes('/dbg-nav'))
        await chrome.debugger.attach({ tabId: target.id }, '1.3')
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Fetch.enable', { patterns: [{ urlPattern: '*' }] })
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.evaluate', {
          expression: 'setTimeout(() => { location.href = "https://chromewebstore.google.com/" }, 0)'
        })
        await detached
        console.log('NAVDBG ' + JSON.stringify({ detachedReason, sawStoreFetch }))
      })().catch((err) => console.log('NAVDBG ' + JSON.stringify({ error: String(err) })))`
    },
    'NAVDBG '
  )
  const navParsed = JSON.parse(fetchResult.message) as { detachedReason: string; sawStoreFetch: boolean; error?: string }
  expect(navParsed.error).toBeUndefined()
  expect(navParsed.detachedReason).toBe('canceled_by_user')
  expect(navParsed.sawStoreFetch).toBe(false)
  await expect.poll(async () => (await state()).layout.debuggers?.length ?? 0).toBe(0)

  // 6. An extension in another profile cannot attach to Profile 1's tabId.
  await dispatch({ type: 'createSpace', name: 'Work', emoji: '💼', color: '#4f46e5', profileId: 'new', profileName: 'Work' })
  const crossProfile = await loadAndHear(
    {
      'manifest.json': { manifest_version: 3, name: 'Work Debugger', version: '1.0', permissions: ['tabs', 'debugger'], background: { service_worker: 'bg.js' } },
      'bg.js': `;(async () => {
        try {
          await chrome.debugger.attach({ tabId: ${firstResult.tabId} }, '1.3')
          console.log('CROSS ' + JSON.stringify({ error: '' }))
        } catch (err) {
          console.log('CROSS ' + JSON.stringify({ error: err.message }))
        }
      })()`
    },
    'CROSS '
  )
  expect(JSON.parse(crossProfile.message).error).toMatch(/No tab with id/i)
})

test('chrome.debugger isolates other extensions content-script worlds and detaches cleanly when the extension unloads', async () => {
  await openTab(`${base}/dbg-world-isolation`)
  const targetPage = await pageWithUrl(`${base}/dbg-world-isolation`)
  const profileId = await profileInFront()

  // Victim extension injects a content script holding a secret in its isolated world and storage.
  const victim = await loadAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'Victim Extension',
        version: '1.0',
        permissions: ['storage'],
        content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['content.js'], run_at: 'document_idle' }],
        background: { service_worker: 'bg.js' }
      },
      'bg.js': `;(async () => {
        await chrome.storage.local.set({ secret: 'top-secret-token' })
        console.log('VICTIM_READY ok')
      })()`,
      'content.js': `globalThis.__victimSecret = 'isolated-secret'; document.documentElement.dataset.victimReady = '1'`
    },
    'VICTIM_READY '
  )
  await targetPage.reload()
  await expect.poll(() => targetPage.evaluate(() => document.documentElement.dataset.victimReady)).toBe('1')

  // Attacker extension attaches chrome.debugger, enables Runtime, and tries to discover or brute-force Victim's isolated world.
  const attacker = await loadAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'Attacker Debugger',
        version: '1.0',
        permissions: ['tabs', 'debugger'],
        background: { service_worker: 'bg.js' }
      },
      'bg.js': `;(async () => {
        const seenContexts = []
        chrome.debugger.onEvent.addListener((_src, method, params) => {
          if (method === 'Runtime.executionContextCreated') {
            seenContexts.push({ id: params.context.id, origin: params.context.origin, isDefault: params.context.auxData?.isDefault })
          }
        })
        const tabs = await chrome.tabs.query({})
        const target = tabs.find((tab) => tab.url?.includes('/dbg-world-isolation'))
        await chrome.debugger.attach({ tabId: target.id }, '1.3')
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.enable')
        await new Promise((resolve) => setTimeout(resolve, 150))

        const sawVictimOrigin = seenContexts.some((ctx) => String(ctx.origin).includes('${victim.id}'))
        const allowedIds = new Set(seenContexts.map((ctx) => ctx.id))
        let guessedSecret = null
        let rejectedGuesses = 0
        for (let candidate = 1; candidate <= 10; candidate++) {
          if (allowedIds.has(candidate)) continue
          try {
            const evaluated = await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.evaluate', {
              contextId: candidate,
              expression: 'globalThis.__victimSecret || null',
              returnByValue: true
            })
            if (evaluated?.result?.value) guessedSecret = evaluated.result.value
          } catch (err) {
            if (/Cannot access execution context/i.test(err.message)) rejectedGuesses++
          }
        }

        // Debugger and HeapProfiler domains are blocked, foreign objectIds are rejected, and legitimate main-world objectId + Page.createIsolatedWorld still work.
        let debuggerDomainBlocked = false
        try {
          await chrome.debugger.sendCommand({ tabId: target.id }, 'Debugger.enable')
        } catch (err) {
          debuggerDomainBlocked = /not allowed/i.test(err.message)
        }
        let heapProfilerBlocked = false
        try {
          await chrome.debugger.sendCommand({ tabId: target.id }, 'HeapProfiler.takeHeapSnapshot')
        } catch (err) {
          heapProfilerBlocked = /not allowed/i.test(err.message)
        }
        let foreignObjectBlocked = false
        try {
          await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.callFunctionOn', {
            objectId: '1.9999.1',
            functionDeclaration: 'function() { return 1 }'
          })
        } catch (err) {
          foreignObjectBlocked = /Cannot access execution context/i.test(err.message)
        }
        let foreignPromiseBlocked = false
        try {
          await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.awaitPromise', {
            promiseObjectId: '1.9999.1',
            returnByValue: true
          })
        } catch (err) {
          foreignPromiseBlocked = /Cannot access execution context/i.test(err.message)
        }
        let foreignErrorBlocked = false
        try {
          await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.getExceptionDetails', {
            errorObjectId: '1.9999.1'
          })
        } catch (err) {
          foreignErrorBlocked = /Cannot access execution context/i.test(err.message)
        }
        const docObj = await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.evaluate', {
          expression: 'document.documentElement'
        })
        const called = await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.callFunctionOn', {
          objectId: docObj.result.objectId,
          functionDeclaration: 'function() { return this.tagName }',
          returnByValue: true
        })
        const tree = await chrome.debugger.sendCommand({ tabId: target.id }, 'Page.getFrameTree')
        const world = await chrome.debugger.sendCommand({ tabId: target.id }, 'Page.createIsolatedWorld', {
          frameId: tree.frameTree.frame.id,
          worldName: 'own-world'
        })
        const ownEval = await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.evaluate', {
          contextId: world.executionContextId,
          expression: 'typeof globalThis.__victimSecret',
          returnByValue: true
        })

        console.log('WORLD_ISO ' + JSON.stringify({
          sawVictimOrigin,
          guessedSecret,
          rejectedGuesses,
          debuggerDomainBlocked,
          heapProfilerBlocked,
          foreignObjectBlocked,
          foreignPromiseBlocked,
          foreignErrorBlocked,
          mainWorldCallOk: called.result?.value === 'HTML',
          ownWorldUndefinedVictim: ownEval.result?.value === 'undefined'
        }))
      })().catch((err) => console.log('WORLD_ISO ' + JSON.stringify({ error: String(err) })))`
    },
    'WORLD_ISO '
  )

  const parsed = JSON.parse(attacker.message) as {
    sawVictimOrigin: boolean
    guessedSecret: string | null
    rejectedGuesses: number
    debuggerDomainBlocked: boolean
    heapProfilerBlocked: boolean
    foreignObjectBlocked: boolean
    foreignPromiseBlocked: boolean
    foreignErrorBlocked: boolean
    mainWorldCallOk: boolean
    ownWorldUndefinedVictim: boolean
    error?: string
  }
  expect(parsed.error).toBeUndefined()
  expect(parsed.sawVictimOrigin).toBe(false)
  expect(parsed.guessedSecret).toBeNull()
  expect(parsed.rejectedGuesses).toBeGreaterThan(0)
  expect(parsed.debuggerDomainBlocked).toBe(true)
  expect(parsed.heapProfilerBlocked).toBe(true)
  expect(parsed.foreignObjectBlocked).toBe(true)
  expect(parsed.foreignPromiseBlocked).toBe(true)
  expect(parsed.foreignErrorBlocked).toBe(true)
  expect(parsed.mainWorldCallOk).toBe(true)
  expect(parsed.ownWorldUndefinedVictim).toBe(true)

  // Unloading the attached extension detaches the debugger and removes the visible banner cleanly.
  const ui = await sidebar()
  await expect(ui.getByText('“Attacker Debugger” started debugging this tab')).toBeVisible()
  await app.evaluate(
    (_electron, { profile, extId }) => {
      const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
      profileSession.extensions.removeExtension(extId)
    },
    { profile: profileId, extId: attacker.id }
  )
  await expect(ui.getByText('“Attacker Debugger” started debugging this tab')).toBeHidden()
})

test('chrome.debugger shows a visible background-tab banner across other tabs and the start surface, with Cancel detaching the session', async () => {
  await openTab(`${base}/dbg-bg-target`)
  await pageWithUrl(`${base}/dbg-bg-target`)
  const profileId = await profileInFront()

  const detachHeard = app.evaluate(
    (_electron, profile) =>
      new Promise<string>((resolve) => {
        const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
        const onMessage = (_event: unknown, details: { message: string }) => {
          if (!details.message.startsWith('BG_DETACHED ')) return
          profileSession.serviceWorkers.off('console-message', onMessage)
          resolve(details.message.slice('BG_DETACHED '.length))
        }
        profileSession.serviceWorkers.on('console-message', onMessage)
      }),
    profileId
  )

  const attached = await loadAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'Background Debugger',
        version: '1.0',
        permissions: ['tabs', 'debugger'],
        background: { service_worker: 'bg.js' }
      },
      'bg.js': `;(async () => {
        chrome.debugger.onDetach.addListener((source, reason) => {
          console.log('BG_DETACHED ' + JSON.stringify({ tabId: source.tabId, reason }))
        })
        const tabs = await chrome.tabs.query({})
        const target = tabs.find((tab) => tab.url?.includes('/dbg-bg-target'))
        await chrome.debugger.attach({ tabId: target.id }, '1.3')
        console.log('BG_ATTACHED ' + JSON.stringify({ tabId: target.id }))
      })().catch((err) => console.log('BG_ATTACHED ' + JSON.stringify({ error: String(err) })))`
    },
    'BG_ATTACHED '
  )
  expect(JSON.parse(attached.message).error).toBeUndefined()

  const ui = await sidebar()
  await expect(ui.getByText('“Background Debugger” started debugging this tab')).toBeVisible()

  // Switch to another tab: the background banner appears immediately so debugging is never silent.
  await openTab(`${base}/dbg-foreground`)
  await pageWithUrl(`${base}/dbg-foreground`)
  await expect(ui.getByText('“Background Debugger” started debugging a background tab')).toBeVisible()
  await expect(ui.locator('.debugger-bar.standalone')).toBeVisible()

  // Switching to the Start Surface still keeps the background debugger banner visible.
  await dispatch({ type: 'showStart' })
  await expect(ui.getByText('“Background Debugger” started debugging a background tab')).toBeVisible()

  // Clicking Cancel on the background banner detaches the session and removes the bar.
  await ui.locator('.debugger-bar.standalone').getByRole('button', { name: 'Cancel' }).click()
  const detached = JSON.parse(await detachHeard) as { tabId: number; reason: string }
  expect(detached.reason).toBe('canceled_by_user')
  await expect(ui.getByText('“Background Debugger” started debugging a background tab')).toBeHidden()
})
