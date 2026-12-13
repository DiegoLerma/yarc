// How an AI app acts on a page (features/agent.ts): input and a guard on the page's requests, all through the DevTools protocol, so it works on a tab no window shows.
import type { WebContents } from 'electron'
import { AGENT_KEYS } from '../../shared/agent'
import { centerOf, describeNodeIsSecret, holdDebugger, withDebugger } from './page-devtools'

const send = (wc: WebContents, method: string, params?: object) => wc.debugger.sendCommand(method, params)

/** An element by its ref, or a point in CSS pixels. */
type Target = number | { x: number; y: number }

/** Whether a click at `at` lands on the element (or inside it, or on its label) rather than on something drawn over or instead of it. */
export async function clickReaches(wc: WebContents, ref: number, at: { x: number; y: number }, avoidActivators = false): Promise<boolean> {
  let elementId: string | undefined
  let hitElementId: string | undefined
  try {
    const hit = (await send(wc, 'DOM.getNodeForLocation', { x: Math.round(at.x), y: Math.round(at.y) })) as { backendNodeId: number }
    const [element, hitElement] = await Promise.allSettled([ref, hit.backendNodeId].map((backendNodeId) => send(wc, 'DOM.resolveNode', { backendNodeId })))
    elementId = element.status === 'fulfilled' ? element.value?.object?.objectId : undefined
    hitElementId = hitElement.status === 'fulfilled' ? hitElement.value?.object?.objectId : undefined
    if (!elementId || !hitElementId) return false
    const { result } = await send(wc, 'Runtime.callFunctionOn', {
      objectId: elementId,
      functionDeclaration: `function (hit, avoid) {
        if (avoid) {
          const activator = 'button, a[href], input[type=submit i], input[type=button i], input[type=reset i], input[type=image i], input[type=checkbox i], input[type=radio i], input[type=file i], [role=button i], [role=link i]'
          if (hit.closest?.(activator)) return false
          const labelControl = hit.closest?.('label')?.control
          if (labelControl && (labelControl.matches?.(activator) || (labelControl !== this && !this.contains?.(labelControl)))) return false
        }
        return this === hit || this.contains(hit) || hit.closest?.('label')?.control === this
      }`,
      arguments: [{ objectId: hitElementId }, { value: avoidActivators }],
      returnByValue: true
    })
    return result.value === true
  } catch {
    return false
  } finally {
    if (elementId) await send(wc, 'Runtime.releaseObject', { objectId: elementId }).catch(() => {})
    if (hitElementId) await send(wc, 'Runtime.releaseObject', { objectId: hitElementId }).catch(() => {})
  }
}

async function clickHiddenChoice(wc: WebContents, ref: number): Promise<boolean> {
  try {
    const { object } = await send(wc, 'DOM.resolveNode', { backendNodeId: ref })
    const { result } = await send(wc, 'Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: "function () { return this.matches?.('input[type=radio], input[type=checkbox]') ? (this.click(), true) : false }",
      userGesture: true,
      returnByValue: true
    })
    return result.value === true
  } catch {
    return false
  }
}

export function clickAt(wc: WebContents, target: Target): Promise<void> {
  return withDebugger(wc, async () => {
    const at = typeof target === 'number' ? await centerOf(wc, target) : target
    // A page that draws its own radio buttons and checkboxes hides the real input, so a click at its spot lands elsewhere. Anything else gets the real click, covered or not.
    if (typeof target === 'number' && !(await clickReaches(wc, target, at)) && (await clickHiddenChoice(wc, target))) return
    for (const type of ['mousePressed', 'mouseReleased']) await send(wc, 'Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 })
  })
}

const DRAG_STEPS = 12

/** Pages that follow the pointer (sliders, sortable lists, a line drawn between two dots) need the moves in between, not just the two ends. */
export function dragBetween(wc: WebContents, from: Target, to: Target): Promise<void> {
  return withDebugger(wc, async () => {
    const start = typeof from === 'number' ? await centerOf(wc, from) : from
    const end = typeof to === 'number' ? await centerOf(wc, to) : to
    const mouse = (type: string, at: { x: number; y: number }, held: boolean) =>
      send(wc, 'Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: held || type === 'mouseReleased' ? 'left' : 'none', buttons: held ? 1 : 0, clickCount: 1 })
    await mouse('mouseMoved', start, false)
    await mouse('mousePressed', start, true)
    for (let step = 1; step <= DRAG_STEPS; step++) {
      await mouse('mouseMoved', { x: start.x + ((end.x - start.x) * step) / DRAG_STEPS, y: start.y + ((end.y - start.y) * step) / DRAG_STEPS }, true)
    }
    await mouse('mouseReleased', end, false)
  })
}

export function scrollBy(wc: WebContents, deltaY: number): Promise<void> {
  return withDebugger(wc, async () => {
    const { cssVisualViewport: view } = await send(wc, 'Page.getLayoutMetrics')
    await send(wc, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: view.clientWidth / 2, y: view.clientHeight / 2, deltaX: 0, deltaY })
  })
}

export function isSecretField(wc: WebContents, ref: number): Promise<boolean> {
  return withDebugger(wc, () => describeNodeIsSecret((method, params) => send(wc, method, params), { backendNodeId: ref }))
}

export async function dispatchNamedKey(wc: WebContents, key: keyof typeof AGENT_KEYS, beforeKeyUp?: () => Promise<void>): Promise<void> {
  const known = AGENT_KEYS[key]
  const named = { key: key === 'Space' ? ' ' : key, code: known.code, windowsVirtualKeyCode: known.keyCode, nativeVirtualKeyCode: known.keyCode }
  await send(wc, 'Input.dispatchKeyEvent', { type: known.text ? 'keyDown' : 'rawKeyDown', ...named, text: known.text })
  if (beforeKeyUp) await beforeKeyUp()
  await send(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', ...named })
}

export function pressKey(wc: WebContents, key: string): Promise<void> {
  if (!Object.hasOwn(AGENT_KEYS, key)) throw new Error(`Only these keys: ${Object.keys(AGENT_KEYS).join(', ')}.`)
  return withDebugger(wc, () => dispatchNamedKey(wc, key as keyof typeof AGENT_KEYS))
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
