// A Chrome Web Store with one extension, answered by the test's own server.
import { expect } from '@playwright/test'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { zipOf } from '../unit/zip-fixture.ts'
import { app, base, hits, serveDownload, serveDownloadInHalves, space } from './app'

const LETTERS_FOR_HEX = 'abcdefghijklmnop'
const publicKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' })
const idBytes = createHash('sha256').update(publicKey).digest().subarray(0, 16)
export const KEY = publicKey.toString('base64')
export const ID = [...idBytes.toString('hex')].map((digit) => LETTERS_FOR_HEX[parseInt(digit, 16)]).join('')

type Manifest = Record<string, unknown>

const manifest = (version: string, more: Manifest): Manifest => ({
  manifest_version: 3,
  name: 'Tab Tidy',
  version,
  update_url: 'https://clients2.google.com/service/update2/crx',
  background: { service_worker: 'background.js' },
  action: {},
  ...more
})

const files = (version: string, more: Manifest): Record<string, string> => ({
  'manifest.json': JSON.stringify(manifest(version, more)),
  'background.js': `chrome.runtime.onMessage.addListener((_question, _sender, answer) => answer('${version}'))`,
  'page.html': '<!doctype html><title>Tab Tidy</title><script src="page.js"></script>',
  'page.js': `chrome.runtime.sendMessage('which version?').then((background) => (document.title = 'Page ${version}, background ' + background))`
})

const varint = (value: number): number[] => (value < 128 ? [value] : [(value & 127) | 128, ...varint(value >>> 7)])
const field = (tag: number, bytes: Uint8Array): Buffer => Buffer.concat([Buffer.from([...varint((tag << 3) | 2), ...varint(bytes.length)]), bytes])

/** Chrome's package: a header that names the extension by its key, then a zip. */
function crx(version: string, more: Manifest): Buffer {
  const proof = Buffer.concat([field(1, publicKey), field(2, Buffer.from('no signature'))])
  const header = Buffer.concat([field(2, proof), field(10_000, field(1, idBytes))])
  const start = Buffer.alloc(12)
  start.write('Cr24')
  start.writeUInt32LE(3, 4)
  start.writeUInt32LE(header.length, 8)
  return Buffer.concat([start, header, zipOf(files(version, more))])
}

const crxName = (version: string): string => `${ID}-${version}.crx`

function announce(version: string): void {
  const updatecheck = { status: 'ok', urls: { url: [{ codebase: `https://clients2.googleusercontent.com/${crxName(version)}` }] }, manifest: { version, packages: { package: [{ name: crxName(version) }] } } }
  serveDownload('service/update2/json', `)]}'\n${JSON.stringify({ response: { app: [{ appid: ID, updatecheck }] } })}`)
}

/** The store's newest version from now on. */
export function publish(version: string, more: Manifest = {}): void {
  serveDownload(crxName(version), crx(version, more))
  announce(version)
}

/** Its download stops halfway until the test sends the rest. */
export function publishHalf(version: string, more: Manifest = {}): { sendTheRest: () => void } {
  announce(version)
  return serveDownloadInHalves(crxName(version), crx(version, more))
}

export const timesDownloaded = (version: string): number => hits.filter((path) => path === `/${crxName(version)}`).length

/** Installed earlier: it loads when the profile starts, with the first thing that needs it. */
export async function install(version: string, more: Manifest = {}): Promise<void> {
  const folder = join(await profileFolder(), 'Extensions', ID, `${version}_0`)
  mkdirSync(folder, { recursive: true })
  const withKey = JSON.stringify({ ...manifest(version, more), key: KEY })
  for (const [name, text] of Object.entries({ ...files(version, more), 'manifest.json': withKey })) writeFileSync(join(folder, name), text)
  await expectVersion(version)
}

export async function profileFolder(): Promise<string> {
  const { profileId } = await space()
  return app.evaluate((_electron, profile) => (globalThis as any).arcBrowser.profiles.dir(profile) as string, profileId)
}

/** What YARC does every few hours. */
export async function checkForUpdates(): Promise<void> {
  const { profileId } = await space()
  await app.evaluate(
    async (_electron, { profile, origin }) => {
      // The library keeps Node's fetch from before a test can replace it: only the server its connections go to can change.
      for (const name of ['undici.globalDispatcher.1', 'undici.globalDispatcher.2'].map(Symbol.for)) {
        const dispatcher = (globalThis as any)[name]
        const dispatch = (options: object, handler: object) => dispatcher.dispatch({ ...options, origin }, handler)
        if (dispatcher) Object.assign(globalThis, { [name]: new Proxy(dispatcher, { get: (target, key) => (key === 'dispatch' ? dispatch : Reflect.get(target, key)) }) })
      }
      const updates = await (globalThis as any).arcBrowser.extensions.byProfile.get(profile).updates
      await updates.check()
    },
    { profile: profileId, origin: base }
  )
}

export async function runningVersion(): Promise<string | undefined> {
  const { profileId } = await space()
  return app.evaluate(
    (_electron, { profile, id }) => (globalThis as any).arcBrowser.profiles.get(profile).session.extensions.getExtension(id)?.version as string | undefined,
    { profile: profileId, id: ID }
  )
}

export const expectVersion = (version: string | undefined, why = `version ${version} runs`) => expect.poll(runningVersion, why).toBe(version)
