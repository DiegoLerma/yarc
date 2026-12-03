// The assistant's API keys: one file per provider in app data, readable only by the user, each kept with the server it was given for.
import { app } from 'electron'
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { modelEndpoint, type AssistantProvider } from '../../shared/assistant'

interface SavedKey {
  server: string
  key: string
}

const saved = new Map<AssistantProvider, SavedKey | undefined>()

const keyFile = (provider: AssistantProvider): string => join(app.getPath('userData'), `assistant-key-${provider}`)

function serverOf(provider: AssistantProvider, baseUrl: string): string {
  const endpoint = modelEndpoint(provider, baseUrl)
  return endpoint ? new URL(endpoint).origin : ''
}

function savedKey(provider: AssistantProvider): SavedKey | undefined {
  if (!saved.has(provider)) {
    const file = keyFile(provider)
    const [server = '', key = ''] = existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []
    saved.set(provider, server && key.trim() ? { server, key: key.trim() } : undefined)
  }
  return saved.get(provider)
}

/** A key goes only to the server it was saved for, never to a server named later. */
export function modelKey(provider: AssistantProvider, baseUrl: string): string {
  const entry = savedKey(provider)
  return entry && entry.server === serverOf(provider, baseUrl) ? entry.key : ''
}

export const hasModelKey = (provider: AssistantProvider, baseUrl: string): boolean => !!modelKey(provider, baseUrl)

/** An empty key removes the saved one. */
export function saveModelKey(provider: AssistantProvider, baseUrl: string, key: string): void {
  const file = keyFile(provider)
  const server = serverOf(provider, baseUrl)
  if (!key.trim() || !server) {
    rmSync(file, { force: true })
    return void saved.set(provider, undefined)
  }
  writeFileSync(file, `${server}\n${key.trim()}`, { mode: 0o600 })
  chmodSync(file, 0o600)
  saved.set(provider, { server, key: key.trim() })
}
