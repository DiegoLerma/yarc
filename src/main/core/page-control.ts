// How an AI app acts on a page (features/agent.ts): input and a guard on the page's requests, all through the DevTools protocol, so it works on a tab no window shows.
import type { WebContents } from 'electron'
import { AGENT_KEYS } from '../../shared/agent'
import { describeNodeIsSecret, holdDebugger, liveNodeIsSecret, placeOf, withDebugger } from './page-devtools'
import { documentUrl, knownFrameSessions, nodeAt, prepareFrames, sendTo, type PageNode, type Point, type Send } from './page-frames'

const send = (wc: WebContents, method: string, params?: object, sessionId?: string) => wc.debugger.sendCommand(method, params, sessionId)

/** An element by its ref, or a point in CSS pixels. */
type Target = number | Point

/** Whether a click at `at`, in the viewport of the element's frame, lands on the element (or inside it, or on its label) rather than on something drawn over or instead of it. */
async function clickReaches(node: PageNode, at: Point): Promise<boolean> {
  try {
    const hit = (await node.send('DOM.getNodeForLocation', { x: Math.round(at.x), y: Math.round(at.y) })) as { backendNodeId: number }
    const [element, hitElement] = await Promise.all([node.backendNodeId, hit.backendNodeId].map((backendNodeId) => node.send('DOM.resolveNode', { backendNodeId })))
    const { result } = await node.send('Runtime.callFunctionOn', {
      objectId: element.object.objectId,
      functionDeclaration: "function (hit) { return this === hit || this.contains(hit) || hit.closest?.('label')?.control === this }",
      arguments: [{ objectId: hitElement.object.objectId }],
      returnByValue: true
    })
    return result.value === true
  } catch {
    return false
  }
}

async function clickHiddenChoice(node: PageNode): Promise<boolean> {
  try {
    const { object } = await node.send('DOM.resolveNode', { backendNodeId: node.backendNodeId })
    const { result } = await node.send('Runtime.callFunctionOn', {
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

async function pressAt(mouse: Send, at: Point): Promise<void> {
  for (const type of ['mousePressed', 'mouseReleased']) await mouse('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 })
}

interface Placed {
  inFrame: Point
  inPage: Point
  node?: PageNode
}

async function placed(wc: WebContents, target: Target): Promise<Placed> {
  if (typeof target !== 'number') return { inFrame: target, inPage: target }
  const node = await nodeAt(wc, target)
  return { ...(await placeOf(wc, node)), node }
}

export function clickAt(wc: WebContents, target: Target): Promise<void> {
  return withDebugger(wc, async () => {
    if (typeof target !== 'number') return pressAt(sendTo(wc), target)
    const node = await nodeAt(wc, target)
    const place = await placeOf(wc, node)
    // A page that draws its own radio buttons and checkboxes hides the real input, so a click at its spot lands elsewhere. Anything else gets the real click, covered or not.
    if (!(await clickReaches(node, place.inFrame)) && (await clickHiddenChoice(node))) return
    // Chromium sends the page's mouse events to a frame of another site by where it last drew that frame, which just after a scroll is elsewhere: the frame's own session takes them where they are meant.
    await pressAt(node.send, place.inFrame)
  })
}

const DRAG_STEPS = 12

/** Pages that follow the pointer (sliders, sortable lists, a line drawn between two dots) need the moves in between, not just the two ends. */
export function dragBetween(wc: WebContents, from: Target, to: Target): Promise<void> {
  return withDebugger(wc, async () => {
    const first = await placed(wc, from)
    const last = await placed(wc, to)
    // Within one frame of another site the frame's own session takes the drag, like a click; any other drag goes through the page.
    const frame = first.node?.frame && first.node.frame === last.node?.frame ? first.node : undefined
    const [start, end] = frame ? [first.inFrame, last.inFrame] : [first.inPage, last.inPage]
    const sendMouse = frame?.send ?? sendTo(wc)
    const mouse = (type: string, at: Point, held: boolean) =>
      sendMouse('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: held || type === 'mouseReleased' ? 'left' : 'none', buttons: held ? 1 : 0, clickCount: 1 })
    await mouse('mouseMoved', start, false)
    await mouse('mousePressed', start, true)
    for (let step = 1; step <= DRAG_STEPS; step++) await mouse('mouseMoved', { x: start.x + ((end.x - start.x) * step) / DRAG_STEPS, y: start.y + ((end.y - start.y) * step) / DRAG_STEPS }, true)
    await mouse('mouseReleased', end, false)
  })
}

export function scrollBy(wc: WebContents, deltaY: number): Promise<void> {
  return withDebugger(wc, async () => {
    const { cssVisualViewport: view } = await send(wc, 'Page.getLayoutMetrics')
    await send(wc, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: view.clientWidth / 2, y: view.clientHeight / 2, deltaX: 0, deltaY })
  })
}

/** For a password, card or secret-named field: the address of the document it is in, which for a frame of another site is not the page's. Undefined for any other field. */
export function secretFieldUrl(wc: WebContents, ref: number): Promise<string | undefined> {
  return withDebugger(wc, async () => {
    const node = await nodeAt(wc, ref)
    const secret = (await describeNodeIsSecret(node.send, { backendNodeId: node.backendNodeId })) || (await liveNodeIsSecret(node.send, node.backendNodeId))
    return secret ? documentUrl(wc, node.frame) : undefined
  })
}

export function typeInto(wc: WebContents, ref: number, text: string): Promise<void> {
  return withDebugger(wc, async () => {
    const node = await nodeAt(wc, ref)
    await node.send('DOM.getDocument', { depth: 0 })
    await node.send('DOM.focus', { backendNodeId: node.backendNodeId })
    await node.send('Input.insertText', { text })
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

/** Holds each request of the page and of its frames until `decide` answers; false fails it. True only once interception is on; calls at the same time share one setup. */
export function guardRequests(wc: WebContents, decide: (request: GuardedRequest) => Promise<boolean>): Promise<boolean> {
  if (guards.has(wc)) return Promise.resolve(true)
  const pending = installing.get(wc) ?? install(wc, decide).finally(() => installing.delete(wc))
  installing.set(wc, pending)
  return pending
}

const EVERY_REQUEST = { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }

interface PausedRequest {
  requestId: string
  /** Of the frame that asked, when it runs in another process than the page: its requests pause on its own session. */
  sessionId?: string
}

async function install(wc: WebContents, decide: (request: GuardedRequest) => Promise<boolean>): Promise<boolean> {
  const release = holdDebugger(wc)
  if (!release) return false
  const undecided = new Set<PausedRequest>()
  const fail = (paused: PausedRequest) => send(wc, 'Fetch.failRequest', { requestId: paused.requestId, errorReason: 'BlockedByClient' }, paused.sessionId)
  const onMessage = (_event: unknown, method: string, params: { requestId: string; request: { url: string; method: string }; resourceType: string }, sessionId?: string) => {
    if (method !== 'Fetch.requestPaused') return
    const paused = { requestId: params.requestId, sessionId: sessionId || undefined }
    undecided.add(paused)
    void decide({ url: params.request.url, method: params.request.method, navigation: params.resourceType === 'Document', canCarryData: CARRIERS.includes(params.resourceType) })
      .catch(() => false)
      .then((allowed) => {
        if (!undecided.delete(paused)) return
        return allowed ? send(wc, 'Fetch.continueRequest', { requestId: paused.requestId }, paused.sessionId) : fail(paused)
      })
      .catch(() => {})
  }
  let forgetNewFrames = (): void => {}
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
    if (!wc.isDestroyed()) for (const paused of undecided) void fail(paused).catch(() => {})
    undecided.clear()
    if (!wc.isDestroyed()) for (const sessionId of [undefined, ...knownFrameSessions(wc).map((frame) => frame.sessionId)]) void send(wc, 'Fetch.disable', undefined, sessionId).catch(() => {})
    // Last: it can end the frames' sessions, and a request still paused on one that ends goes on.
    forgetNewFrames()
    release()
  }
  try {
    await send(wc, 'Fetch.enable', EVERY_REQUEST)
    // A frame of another site asks from its own process, which the page's session doesn't hear.
    forgetNewFrames = await prepareFrames(wc, (frame) => send(wc, 'Fetch.enable', EVERY_REQUEST, frame.sessionId))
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
