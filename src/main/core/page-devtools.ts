// What YARC asks of a page through the DevTools protocol; nothing else attaches a debugger.
import { WebContentsView, type WebContents } from 'electron'
import { axErrorText, axSecretCandidates, domAttribute, nodeHasSecretAttributes, nodeHasUnexpandedChildren, nodeNeedsDeepSecretCheck, secretRefsFrom, type AgentPick, type AxNode, type DescribedDomNode } from '../../shared/agent'
import { logError } from './log'
import { zapTargetAt } from './page-scripts'

/** Past this many CSS pixels a screenshot outgrows the GPU's largest texture. */
const MAX_PAGE_HEIGHT = 12000

/** `capturePage` only sees what's on screen; DevTools' protocol lays the whole page out for one shot. */
export function wholePage(wc: WebContents): Promise<{ png: Buffer; width: number; height: number } | undefined> {
  return withDebugger(wc, async () => {
    const { cssContentSize: content } = await wc.debugger.sendCommand('Page.getLayoutMetrics')
    const width = Math.ceil(content.width)
    const height = Math.min(Math.ceil(content.height), MAX_PAGE_HEIGHT)
    const clip = { x: 0, y: 0, width, height, scale: 1 }
    const { data } = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip })
    const zoom = wc.getZoomFactor()
    return { png: Buffer.from(data, 'base64'), width: Math.round(width * zoom), height: Math.round(height * zoom) }
  }).catch((err) => {
    logError('canvas: whole page', err)
    return undefined
  })
}

/** Calls sharing the debugger they attached: the last one to finish detaches it, so an overlapping call isn't cut off. */
const borrowers = new WeakMap<WebContents, number>()

export async function withDebugger<T>(wc: WebContents, ask: () => Promise<T>): Promise<T> {
  const release = holdDebugger(wc)
  try {
    return await ask()
  } finally {
    release?.()
  }
}

/** Undefined when DevTools has the debugger; the release is a no-op once DevTools took it, so it cannot cut off a later hold. */
export function holdDebugger(wc: WebContents): (() => void) | undefined {
  if (!borrowers.has(wc) && !ownedDebugger.has(wc) && wc.debugger.isAttached()) return undefined
  if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
  ownedDebugger.add(wc)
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

const detachWatched = new WeakSet<WebContents>()
const ownedDebugger = new WeakSet<WebContents>()
const detaches = new WeakMap<WebContents, number>()

// Opening DevTools takes the debugger from YARC: every hold on it ends there.
function forgetHoldsOnDetach(wc: WebContents): void {
  if (detachWatched.has(wc)) return
  detachWatched.add(wc)
  wc.debugger.on('detach', () => {
    borrowers.delete(wc)
    ownedDebugger.delete(wc)
    schemeHeld.delete(wc)
    detaches.set(wc, (detaches.get(wc) ?? 0) + 1)
  })
}

function releaseDebugger(wc: WebContents): void {
  if (!borrowers.has(wc)) return
  const left = borrowers.get(wc)! - 1
  if (left) return void borrowers.set(wc, left)
  borrowers.delete(wc)
  try {
    if (!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach()
  } catch {}
  if (wc.isDestroyed() || !wc.debugger.isAttached()) ownedDebugger.delete(wc)
}

/** The middle of an element in CSS pixels, scrolled into view first. Call inside `withDebugger`. */
export async function centerOf(wc: WebContents, ref: number, assertActive?: () => void): Promise<{ x: number; y: number }> {
  assertActive?.()
  await wc.debugger.sendCommand('DOM.getDocument', { depth: 0 })
  assertActive?.()
  await wc.debugger.sendCommand('DOM.scrollIntoViewIfNeeded', { backendNodeId: ref })
  assertActive?.()
  const { quads } = (await wc.debugger.sendCommand('DOM.getContentQuads', { backendNodeId: ref })) as { quads: number[][] }
  const quad = quads[0]
  if (!quad) throw new Error(`ref ${ref} isn't on the page any more, or takes no space. Read the page again.`)
  return { x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4, y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4 }
}

export interface InspectedNode {
  tag: string
  id: string
  classes: string
  background: string
  color: string
}

export interface ElementState {
  href?: string
  value?: string
  checked?: boolean | 'mixed'
  disabled?: boolean
  placeholder?: string
}

export const SECRET_DESCENDANT_SELECTOR =
  'input[type="password" i], [autocomplete*="cc-" i], [autocomplete*="current-password" i], [autocomplete*="new-password" i], [autocomplete*="one-time-code" i]'

export const LIVE_SECRET_PREAMBLE = `
  const attr = (name) => this.getAttribute?.(name) || ''
  const tag = (this.tagName || '').toLowerCase()
  const inputType = String(attr('type') || this.type || '').toLowerCase()
  const autocompleteTokens = String(attr('autocomplete') || this.autocomplete || '').toLowerCase().trim().split(/\\s+/)
  const liveSecret =
    shouldRedact ||
    inputType === 'password' ||
    autocompleteTokens.some((token) => /^cc-|^(current|new)-password$|^one-time-code$/.test(token)) ||
    !!(this.querySelector?.(secretSelector) || this.shadowRoot?.querySelector?.(secretSelector))
`

/** True when `target` or any pierced shadow/descendant subtree is marked as password, payment, or OTP (fails closed on CDP errors or truncated subtrees). */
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

/** Verifies atomically that a non-secret candidate still holds the same value/validity/error captured in the AX tree (redacts stale or reused fields fail-closed). */
async function snapshotValueStaleOrSecret(
  send: (method: string, params?: object) => Promise<unknown>,
  backendNodeId: number,
  expected: { value?: string; invalid?: boolean; error?: string }
): Promise<boolean> {
  let objectId: string | undefined
  try {
    const { object } = (await send('DOM.resolveNode', { backendNodeId })) as { object?: { objectId?: string } }
    objectId = object?.objectId
    if (!objectId) return true
    const { result } = (await send('Runtime.callFunctionOn', {
      objectId,
      arguments: [
        { value: false },
        { value: SECRET_DESCENDANT_SELECTOR },
        { value: expected.value ?? null },
        { value: !!expected.invalid },
        { value: expected.error ?? null }
      ],
      functionDeclaration: `function (shouldRedact, secretSelector, expectedValue, expectedInvalid, expectedError) {
        if (!this || this.nodeType !== 1 || !this.isConnected) return true
        ${LIVE_SECRET_PREAMBLE}
        if (liveSecret) return true
        const normalize = (raw) => String(raw ?? '').replace(/\\s+/g, ' ').trim()
        if (expectedValue !== null) {
          let matches = false
          if (tag === 'input' || tag === 'textarea') {
            matches = normalize(this.value) === expectedValue || (!!attr('aria-valuetext') && normalize(attr('aria-valuetext')) === expectedValue)
          } else if (tag === 'select') {
            const selected = this.options?.[this.selectedIndex]
            matches = normalize(selected?.text) === expectedValue || normalize(this.value) === expectedValue
          } else {
            matches = normalize(attr('aria-valuetext') || attr('aria-valuenow') || this.textContent) === expectedValue
          }
          if (!matches) return true
        }
        if (expectedInvalid) {
          const ariaInvalid = attr('aria-invalid')
          const stillInvalid = (ariaInvalid !== '' && ariaInvalid !== 'false') || this.validity?.valid === false
          if (!stillInvalid) return true
          if (expectedError !== null) {
            const root = this.getRootNode?.()
            const byIds = (raw) =>
              raw.trim().split(/\\s+/).filter(Boolean).map((id) => (root?.getElementById?.(id) || document.getElementById(id))?.textContent || '').join(' ')
            const liveErrors = [byIds(attr('aria-errormessage')), byIds(attr('aria-describedby')), attr('aria-description'), this.validationMessage, attr('title')]
              .map((text) => normalize(text).slice(0, 160))
              .filter(Boolean)
            if (!liveErrors.includes(expectedError)) return true
          }
        }
        return false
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

/** Checks candidate AX nodes across light DOM and Shadow DOM, also redacting fields whose value/validity/error mutated after the AX snapshot (fail-closed). */
export function secretFieldRefs(wc: WebContents, nodes: AxNode[]): Promise<Set<number>> {
  const candidateRefs = axSecretCandidates(nodes)
  if (!candidateRefs.length) return Promise.resolve(new Set())
  const expectedByRef = new Map<number, { value?: string; invalid?: boolean; error?: string }>()
  for (const node of nodes) {
    if (!node.backendDOMNodeId) continue
    const rawValue = node.value?.value !== undefined && node.value?.value !== null ? String(node.value.value).replace(/\s+/g, ' ').trim() : ''
    const invalidProp = node.properties?.find((prop) => prop.name === 'invalid')?.value?.value
    const invalid = !!invalidProp && invalidProp !== 'false'
    const name = String(node.name?.value ?? '').replace(/\s+/g, ' ').trim()
    const error = invalid ? axErrorText(node, name) : undefined
    if (rawValue || invalid) expectedByRef.set(node.backendDOMNodeId, { value: rawValue || undefined, invalid: invalid || undefined, error })
  }
  return withDebugger(wc, async () => {
    const send = (method: string, params?: object) => wc.debugger.sendCommand(method, params)
    return secretRefsFrom(candidateRefs, async (backendNodeId) => {
      if (await describeNodeIsSecret(send, { backendNodeId })) return undefined
      const expected = expectedByRef.get(backendNodeId)
      if (expected && (await snapshotValueStaleOrSecret(send, backendNodeId, expected))) return undefined
      return { attributes: [] }
    })
  }).catch(() => new Set(candidateRefs))
}

/** Live form/link state for `inspect`: href, checked, and non-secret value (fields marked as password/payment/OTP are omitted, fail-closed from main). */
export function elementState(wc: WebContents, ref: number): Promise<ElementState> {
  return withDebugger(wc, async () => {
    const send = (method: string, params?: object) => wc.debugger.sendCommand(method, params)
    const redactValue = await describeNodeIsSecret(send, { backendNodeId: ref })
    const { object } = (await send('DOM.resolveNode', { backendNodeId: ref })) as { object?: { objectId?: string } }
    if (!object?.objectId) return {}
    try {
      const { result } = (await send('Runtime.callFunctionOn', {
        objectId: object.objectId,
        arguments: [{ value: redactValue }, { value: SECRET_DESCENDANT_SELECTOR }],
        functionDeclaration: `function (shouldRedact, secretSelector) {
          if (!this || this.nodeType !== 1) return {}
          const state = {}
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

/** The element and its ancestors, innermost first, with what they paint: the part of a page a Bend has to name. */
export function elementChain(wc: WebContents, ref: number, levels: number): Promise<InspectedNode[]> {
  return withDebugger(wc, async () => {
    const send = (method: string, params?: object) => wc.debugger.sendCommand(method, params)
    type DomNode = { nodeId: number; nodeType: number; localName: string; attributes?: string[]; children?: DomNode[]; shadowRoots?: DomNode[] }
    // Pierced, so a ref inside a shadow root climbs through its host like read_page shows it.
    const { root } = (await send('DOM.getDocument', { depth: -1, pierce: true })) as { root: DomNode }
    const parentOf = new Map<number, DomNode>()
    const byId = new Map<number, DomNode>()
    const walk = (node: DomNode): void => {
      byId.set(node.nodeId, node)
      for (const child of [...(node.shadowRoots ?? []), ...(node.children ?? [])]) {
        parentOf.set(child.nodeId, node)
        walk(child)
      }
    }
    walk(root)
    await send('CSS.enable')
    try {
      const { nodeIds } = (await send('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: [ref] })) as { nodeIds: number[] }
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

export function accessibilityTree(wc: WebContents): Promise<AxNode[]> {
  return withDebugger(wc, async () => (await wc.debugger.sendCommand('Accessibility.getFullAXTree')).nodes)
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
  return withDebugger(wc, async () => {
    const { cssVisualViewport: view } = await wc.debugger.sendCommand('Page.getLayoutMetrics')
    const { result } = await wc.debugger.sendCommand('Runtime.evaluate', { expression: 'devicePixelRatio', returnByValue: true })
    // The clip's scale multiplies the screen's scale factor but not the page's zoom, which devicePixelRatio includes. A page can set devicePixelRatio itself: a value no screen has is ignored.
    const screenScale = Number(result.value) / wc.getZoomFactor()
    const clip = { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight, scale: screenScale >= 0.5 && screenScale <= 5 ? 1 / screenScale : 1 }
    const { data } = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png', clip })
    return Buffer.from(data, 'base64')
  })
}

/** `metrics`: the parameters of Emulation.setDeviceMetricsOverride. False when the debugger couldn't attach. */
export function emulateDeviceMetrics(wc: WebContents, metrics: object): boolean {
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
