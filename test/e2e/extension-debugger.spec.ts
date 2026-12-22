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

function listenFor(profileId: string, prefix: string): Promise<string> {
  return app.evaluate(
    (_electron, { profile, wanted }) =>
      new Promise<string>((resolve) => {
        const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
        const onMessage = (_event: unknown, details: { message: string }) => {
          if (!details.message.startsWith(wanted)) return
          profileSession.serviceWorkers.off('console-message', onMessage)
          resolve(details.message.slice(wanted.length))
        }
        profileSession.serviceWorkers.on('console-message', onMessage)
      }),
    { profile: profileId, wanted: prefix }
  )
}

test('attaching chrome.debugger evaluates in the page, forwards events, fits Split View, and detaches on Cancel', async () => {
  await openTab(`${base}/dbg-target`)
  await pageWithUrl(`${base}/dbg-target`)
  const profileId = await profileInFront()
  const detachHeard = listenFor(profileId, 'DETACHED ')

  const { message } = await loadAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'Claude Debugger With A Very Long Extension Name That Would Otherwise Hide The Sentence',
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
        await chrome.debugger.sendCommand({ tabId: target.id }, 'DOM.enable')
        const layout = await chrome.debugger.sendCommand({ tabId: target.id }, 'Page.getLayoutMetrics')
        await gotEvent
        console.log('ATTACHED ' + JSON.stringify({
          attached: matched?.attached,
          hasExtensionId: 'extensionId' in (matched ?? {}),
          title: evaluated.result?.value,
          hasViewport: Boolean(layout.cssVisualViewport),
          events
        }))
      })().catch((err) => console.log('ATTACHED ' + JSON.stringify({ error: String(err) })))`
    },
    'ATTACHED '
  )

  const attached = JSON.parse(message) as {
    attached: boolean
    hasExtensionId: boolean
    title: string
    hasViewport: boolean
    events: { text: string }[]
    error?: string
  }
  expect(attached.error).toBeUndefined()
  expect(attached.attached).toBe(true)
  expect(attached.hasExtensionId).toBe(false)
  expect(attached.title).toBe('Page dbg-target')
  expect(attached.hasViewport).toBe(true)
  expect(attached.events.some((event) => event.text === 'cdp-hello')).toBe(true)

  const ui = await sidebar()
  const label = ui.locator('.debugger-label')
  await expect(label).toBeVisible()
  const labelText = await label.textContent()
  expect(labelText).toContain('…')
  expect(labelText).toContain('started debugging this tab')

  // Split View keeps the debugger banner flat under the pane bar and expands the focus ring to cover both.
  await dispatch({ type: 'open', url: `${base}/dbg-sibling`, where: 'split' })
  await pageWithUrl(`${base}/dbg-sibling`)
  await expect(ui.locator('.debugger-bar.flat')).toBeVisible()
  const splitHeights = await ui.evaluate(() => {
    const card = document.querySelector('.pane-card')?.getBoundingClientRect()
    return { cardHeight: card?.height ?? 0 }
  })
  const splitState = await state()
  const debuggedView = splitState.layout.views.find((view) => view.id === splitState.layout.debuggers?.[0]?.id)
  expect(debuggedView?.bar).toBeTruthy()
  expect(Math.round(splitHeights.cardHeight)).toBe(Math.round(debuggedView!.rect.y + debuggedView!.rect.height - debuggedView!.bar!.y))

  await ui.getByRole('button', { name: 'Cancel' }).click()
  const detached = JSON.parse(await detachHeard) as { tabId: number; reason: string }
  expect(detached.reason).toBe('canceled_by_user')
  await expect(label).toBeHidden()
})

test('only one debugger attaches to a tab and opening native DevTools detaches the extension', async () => {
  await openTab(`${base}/dbg-exclusive`)
  await pageWithUrl(`${base}/dbg-exclusive`)
  const profileId = await profileInFront()

  const first = await loadAndHear(
    {
      'manifest.json': { manifest_version: 3, name: 'First Debugger', version: '1.0', permissions: ['tabs', 'debugger'], background: { service_worker: 'bg.js' } },
      'bg.js': `;(async () => {
        const tabs = await chrome.tabs.query({})
        const target = tabs.find((tab) => tab.url?.includes('/dbg-exclusive'))
        await chrome.debugger.attach({ tabId: target.id }, '1.3')
        console.log('FIRST ' + JSON.stringify({ tabId: target.id }))
      })()`
    },
    'FIRST '
  )
  const { tabId } = JSON.parse(first.message) as { tabId: number }
  await expect.poll(async () => (await state()).layout.debuggers?.length ?? 0).toBe(1)

  const second = await loadAndHear(
    {
      'manifest.json': { manifest_version: 3, name: 'Second Debugger', version: '1.0', permissions: ['tabs', 'debugger'], background: { service_worker: 'bg.js' } },
      'bg.js': `;(async () => {
        try {
          await chrome.debugger.attach({ tabId: ${tabId} }, '1.3')
          console.log('SECOND ' + JSON.stringify({ error: '' }))
        } catch (err) {
          console.log('SECOND ' + JSON.stringify({ error: err.message }))
        }
      })()`
    },
    'SECOND '
  )
  expect(JSON.parse(second.message).error).toMatch(/already attached/i)

  const detachHeard = listenFor(profileId, 'DT_DETACH ')
  await app.evaluate(
    (_electron, { profile, extId }) => {
      const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
      profileSession.extensions.removeExtension(extId)
    },
    { profile: profileId, extId: first.id }
  )
  await expect.poll(async () => (await state()).layout.debuggers?.length ?? 0).toBe(0)

  await loadAndHear(
    {
      'manifest.json': { manifest_version: 3, name: 'DevTools Yield', version: '1.0', permissions: ['tabs', 'debugger'], background: { service_worker: 'bg.js' } },
      'bg.js': `;(async () => {
        chrome.debugger.onDetach.addListener((_src, reason) => console.log('DT_DETACH ' + reason))
        await chrome.debugger.attach({ tabId: ${tabId} }, '1.3')
        console.log('DT_READY ok')
      })()`
    },
    'DT_READY '
  )
  await expect.poll(async () => (await state()).layout.debuggers?.length ?? 0).toBe(1)

  await dispatch({ type: 'devtools' })
  expect(await detachHeard).toBe('canceled_by_user')
  await expect.poll(async () => (await state()).layout.debuggers?.length ?? 0).toBe(0)
  await dispatch({ type: 'devtools' })
})

test('unlisted CDP commands and events are refused by default', async () => {
  await openTab(`${base}/dbg-allowlist`)
  await pageWithUrl(`${base}/dbg-allowlist`)

  const result = await loadAndHear(
    {
      'manifest.json': { manifest_version: 3, name: 'Allowlist Check', version: '1.0', permissions: ['tabs', 'debugger'], background: { service_worker: 'bg.js' } },
      'bg.js': `;(async () => {
        let sawExtraInfo = false
        chrome.debugger.onEvent.addListener((_src, method) => {
          if (method === 'Network.requestWillBeSentExtraInfo' || method === 'Network.responseReceivedExtraInfo') {
            sawExtraInfo = true
          }
        })
        const tabs = await chrome.tabs.query({})
        const target = tabs.find((tab) => tab.url?.includes('/dbg-allowlist'))
        await chrome.debugger.attach({ tabId: target.id }, '1.3')
        const blocked = []
        for (const [method, params] of [
          ['runtime.evaluate', { expression: '1' }],
          ['Browser.close', {}],
          ['Fetch.enable', { patterns: [{ urlPattern: '*' }] }],
          ['Console.enable', {}],
          ['Log.enable', {}],
          ['DOM.setFileInputFiles', { files: ['/etc/passwd'] }],
          ['Debugger.enable', {}],
          ['HeapProfiler.takeHeapSnapshot', {}],
          ['Page.createIsolatedWorld', { frameId: '1' }],
          ['Runtime.addBinding', { name: 'x', executionContextId: 1 }]
        ]) {
          try {
            await chrome.debugger.sendCommand({ tabId: target.id }, method, params)
          } catch (err) {
            if (/not allowed/i.test(err.message)) blocked.push(method)
          }
        }
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Network.enable')
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.evaluate', {
          expression: 'fetch("/dbg-ping").then(() => true)',
          awaitPromise: true,
          returnByValue: true
        })
        await chrome.debugger.detach({ tabId: target.id })
        console.log('ALLOWLIST ' + JSON.stringify({ blockedCount: blocked.length, sawExtraInfo }))
      })().catch((err) => console.log('ALLOWLIST ' + JSON.stringify({ error: err.message })))`
    },
    'ALLOWLIST '
  )
  const parsed = JSON.parse(result.message) as { blockedCount: number; sawExtraInfo: boolean; error?: string }
  expect(parsed.error).toBeUndefined()
  expect(parsed.blockedCount).toBe(10)
  expect(parsed.sawExtraInfo).toBe(false)
})

test('navigating a debugged tab to Chrome Web Store detaches before Network.enable observes the request', async () => {
  await openTab(`${base}/dbg-nav`)
  await pageWithUrl(`${base}/dbg-nav`)

  const result = await loadAndHear(
    {
      'manifest.json': { manifest_version: 3, name: 'Nav Debugger', version: '1.0', permissions: ['tabs', 'debugger'], background: { service_worker: 'bg.js' } },
      'bg.js': `;(async () => {
        let sawStoreNetwork = false
        let detachedReason = ''
        chrome.debugger.onEvent.addListener((_src, method, params) => {
          if (method === 'Network.requestWillBeSent' && String(params?.request?.url ?? '').includes('chromewebstore.google.com')) {
            sawStoreNetwork = true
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
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Network.enable')
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.evaluate', {
          expression: 'setTimeout(() => { location.href = "https://chromewebstore.google.com/" }, 0)'
        }).catch(() => {})
        await detached
        console.log('NAVDBG ' + JSON.stringify({ detachedReason, sawStoreNetwork }))
      })().catch((err) => console.log('NAVDBG ' + JSON.stringify({ error: String(err) })))`
    },
    'NAVDBG '
  )
  const parsed = JSON.parse(result.message) as { detachedReason: string; sawStoreNetwork: boolean; error?: string }
  expect(parsed.error).toBeUndefined()
  expect(parsed.detachedReason).toBe('canceled_by_user')
  expect(parsed.sawStoreNetwork).toBe(false)
  await expect.poll(async () => (await state()).layout.debuggers?.length ?? 0).toBe(0)
})

test('attaching to restricted subframes or tabs from another profile is refused', async () => {
  await openTab(`${base}/dbg-subframe`)
  const targetPage = await pageWithUrl(`${base}/dbg-subframe`)

  const embeddedExt = await loadAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'Embedded Frame Ext',
        version: '1.0',
        web_accessible_resources: [{ resources: ['frame.html'], matches: ['<all_urls>'] }],
        background: { service_worker: 'bg.js' }
      },
      'frame.html': '<!doctype html><body>embedded</body>',
      'bg.js': 'console.log("EMBED_READY ok")'
    },
    'EMBED_READY '
  )
  await targetPage.evaluate(
    (url) =>
      new Promise<void>((resolve) => {
        const iframe = document.createElement('iframe')
        iframe.src = url
        iframe.onload = () => resolve()
        document.body.appendChild(iframe)
      }),
    `chrome-extension://${embeddedExt.id}/frame.html`
  )

  const subframeCheck = await loadAndHear(
    {
      'manifest.json': { manifest_version: 3, name: 'Subframe Guard', version: '1.0', permissions: ['tabs', 'debugger'], background: { service_worker: 'bg.js' } },
      'bg.js': `;(async () => {
        const tabs = await chrome.tabs.query({})
        const target = tabs.find((tab) => tab.url?.includes('/dbg-subframe'))
        const targets = await chrome.debugger.getTargets()
        const listed = targets.some((entry) => entry.tabId === target.id)
        let error = ''
        try {
          await chrome.debugger.attach({ tabId: target.id }, '1.3')
        } catch (err) {
          error = err.message
        }
        console.log('SUBFRAME ' + JSON.stringify({ tabId: target.id, listed, error }))
      })()`
    },
    'SUBFRAME '
  )
  const sub = JSON.parse(subframeCheck.message) as { tabId: number; listed: boolean; error: string }
  expect(sub.listed).toBe(false)
  expect(sub.error).toMatch(/Cannot attach to this target/i)

  await dispatch({ type: 'createSpace', name: 'Work', emoji: '💼', color: '#4f46e5', profileId: 'new', profileName: 'Work' })
  const crossProfile = await loadAndHear(
    {
      'manifest.json': { manifest_version: 3, name: 'Work Debugger', version: '1.0', permissions: ['tabs', 'debugger'], background: { service_worker: 'bg.js' } },
      'bg.js': `;(async () => {
        try {
          await chrome.debugger.attach({ tabId: ${sub.tabId} }, '1.3')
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

test('other extensions content-script worlds and network fetches are isolated from chrome.debugger', async () => {
  await openTab(`${base}/dbg-world-isolation`)
  const targetPage = await pageWithUrl(`${base}/dbg-world-isolation`)
  const profileId = await profileInFront()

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
      'content.js': `globalThis.__victimSecret = 'isolated-secret'; console.error('VICTIM_CONSOLE_SECRET'); window.addEventListener('victim-fetch', () => { fetch('/victim-secret-fetch').then((r) => r.text()).then(() => { document.documentElement.dataset.victimFetched = '1' }) }); document.documentElement.dataset.victimReady = '1'`
    },
    'VICTIM_READY '
  )
  await targetPage.reload()
  await expect.poll(() => targetPage.evaluate(() => document.documentElement.dataset.victimReady)).toBe('1')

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
        let sawVictimConsole = false
        let sawVictimNetwork = false
        chrome.debugger.onEvent.addListener((_src, method, params) => {
          if (method === 'Runtime.executionContextCreated') {
            seenContexts.push({ id: params.context.id, origin: params.context.origin })
          }
          if (method === 'Runtime.consoleAPICalled' && JSON.stringify(params).includes('VICTIM_CONSOLE_SECRET')) {
            sawVictimConsole = true
          }
          if (method.startsWith('Network.') && JSON.stringify(params).includes('victim-secret-fetch')) {
            sawVictimNetwork = true
          }
        })
        const tabs = await chrome.tabs.query({})
        const target = tabs.find((tab) => tab.url?.includes('/dbg-world-isolation'))
        await chrome.debugger.attach({ tabId: target.id }, '1.3')
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.enable')
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Network.enable')
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.evaluate', {
          expression: 'new Promise((resolve) => { window.dispatchEvent(new Event("victim-fetch")); const check = () => document.documentElement.dataset.victimFetched === "1" ? resolve(true) : setTimeout(check, 20); check() })',
          awaitPromise: true,
          returnByValue: true
        })
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.evaluate', { expression: '1', returnByValue: true })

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
        console.log('WORLD_ISO ' + JSON.stringify({ sawVictimOrigin, sawVictimConsole, sawVictimNetwork, guessedSecret, rejectedGuesses }))
      })().catch((err) => console.log('WORLD_ISO ' + JSON.stringify({ error: String(err) })))`
    },
    'WORLD_ISO '
  )

  const parsed = JSON.parse(attacker.message) as {
    sawVictimOrigin: boolean
    sawVictimConsole: boolean
    sawVictimNetwork: boolean
    guessedSecret: string | null
    rejectedGuesses: number
    error?: string
  }
  expect(parsed.error).toBeUndefined()
  expect(parsed.sawVictimOrigin).toBe(false)
  expect(parsed.sawVictimConsole).toBe(false)
  expect(parsed.sawVictimNetwork).toBe(false)
  expect(parsed.guessedSecret).toBeNull()
  expect(parsed.rejectedGuesses).toBeGreaterThan(0)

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

test('background-tab debugging shows a Cancel banner across tabs, the start surface, and other profiles while keeping the tab alive', async () => {
  await openTab(`${base}/dbg-bg-target`)
  await pageWithUrl(`${base}/dbg-bg-target`)
  const profileId = await profileInFront()
  const detachHeard = listenFor(profileId, 'BG_DETACH ')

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
          console.log('BG_DETACH ' + JSON.stringify({ tabId: source.tabId, reason }))
        })
        const tabs = await chrome.tabs.query({})
        const target = tabs.find((tab) => tab.url?.includes('/dbg-bg-target'))
        await chrome.debugger.attach({ tabId: target.id }, '1.3')
        console.log('BG_ATTACHED ' + JSON.stringify({ tabId: target.id }))
      })()`
    },
    'BG_ATTACHED '
  )
  const { tabId } = JSON.parse(attached.message) as { tabId: number }

  const ui = await sidebar()
  await expect(ui.getByText('“Background Debugger” started debugging this tab')).toBeVisible()

  await openTab(`${base}/dbg-foreground`)
  await pageWithUrl(`${base}/dbg-foreground`)
  await expect(ui.getByText('“Background Debugger” started debugging a background tab')).toBeVisible()
  await expect(ui.locator('.debugger-bar.standalone')).toBeVisible()

  // Unloading hidden tabs keeps the debugged background tab alive across two passes.
  const stayedAlive = await app.evaluate((_electron, debuggedTabId) => {
    const browser = (globalThis as any).arcBrowser
    browser.tabs.unloadHiddenTabs()
    browser.tabs.unloadHiddenTabs()
    for (const tab of browser.live.values()) {
      if (!tab.destroyed && tab.wc.id === debuggedTabId) return true
    }
    return false
  }, tabId)
  expect(stayedAlive).toBe(true)

  await dispatch({ type: 'showStart' })
  await expect(ui.getByText('“Background Debugger” started debugging a background tab')).toBeVisible()

  await dispatch({ type: 'createSpace', name: 'Other Profile', emoji: '🧪', color: '#0ea5e9', profileId: 'new', profileName: 'Other' })
  await expect(ui.getByText('“Background Debugger” started debugging a background tab')).toBeVisible()

  await ui.locator('.debugger-bar.standalone').getByRole('button', { name: 'Cancel' }).click()
  const detached = JSON.parse(await detachHeard) as { tabId: number; reason: string }
  expect(detached.reason).toBe('canceled_by_user')
  await expect(ui.getByText('“Background Debugger” started debugging a background tab')).toBeHidden()
})

test('synthetic Input.* commands do not count as YARC user gestures while real input still activates the tab', async () => {
  await openTab(`${base}/dbg-input-gesture`)
  const targetPage = await pageWithUrl(`${base}/dbg-input-gesture`)
  const targetItemId = (await space()).today.find((item) => item.url.includes('/dbg-input-gesture'))!.id
  const initialTabCount = (await space()).today.length
  const closeMod = process.platform === 'darwin' ? 4 : 2

  await targetPage.evaluate(() => {
    ;(globalThis as any).__seenInput = { clicks: 0, keys: 0 }
    window.addEventListener('mousedown', () => {
      ;(globalThis as any).__seenInput.clicks++
    })
    window.addEventListener('keydown', () => {
      ;(globalThis as any).__seenInput.keys++
    })
  })

  const sent = await loadAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'Input Debugger',
        version: '1.0',
        permissions: ['tabs', 'debugger'],
        background: { service_worker: 'bg.js' }
      },
      'bg.js': `;(async () => {
        const tabs = await chrome.tabs.query({})
        const target = tabs.find((tab) => tab.url?.includes('/dbg-input-gesture'))
        await chrome.debugger.attach({ tabId: target.id }, '1.3')
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Input.dispatchMouseEvent', {
          type: 'mousePressed', x: 20, y: 20, button: 'left', clickCount: 1
        })
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Input.dispatchMouseEvent', {
          type: 'mouseReleased', x: 20, y: 20, button: 'left', clickCount: 1
        })
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Input.dispatchKeyEvent', {
          type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65
        })
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Input.dispatchKeyEvent', {
          type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65
        })
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Input.dispatchKeyEvent', {
          type: 'rawKeyDown', key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87, modifiers: ${closeMod}
        })
        await chrome.debugger.sendCommand({ tabId: target.id }, 'Input.dispatchKeyEvent', {
          type: 'keyUp', key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87, modifiers: ${closeMod}
        })
        const popupCheck = await chrome.debugger.sendCommand({ tabId: target.id }, 'Runtime.evaluate', {
          expression: '(() => { const a = window.open("/dbg-pop-1"); const b = window.open("/dbg-pop-2"); return { first: Boolean(a), second: Boolean(b) } })()',
          userGesture: true,
          returnByValue: true
        })
        console.log('INPUT_DONE ' + JSON.stringify(popupCheck.result?.value ?? null))
      })().catch((err) => console.log('INPUT_DONE ERR:' + err.message))`
    },
    'INPUT_DONE '
  )
  const popupResult = JSON.parse(sent.message) as { first: boolean; second: boolean }
  expect(popupResult).toEqual({ first: true, second: false })
  expect((await space()).today.some((item) => item.id === targetItemId)).toBe(true)
  expect((await space()).today.length).toBe(initialTabCount + 1)

  const seen = await targetPage.evaluate(() => (globalThis as any).__seenInput as { clicks: number; keys: number })
  expect(seen.clicks).toBeGreaterThan(0)
  expect(seen.keys).toBeGreaterThan(0)

  const activatedAfterSynthetic = await app.evaluate((_electron, id) => Boolean((globalThis as any).arcBrowser.live.get(id)?.userActivated), targetItemId)
  expect(activatedAfterSynthetic).toBe(false)

  await app.evaluate((_electron, id) => {
    const tab = (globalThis as any).arcBrowser.live.get(id)
    tab.wc.sendInputEvent({ type: 'mouseDown', x: 20, y: 20, button: 'left', clickCount: 1 })
    tab.wc.sendInputEvent({ type: 'mouseUp', x: 20, y: 20, button: 'left', clickCount: 1 })
  }, targetItemId)
  await expect
    .poll(() => app.evaluate((_electron, id) => Boolean((globalThis as any).arcBrowser.live.get(id)?.userActivated), targetItemId))
    .toBe(true)
})

test('multi-window debugger relayout preserves view ownership and closing a window surfaces the background Cancel banner', async () => {
  await openTab(`${base}/dbg-mw-a`)
  await pageWithUrl(`${base}/dbg-mw-a`)
  await openTab(`${base}/dbg-mw-b`)
  await pageWithUrl(`${base}/dbg-mw-b`)
  await openTab(`${base}/dbg-mw-c`)
  await pageWithUrl(`${base}/dbg-mw-c`)

  const items = (await space()).today
  const idA = items.find((item) => item.url.includes('/dbg-mw-a'))!.id
  const idB = items.find((item) => item.url.includes('/dbg-mw-b'))!.id
  const profileId = await profileInFront()

  await dispatch({ type: 'activate', id: idA })
  await dispatch({ type: 'command', id: 'newWindow' })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(2)
  await dispatch({ type: 'activate', id: idA })

  const ownership = await app.evaluate((_electron, tabItemId) => {
    const browser = (globalThis as any).arcBrowser
    const tab = browser.live.get(tabItemId)
    const ownerBefore = browser.wins.findIndex((win: any) => win.main.isShown(tab.view))
    browser.relayoutAll()
    const ownerAfter = browser.wins.findIndex((win: any) => win.main.isShown(tab.view))
    return { ownerBefore, ownerAfter }
  }, idA)
  expect(ownership.ownerBefore).toBe(1)
  expect(ownership.ownerAfter).toBe(1)

  await dispatch({ type: 'activate', id: idB })

  const ext = await loadAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'MultiWin Debugger',
        version: '1.0',
        permissions: ['tabs', 'debugger'],
        background: { service_worker: 'bg.js' }
      },
      'bg.js': `;(async () => {
        const tabs = await chrome.tabs.query({})
        const tabB = tabs.find((tab) => tab.url?.includes('/dbg-mw-b'))
        const tabC = tabs.find((tab) => tab.url?.includes('/dbg-mw-c'))
        await chrome.debugger.attach({ tabId: tabB.id }, '1.3')
        await chrome.debugger.attach({ tabId: tabC.id }, '1.3')
        console.log('MW_READY ' + JSON.stringify({ tabB: tabB.id, tabC: tabC.id }))
      })().catch((err) => console.log('MW_READY ' + JSON.stringify({ error: err.message })))`
    },
    'MW_READY '
  )
  const ready = JSON.parse(ext.message) as { tabB: number; tabC: number; error?: string }
  expect(ready.error).toBeUndefined()

  // Background Cancel from Window 1 detaches only background Tab C, sparing Tab B visible in Window 2.
  const remaining = await app.evaluate(
    (_electron, { prof, extId }) => {
      const browser = (globalThis as any).arcBrowser
      browser.inWin(browser.wins[0], () => browser.detachDebugger(undefined, prof, extId))
      return browser.extensions.activeDebuggers().map((entry: any) => entry.tabId)
    },
    { prof: profileId, extId: ext.id }
  )
  expect(remaining).toEqual([ready.tabB])

  // Closing Window 2 while Tab B stays debugged immediately surfaces the background banner in Window 1.
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    if (browser.wins[1]) browser.wins[1].main.win.close()
  })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(1)
  const ui = await sidebar()
  await expect(ui.getByText('“MultiWin Debugger” started debugging a background tab')).toBeVisible()
  await ui.locator('.debugger-bar.standalone').getByRole('button', { name: 'Cancel' }).click()
  await expect(ui.getByText('“MultiWin Debugger” started debugging a background tab')).toBeHidden()
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.extensions.activeDebuggers().length)).toBe(0)
})
