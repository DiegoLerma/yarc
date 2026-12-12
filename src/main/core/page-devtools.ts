// What YARC asks of a page through the DevTools protocol; nothing else attaches a debugger.
import { WebContentsView, type WebContents } from 'electron'
import type { AgentPick, AxNode } from '../../shared/agent'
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

const detachWatched = new WeakSet<WebContents>()
const detaches = new WeakMap<WebContents, number>()

// Opening DevTools takes the debugger from YARC: every hold on it ends there.
function forgetHoldsOnDetach(wc: WebContents): void {
  if (detachWatched.has(wc)) return
  detachWatched.add(wc)
  wc.debugger.on('detach', () => {
    borrowers.delete(wc)
    schemeHeld.delete(wc)
    detaches.set(wc, (detaches.get(wc) ?? 0) + 1)
  })
}

function releaseDebugger(wc: WebContents): void {
  if (!borrowers.has(wc)) return
  const left = borrowers.get(wc)! - 1
  if (left) return void borrowers.set(wc, left)
  borrowers.delete(wc)
  if (!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach()
}

/** The middle of an element in CSS pixels, scrolled into view first. Call inside `withDebugger`. */
export async function centerOf(wc: WebContents, ref: number): Promise<{ x: number; y: number }> {
  await wc.debugger.sendCommand('DOM.getDocument', { depth: 0 })
  await wc.debugger.sendCommand('DOM.scrollIntoViewIfNeeded', { backendNodeId: ref })
  const { quads } = (await wc.debugger.sendCommand('DOM.getContentQuads', { backendNodeId: ref })) as { quads: number[][] }
  const quad = quads[0]
  if (!quad) throw new Error(`ref ${ref} isn't on the page any more, or takes no space. Read the page again.`)
  return { x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4, y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4 }
}

/** CDP lists a node's attributes as name, value, name, value… */
export const attributeOf = (attributes: string[] = [], name: string): string => attributes.find((_entry, index) => index % 2 === 1 && attributes[index - 1] === name) ?? ''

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
  checked?: boolean
  disabled?: boolean
  placeholder?: string
}

const SECRET_AUTOCOMPLETE = /^cc-|^(current|new)-password$|^one-time-code$/

export function isSecretAttributes(attributes?: string[]): boolean {
  const type = attributeOf(attributes, 'type').toLowerCase()
  const tokens = attributeOf(attributes, 'autocomplete').toLowerCase().split(/\s+/)
  return type === 'password' || tokens.some((token) => SECRET_AUTOCOMPLETE.test(token))
}

/** Checks candidate backendDOMNodeIds across light DOM, Shadow DOM, and iframes (fail-closed if CDP describe fails). */
export function secretFieldRefs(wc: WebContents, candidateRefs: number[]): Promise<Set<number>> {
  if (!candidateRefs.length) return Promise.resolve(new Set())
  return withDebugger(wc, async () => {
    const send = (method: string, params?: object) => wc.debugger.sendCommand(method, params)
    const secrets = new Set<number>()
    await Promise.all(
      candidateRefs.map(async (backendNodeId) => {
        try {
          const { node } = (await send('DOM.describeNode', { backendNodeId })) as { node?: { attributes?: string[] } }
          if (!node || isSecretAttributes(node.attributes)) secrets.add(backendNodeId)
        } catch {
          secrets.add(backendNodeId)
        }
      })
    )
    return secrets
  }).catch(() => new Set(candidateRefs))
}

/** Live form/link state for `inspect`: href, checked, and non-secret value (passwords/payment fields omitted). */
export function elementState(wc: WebContents, ref: number): Promise<ElementState> {
  return withDebugger(wc, async () => {
    await wc.debugger.sendCommand('DOM.getDocument', { depth: 0 })
    const { object } = (await wc.debugger.sendCommand('DOM.resolveNode', { backendNodeId: ref })) as { object?: { objectId?: string } }
    if (!object?.objectId) return {}
    const { result } = (await wc.debugger.sendCommand('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration:
        'function(){if(!this||this.nodeType!==1)return {};const o={},a=this.matches?.("a[href]")?this:this.closest?.("a[href]");if(a?.href)o.href=String(a.href).slice(0,500);const g=(n)=>this.getAttribute?.(n)||"",tag=(this.tagName||"").toLowerCase(),t=String(this.type||g("type")).toLowerCase(),sec=t==="password"||g("autocomplete").toLowerCase().split(/\\s+/).some((k)=>/^cc-|^(current|new)-password$|^one-time-code$/.test(k));if(tag==="input"&&(t==="checkbox"||t==="radio"))o.checked=!!this.checked;else if(this.hasAttribute?.("aria-checked")){const c=g("aria-checked");if(c==="true"||c==="false")o.checked=c==="true"}else if(!sec&&tag==="select"){const s=this.options?.[this.selectedIndex],v=(s?.text||this.value||"").trim();if(v)o.value=v.slice(0,300)}else if(!sec&&(tag==="input"||tag==="textarea")){const v=String(this.value??"").trim();if(v)o.value=v.slice(0,300)}else if(!sec&&(this.isContentEditable||g("role")==="spinbutton"||g("role")==="combobox")){const v=String(g("aria-valuetext")||g("aria-valuenow")||this.textContent||"").replace(/\\s+/g," ").trim();if(v)o.value=v.slice(0,300)}if(this.disabled||g("aria-disabled")==="true")o.disabled=true;const p=g("placeholder").trim();if(p&&!o.value)o.placeholder=p.slice(0,120);return o}',
      returnByValue: true
    })) as { result?: { value?: ElementState } }
    return result?.value ?? {}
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
        const attribute = (name: string) => attributeOf(node!.attributes, name)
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
