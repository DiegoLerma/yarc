// What YARC and attached chrome.debugger extensions ask of a page through the DevTools protocol.
import { WebContentsView, type WebContents } from 'electron'
import { setTimeout as sleep } from 'node:timers/promises'
import { axSecretCandidates, domAttribute, nodeHasSecretAttributes, nodeHasUnexpandedChildren, nodeNeedsDeepSecretCheck, type AgentPick, type AxNode, type DescribedDomNode } from '../../shared/agent'
import { LIVE_SECRET_PREAMBLE, SECRET_DESCENDANT_SELECTOR } from '../../shared/agent-secrets'
import { logError } from './log'
import { nodeAt, pointInPage, treeWithFrames, useFrames, type PageNode, type Point } from './page-frames'
import { zapTargetAt } from './page-scripts'

/** Past this many CSS pixels a screenshot outgrows the GPU's largest texture. */
const MAX_PAGE_HEIGHT = 12000
const PICTURE_ATTEMPTS = 50
const ASK_AGAIN_MS = 100

async function screenshot(wc: WebContents, area: { clip: object; captureBeyondViewport?: boolean }): Promise<Buffer> {
  const { data } = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png', ...area })
  return Buffer.from(data, 'base64')
}

async function whenDrawn<Picture>(wc: WebContents, takePicture: () => Promise<Picture>): Promise<Picture> {
  const stop = new AbortController()
  const stopped = new Promise<never>((_resolve, reject) => stop.signal.addEventListener('abort', () => reject(stop.signal.reason)))
  const pageLeft = () => stop.abort(new Error('The page went away before its picture was taken.'))
  wc.once('did-navigate', pageLeft)
  wc.once('render-process-gone', pageLeft)
  try {
    return await Promise.race([askUntilNotRefused(takePicture, stop.signal), stopped])
  } finally {
    wc.off('did-navigate', pageLeft)
    wc.off('render-process-gone', pageLeft)
    stop.abort()
  }
}

/** Chromium refuses a picture of the first page after a start until it has drawn. */
async function askUntilNotRefused<Picture>(takePicture: () => Promise<Picture>, signal: AbortSignal): Promise<Picture> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await takePicture()
    } catch (err) {
      if (attempt === PICTURE_ATTEMPTS || !String(err).includes('Unable to capture screenshot')) throw err
      await sleep(ASK_AGAIN_MS, undefined, { signal })
    }
  }
}

/** `capturePage` only sees what's on screen; DevTools' protocol lays the whole page out for one shot. */
export function wholePage(wc: WebContents): Promise<{ png: Buffer; width: number; height: number } | undefined> {
  const takePicture = async () => {
    const { cssContentSize: content } = await wc.debugger.sendCommand('Page.getLayoutMetrics')
    const width = Math.ceil(content.width)
    const height = Math.min(Math.ceil(content.height), MAX_PAGE_HEIGHT)
    const clip = { x: 0, y: 0, width, height, scale: 1 }
    const png = await screenshot(wc, { clip, captureBeyondViewport: true })
    const zoom = wc.getZoomFactor()
    return { png, width: Math.round(width * zoom), height: Math.round(height * zoom) }
  }
  return withDebugger(wc, () => whenDrawn(wc, takePicture)).catch((err) => {
    logError('canvas: whole page', err)
    return undefined
  })
}

/** Calls sharing the debugger they attached: the last one to finish detaches it, so an overlapping call isn't cut off. */
const borrowers = new WeakMap<WebContents, number>()

interface ExternalDebuggerSession {
  ownerId: string
  messageListener: (_event: Electron.Event, method: string, params: Record<string, unknown>) => void
  onDetach: (reason: string) => void
}

export interface PendingSyntheticInput {
  inputTypes: ReadonlySet<string>
}

const MOUSE_DOWN_EVENTS = new Set(['mouseDown'])
const MOUSE_UP_EVENTS = new Set(['mouseUp'])
const KEY_DOWN_EVENTS = new Set(['rawKeyDown', 'keyDown'])

/** An extension attached via chrome.debugger; exclusive per tab and yielded to native DevTools. */
const externalOwners = new WeakMap<WebContents, ExternalDebuggerSession>()
/** Per-command expected input events for in-flight external Input.* commands, consumed one-for-one so real user input is not dropped. */
const syntheticInputs = new WeakMap<WebContents, Set<PendingSyntheticInput>>()

// Chromium skips `before-input-event` for DevTools key events, so only `input-event` activation needs suppression.
export function pendingSyntheticInputFor(method: string, params?: Record<string, unknown>): PendingSyntheticInput | undefined {
  const type = typeof params?.type === 'string' ? params.type : undefined
  if (method === 'Input.dispatchMouseEvent') {
    if (type === 'mousePressed') return { inputTypes: MOUSE_DOWN_EVENTS }
    if (type === 'mouseReleased') return { inputTypes: MOUSE_UP_EVENTS }
    return undefined
  }
  if (method === 'Input.dispatchKeyEvent') {
    return type === 'rawKeyDown' || type === 'keyDown' ? { inputTypes: KEY_DOWN_EVENTS } : undefined
  }
  return undefined
}

export function consumeExternalDebuggerInputEvent(wc: WebContents, input: Pick<Electron.InputEvent, 'type'>): boolean {
  const pending = syntheticInputs.get(wc)
  if (!pending) return false
  for (const entry of pending) {
    if (entry.inputTypes.has(input.type)) {
      pending.delete(entry)
      if (pending.size === 0) syntheticInputs.delete(wc)
      return true
    }
  }
  return false
}

export async function withDebugger<T>(wc: WebContents, ask: () => Promise<T>): Promise<T> {
  if (externalOwners.has(wc)) throw new Error('Another debugger is attached to this tab.')
  const release = holdDebugger(wc)
  const doneWithFrames = useFrames(wc)
  try {
    return await ask()
  } finally {
    release?.()
    doneWithFrames()
  }
}

/** Undefined when DevTools or an extension debugger has the debugger; the release is a no-op once taken, so it cannot cut off a later hold. */
export function holdDebugger(wc: WebContents): (() => void) | undefined {
  if (externalOwners.has(wc)) return undefined
  if (!borrowers.has(wc) && wc.debugger.isAttached()) return undefined
  if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
  forgetHoldsOnDetach(wc)
  borrowers.set(wc, (borrowers.get(wc) ?? 0) + 1)
  const attachment = detaches.get(wc) ?? 0
  let released = false
  return () => {
    if (released || (detaches.get(wc) ?? 0) !== attachment) return
    released = true
    releaseDebugger(wc)
  }
}

/** Its site's service worker answers none of the page's requests until the release, so they all go through the session. */
export function skipServiceWorker(wc: WebContents): () => void {
  const releaseHold = holdDebugger(wc)
  if (!releaseHold) return () => {}
  const send = (method: string, params?: object) => void wc.debugger.sendCommand(method, params).catch(() => {})
  send('Network.enable')
  send('Network.setBypassServiceWorker', { bypass: true })
  return () => {
    if (!wc.isDestroyed() && wc.debugger.isAttached()) {
      send('Network.setBypassServiceWorker', { bypass: false })
      send('Network.disable')
    }
    releaseHold()
  }
}

const detachWatched = new WeakSet<WebContents>()
const detaches = new WeakMap<WebContents, number>()

// Opening DevTools takes the debugger from YARC or an attached extension: every hold on it ends there.
function forgetHoldsOnDetach(wc: WebContents): void {
  if (detachWatched.has(wc)) return
  detachWatched.add(wc)
  wc.debugger.on('detach', (_event, reason) => {
    borrowers.delete(wc)
    schemeHeld.delete(wc)
    detaches.set(wc, (detaches.get(wc) ?? 0) + 1)
    const external = externalOwners.get(wc)
    if (external) {
      externalOwners.delete(wc)
      if (!wc.isDestroyed()) wc.debugger.off('message', external.messageListener)
      external.onDetach(reason)
    }
  })
  // Electron's DevTools can open without emitting debugger 'detach'; yield to DevTools explicitly as Chrome does.
  wc.on('devtools-opened', () => {
    const external = externalOwners.get(wc)
    if (external) detachExternalDebugger(wc, external.ownerId, 'replaced_with_devtools')
  })
}

export function attachExternalDebugger(
  wc: WebContents,
  ownerId: string,
  protocolVersion: string,
  onEvent: (method: string, params: Record<string, unknown>) => void,
  onDetach: (reason: string) => void
): void {
  if (wc.isDestroyed()) throw new Error('Target tab is closed.')
  if (externalOwners.has(wc) || wc.isDevToolsOpened()) {
    throw new Error('Another debugger is already attached to the tab.')
  }
  const releasedScheme = schemeHeld.has(wc) && borrowers.get(wc) === 1
  if (releasedScheme) {
    schemeHeld.get(wc)?.()
    schemeHeld.delete(wc)
  }
  try {
    if (wc.debugger.isAttached()) {
      throw new Error('Another debugger is already attached to the tab.')
    }
    wc.debugger.attach(protocolVersion)
  } catch (err) {
    if (releasedScheme && !wc.isDestroyed()) sendScheme(wc, wantedScheme.get(wc))
    throw err
  }
  forgetHoldsOnDetach(wc)
  const messageListener = (_event: Electron.Event, method: string, params: Record<string, unknown>) => onEvent(method, params)
  wc.debugger.on('message', messageListener)
  externalOwners.set(wc, { ownerId, messageListener, onDetach })
}

export async function sendExternalDebuggerCommand(
  wc: WebContents,
  ownerId: string,
  method: string,
  params?: Record<string, unknown>
): Promise<unknown> {
  if (wc.isDestroyed() || externalOwners.get(wc)?.ownerId !== ownerId) {
    throw new Error('Debugger is not attached to the tab.')
  }
  const pending = pendingSyntheticInputFor(method, params)
  let bucket: Set<PendingSyntheticInput> | undefined
  if (pending) {
    bucket = syntheticInputs.get(wc)
    if (!bucket) {
      bucket = new Set()
      syntheticInputs.set(wc, bucket)
    }
    bucket.add(pending)
  }
  try {
    return await wc.debugger.sendCommand(method, params)
  } finally {
    if (pending && bucket) {
      bucket.delete(pending)
      if (bucket.size === 0 && syntheticInputs.get(wc) === bucket) syntheticInputs.delete(wc)
    }
  }
}

export function detachExternalDebugger(wc: WebContents, ownerId: string, notifyReason?: string): boolean {
  const external = externalOwners.get(wc)
  if (!external || external.ownerId !== ownerId) return false
  externalOwners.delete(wc)
  if (!wc.isDestroyed()) {
    wc.debugger.off('message', external.messageListener)
    if (wc.debugger.isAttached() && !borrowers.has(wc)) wc.debugger.detach()
    if (!wc.isDevToolsOpened()) sendScheme(wc, wantedScheme.get(wc))
  }
  if (notifyReason !== undefined) external.onDetach(notifyReason)
  return true
}

function releaseDebugger(wc: WebContents): void {
  if (!borrowers.has(wc)) return
  const left = borrowers.get(wc)! - 1
  if (left) return void borrowers.set(wc, left)
  borrowers.delete(wc)
  if (!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach()
}

/** The middle of a node in CSS pixels, scrolled into view first: in its own frame's viewport and in the page's. Call inside `withDebugger`. */
export async function placeOf(wc: WebContents, node: PageNode): Promise<{ inFrame: Point; inPage: Point }> {
  await node.send('DOM.getDocument', { depth: 0 })
  await node.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: node.backendNodeId })
  const { quads } = (await node.send('DOM.getContentQuads', { backendNodeId: node.backendNodeId })) as { quads: number[][] }
  const quad = quads[0]
  if (!quad) throw new Error(`ref ${node.ref} isn't on the page any more, or takes no space. Read the page again.`)
  const inFrame = { x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4, y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4 }
  return { inFrame, inPage: await pointInPage(wc, node.frame, inFrame) }
}

/** The middle of an element in the page's CSS pixels, scrolled into view first. Call inside `withDebugger`. */
export const centerOf = async (wc: WebContents, ref: number): Promise<Point> => (await placeOf(wc, await nodeAt(wc, ref))).inPage

export interface InspectedNode {
  tag: string
  id: string
  classes: string
  background: string
  color: string
}

export interface ElementState {
  /** In a frame inside the page, where no Bend reaches. */
  framed?: boolean
  href?: string
  value?: string
  checked?: boolean | 'mixed'
  disabled?: boolean
  placeholder?: string
}

/** True when `target` or any pierced shadow/descendant subtree is marked as password, payment, OTP, or a secret-named control (fails closed on CDP errors or truncated subtrees). */
export async function describeNodeIsSecret(
  send: (method: string, params?: object) => Promise<unknown>,
  target: { backendNodeId: number } | { objectId: string }
): Promise<boolean> {
  try {
    const initial = (await send('DOM.describeNode', { ...target, depth: 2, pierce: true })) as { node?: DescribedDomNode }
    if (nodeHasSecretAttributes(initial.node)) return true
    if (nodeNeedsDeepSecretCheck(initial.node)) {
      const tag = (initial.node?.localName || initial.node?.nodeName || '').toLowerCase()
      if (tag === 'html' || tag === 'body' || tag === '#document') return true
      const deep = (await send('DOM.describeNode', { ...target, depth: -1, pierce: true })) as { node?: DescribedDomNode }
      return nodeHasSecretAttributes(deep.node) || nodeHasUnexpandedChildren(deep.node)
    }
    return false
  } catch {
    return true
  }
}

/** Checks live DOM secret markers (including `<label>`, `aria-labelledby`, `title`, and editable ancestors), failing closed on CDP errors. */
export async function liveNodeIsSecret(
  send: (method: string, params?: object) => Promise<unknown>,
  backendNodeId: number
): Promise<boolean> {
  let objectId: string | undefined
  try {
    const { object } = (await send('DOM.resolveNode', { backendNodeId })) as { object?: { objectId?: string } }
    objectId = object?.objectId
    if (!objectId) return true
    const { result } = (await send('Runtime.callFunctionOn', {
      objectId,
      arguments: [{ value: false }, { value: SECRET_DESCENDANT_SELECTOR }],
      functionDeclaration: `function (shouldRedact, secretSelector) {
        if (!this || this.nodeType !== 1) return true
        ${LIVE_SECRET_PREAMBLE}
        return liveSecret
      }`,
      returnByValue: true
    })) as { result?: { value?: boolean } }
    return result?.value !== false
  } catch {
    return true
  } finally {
    if (objectId) await send('Runtime.releaseObject', { objectId }).catch(() => {})
  }
}

/** Checks candidate AX nodes across light DOM and Shadow DOM, failing closed on CDP errors, truncated subtrees, or a frame that left. */
export function secretFieldRefs(wc: WebContents, nodes: AxNode[], candidates?: number[]): Promise<Set<number>> {
  const candidateRefs = candidates ?? axSecretCandidates(nodes)
  if (!candidateRefs.length) return Promise.resolve(new Set())
  return withDebugger(wc, async () => {
    const secrets = new Set<number>()
    await Promise.all(
      candidateRefs.map(async (ref) => {
        const node = await nodeAt(wc, ref).catch(() => undefined)
        if (!node || (await describeNodeIsSecret(node.send, { backendNodeId: node.backendNodeId }))) secrets.add(ref)
      })
    )
    return secrets
  }).catch(() => new Set(candidateRefs))
}

/** Live form/link state for `inspect`: href, checked, and non-secret value (fields marked as password, payment, OTP, or secret-named are omitted, fail-closed from main). */
export function elementState(wc: WebContents, ref: number): Promise<ElementState> {
  return withDebugger(wc, async () => {
    const { send, backendNodeId } = await nodeAt(wc, ref)
    const redactValue = await describeNodeIsSecret(send, { backendNodeId })
    const { object } = (await send('DOM.resolveNode', { backendNodeId })) as { object?: { objectId?: string } }
    if (!object?.objectId) return {}
    try {
      const { result } = (await send('Runtime.callFunctionOn', {
        objectId: object.objectId,
        arguments: [{ value: redactValue }, { value: SECRET_DESCENDANT_SELECTOR }],
        functionDeclaration: `function (shouldRedact, secretSelector) {
          if (!this || this.nodeType !== 1) return {}
          const state = {}
          if (top !== window) state.framed = true
          const link = this.matches?.('a[href]') ? this : this.closest?.('a[href]')
          if (link?.href) state.href = String(link.href).slice(0, 500)
          ${LIVE_SECRET_PREAMBLE}
          if (tag === 'input' && (inputType === 'checkbox' || inputType === 'radio')) {
            state.checked = inputType === 'checkbox' && this.indeterminate ? 'mixed' : !!this.checked
          } else if (this.hasAttribute?.('aria-checked')) {
            const ariaChecked = attr('aria-checked')
            if (ariaChecked === 'true' || ariaChecked === 'false') state.checked = ariaChecked === 'true'
            else if (ariaChecked === 'mixed') state.checked = 'mixed'
          } else if (!liveSecret && tag === 'select') {
            const selected = this.options?.[this.selectedIndex]
            const value = (selected?.text || this.value || '').trim()
            if (value) state.value = value.slice(0, 300)
          } else if (!liveSecret && ((tag === 'input' && inputType !== 'hidden') || tag === 'textarea')) {
            const value = String(this.value ?? '').trim()
            if (value) state.value = value.slice(0, 300)
          } else if (!liveSecret && (this.isContentEditable || attr('role') === 'spinbutton' || attr('role') === 'combobox')) {
            const value = String(attr('aria-valuetext') || attr('aria-valuenow') || this.textContent || '').replace(/\\s+/g, ' ').trim()
            if (value) state.value = value.slice(0, 300)
          }
          if (this.disabled || attr('aria-disabled') === 'true') state.disabled = true
          const placeholder = attr('placeholder').trim()
          if (placeholder && !state.value) state.placeholder = placeholder.slice(0, 120)
          return state
        }`,
        returnByValue: true
      })) as { result?: { value?: ElementState } }
      return result?.value ?? {}
    } finally {
      await send('Runtime.releaseObject', { objectId: object.objectId }).catch(() => {})
    }
  })
}

/** Ranked selectors for the element at a ref, from the zap picker: the ones matching it alone first. */
export async function selectorsFor(wc: WebContents, ref: number): Promise<{ selector: string; count: number }[]> {
  const at = await withDebugger(wc, () => centerOf(wc, ref))
  return (await zapTargetAt(wc, at.x, at.y, 0))?.candidates ?? []
}

/** The element and its ancestors, innermost first, with what they paint: the part of a page a Bend has to name. In a frame, up to the frame's own document. */
export function elementChain(wc: WebContents, ref: number, levels: number): Promise<InspectedNode[]> {
  return withDebugger(wc, async () => {
    const { send, backendNodeId } = await nodeAt(wc, ref)
    type DomNode = { nodeId: number; nodeType: number; localName: string; attributes?: string[]; children?: DomNode[]; shadowRoots?: DomNode[]; contentDocument?: DomNode }
    // Pierced, so a ref inside a shadow root climbs through its host like read_page shows it, and one in a frame of the page's own process is found at all.
    const { root } = (await send('DOM.getDocument', { depth: -1, pierce: true })) as { root: DomNode }
    const parentOf = new Map<number, DomNode>()
    const byId = new Map<number, DomNode>()
    const walk = (node: DomNode): void => {
      byId.set(node.nodeId, node)
      for (const child of [...(node.shadowRoots ?? []), ...(node.children ?? [])]) {
        parentOf.set(child.nodeId, node)
        walk(child)
      }
      if (node.contentDocument) walk(node.contentDocument)
    }
    walk(root)
    await send('CSS.enable')
    try {
      const { nodeIds } = (await send('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: [backendNodeId] })) as { nodeIds: number[] }
      const chain: InspectedNode[] = []
      for (let node = byId.get(nodeIds[0]); node && node.nodeType !== 9 && chain.length < levels; node = parentOf.get(node.nodeId)) {
        if (node.nodeType !== 1) continue
        const attribute = (name: string) => domAttribute(node!.attributes, name)
        const { computedStyle } = (await send('CSS.getComputedStyleForNode', { nodeId: node.nodeId })) as { computedStyle: { name: string; value: string }[] }
        const style = (name: string) => computedStyle.find((entry) => entry.name === name)?.value ?? ''
        const image = style('background-image')
        chain.push({ tag: node.localName, id: attribute('id'), classes: attribute('class'), background: [style('background-color'), image !== 'none' ? image.slice(0, 120) : ''].filter(Boolean).join(' '), color: style('color') })
      }
      return chain
    } finally {
      await send('CSS.disable').catch(() => {})
    }
  })
}

/** Frames included; a node's `backendDOMNodeId` is the ref the other calls here take. */
export function accessibilityTree(wc: WebContents): Promise<AxNode[]> {
  return withDebugger(wc, () => treeWithFrames(wc))
}

/** The element at a point in CSS pixels, as `read_page` names it: the nearest one with a role and a name, and its ref. */
export function elementAt(wc: WebContents, x: number, y: number): Promise<AgentPick | undefined> {
  return withDebugger(wc, async () => {
    await wc.debugger.sendCommand('DOM.getDocument', { depth: 0 })
    const { backendNodeId } = await wc.debugger.sendCommand('DOM.getNodeForLocation', { x: Math.round(x), y: Math.round(y), ignorePointerEventsNone: true })
    const { nodes } = (await wc.debugger.sendCommand('Accessibility.getPartialAXTree', { backendNodeId, fetchRelatives: true })) as { nodes: AxNode[] }
    const byId = new Map(nodes.map((node) => [node.nodeId, node]))
    let node = nodes.find((candidate) => candidate.backendDOMNodeId === backendNodeId)
    while (node && (node.ignored || !node.name?.value || node.role?.value === 'StaticText' || !node.backendDOMNodeId)) node = node.parentId ? byId.get(node.parentId) : undefined
    if (!node?.backendDOMNodeId) return undefined
    const { model } = await wc.debugger.sendCommand('DOM.getBoxModel', { backendNodeId: node.backendDOMNodeId })
    const corners = model.border as number[]
    const xs = corners.filter((_value, index) => index % 2 === 0)
    const ys = corners.filter((_value, index) => index % 2 === 1)
    const box = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }
    return { ref: node.backendDOMNodeId, role: String(node.role?.value ?? ''), name: String(node.name?.value ?? '').slice(0, 200), box }
  })
}

/** One image pixel per CSS pixel, whatever the screen's scale. */
export function viewportShot(wc: WebContents): Promise<Buffer> {
  const takePicture = async () => {
    const { cssVisualViewport: view } = await wc.debugger.sendCommand('Page.getLayoutMetrics')
    const { result } = await wc.debugger.sendCommand('Runtime.evaluate', { expression: 'devicePixelRatio', returnByValue: true })
    // The clip's scale multiplies the screen's scale factor but not the page's zoom, which devicePixelRatio includes. A page can set devicePixelRatio itself: a value no screen has is ignored.
    const screenScale = Number(result.value) / wc.getZoomFactor()
    const clip = { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight, scale: screenScale >= 0.5 && screenScale <= 5 ? 1 / screenScale : 1 }
    return screenshot(wc, { clip })
  }
  return withDebugger(wc, () => whenDrawn(wc, takePicture))
}

/** `metrics`: the parameters of Emulation.setDeviceMetricsOverride. False when the debugger couldn't attach. */
export function emulateDeviceMetrics(wc: WebContents, metrics: object): boolean {
  if (externalOwners.has(wc)) return false
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
  } catch {
    return false
  }
  wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', metrics).catch(() => {})
  return true
}

const wantedScheme = new WeakMap<WebContents, 'light' | 'dark'>()
const schemeWatched = new WeakSet<WebContents>()

const schemeHeld = new WeakMap<WebContents, () => void>()

function sendScheme(wc: WebContents, scheme: 'light' | 'dark' | undefined): void {
  if (externalOwners.has(wc)) return
  try {
    const release = scheme && !schemeHeld.has(wc) ? holdDebugger(wc) : undefined
    if (release) schemeHeld.set(wc, release)
  } catch {
    return
  }
  if (!wc.debugger.isAttached()) return
  wc.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme ?? '' }] }).catch(() => {})
  if (scheme) return
  schemeHeld.get(wc)?.()
  schemeHeld.delete(wc)
}

// DevTools takes the debugger while it is open, so the scheme is set again when it closes.
export function emulateColorScheme(wc: WebContents, scheme: 'light' | 'dark' | undefined): void {
  if (wc.isDestroyed()) return
  const before = wantedScheme.get(wc)
  if (!scheme) {
    if (!before) return
    wantedScheme.delete(wc)
    return sendScheme(wc, undefined)
  }
  wantedScheme.set(wc, scheme)
  if (!schemeWatched.has(wc)) {
    schemeWatched.add(wc)
    wc.on('devtools-closed', () => sendScheme(wc, wantedScheme.get(wc)))
  }
  sendScheme(wc, scheme)
}

/** Electron loads its own DevTools front end into the view, with no preload and nothing of YARC's. */
export function devtoolsViewFor(page: WebContents): WebContentsView {
  const view = new WebContentsView()
  page.setDevToolsWebContents(view.webContents)
  return view
}
