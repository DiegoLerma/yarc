// The extension APIs password managers and blockers lean on, each checked in a small local extension: no Web Store, no accounts.
import { expect, test } from '@playwright/test'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { app, base, dispatch, extensionDir, inActiveTab, openTab, pageWithUrl, sidebar, space, state, useApp, userData } from './app'

useApp()

/** The id of the profile of the space in front, started, so an extension loaded now gets YARC's APIs. */
async function profileInFront(): Promise<string> {
  const { profileId } = await space()
  await app.evaluate((_electron, id) => void (globalThis as any).arcBrowser.profiles.get(id), profileId)
  return profileId
}

/** Loads an extension made of `files` and gives its id and the rest of the first line its service worker logs that starts with `prefix`. */
async function loadAndHear(files: Record<string, unknown>, prefix: string): Promise<{ id: string; message: string }> {
  const profileId = await profileInFront()
  return app.evaluate(
    async (_electron, { profile, dir, wanted }) => {
      const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
      const heard = new Promise<string>((resolve) =>
        profileSession.serviceWorkers.on('console-message', (_event: unknown, details: { message: string }) => details.message.startsWith(wanted) && resolve(details.message))
      )
      const { id } = await profileSession.extensions.loadExtension(dir)
      return { id: id as string, message: (await heard).slice(wanted.length) }
    },
    { profile: profileId, dir: extensionDir(files), wanted: prefix }
  )
}

/** Runs `body`, the body of an async function, in a new extension's service worker and gives what it returns. */
async function runInExtension(permissions: string[], body: string, files: Record<string, string> = {}): Promise<unknown> {
  const workerScript = `;(async () => { ${body} })().then((result) => console.log('RESULT ' + JSON.stringify(result)), (error) => console.log('RESULT ' + JSON.stringify({ error: String(error) })))`
  const manifest = { manifest_version: 3, name: 'everyday apis', version: '1.0', permissions, background: { service_worker: 'bg.js' } }
  return JSON.parse((await loadAndHear({ 'manifest.json': manifest, 'bg.js': workerScript, ...files }, 'RESULT ')).message)
}

/** A manifest key and the extension ID Chrome derives from it, so a native host can list the ID before the extension loads. */
function fixedId(): { key: string; id: string } {
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' })
  const id = [...createHash('sha256').update(key).digest('hex').slice(0, 32)].map((hexDigit) => String.fromCharCode(97 + parseInt(hexDigit, 16))).join('')
  return { key: key.toString('base64'), id }
}

/** Where the library looks for a host's manifest on macOS and Linux; Windows looks in the registry. */
function installHost(name: string, extensionId: string, script: string): void {
  const folder = join(userData, 'NativeMessagingHosts')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, `${name}.sh`), script)
  chmodSync(join(folder, `${name}.sh`), 0o755)
  // A path relative to the manifest, as 1Password's is on Windows.
  writeFileSync(join(folder, `${name}.json`), JSON.stringify({ name, description: 'e2e', path: `${name}.sh`, type: 'stdio', allowed_origins: [`chrome-extension://${extensionId}/`] }))
}

test('an extension’s alarm fires, its offscreen document answers its messages, and it can read the idle state, keep session storage and reach privacy settings', async () => {
  const { alarm, offscreen, idle, ...rest } = (await runInExtension(
    ['alarms', 'offscreen', 'idle', 'storage', 'privacy'],
    `const fired = new Promise((resolve) => chrome.alarms.onAlarm.addListener((alarm) => resolve(alarm.name)))
    await chrome.alarms.create('auto-lock', { delayInMinutes: 0.02 })
    const scheduled = (await chrome.alarms.get('auto-lock'))?.name
    await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['CLIPBOARD'], justification: 'copy a password' })
    const offscreen = await chrome.runtime.sendMessage({ ping: 'offscreen' })
    await chrome.storage.session.set({ unlocked: true })
    const session = (await chrome.storage.session.get('unlocked')).unlocked
    chrome.idle.setDetectionInterval(60)
    const idle = await chrome.idle.queryState(60)
    return { alarm: { scheduled, fired: await fired }, offscreen, session, idle, privacy: typeof chrome.privacy.services.passwordSavingEnabled.get }`,
    {
      'offscreen.html': '<!doctype html><script src="offscreen.js"></script>',
      'offscreen.js': `chrome.runtime.onMessage.addListener((message, _sender, reply) => {
        if (message.ping === 'offscreen') reply('pong, clipboard ' + typeof navigator.clipboard.writeText)
      })`
    }
  )) as { alarm: unknown; offscreen: unknown; idle: string }

  expect(alarm).toEqual({ scheduled: 'auto-lock', fired: 'auto-lock' })
  expect(offscreen).toBe('pong, clipboard function')
  // An unattended CI runner has had no input for a while, so it is idle or locked rather than active.
  expect(['active', 'idle', 'locked']).toContain(idle)
  expect(rest).toEqual({ session: true, privacy: 'function' })
})

test('an extension keeps files in its private storage, from its service worker and from a worker of its offscreen document', async () => {
  const saved = await runInExtension(
    ['offscreen'],
    `const root = await navigator.storage.getDirectory()
    await root.getFileHandle('settings.txt', { create: true })
    await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['WORKERS'], justification: 'a local database' })
    return { service: 'saved', offscreen: await chrome.runtime.sendMessage('save') }`,
    {
      'offscreen.html': '<!doctype html><script src="offscreen.js"></script>',
      'offscreen.js': `chrome.runtime.onMessage.addListener((_message, _sender, reply) => {
        const worker = new Worker('database.js')
        worker.onmessage = (event) => reply(event.data)
        worker.onerror = (event) => reply(event.message)
        return true
      })`,
      'database.js': `navigator.storage.getDirectory()
        .then((root) => root.getFileHandle('mail.db', { create: true }))
        .then((file) => file.createSyncAccessHandle())
        .then((handle) => { handle.write(new Uint8Array([1, 2, 3])); const size = handle.getSize(); handle.close(); postMessage(size) }, (error) => postMessage(error.name))`
    }
  )
  expect(saved).toEqual({ service: 'saved', offscreen: 3 })
})

test('a web page reads only the extension files the extension shares, by fetch, in a frame or by opening them', async () => {
  const profileId = await profileInFront()
  const id = await app.evaluate(
    async (_electron, { profile, dir }) => (await (globalThis as any).arcBrowser.profiles.get(profile).session.extensions.loadExtension(dir)).id as string,
    { profile: profileId, dir: extensionDir({
      'manifest.json': { manifest_version: 3, name: 'shares one file', version: '1.0', web_accessible_resources: [{ resources: ['shared.html'], matches: ['<all_urls>'] }] },
      'shared.html': '<!doctype html><body>shared</body>',
      'private.html': '<!doctype html><body>private</body>'
    }) }
  )
  await openTab('/a')
  const read = (name: string) => inActiveTab(`fetch('chrome-extension://${id}/${name}').then((answer) => answer.text(), () => 'refused')`)
  expect(await read('shared.html')).toContain('shared')
  expect(await read('private.html')).toBe('refused')
  await inActiveTab(`new Promise((loaded) => document.body.append(Object.assign(document.createElement('iframe'), { src: 'chrome-extension://${id}/private.html', onload: loaded })))`)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.activeTab().wc.mainFrame.frames[0].executeJavaScript('document.body?.innerText ?? ""'))).not.toContain('private')
  await inActiveTab(`location.href = 'chrome-extension://${id}/private.html'`)
  await expect.poll(() => app.evaluate(() => { const wc = (globalThis as any).arcBrowser.activeTab().wc; return !wc.isLoading() && wc.getURL() })).toContain('private.html')
  expect(await inActiveTab('document.body?.innerText ?? ""')).not.toContain('private')
})

test('a native messaging host found by a relative path gets and sends whole messages, however the pipe splits them', async () => {
  test.skip(process.platform === 'win32', 'Windows finds hosts in the registry')
  const { key, id } = fixedId()
  // Answers each message with a long UTF-8 echo: bigger than one pipe read, and longer in bytes than in characters.
  installHost(
    'org.yarc.echo_host',
    id,
    `#!/usr/bin/env node
let unread = Buffer.alloc(0)
process.stdin.on('data', (chunk) => {
  unread = Buffer.concat([unread, chunk])
  while (unread.length >= 4 && unread.length >= 4 + unread.readUInt32LE(0)) {
    const length = unread.readUInt32LE(0)
    const { text } = JSON.parse(unread.subarray(4, 4 + length).toString())
    unread = unread.subarray(4 + length)
    const reply = Buffer.from(JSON.stringify({ echo: text, filler: 'é'.repeat(200000) }))
    const header = Buffer.alloc(4)
    header.writeUInt32LE(reply.length)
    process.stdout.write(Buffer.concat([header, reply]))
  }
})
`
  )

  const result = await loadAndHear(
    {
      'manifest.json': { manifest_version: 3, name: 'echo host', version: '1.0', key, permissions: ['nativeMessaging'], background: { service_worker: 'bg.js' } },
      'bg.js': `;(async () => {
        const once = await chrome.runtime.sendNativeMessage('org.yarc.echo_host', { text: 'héllo ✓' })
        const port = chrome.runtime.connectNative('org.yarc.echo_host')
        const replies = []
        let localDisconnectFired = false
        port.onDisconnect.addListener(() => { localDisconnectFired = true })
        const both = new Promise((resolve) => port.onMessage.addListener((reply) => replies.push(reply.echo + ':' + reply.filler.length) === 2 && resolve()))
        port.postMessage({ text: 'first' })
        port.postMessage({ text: 'second' })
        await both
        port.disconnect()
        console.log('RESULT ' + JSON.stringify({ once: once.echo + ':' + once.filler.length, name: port.name, localDisconnectFired, replies }))
      })().catch((error) => console.log('RESULT ' + JSON.stringify({ error: String(error) })))`
    },
    'RESULT '
  )

  expect(result.id).toBe(id)
  expect(JSON.parse(result.message)).toEqual({ once: 'héllo ✓:200000', name: 'org.yarc.echo_host', localDisconnectFired: false, replies: ['first:200000', 'second:200000'] })
})

// electron-chrome-extensions wrote to a host's closed stdin with no error listener: an uncaught EPIPE crashed the app (#122).
test('an extension whose native messaging host stops reading gets a disconnect, and the app keeps running', async () => {
  test.skip(process.platform === 'win32', 'Windows finds hosts in the registry')
  const { key, id } = fixedId()
  installHost('org.yarc.closed_host', id, '#!/bin/sh\nexec 0<&-\nexec sleep 30\n')

  const heard = await loadAndHear(
    {
      'manifest.json': { manifest_version: 3, name: 'closed host', version: '1.0', key, permissions: ['nativeMessaging'], background: { service_worker: 'bg.js' } },
      'bg.js': `const port = chrome.runtime.connectNative('org.yarc.closed_host')
        const ping = setInterval(() => port.postMessage({ ping: true }), 100)
        port.onDisconnect.addListener(() => { clearInterval(ping); console.log('RESULT ' + JSON.stringify({ error: chrome.runtime.lastError?.message ?? null })) })`
    },
    'RESULT '
  )

  expect(heard.id).toBe(id)
  expect(JSON.parse(heard.message)).toEqual({ error: 'Native host has exited.' })
  expect(readFileSync(join(userData, 'logs', 'main.log'), 'utf8')).not.toContain('EPIPE')
  expect((await state()).spaces.length).toBeGreaterThan(0)
})

test('missing, disallowed and exiting native hosts report errors instead of hanging, and reloading or unloading an extension stops its host', async () => {
  test.skip(process.platform === 'win32', 'Windows finds hosts in the registry')
  const { key, id } = fixedId()
  const workerPidFile = join(userData, 'worker-host.pid')
  const pagePidFile = join(userData, 'page-host.pid')
  installHost('org.yarc.exiting_host', id, '#!/bin/sh\nexit 0\n')
  installHost('org.yarc.worker_host', id, `#!/bin/sh\necho $$ > ${JSON.stringify(workerPidFile)}\nexec sleep 30\n`)
  installHost('org.yarc.page_host', id, `#!/bin/sh\necho $$ > ${JSON.stringify(pagePidFile)}\nexec sleep 30\n`)
  const hostFolder = join(userData, 'NativeMessagingHosts')
  writeFileSync(
    join(hostFolder, 'org.yarc.forbidden_host.json'),
    JSON.stringify({ name: 'org.yarc.forbidden_host', description: 'e2e', path: 'org.yarc.exiting_host.sh', type: 'stdio', allowed_origins: ['chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/'] })
  )

  const readPid = (file: string): number => {
    try {
      const pid = Number(readFileSync(file, 'utf8').trim())
      return Number.isInteger(pid) && pid > 0 ? pid : 0
    } catch {
      return 0
    }
  }
  const isAlive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  const result = await loadAndHear(
    {
      'manifest.json': { manifest_version: 3, name: 'native lifecycle', version: '1.0', key, permissions: ['nativeMessaging'], background: { service_worker: 'bg.js' } },
      'page.html': '<!doctype html><title>native page</title><script src="page.js"></script>',
      'page.js': `if (!location.search.includes('done')) {
        const port = chrome.runtime.connectNative('org.yarc.page_host')
        port.postMessage({ ping: true })
      }`,
      'bg.js': `;(async () => {
        const messageError = (hostName) => chrome.runtime.sendNativeMessage(hostName, {}).then(() => 'unexpected', (error) => error.message)
        const missing = await messageError('org.yarc.missing_host')
        const traversal = await messageError('../escape')
        const forbidden = await messageError('org.yarc.forbidden_host')
        const exited = await messageError('org.yarc.exiting_host')
        const connectMissing = await new Promise((resolve) => {
          const port = chrome.runtime.connectNative('org.yarc.missing_host')
          port.onDisconnect.addListener(() => resolve(chrome.runtime.lastError?.message ?? null))
        })
        const clearedAfterDisconnect = chrome.runtime.lastError ?? null
        const live = chrome.runtime.connectNative('org.yarc.worker_host')
        live.postMessage({ ping: true })
        console.log('RESULT ' + JSON.stringify({ missing, traversal, forbidden, exited, connectMissing, clearedAfterDisconnect }))
      })().catch((error) => console.log('RESULT ' + JSON.stringify({ error: String(error) })))`
    },
    'RESULT '
  )

  expect(result.id).toBe(id)
  expect(JSON.parse(result.message)).toEqual({
    missing: 'Specified native messaging host not found.',
    traversal: 'Specified native messaging host not found.',
    forbidden: 'Access to the specified native messaging host is forbidden.',
    exited: 'Native host has exited.',
    connectMissing: 'Specified native messaging host not found.',
    clearedAfterDisconnect: null
  })

  await expect.poll(() => readPid(workerPidFile)).toBeGreaterThan(0)
  const workerHostPid = readPid(workerPidFile)

  await openTab(`chrome-extension://${id}/page.html`)
  const extPage = await pageWithUrl(`chrome-extension://${id}/page.html`)
  await expect.poll(() => readPid(pagePidFile)).toBeGreaterThan(0)
  const pageHostPid = readPid(pagePidFile)

  await extPage.goto(`chrome-extension://${id}/page.html?done=1`)
  await expect.poll(() => isAlive(pageHostPid)).toBe(false)

  const profileId = await profileInFront()
  await app.evaluate(
    (_electron, { profile, extensionId }) => {
      ;(globalThis as any).arcBrowser.profiles.get(profile).session.extensions.removeExtension(extensionId)
    },
    { profile: profileId, extensionId: id }
  )

  await expect.poll(() => isAlive(workerHostPid)).toBe(false)
})

test('on Linux, an extension finds a native host registered under the user’s Chromium config folder', async () => {
  test.skip(process.platform !== 'linux', 'Linux only: Chromium XDG native messaging paths')
  const { key, id } = fixedId()
  const xdgConfig = join(userData, 'xdg-config')
  const chromiumHosts = join(xdgConfig, 'chromium', 'NativeMessagingHosts')
  mkdirSync(chromiumHosts, { recursive: true })
  const scriptPath = join(chromiumHosts, 'org.yarc.xdg_host.sh')
  writeFileSync(
    scriptPath,
    `#!/usr/bin/env node
let unread = Buffer.alloc(0)
process.stdin.on('data', (chunk) => {
  unread = Buffer.concat([unread, chunk])
  if (unread.length < 4) return
  const length = unread.readUInt32LE(0)
  if (unread.length < 4 + length) return
  const incoming = JSON.parse(unread.subarray(4, 4 + length).toString())
  const reply = Buffer.from(JSON.stringify({ pong: incoming.ping }))
  const header = Buffer.alloc(4)
  header.writeUInt32LE(reply.length)
  process.stdout.write(Buffer.concat([header, reply]))
})
`
  )
  chmodSync(scriptPath, 0o755)
  writeFileSync(
    join(chromiumHosts, 'org.yarc.xdg_host.json'),
    JSON.stringify({ name: 'org.yarc.xdg_host', description: 'e2e', path: scriptPath, type: 'stdio', allowed_origins: [`chrome-extension://${id}/`] })
  )

  await app.evaluate((_electron, configHome) => {
    process.env.XDG_CONFIG_HOME = configHome
  }, xdgConfig)

  const result = await loadAndHear(
    {
      'manifest.json': { manifest_version: 3, name: 'xdg native host', version: '1.0', key, permissions: ['nativeMessaging'], background: { service_worker: 'bg.js' } },
      'bg.js': `;(async () => {
        const reply = await chrome.runtime.sendNativeMessage('org.yarc.xdg_host', { ping: 'chromium' })
        console.log('RESULT ' + JSON.stringify(reply))
      })().catch((error) => console.log('RESULT ' + JSON.stringify({ error: String(error) })))`
    },
    'RESULT '
  )

  expect(result.id).toBe(id)
  expect(JSON.parse(result.message)).toEqual({ pong: 'chromium' })
})

test('chrome.identity resolves OAuth redirects, rejects without permission, and lets close shortcut cancel interactive sign-in', async () => {
  const nonInteractive = (await runInExtension(
    ['identity'],
    `const redirect = chrome.identity.getRedirectURL('cb')
    const url = ${JSON.stringify(base)} + '/oauth-redirect?to=' + encodeURIComponent(redirect + '?code=ok&state=xyz')
    const landed = await chrome.identity.launchWebAuthFlow({ url, interactive: false })
    let blockedError = ''
    try {
      await chrome.identity.launchWebAuthFlow({ url: ${JSON.stringify(base)} + '/auth-login', interactive: false })
    } catch (err) {
      blockedError = err.message
    }
    return { redirect, landed, blockedError }`
  )) as { redirect: string; landed: string; blockedError: string }

  expect(nonInteractive.redirect).toMatch(/^https:\/\/[a-p]{32}\.chromiumapp\.org\/cb$/)
  expect(nonInteractive.landed).toBe(`${nonInteractive.redirect}?code=ok&state=xyz`)
  expect(nonInteractive.blockedError).toContain('User interaction required')

  const denied = (await runInExtension(
    [],
    `try {
      await chrome.identity.launchWebAuthFlow({ url: ${JSON.stringify(base)} + '/auth-login', interactive: false })
      return { ok: true }
    } catch (err) {
      return { error: err.message }
    }`
  )) as { error?: string }
  expect(denied.error).toContain('"identity"')

  const popupCancelPromise = runInExtension(
    ['identity'],
    `try {
      await chrome.identity.launchWebAuthFlow({ url: ${JSON.stringify(base)} + '/auth-interactive', interactive: true })
      return { ok: true }
    } catch (err) {
      return { error: err.message }
    }`
  )
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) => {
        const authWin = BrowserWindow.getAllWindows().find((win) => !win.isDestroyed() && win.webContents.getURL().includes('/auth-interactive'))
        if (!authWin || authWin.webContents.isLoading()) return false
        const mod = process.platform === 'darwin' ? 'meta' : 'control'
        authWin.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'W', modifiers: [mod] })
        return true
      })
    )
    .toBe(true)

  const cancelled = (await popupCancelPromise) as { error?: string }
  expect(cancelled.error).toContain('did not approve access')
})

test('chrome.identity works from top-level extension pages with callback lastError, and stays hidden from web-embedded extension subframes', async () => {
  const profileId = await profileInFront()
  const dir = extensionDir({
    'manifest.json': {
      manifest_version: 3,
      name: 'identity page test',
      version: '1.0',
      permissions: ['identity'],
      web_accessible_resources: [{ resources: ['frame.html', 'frame.js'], matches: ['<all_urls>'] }]
    },
    'page.html': '<!doctype html><script src="page.js"></script>',
    'page.js': `;(async () => {
      const redirect = chrome.identity.getRedirectURL('done')
      const url = ${JSON.stringify(base)} + '/oauth-redirect?to=' + encodeURIComponent(redirect + '?token=top')
      const landed = await chrome.identity.launchWebAuthFlow({ url, interactive: false })
      const callbackError = await new Promise((resolve) => {
        chrome.identity.launchWebAuthFlow({ url: 'http://example.com/nope', interactive: false }, (result) => {
          resolve({ result: result ?? null, lastError: chrome.runtime.lastError?.message ?? '' })
        })
      })
      document.title = JSON.stringify({ landed, callbackError, cleared: chrome.runtime.lastError ?? null })
    })()`,
    'frame.html': '<!doctype html><script src="frame.js"></script>',
    'frame.js': `window.parent.postMessage({ hasIdentity: typeof chrome !== 'undefined' && typeof chrome.identity !== 'undefined' }, '*')`
  })
  const extensionId = await app.evaluate(
    async (_electron, { profile, folder }) => {
      const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
      const loaded = await profileSession.extensions.loadExtension(folder)
      return loaded.id as string
    },
    { profile: profileId, folder: dir }
  )

  await openTab(`chrome-extension://${extensionId}/page.html`)
  const extPage = await pageWithUrl(`chrome-extension://${extensionId}/page.html`)
  await expect.poll(() => extPage.title()).toContain('?token=top"')
  const pageResult = JSON.parse(await extPage.title()) as {
    landed: string
    callbackError: { result: null; lastError: string }
    cleared: null
  }
  expect(pageResult.landed).toBe(`https://${extensionId}.chromiumapp.org/done?token=top`)
  expect(pageResult.callbackError.result).toBeNull()
  expect(pageResult.callbackError.lastError).toContain('Invalid authorization URL')
  expect(pageResult.cleared).toBeNull()

  await openTab(`${base}/embed-host`)
  const hostPage = await pageWithUrl(`${base}/embed-host`)
  const subframeResult = await hostPage.evaluate(
    (iframeUrl) =>
      new Promise<{ hasIdentity: boolean }>((resolve) => {
        window.addEventListener('message', (event) => resolve(event.data), { once: true })
        const frame = document.createElement('iframe')
        frame.src = iframeUrl
        document.body.appendChild(frame)
      }),
    `chrome-extension://${extensionId}/frame.html`
  )
  expect(subframeResult).toEqual({ hasIdentity: false })
})

test('an extension that subscribes to push messages at startup keeps running and hears Chromium’s answers without Google’s push service', async () => {
  const withPush = await runInExtension(
    ['gcm'],
    `chrome.gcm.onMessage.addListener(() => {})
    const lastErrorOf = (start) => new Promise((resolve) => start(() => resolve(chrome.runtime.lastError?.message)))
    return {
      listening: chrome.gcm.onMessage.hasListeners(),
      register: await lastErrorOf((done) => chrome.gcm.register(['1'], done)),
      token: await lastErrorOf((done) => chrome.instanceID.getToken({ authorizedEntity: '1', scope: 'GCM' }, done)),
      tokenPromise: await chrome.instanceID.getToken({ authorizedEntity: '1', scope: 'GCM' }).catch((error) => error.message),
      lastErrorAfter: chrome.runtime.lastError ?? null,
      sent: await (async () => {
        const message = { destinationId: '1', messageId: 'm1', data: {} }
        const first = chrome.gcm.send(message)
        message.messageId = 'm2'
        return [await first, await chrome.gcm.send(message)]
      })()
    }`
  )
  expect(withPush).toEqual({
    listening: true,
    register: 'Server error occurred.',
    token: 'Instance ID is currently disabled.',
    tokenPromise: 'Instance ID is currently disabled.',
    lastErrorAfter: null,
    sent: ['m1', 'm2']
  })
  expect(await runInExtension([], `return [typeof chrome.gcm, typeof chrome.instanceID]`)).toEqual(['undefined', 'undefined'])
  const mayAskForPush = JSON.stringify({ manifest_version: 3, name: 'may ask for push', version: '1.0', optional_permissions: ['gcm'], background: { service_worker: 'bg.js' } })
  expect(await runInExtension([], `return typeof chrome.gcm.register`, { 'manifest.json': mayAskForPush })).toBe('function')
})

test('regular site popups still allow opening about:blank child windows', async () => {
  await openTab(`${base}/popup-opener`)
  const opener = await pageWithUrl(`${base}/popup-opener`)
  await opener.evaluate((url) => {
    const button = document.createElement('button')
    button.textContent = 'Open'
    button.addEventListener('click', () => {
      window.open(url, 'auth', 'width=400,height=400')
    })
    document.body.prepend(button)
  }, `${base}/popup-parent`)
  await opener.getByRole('button', { name: 'Open' }).click()

  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) => {
        const popup = BrowserWindow.getAllWindows().find((win) => !win.isDestroyed() && win.webContents.getURL().includes('/popup-parent'))
        if (!popup || popup.webContents.isLoading()) return false
        void popup.webContents.executeJavaScript(`window.open('', 'blankChild', 'width=300,height=300') !== null`)
        return true
      })
    )
    .toBe(true)

  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) => {
        const blankChild = BrowserWindow.getAllWindows().find((win) => !win.isDestroyed() && win.webContents.getURL() === 'about:blank')
        if (!blankChild) return false
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed() && (win.webContents.getURL() === 'about:blank' || win.webContents.getURL().includes('/popup-parent'))) {
            win.close()
          }
        }
        return true
      })
    )
    .toBe(true)
})

test('an extension can capture the visible tab with all-sites access, hits the capture quota, and is rejected with a single host', async () => {
  await openTab(`${base}/capture-target`)
  await pageWithUrl(`${base}/capture-target`)

  const { id, message } = await loadAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'capture all urls',
        version: '1.0',
        permissions: ['tabs'],
        host_permissions: ['<all_urls>'],
        background: { service_worker: 'bg.js' }
      },
      'bg.js': `;(async () => {
        let formatError = ''
        try {
          await chrome.tabs.captureVisibleTab({ format: 'webp' })
        } catch (err) {
          formatError = err.message
        }
        const results = await Promise.allSettled([
          chrome.tabs.captureVisibleTab({ format: 'png' }, undefined),
          chrome.tabs.captureVisibleTab({ format: 'jpeg', quality: 80 }),
          chrome.tabs.captureVisibleTab({ format: 'png' })
        ])
        const prefixes = results.filter((entry) => entry.status === 'fulfilled').map((entry) => entry.value.slice(0, 22))
        const errors = results.filter((entry) => entry.status === 'rejected').map((entry) => entry.reason.message)
        console.log('RESULT ' + JSON.stringify({
          maxPerSecond: chrome.tabs.MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND,
          prefixes,
          errors,
          formatError
        }))
      })().catch((err) => console.log('RESULT ' + JSON.stringify({ error: String(err) })))`
    },
    'RESULT '
  )
  expect(id).toMatch(/^[a-p]{32}$/)
  expect(JSON.parse(message)).toEqual({
    maxPerSecond: 2,
    prefixes: ['data:image/png;base64,', 'data:image/jpeg;base64'],
    errors: ['This request exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.'],
    formatError: 'Invalid capture format: webp.'
  })

  const narrowHost = await loadAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'capture narrow host',
        version: '1.0',
        permissions: ['tabs'],
        host_permissions: ['http://127.0.0.1/*'],
        background: { service_worker: 'bg.js' }
      },
      'bg.js': `;(async () => {
        try {
          await chrome.tabs.captureVisibleTab({ format: 'png' })
          console.log('RESULT ' + JSON.stringify({ ok: true }))
        } catch (err) {
          console.log('RESULT ' + JSON.stringify({ error: err.message }))
        }
      })()`
    },
    'RESULT '
  )
  expect(JSON.parse(narrowHost.message)).toEqual({
    error: 'Either the "<all_urls>" or "activeTab" permission is required.'
  })
})

test('clicking an extension button grants temporary activeTab capture, openPopup does not, and navigating revokes it', async () => {
  await openTab(`${base}/capture-active-a`)
  const targetPage = await pageWithUrl(`${base}/capture-active-a`)
  const profileId = await profileInFront()

  const before = await loadAndHear(
    {
      'manifest.json': {
        manifest_version: 3,
        name: 'capture activeTab',
        version: '1.0',
        permissions: ['activeTab'],
        action: { default_title: 'Capture Active' },
        background: { service_worker: 'bg.js' }
      },
      'bg.js': `let phase = 'before'
        ;(async () => {
          let beforeError = ''
          try {
            await chrome.tabs.captureVisibleTab({ format: 'png' })
          } catch (err) {
            beforeError = err.message
          }
          try {
            await chrome.action.openPopup()
          } catch {}
          let afterOpenPopupError = ''
          try {
            await chrome.tabs.captureVisibleTab({ format: 'png' })
          } catch (err) {
            afterOpenPopupError = err.message
          }
          console.log('BEFORE ' + JSON.stringify({ beforeError, afterOpenPopupError }))
        })()
        chrome.action.onClicked.addListener(async () => {
          const data = await chrome.tabs.captureVisibleTab({ format: 'png' })
          phase = 'after-click'
          console.log('AFTER_CLICK ' + JSON.stringify({ prefix: data.slice(0, 22) }))
        })
        chrome.tabs.onUpdated.addListener(async (_tabId, info) => {
          if (phase !== 'after-click' || info.status !== 'complete') return
          phase = 'done'
          try {
            await chrome.tabs.captureVisibleTab({ format: 'png' })
            console.log('AFTER_NAV ' + JSON.stringify({ ok: true }))
          } catch (err) {
            console.log('AFTER_NAV ' + JSON.stringify({ error: err.message }))
          }
        })`
    },
    'BEFORE '
  )
  expect(JSON.parse(before.message)).toEqual({
    beforeError: 'Either the "<all_urls>" or "activeTab" permission is required.',
    afterOpenPopupError: 'Either the "<all_urls>" or "activeTab" permission is required.'
  })

  const afterClickPromise = app.evaluate(
    (_electron, profile) =>
      new Promise<string>((resolve) => {
        const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
        profileSession.serviceWorkers.on('console-message', (_event: unknown, details: { message: string }) => {
          if (details.message.startsWith('AFTER_CLICK ')) resolve(details.message.slice('AFTER_CLICK '.length))
        })
      }),
    profileId
  )
  const afterNavPromise = app.evaluate(
    (_electron, profile) =>
      new Promise<string>((resolve) => {
        const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
        profileSession.serviceWorkers.on('console-message', (_event: unknown, details: { message: string }) => {
          if (details.message.startsWith('AFTER_NAV ')) resolve(details.message.slice('AFTER_NAV '.length))
        })
      }),
    profileId
  )

  await app.evaluate(
    (_electron, { profile, id }) => {
      ;(globalThis as any).arcBrowser.setExtensionPin(profile, id, true)
    },
    { profile: profileId, id: before.id }
  )

  const ui = await sidebar()
  const actionButton = ui.locator(`button[is="browser-action"][id="${before.id}"]`)
  await expect(actionButton).toBeVisible()
  await actionButton.click()

  expect(JSON.parse(await afterClickPromise)).toEqual({ prefix: 'data:image/png;base64,' })

  await targetPage.goto(`${base}/capture-active-b`)
  expect(JSON.parse(await afterNavPromise)).toEqual({
    error: 'Either the "<all_urls>" or "activeTab" permission is required.'
  })
})

test('extensions can group tabs, update and query tabGroups, receive group and tab update events, and use callbacks', async () => {
  await openTab(`${base}/group-a`)
  await pageWithUrl(`${base}/group-a`)
  await openTab(`${base}/group-b`)
  await pageWithUrl(`${base}/group-b`)

  const result = (await runInExtension(
    ['tabs', 'tabGroups'],
    `const events = []
    class GroupsAtStartup {
      static colors = [chrome.tabGroups.Color.BLUE, chrome.tabGroups.Color.ORANGE]
    }
    const tabGroupUpdates = []
    const removed = new Promise((resolve) => {
      chrome.tabGroups.onRemoved.addListener((group) => {
        events.push({ kind: 'removed', id: group.id, title: group.title })
        resolve(group)
      })
    })
    chrome.tabGroups.onCreated.addListener((group) => events.push({ kind: 'created', id: group.id, color: group.color }))
    chrome.tabGroups.onUpdated.addListener((group) => events.push({ kind: 'updated', id: group.id, title: group.title, color: group.color }))
    chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
      if ('groupId' in changeInfo) tabGroupUpdates.push({ tabId, groupId: changeInfo.groupId })
    })
    const tabs = await chrome.tabs.query({})
    const targetIds = tabs.filter((tab) => tab.url?.includes('/group-')).map((tab) => tab.id)
    const groupId = await chrome.tabs.group({ tabIds: [targetIds[0]] })
    await chrome.tabs.group({ tabIds: [targetIds[1]], groupId })
    const fetched = await chrome.tabGroups.get(groupId)
    const updated = await chrome.tabGroups.update(groupId, { title: 'Claude', color: chrome.tabGroups.Color.ORANGE, collapsed: false })
    const queriedGroups = await chrome.tabGroups.query({ title: 'Claude', color: 'orange' })
    const groupedTabs = await chrome.tabs.query({ groupId })
    const callbackError = await new Promise((resolve) => {
      chrome.tabGroups.get(999999, () => resolve(chrome.runtime.lastError?.message ?? ''))
    })
    await chrome.tabs.ungroup(targetIds[0])
    const afterUngroup = await chrome.tabs.get(targetIds[0])
    await chrome.tabs.remove(targetIds[1])
    await removed
    return {
      tabIdNone: chrome.tabs.TAB_ID_NONE,
      groupIdNone: chrome.tabGroups.TAB_GROUP_ID_NONE,
      orange: GroupsAtStartup.colors[1],
      fetchedId: fetched.id,
      updated: { title: updated.title, color: updated.color, collapsed: updated.collapsed },
      queriedCount: queriedGroups.length,
      groupedCount: groupedTabs.length,
      allCarryGroupId: groupedTabs.every((tab) => tab.groupId === groupId),
      ungroupedId: afterUngroup.groupId,
      callbackError,
      tabGroupUpdateCount: tabGroupUpdates.length,
      events
    }`
  )) as {
    tabIdNone: number
    groupIdNone: number
    orange: string
    fetchedId: number
    updated: { title: string; color: string; collapsed: boolean }
    queriedCount: number
    groupedCount: number
    allCarryGroupId: boolean
    ungroupedId: number
    callbackError: string
    tabGroupUpdateCount: number
    events: { kind: string; title?: string; color?: string }[]
  }

  expect(result.tabIdNone).toBe(-1)
  expect(result.groupIdNone).toBe(-1)
  expect(result.orange).toBe('orange')
  expect(result.fetchedId).toBeGreaterThan(0)
  expect(result.updated).toEqual({ title: 'Claude', color: 'orange', collapsed: false })
  expect(result.queriedCount).toBe(1)
  expect(result.groupedCount).toBe(2)
  expect(result.allCarryGroupId).toBe(true)
  expect(result.ungroupedId).toBe(-1)
  expect(result.callbackError).toMatch(/No group with id/)
  expect(result.tabGroupUpdateCount).toBeGreaterThanOrEqual(2)
  expect(result.events.some((event) => event.kind === 'created')).toBe(true)
  expect(result.events.some((event) => event.kind === 'updated' && event.title === 'Claude' && event.color === 'orange')).toBe(true)
  expect(result.events.some((event) => event.kind === 'removed' && event.title === 'Claude')).toBe(true)
})

test('top-level extension pages can call chrome.tabGroups over frame IPC', async () => {
  await openTab(`${base}/page-group`)
  await pageWithUrl(`${base}/page-group`)
  const profileId = await profileInFront()
  const extensionId = await app.evaluate(
    async (_electron, { profile, dir }) => {
      const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
      return (await profileSession.extensions.loadExtension(dir)).id as string
    },
    {
      profile: profileId,
      dir: extensionDir({
        'manifest.json': { manifest_version: 3, name: 'page apis', version: '1.0', permissions: ['tabs', 'tabGroups'] },
        'page.html': '<!doctype html><div id="out">pending</div><script src="page.js"></script>',
        'page.js': `;(async () => {
          const tabs = await chrome.tabs.query({})
          const target = tabs.find((tab) => tab.url?.includes('/page-group'))
          const groupId = await chrome.tabs.group({ tabIds: [target.id] })
          const group = await chrome.tabGroups.update(groupId, { title: 'FromPage', color: chrome.tabGroups.Color.BLUE })
          document.getElementById('out').textContent = group.title + ':' + group.color
        })()`
      })
    }
  )

  await openTab(`chrome-extension://${extensionId}/page.html`)
  const extensionPage = await pageWithUrl(`chrome-extension://${extensionId}/page.html`)
  await expect(extensionPage.getByText('FromPage:blue')).toBeVisible()
})

test('an extension without tabGroups cannot use the group bridge', async () => {
  expect(await runInExtension(['tabs'], 'return [typeof chrome.tabGroups, typeof chrome.tabs.group]')).toEqual(['undefined', 'undefined'])
})

test('a group request with an unknown tab leaves all existing memberships alone', async () => {
  await openTab(`${base}/group-valid`)
  await pageWithUrl(`${base}/group-valid`)
  expect(await runInExtension(['tabs', 'tabGroups'], `
    const tab = (await chrome.tabs.query({})).find(tab => tab.url.endsWith('/group-valid'))
    const groupId = await chrome.tabs.group({ tabIds: tab.id })
    try { await chrome.tabs.ungroup([tab.id, 99999999]) } catch {
      return (await chrome.tabs.get(tab.id)).groupId === groupId
    }
    return false
  `)).toBe(true)
})

test('moving the last grouped tab to a Blank Window clears its group and keeps the tab live', async () => {
  await openTab('/stay')
  const moving = await openTab('/move-group')
  await pageWithUrl('/move-group')
  const permissions = ['tabs', 'tabGroups']
  const grouped = (await runInExtension(
    permissions,
    `const tab = (await chrome.tabs.query({})).find(tab => tab.url.endsWith('/move-group'))
    const groupId = await chrome.tabs.group({ tabIds: tab.id })
    return { id: tab.id, windowId: tab.windowId, groupId }`
  )) as { id: number; windowId: number; groupId: number }
  expect(grouped.groupId).toBeGreaterThan(0)

  await dispatch({ type: 'moveToBlankWindow', id: moving })
  const result = await runInExtension(
    permissions,
    `const tab = await chrome.tabs.get(${grouped.id})
    const groups = await chrome.tabGroups.query({})
    return { moved: tab.windowId !== ${grouped.windowId}, groupId: tab.groupId, groups }`
  )
  expect(result).toEqual({ moved: true, groupId: -1, groups: [] })
})
