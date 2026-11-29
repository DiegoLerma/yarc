// The extension APIs password managers and blockers lean on, each checked in a small local extension: no Web Store, no accounts.
import { expect, test } from '@playwright/test'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { app, extensionDir, useApp, userData } from './app'

useApp()

/** Loads the extension and resolves with the first line its service worker logs that starts with `prefix`. */
const loadAndHear = (dir: string, prefix: string) =>
  app.evaluate(
    async (_electron, { extDir, wanted }) => {
      const browser = (globalThis as any).arcBrowser
      const ses = browser.profiles.get(browser.store.activeSpace.profileId).session
      const heard = new Promise<string>((resolve) =>
        ses.serviceWorkers.on('console-message', (_event: unknown, details: { message: string }) => details.message.startsWith(wanted) && resolve(details.message))
      )
      const ext = await ses.extensions.loadExtension(extDir)
      const message = await heard
      ses.extensions.removeExtension(ext.id)
      return { id: ext.id as string, message: message.slice(wanted.length) }
    },
    { extDir: dir, wanted: prefix }
  )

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

test('an extension’s alarms fire, its offscreen document answers, and idle, session storage and privacy settings respond', async () => {
  const dir = extensionDir({
    'manifest.json': {
      manifest_version: 3,
      name: 'everyday apis',
      version: '1.0',
      permissions: ['alarms', 'offscreen', 'idle', 'storage', 'privacy'],
      background: { service_worker: 'bg.js' }
    },
    'bg.js': `const fired = new Promise((resolve) => chrome.alarms.onAlarm.addListener((alarm) => resolve(alarm.name)))
      ;(async () => {
        await chrome.alarms.create('auto-lock', { delayInMinutes: 0.02 })
        const scheduled = (await chrome.alarms.get('auto-lock'))?.name
        await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['CLIPBOARD'], justification: 'copy a password' })
        const offscreen = await chrome.runtime.sendMessage({ ping: 'offscreen' })
        await chrome.storage.session.set({ unlocked: true })
        const session = (await chrome.storage.session.get('unlocked')).unlocked
        chrome.idle.setDetectionInterval(60)
        const idle = await chrome.idle.queryState(60)
        const privacy = typeof chrome.privacy.services.passwordSavingEnabled.get
        console.log('RESULT ' + JSON.stringify({ scheduled, offscreen, session, idle, privacy, fired: await fired }))
      })().catch((error) => console.log('RESULT ' + JSON.stringify({ error: String(error) })))`,
    'offscreen.html': '<!doctype html><script src="offscreen.js"></script>',
    'offscreen.js': `chrome.runtime.onMessage.addListener((message, _sender, reply) => {
      if (message.ping === 'offscreen') reply('pong, clipboard ' + typeof navigator.clipboard.writeText)
    })`
  })
  const { message } = await loadAndHear(dir, 'RESULT ')
  const { idle, ...rest } = JSON.parse(message)
  // An unattended CI runner has had no input for a while, so it is idle or locked rather than active.
  expect(['active', 'idle', 'locked']).toContain(idle)
  expect(rest).toEqual({ scheduled: 'auto-lock', offscreen: 'pong, clipboard function', session: true, privacy: 'function', fired: 'auto-lock' })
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
  const dir = extensionDir({
    'manifest.json': { manifest_version: 3, name: 'echo host', version: '1.0', key, permissions: ['nativeMessaging'], background: { service_worker: 'bg.js' } },
    'bg.js': `;(async () => {
        const once = await chrome.runtime.sendNativeMessage('org.yarc.echo_host', { text: 'héllo ✓' })
        const port = chrome.runtime.connectNative('org.yarc.echo_host')
        const replies = []
        const both = new Promise((resolve) => port.onMessage.addListener((reply) => replies.push(reply.echo + ':' + reply.filler.length) === 2 && resolve()))
        port.postMessage({ text: 'first' })
        port.postMessage({ text: 'second' })
        await both
        port.disconnect()
        console.log('RESULT ' + JSON.stringify({ once: once.echo + ':' + once.filler.length, replies }))
      })().catch((error) => console.log('RESULT ' + JSON.stringify({ error: String(error) })))`
  })
  const result = await loadAndHear(dir, 'RESULT ')
  expect(result.id).toBe(id)
  expect(JSON.parse(result.message)).toEqual({ once: 'héllo ✓:200000', replies: ['first:200000', 'second:200000'] })
})

test('an extension whose native messaging host stops reading gets a disconnect, and the app keeps running', async () => {
  test.skip(process.platform === 'win32', 'Windows finds hosts in the registry')
  const { key, id } = fixedId()
  installHost('org.yarc.closed_host', id, '#!/bin/sh\nexec 0<&-\nsleep 30\n')
  const dir = extensionDir({
    'manifest.json': { manifest_version: 3, name: 'closed host', version: '1.0', key, permissions: ['nativeMessaging'], background: { service_worker: 'bg.js' } },
    'bg.js': `const port = chrome.runtime.connectNative('org.yarc.closed_host')
      const ping = setInterval(() => port.postMessage({ ping: true }), 100)
      port.onDisconnect.addListener(() => { clearInterval(ping); console.log('native host disconnected') })`
  })
  expect((await loadAndHear(dir, 'native host disconnected')).id).toBe(id)
  expect(readFileSync(join(userData, 'logs', 'main.log'), 'utf8')).not.toContain('EPIPE')
})
