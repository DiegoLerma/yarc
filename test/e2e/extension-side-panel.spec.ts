// chrome.sidePanel + chrome.runtime.getContexts(SIDE_PANEL) + docked right-hand panel in MainWindow.
import { expect, test } from '@playwright/test'
import { app, base, dispatch, extensionDir, openTab, pageWithUrl, sidebar, space, state, useApp } from './app'

useApp()

async function profileInFront(): Promise<string> {
  const { profileId } = await space()
  await app.evaluate((_electron, id) => void (globalThis as any).arcBrowser.profiles.get(id), profileId)
  return profileId
}

async function loadExtension(files: Record<string, unknown>, prefix?: string): Promise<{ id: string; message?: string }> {
  const profileId = await profileInFront()
  return app.evaluate(
    async (_electron, { profile, dir, wanted }) => {
      const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
      const heard = wanted
        ? new Promise<string>((resolve) => {
            const onMessage = (_event: unknown, details: { message: string }) => {
              if (!details.message.startsWith(wanted)) return
              profileSession.serviceWorkers.off('console-message', onMessage)
              resolve(details.message)
            }
            profileSession.serviceWorkers.on('console-message', onMessage)
          })
        : undefined
      const { id } = await profileSession.extensions.loadExtension(dir)
      return { id: id as string, message: heard ? (await heard).slice(wanted!.length) : undefined }
    },
    { profile: profileId, dir: extensionDir(files), wanted: prefix }
  )
}

test('extensions open a tab-scoped side panel, message its service worker, appear in runtime.getContexts, survive tab switches, and close from the header button', async () => {
  await openTab(`${base}/sp-first`)
  await pageWithUrl(`${base}/sp-first`)
  await openTab(`${base}/sp-second`)
  const secondPage = await pageWithUrl(`${base}/sp-second`)
  await secondPage.getByRole('heading', { name: 'sp-second' }).click()

  const { id: extensionId, message } = await loadExtension(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'Claude Side Panel',
        version: '1.0',
        permissions: ['tabs', 'sidePanel'],
        side_panel: { default_path: 'panel.html' },
        background: { service_worker: 'bg.js' }
      },
      'panel.html': '<!doctype html><main><h1>Assistant Panel</h1><p id="reply">waiting</p><input aria-label="Draft" value="" /><a href="details.html">Details</a></main><script src="panel.js"></script>',
      'details.html': '<!doctype html><main><h1>Panel Details</h1></main>',
      'panel.js': `;(async () => {
        const answer = await chrome.runtime.sendMessage({ ping: 'side-panel' })
        document.getElementById('reply').textContent = answer
      })()`,
      'bg.js': `chrome.runtime.onMessage.addListener((message, _sender, reply) => {
        if (message.ping === 'side-panel') reply('pong-from-sw')
      })
      ;(async () => {
        const tabs = await chrome.tabs.query({})
        const second = tabs.find((tab) => tab.url?.includes('/sp-second'))
        await chrome.sidePanel.setOptions({ tabId: second.id, path: 'panel.html', enabled: true })
        const options = await chrome.sidePanel.getOptions({ tabId: second.id })
        await chrome.sidePanel.open({ tabId: second.id })
        const contexts = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.SIDE_PANEL], tabIds: [second.id] })
        console.log('OPENED ' + JSON.stringify({ options, contexts, targetTabId: second.id }))
        const pollClosed = setInterval(async () => {
          const openNow = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.SIDE_PANEL], tabIds: [second.id] })
          if (openNow.length > 0) return
          clearInterval(pollClosed)
          try {
            await chrome.sidePanel.open({ tabId: second.id })
            console.log('REOPEN ' + JSON.stringify({ error: '' }))
          } catch (err) {
            console.log('REOPEN ' + JSON.stringify({ error: err.message }))
          }
        }, 50)
      })().catch((err) => console.log('OPENED ' + JSON.stringify({ error: String(err) })))`
    },
    'OPENED '
  )

  const opened = JSON.parse(message!) as {
    options: { path: string; enabled: boolean; tabId: number }
    contexts: { contextType: string; tabId: number; documentUrl: string; windowId: number }[]
    targetTabId: number
  }
  expect(opened.options).toEqual({ tabId: opened.targetTabId, path: 'panel.html', enabled: true })
  expect(opened.contexts).toHaveLength(1)
  expect(opened.contexts[0].contextType).toBe('SIDE_PANEL')
  expect(opened.contexts[0].tabId).toBe(opened.targetTabId)
  expect(opened.contexts[0].documentUrl).toBe(`chrome-extension://${extensionId}/panel.html`)

  const panelPage = await pageWithUrl(`chrome-extension://${extensionId}/panel.html`)
  await expect(panelPage.getByRole('heading', { name: 'Assistant Panel' })).toBeVisible()
  await expect(panelPage.getByText('pong-from-sw')).toBeVisible()
  const ui = await sidebar()
  await expect(ui.getByText('Claude Side Panel')).toBeVisible()

  await panelPage.getByLabel('Draft').fill('keep-me-alive')

  const beforeSwitch = await state()
  expect(beforeSwitch.layout.sidePanel?.extensionId).toBe(extensionId)
  const firstTab = (await space()).today.find((item) => item.url.includes('/sp-first'))!
  const secondTab = (await space()).today.find((item) => item.url.includes('/sp-second'))!

  // Switching to another tab hides the tab-scoped panel without destroying its state.
  await ui.getByText(firstTab.title, { exact: true }).click()
  await expect.poll(async () => (await state()).layout.sidePanel).toBeUndefined()

  // Switching back restores the same live side panel document.
  await ui.getByText(secondTab.title, { exact: true }).click()
  await expect.poll(async () => (await state()).layout.sidePanel?.extensionId).toBe(extensionId)
  await expect(panelPage.getByLabel('Draft')).toHaveValue('keep-me-alive')

  // In-panel navigation to another permitted extension page survives layout updates (e.g., resizing).
  await panelPage.getByRole('link', { name: 'Details' }).click()
  await expect(panelPage.getByRole('heading', { name: 'Panel Details' })).toBeVisible()
  await dispatch({ type: 'settings', patch: { sidePanelWidth: 420 } })
  await expect.poll(async () => (await state()).settings.sidePanelWidth).toBe(420)
  await expect(panelPage.getByRole('heading', { name: 'Panel Details' })).toBeVisible()

  // Closing via the docked header button removes the panel and prevents an unsolicited background reopen.
  const profileId = await profileInFront()
  const reopenPromise = app.evaluate(
    (_electron, profile) =>
      new Promise<string>((resolve) => {
        const ses = (globalThis as any).arcBrowser.profiles.get(profile).session
        const onMessage = (_event: unknown, details: { message: string }) => {
          if (!details.message.startsWith('REOPEN ')) return
          ses.serviceWorkers.off('console-message', onMessage)
          resolve(details.message.slice('REOPEN '.length))
        }
        ses.serviceWorkers.on('console-message', onMessage)
      }),
    profileId
  )
  await ui.getByRole('button', { name: 'Close side panel' }).click()
  await expect.poll(async () => (await state()).layout.sidePanel).toBeUndefined()
  expect(JSON.parse(await reopenPromise).error).toMatch(/user gesture/i)
  expect((await state()).layout.sidePanel).toBeUndefined()
})

test('openPanelOnActionClick toggles the side panel on toolbar click, external links open in a tab, and uninstalling closes the panel', async () => {
  await openTab(`${base}/sp-action`)
  await pageWithUrl(`${base}/sp-action`)
  const profileId = await profileInFront()

  const { id: extensionId } = await loadExtension(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'Toggle Panel',
        version: '1.0',
        permissions: ['sidePanel'],
        action: { default_title: 'Toggle Panel' },
        side_panel: { default_path: 'panel.html' },
        background: { service_worker: 'bg.js' }
      },
      'panel.html': `<!doctype html><main><a href="${base}/opened-from-panel" target="_blank">Open docs</a></main>`,
      'bg.js': `;(async () => {
        const before = await chrome.sidePanel.getPanelBehavior()
        console.log('BEHAVIOR ' + JSON.stringify(before))
        if (!before.openPanelOnActionClick) await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
        console.log('READY ' + JSON.stringify(await chrome.sidePanel.getPanelBehavior()))
      })()`
    },
    'READY '
  )

  // Pin the extension so its toolbar button is directly clickable.
  await app.evaluate(
    (_electron, { profile, id }) => {
      ;(globalThis as any).arcBrowser.setExtensionPin(profile, id, true)
    },
    { profile: profileId, id: extensionId }
  )

  const ui = await sidebar()
  // electron-chrome-extensions' custom browser-action element exposes no accessible name attribute.
  const actionButton = ui.locator(`button[is="browser-action"][id="${extensionId}"]`)
  await expect(actionButton).toBeVisible()
  await actionButton.click()

  const panelPage = await pageWithUrl(`chrome-extension://${extensionId}/panel.html`)
  await expect(panelPage.getByRole('link', { name: 'Open docs' })).toBeVisible()
  await expect.poll(async () => (await state()).layout.sidePanel?.extensionId).toBe(extensionId)

  // Clicking an external _blank link opens a regular tab without navigating the side panel away.
  await panelPage.getByRole('link', { name: 'Open docs' }).click()
  const openedTab = await pageWithUrl(`${base}/opened-from-panel`)
  await expect(openedTab.getByRole('heading', { name: 'opened-from-panel' })).toBeVisible()

  // Switch back to the tab where the panel was opened and toggle closed via toolbar button.
  const actionTab = (await space()).today.find((item) => item.url.includes('/sp-action'))!
  await ui.getByText(actionTab.title, { exact: true }).click()
  await expect.poll(async () => (await state()).layout.sidePanel?.extensionId).toBe(extensionId)

  await actionButton.click()
  await expect.poll(async () => (await state()).layout.sidePanel).toBeUndefined()

  // Reopen, reload the extension, and verify persisted openPanelOnActionClick survives reload while closing the old view.
  await actionButton.click()
  await expect.poll(async () => (await state()).layout.sidePanel?.extensionId).toBe(extensionId)
  const behaviorAfterReload = await app.evaluate(
    async (_electron, { profile, id }) => {
      const ses = (globalThis as any).arcBrowser.profiles.get(profile).session
      const folder = ses.extensions.getExtension(id).path
      const heard = new Promise<string>((resolve) => {
        const onMessage = (_event: unknown, details: { message: string }) => {
          if (!details.message.startsWith('BEHAVIOR ')) return
          ses.serviceWorkers.off('console-message', onMessage)
          resolve(details.message.slice('BEHAVIOR '.length))
        }
        ses.serviceWorkers.on('console-message', onMessage)
      })
      ses.extensions.removeExtension(id)
      await ses.extensions.loadExtension(folder)
      return JSON.parse(await heard) as { openPanelOnActionClick: boolean }
    },
    { profile: profileId, id: extensionId }
  )
  expect(behaviorAfterReload).toEqual({ openPanelOnActionClick: true })
  await expect.poll(async () => (await state()).layout.sidePanel).toBeUndefined()
  await expect(actionButton).toBeVisible()
  await actionButton.click()
  await expect.poll(async () => (await state()).layout.sidePanel?.extensionId).toBe(extensionId)
  await app.evaluate(
    (_electron, { profile, id }) => {
      ;(globalThis as any).arcBrowser.profiles.get(profile).session.extensions.removeExtension(id)
    },
    { profile: profileId, id: extensionId }
  )
  await expect.poll(async () => (await state()).layout.sidePanel).toBeUndefined()
})

test('side panel enforces permission, user gesture, and origin boundaries and supports programmatic close', async () => {
  await openTab(`${base}/sp-sec`)
  const secPage = await pageWithUrl(`${base}/sp-sec`)

  const denied = await loadExtension(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'No SidePanel Permission',
        version: '1.0',
        permissions: ['tabs'],
        background: { service_worker: 'bg.js' }
      },
      'bg.js': `;(async () => {
        const tabs = await chrome.tabs.query({})
        try {
          await chrome.sidePanel.open({ tabId: tabs[0].id })
          console.log('CHECK ' + JSON.stringify({ error: '' }))
        } catch (err) {
          console.log('CHECK ' + JSON.stringify({ error: err.message }))
        }
      })()`
    },
    'CHECK '
  )
  expect(JSON.parse(denied.message!).error).toMatch(/sidePanel/i)

  const noGesture = await loadExtension(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'No Gesture Panel',
        version: '1.0',
        permissions: ['tabs', 'sidePanel'],
        side_panel: { default_path: 'panel.html' },
        background: { service_worker: 'bg.js' }
      },
      'panel.html': '<!doctype html><p>Blocked panel</p>',
      'bg.js': `;(async () => {
        const tabs = await chrome.tabs.query({})
        const target = tabs.find((tab) => tab.url?.includes('/sp-sec'))
        try {
          await chrome.sidePanel.open({ tabId: target.id })
          console.log('NOGESTURE ' + JSON.stringify({ error: '' }))
        } catch (err) {
          console.log('NOGESTURE ' + JSON.stringify({ error: err.message }))
        }
      })()`
    },
    'NOGESTURE '
  )
  expect(JSON.parse(noGesture.message!).error).toMatch(/user gesture/i)
  expect((await state()).layout.sidePanel).toBeUndefined()

  await secPage.getByRole('heading', { name: 'sp-sec' }).click()

  const checked = await loadExtension(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'Origin Guard Panel',
        version: '1.0',
        permissions: ['tabs', 'sidePanel'],
        side_panel: { default_path: 'panel.html' },
        background: { service_worker: 'bg.js' }
      },
      'panel.html': '<!doctype html><p>Safe panel</p>',
      'bg.js': `;(async () => {
        let externalPathError = ''
        try {
          await chrome.sidePanel.setOptions({ path: 'https://example.com/evil.html' })
        } catch (err) {
          externalPathError = err.message
        }
        const tabs = await chrome.tabs.query({})
        const target = tabs.find((tab) => tab.url?.includes('/sp-sec'))
        await chrome.sidePanel.open({ tabId: target.id })
        const openCount = (await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] })).length
        await chrome.sidePanel.close({ tabId: target.id })
        const closedCount = (await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] })).length
        console.log('SEC ' + JSON.stringify({ externalPathError, openCount, closedCount }))
      })()`
    },
    'SEC '
  )

  const parsed = JSON.parse(checked.message!) as { externalPathError: string; openCount: number; closedCount: number }
  expect(parsed.externalPathError).toMatch(/extension origin/i)
  expect(parsed.openCount).toBe(1)
  expect(parsed.closedCount).toBe(0)
  expect((await state()).layout.sidePanel).toBeUndefined()
})

test('side panel respects profile isolation, blocks unactivated window.open, and keeps embedded extension iframes out of chrome.sidePanel', async () => {
  await openTab(`${base}/sp-iso`)
  const isoPage = await pageWithUrl(`${base}/sp-iso`)
  await isoPage.getByRole('heading', { name: 'sp-iso' }).click()

  const { id: extensionId } = await loadExtension(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'Isolated Panel',
        version: '1.0',
        permissions: ['tabs', 'sidePanel'],
        side_panel: { default_path: 'panel.html' },
        web_accessible_resources: [{ resources: ['frame.html'], matches: ['<all_urls>'] }],
        background: { service_worker: 'bg.js' }
      },
      'panel.html': `<!doctype html><button id="activate">Activate</button><iframe src="${base}/iframe-opener"></iframe><script src="panel.js"></script>`,
      'panel.js': `window.open(${JSON.stringify(`${base}/unactivated-spam`)}, '_blank')`,
      'secret.html': '<!doctype html><p>Internal secret page</p>',
      'frame.html': '<!doctype html><div id="state">loading</div><script src="frame.js"></script>',
      'frame.js': `document.getElementById('state').textContent = typeof chrome?.sidePanel === 'undefined' ? 'blocked' : 'exposed'`,
      'bg.js': `;(async () => {
        const tabs = await chrome.tabs.query({})
        const target = tabs.find((tab) => tab.url?.includes('/sp-iso'))
        await chrome.sidePanel.open({ tabId: target.id })
        console.log('ISO_OPEN')
      })()`
    },
    'ISO_OPEN'
  )

  await expect.poll(async () => (await state()).layout.sidePanel?.extensionId).toBe(extensionId)
  const panelPage = await pageWithUrl(`chrome-extension://${extensionId}/panel.html`)
  await expect(panelPage.getByRole('button', { name: 'Activate' })).toBeVisible()

  // Unactivated window.open inside panel.js must not open a tab.
  expect((await space()).today.some((item) => item.url.includes('/unactivated-spam'))).toBe(false)

  // Real user click inside the panel sets activation; an embedded web iframe with noreferrer still cannot open internal extension pages.
  await panelPage.getByRole('button', { name: 'Activate' }).click()
  const iframe = panelPage.frameLocator('iframe')
  await expect(iframe.getByRole('heading', { name: 'iframe-opener' })).toBeVisible()
  await panelPage.frames()[1].evaluate((targetUrl) => {
    window.open(targetUrl, '_blank', 'noreferrer')
  }, `chrome-extension://${extensionId}/secret.html`)
  expect((await space()).today.some((item) => item.url.includes('/secret.html'))).toBe(false)

  // Embedded web_accessible_resources iframe inside a web page must not receive chrome.sidePanel.
  const webPage = await pageWithUrl(`${base}/sp-iso`)
  await webPage.evaluate((src) => {
    const frame = document.createElement('iframe')
    frame.src = src
    document.body.appendChild(frame)
  }, `chrome-extension://${extensionId}/frame.html`)
  await expect(webPage.frameLocator('iframe').getByText('blocked')).toBeVisible()

  // Switching to a space in another profile hides Profile 1's panel and blocks cross-profile tab opens even with fresh user activation.
  await panelPage.getByRole('button', { name: 'Activate' }).click()
  await dispatch({ type: 'createSpace', name: 'Work', emoji: '💼', color: '#4f46e5', profileId: 'new', profileName: 'Work' })
  await expect.poll(async () => (await state()).layout.sidePanel).toBeUndefined()
  await panelPage.evaluate((url) => window.open(url, '_blank'), `${base}/cross-profile-leak`)
  expect((await space()).today.some((item) => item.url.includes('/cross-profile-leak'))).toBe(false)
})
