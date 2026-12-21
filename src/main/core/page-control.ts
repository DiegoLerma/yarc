// How an AI app acts on a page (features/agent.ts): input and a guard on the page's requests, all through the DevTools protocol, so it works on a tab no window shows.
import type { WebContents } from 'electron'
import { AGENT_KEYS } from '../../shared/agent'
import { centerOf, describeNodeIsSecret, holdDebugger, liveNodeIsSecret, withDebugger } from './page-devtools'

const send = (wc: WebContents, method: string, params?: object) => wc.debugger.sendCommand(method, params)

const typingPages = new WeakMap<WebContents, number>()
/** True while `typeInto` is sending CDP focus/key events, so typing never grants the page human pop-up/protocol activation. */
export const isAgentTyping = (wc: WebContents): boolean => (typingPages.get(wc) ?? 0) > 0

/** An element by its ref, or a point in CSS pixels. */
type Target = number | { x: number; y: number }

/** Whether a click at `at` lands on the element (or inside it, or on its label) rather than on something drawn over or instead of it. */
async function clickReaches(wc: WebContents, ref: number, at: { x: number; y: number }): Promise<boolean> {
  try {
    const hit = (await send(wc, 'DOM.getNodeForLocation', { x: Math.round(at.x), y: Math.round(at.y) })) as { backendNodeId: number }
    const [element, hitElement] = await Promise.all([ref, hit.backendNodeId].map((backendNodeId) => send(wc, 'DOM.resolveNode', { backendNodeId })))
    const { result } = await send(wc, 'Runtime.callFunctionOn', {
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

/** Paints a discreet, self-cleaning cursor & click/focus ripple inside a closed shadow root (pointer-events: none, Trusted Types safe). */
async function showPageIndicator(wc: WebContents, at: { x: number; y: number }, kind: 'click' | 'type' | 'drag'): Promise<void> {
  if (!Number.isFinite(at.x) || !Number.isFinite(at.y)) return
  const x = Math.round(at.x)
  const y = Math.round(at.y)
  const expression = `(()=>{const id='__yarc_agent_cursor',NS='http://www.w3.org/2000/svg';let h=document.getElementById(id);if(!h){h=document.createElement('div');h.id=id;h.style.cssText='position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden';const r=h.attachShadow({mode:'closed'}),st=document.createElement('style');st.textContent='.c{position:fixed;left:0;top:0;width:16px;height:16px;margin:-2px 0 0 -2px;transition:transform 220ms cubic-bezier(.22,1,.36,1),opacity 220ms ease;filter:drop-shadow(0 2px 4px rgba(0,0,0,.35));will-change:transform}.r{position:fixed;left:0;top:0;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:999px;border:2px solid rgba(255,255,255,.92);box-shadow:0 0 0 1px rgba(15,23,42,.35);opacity:0;pointer-events:none}@keyframes yarcPulse{0%{transform:translate(var(--x),var(--y)) scale(.45);opacity:.9}100%{transform:translate(var(--x),var(--y)) scale(1.6);opacity:0}}';const sv=document.createElementNS(NS,'svg');sv.setAttribute('class','c');sv.setAttribute('viewBox','0 0 18 18');sv.setAttribute('fill','none');const p=document.createElementNS(NS,'path');p.setAttribute('d','M3 2.5L14.5 9.2L9.2 10.6L7.4 15.5L3 2.5Z');p.setAttribute('fill','#0f172a');p.setAttribute('stroke','#fff');p.setAttribute('stroke-width','1.5');p.setAttribute('stroke-linejoin','round');sv.appendChild(p);const g=document.createElement('div');g.className='r';r.append(st,sv,g);h.__r=r;(document.documentElement||document.body)?.appendChild(h)}const r=h.__r;if(!r)return;const c=r.querySelector('.c'),g=r.querySelector('.r');if(c){c.style.opacity='1';c.style.transform='translate(${x}px,${y}px)'}if(g&&${JSON.stringify(kind)}!=='drag'){g.style.setProperty('--x','${x}px');g.style.setProperty('--y','${y}px');g.style.animation='none';void g.offsetWidth;g.style.animation='yarcPulse 460ms cubic-bezier(.16,1,.3,1) forwards'}clearTimeout(h.__ht);clearTimeout(h.__rt);h.__ht=setTimeout(()=>{if(c)c.style.opacity='0'},1400);h.__rt=setTimeout(()=>{h.remove()},1700)})()`
  await send(wc, 'Runtime.evaluate', { expression, silent: true }).catch(() => {})
}

export function clickAt(wc: WebContents, target: Target): Promise<void> {
  return withDebugger(wc, async () => {
    const at = typeof target === 'number' ? await centerOf(wc, target) : target
    // A page that draws its own radio buttons and checkboxes hides the real input, so a click at its spot lands elsewhere. Anything else gets the real click, covered or not.
    const reached = typeof target === 'number' ? await clickReaches(wc, target, at) : true
    await showPageIndicator(wc, at, 'click')
    if (typeof target === 'number' && !reached && (await clickHiddenChoice(wc, target))) return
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
    await showPageIndicator(wc, start, 'drag')
    await mouse('mouseMoved', start, false)
    await mouse('mousePressed', start, true)
    for (let step = 1; step <= DRAG_STEPS; step++) {
      const point = { x: start.x + ((end.x - start.x) * step) / DRAG_STEPS, y: start.y + ((end.y - start.y) * step) / DRAG_STEPS }
      if (step % 3 === 0 || step === DRAG_STEPS) await showPageIndicator(wc, point, 'drag')
      await mouse('mouseMoved', point, true)
    }
    await mouse('mouseReleased', end, false)
    await showPageIndicator(wc, end, 'click')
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
    const command = (method: string, params?: object) => send(wc, method, params)
    if (await describeNodeIsSecret(command, { backendNodeId: ref })) return true
    return liveNodeIsSecret(command, ref)
  })
}

export interface TypeOptions {
  clear?: boolean
  commit?: 'tab' | 'enter' | 'blur'
}

const PUNCT_KEYS: Record<string, [string, number]> = { ' ': ['Space', 32], '/': ['Slash', 191], '-': ['Minus', 189], '.': ['Period', 190] }

function keyMeta(ch: string): { code?: string; windowsVirtualKeyCode?: number; nativeVirtualKeyCode?: number } {
  const codePoint = ch.charCodeAt(0)
  if (ch >= '0' && ch <= '9') return { code: `Digit${ch}`, windowsVirtualKeyCode: codePoint, nativeVirtualKeyCode: codePoint }
  if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) {
    const upper = ch.toUpperCase()
    const keyCode = upper.charCodeAt(0)
    return { code: `Key${upper}`, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode }
  }
  const punct = PUNCT_KEYS[ch]
  return punct ? { code: punct[0], windowsVirtualKeyCode: punct[1], nativeVirtualKeyCode: punct[1] } : {}
}

async function dispatchNamedKey(wc: WebContents, key: keyof typeof AGENT_KEYS): Promise<void> {
  const known = AGENT_KEYS[key]
  const named = { key: key === 'Space' ? ' ' : key, code: known.code, windowsVirtualKeyCode: known.keyCode, nativeVirtualKeyCode: known.keyCode }
  await send(wc, 'Input.dispatchKeyEvent', { type: known.text ? 'keyDown' : 'rawKeyDown', ...named, text: known.text })
  await send(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', ...named })
}

export function typeInto(wc: WebContents, ref: number, text: string, options: TypeOptions = {}): Promise<void> {
  return withDebugger(wc, async () => {
    typingPages.set(wc, (typingPages.get(wc) ?? 0) + 1)
    try {
      await send(wc, 'DOM.getDocument', { depth: 0 })
      const center = await centerOf(wc, ref).catch(() => undefined)
      if (center) await showPageIndicator(wc, center, 'type')
      const resolved = (await send(wc, 'DOM.resolveNode', { backendNodeId: ref }).catch(() => undefined)) as { object?: { objectId?: string } } | undefined
      const objectId = resolved?.object?.objectId
      const nativePicker = objectId
        ? await send(wc, 'Runtime.callFunctionOn', {
            objectId,
            functionDeclaration:
              'function(){const tag=(this.tagName||"").toLowerCase(),t=String(this.type||"").toLowerCase();return tag==="select"||(tag==="input"&&/^(date|time|datetime-local|month|week|color|file)$/.test(t))}',
            returnByValue: true
          })
            .then((res) => res?.result?.value === true)
            .catch(() => false)
        : false
      const reached = !nativePicker && center ? await clickReaches(wc, ref, center) : false
      if (center && reached) {
        for (const type of ['mousePressed', 'mouseReleased']) await send(wc, 'Input.dispatchMouseEvent', { type, x: center.x, y: center.y, button: 'left', clickCount: 1 })
      }
      await send(wc, 'DOM.focus', { backendNodeId: ref })
      const focused = objectId
        ? await send(wc, 'Runtime.callFunctionOn', {
            objectId,
            functionDeclaration:
              'function(){const r=this.getRootNode?.();const a=(r&&"activeElement" in r)?r.activeElement:this.ownerDocument?.activeElement;return a===this||!!(a&&this.contains?.(a))||!!(a&&a.contains?.(this)&&this.isContentEditable)}',
            returnByValue: true
          })
            .then((res) => res?.result?.value === true)
            .catch(() => false)
        : false
      if (objectId && !focused) throw new Error(`ref ${ref} could not receive focus for typing. Try a different ref or press_key.`)
      if (options.clear) {
        if (objectId) {
          await send(wc, 'Runtime.callFunctionOn', {
            objectId,
            functionDeclaration:
              'function(){this.focus?.();if(typeof this.select==="function"){try{this.select()}catch{}}else if(this.isContentEditable){const s=window.getSelection();if(s){const r=document.createRange();r.selectNodeContents(this);s.removeAllRanges();s.addRange(r)}}}',
            returnByValue: true
          }).catch(() => {})
        }
        await send(wc, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, commands: ['selectAll'] }).catch(() => {})
        await send(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 }).catch(() => {})
        await dispatchNamedKey(wc, 'Backspace')
      } else if (objectId && center && reached) {
        await send(wc, 'Runtime.callFunctionOn', {
          objectId,
          functionDeclaration:
            'function(){if(typeof this.setSelectionRange==="function"&&typeof this.value==="string"){try{this.setSelectionRange(this.value.length,this.value.length)}catch{}}else if(this.isContentEditable){const s=window.getSelection();if(s){const r=document.createRange();r.selectNodeContents(this);r.collapse(false);s.removeAllRanges();s.addRange(r)}}}',
          returnByValue: true
        }).catch(() => {})
      }
      if (text.length > 0) {
        if (focused && text.length <= 120 && !/[\r\n\t]/.test(text)) {
          for (const run of text.match(/[\x20-\x7e]+|[^\x20-\x7e]+/g) ?? []) {
            if (run.charCodeAt(0) >= 0x20 && run.charCodeAt(0) <= 0x7e) {
              for (const ch of run) {
                const meta = keyMeta(ch)
                await send(wc, 'Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch, ...meta })
                await send(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', key: ch, ...meta })
              }
            } else {
              await send(wc, 'Input.insertText', { text: run })
            }
          }
        } else {
          await send(wc, 'Input.insertText', { text })
        }
      }
      if (options.commit === 'tab') await dispatchNamedKey(wc, 'Tab')
      else if (options.commit === 'enter') await dispatchNamedKey(wc, 'Enter')
      else if (options.commit === 'blur' && objectId) {
        await send(wc, 'Runtime.callFunctionOn', { objectId, functionDeclaration: 'function () { this.blur?.() }', returnByValue: true }).catch(() => {})
      }
    } finally {
      const left = (typingPages.get(wc) ?? 1) - 1
      if (left <= 0) typingPages.delete(wc)
      else typingPages.set(wc, left)
    }
  })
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
