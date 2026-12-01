// How an AI app acts on a page (features/agent.ts): input and a guard on the page's requests, all through the DevTools protocol, so it works on a tab no window shows.
import type { WebContents } from 'electron'
import { AGENT_KEYS } from '../../shared/agent'
import { attributeOf, centerOf, holdDebugger, withDebugger } from './page-devtools'

const send = (wc: WebContents, method: string, params?: object) => wc.debugger.sendCommand(method, params)

export function clickAt(wc: WebContents, target: number | { x: number; y: number }): Promise<void> {
  return withDebugger(wc, async () => {
    const at = typeof target === 'number' ? await centerOf(wc, target) : target
    for (const type of ['mousePressed', 'mouseReleased']) await send(wc, 'Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 })
  })
}

export function scrollBy(wc: WebContents, deltaY: number): Promise<void> {
  return withDebugger(wc, async () => {
    const { cssVisualViewport: view } = await send(wc, 'Page.getLayoutMetrics')
    await send(wc, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: view.clientWidth / 2, y: view.clientHeight / 2, deltaX: 0, deltaY })
  })
}

export function isSecretField(wc: WebContents, ref: number): Promise<boolean> {
  return withDebugger(wc, async () => {
    await send(wc, 'DOM.getDocument', { depth: 0 })
    const { node } = (await send(wc, 'DOM.describeNode', { backendNodeId: ref })) as { node: { attributes?: string[] } }
    const value = (name: string) => attributeOf(node.attributes, name).toLowerCase()
    // A field token can follow a section, shipping or billing token: "billing cc-number".
    const tokens = value('autocomplete').split(/\s+/)
    return value('type') === 'password' || tokens.some((token) => /^cc-|^(current|new)-password$|^one-time-code$/.test(token))
  })
}

export function typeInto(wc: WebContents, ref: number, text: string): Promise<void> {
  return withDebugger(wc, async () => {
    await send(wc, 'DOM.getDocument', { depth: 0 })
    await send(wc, 'DOM.focus', { backendNodeId: ref })
    await send(wc, 'Input.insertText', { text })
  })
}

export function pressKey(wc: WebContents, key: string): Promise<void> {
  const known = Object.hasOwn(AGENT_KEYS, key) ? AGENT_KEYS[key] : undefined
  if (!known) throw new Error(`Only these keys: ${Object.keys(AGENT_KEYS).join(', ')}.`)
  const named = { key: key === 'Space' ? ' ' : key, code: known.code, windowsVirtualKeyCode: known.keyCode, nativeVirtualKeyCode: known.keyCode }
  return withDebugger(wc, async () => {
    await send(wc, 'Input.dispatchKeyEvent', { type: known.text ? 'keyDown' : 'rawKeyDown', ...named, text: known.text })
    await send(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', ...named })
  })
}

export interface GuardedRequest {
  url: string
  method: string
  navigation: boolean
  /** Only a page or a script's request can carry what the app typed; pings, images and styles are let through. */
  canCarryData: boolean
}

const CARRIERS = ['Document', 'XHR', 'Fetch', 'Other']

const guards = new WeakMap<WebContents, () => void>()

const installing = new WeakMap<WebContents, Promise<boolean>>()

/** Holds each request of the page until `decide` answers; false fails it. True only once interception is on; calls at the same time share one setup. */
export function guardRequests(wc: WebContents, decide: (request: GuardedRequest) => Promise<boolean>): Promise<boolean> {
  if (guards.has(wc)) return Promise.resolve(true)
  const pending = installing.get(wc) ?? install(wc, decide).finally(() => installing.delete(wc))
  installing.set(wc, pending)
  return pending
}

async function install(wc: WebContents, decide: (request: GuardedRequest) => Promise<boolean>): Promise<boolean> {
  const release = holdDebugger(wc)
  if (!release) return false
  const undecided = new Set<string>()
  const fail = (requestId: string) => send(wc, 'Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
  const onMessage = (_event: unknown, method: string, params: { requestId: string; request: { url: string; method: string }; resourceType: string }) => {
    if (method !== 'Fetch.requestPaused') return
    undecided.add(params.requestId)
    void decide({ url: params.request.url, method: params.request.method, navigation: params.resourceType === 'Document', canCarryData: CARRIERS.includes(params.resourceType) })
      .catch(() => false)
      .then((allowed) => {
        if (!undecided.delete(params.requestId)) return
        return allowed ? send(wc, 'Fetch.continueRequest', { requestId: params.requestId }) : fail(params.requestId)
      })
      .catch(() => {})
  }
  const stop = () => {
    guards.delete(wc)
    wc.debugger.removeListener('message', onMessage)
    wc.debugger.removeListener('detach', stop)
  }
  wc.debugger.on('message', onMessage)
  wc.debugger.on('detach', stop)
  // Fetch.disable lets every paused request go on, so the ones still waiting for an answer are failed first.
  const lift = () => {
    stop()
    if (!wc.isDestroyed()) for (const requestId of undecided) void fail(requestId).catch(() => {})
    undecided.clear()
    if (!wc.isDestroyed()) void send(wc, 'Fetch.disable').catch(() => {})
    release()
  }
  try {
    await send(wc, 'Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
  } catch {
    lift()
    return false
  }
  if (!wc.debugger.isAttached()) {
    lift()
    return false
  }
  guards.set(wc, lift)
  return true
}

export function unguard(wc: WebContents): void {
  guards.get(wc)?.()
}

export const isGuarded = (wc: WebContents): boolean => guards.has(wc)
