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

async function clickHiddenChoice(wc: WebContents, ref: number, assertActive?: () => void): Promise<boolean> {
  try {
    const { object } = await send(wc, 'DOM.resolveNode', { backendNodeId: ref })
    assertActive?.()
    const { result } = await send(wc, 'Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: "function () { return this.matches?.('input[type=radio], input[type=checkbox]') ? (this.click(), true) : false }",
      userGesture: true,
      returnByValue: true
    })
    return result.value === true
  } catch {
    assertActive?.()
    return false
  }
}

export function clickAt(wc: WebContents, target: Target, assertActive?: () => void): Promise<void> {
  return withDebugger(wc, async () => {
    const at = typeof target === 'number' ? await centerOf(wc, target, assertActive) : target
    assertActive?.()
    // A page that draws its own radio buttons and checkboxes hides the real input, so a click at its spot lands elsewhere. Anything else gets the real click, covered or not.
    if (typeof target === 'number' && !(await clickReaches(wc, target, at))) {
      assertActive?.()
      if (await clickHiddenChoice(wc, target, assertActive)) return
    }
    for (const type of ['mousePressed', 'mouseReleased']) {
      assertActive?.()
      await send(wc, 'Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 })
    }
  })
}

const DRAG_STEPS = 12

/** Pages that follow the pointer (sliders, sortable lists, a line drawn between two dots) need the moves in between, not just the two ends. */
export function dragBetween(wc: WebContents, from: Target, to: Target, assertActive?: () => void): Promise<void> {
  return withDebugger(wc, async () => {
    const start = typeof from === 'number' ? await centerOf(wc, from, assertActive) : from
    assertActive?.()
    const end = typeof to === 'number' ? await centerOf(wc, to, assertActive) : to
    const mouse = (type: string, at: { x: number; y: number }, held: boolean) => {
      assertActive?.()
      return send(wc, 'Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: held || type === 'mouseReleased' ? 'left' : 'none', buttons: held ? 1 : 0, clickCount: 1 })
    }
    await mouse('mouseMoved', start, false)
    await mouse('mousePressed', start, true)
    for (let step = 1; step <= DRAG_STEPS; step++) {
      await mouse('mouseMoved', { x: start.x + ((end.x - start.x) * step) / DRAG_STEPS, y: start.y + ((end.y - start.y) * step) / DRAG_STEPS }, true)
    }
    await mouse('mouseReleased', end, false)
  })
}

export function scrollBy(wc: WebContents, deltaY: number, assertActive?: () => void): Promise<void> {
  return withDebugger(wc, async () => {
    const { cssVisualViewport: view } = await send(wc, 'Page.getLayoutMetrics')
    assertActive?.()
    await send(wc, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: view.clientWidth / 2, y: view.clientHeight / 2, deltaX: 0, deltaY })
  })
}

export function isSecretField(wc: WebContents, ref: number): Promise<boolean> {
  return withDebugger(wc, () => describeNodeIsSecret((method, params) => send(wc, method, params), { backendNodeId: ref }))
}

export async function dispatchNamedKey(wc: WebContents, key: keyof typeof AGENT_KEYS, beforeKeyUp?: () => Promise<void>, assertActive?: () => void): Promise<void> {
  const known = AGENT_KEYS[key]
  const named = { key: key === 'Space' ? ' ' : key, code: known.code, windowsVirtualKeyCode: known.keyCode, nativeVirtualKeyCode: known.keyCode }
  assertActive?.()
  await send(wc, 'Input.dispatchKeyEvent', { type: known.text ? 'keyDown' : 'rawKeyDown', ...named, text: known.text })
  if (beforeKeyUp) await beforeKeyUp()
  assertActive?.()
  await send(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', ...named })
}

export function pressKey(wc: WebContents, key: string, assertActive?: () => void): Promise<void> {
  if (!Object.hasOwn(AGENT_KEYS, key)) throw new Error(`Only these keys: ${Object.keys(AGENT_KEYS).join(', ')}.`)
  return withDebugger(wc, () => dispatchNamedKey(wc, key as keyof typeof AGENT_KEYS, undefined, assertActive))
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

const draining = new WeakMap<WebContents, Promise<void>>()

const uncertain = new WeakSet<WebContents>()

const DRAIN_STOP_TIMEOUT_MS = 1500

export interface GuardCommit {
  allow: () => boolean
  onContinued?: () => void
  onFailed?: () => void
}

export type GuardDecision = boolean | (() => boolean) | GuardCommit

/** Holds each request of the page until `decide` answers; false fails it. True only once interception is on; calls at the same time share one setup. */
export function guardRequests(wc: WebContents, decide: (request: GuardedRequest) => Promise<GuardDecision>, shouldInstall?: () => boolean): Promise<boolean> {
  if (guards.has(wc)) return Promise.resolve(true)
  const pending = installing.get(wc) ?? install(wc, decide, shouldInstall).finally(() => installing.delete(wc))
  installing.set(wc, pending)
  return pending
}

async function install(wc: WebContents, decide: (request: GuardedRequest) => Promise<GuardDecision>, shouldInstall?: () => boolean): Promise<boolean> {
  while (draining.has(wc)) await draining.get(wc)
  if (wc.isDestroyed() || uncertain.has(wc) || (shouldInstall && !shouldInstall())) return false
  const isAttached = () => {
    try {
      return !wc.isDestroyed() && wc.debugger.isAttached()
    } catch {
      return false
    }
  }
  const release = holdDebugger(wc)
  if (!release) return false
  const undecided = new Set<string>()
  const failing = new Set<Promise<boolean>>()
  let unconfirmedFail = false
  const trackFail = (requestId: string): Promise<boolean> => {
    let outcome!: Promise<boolean>
    try {
      outcome = send(wc, 'Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).then(
        () => { failing.delete(outcome); return true },
        () => { failing.delete(outcome); unconfirmedFail = true; return false }
      )
    } catch {
      unconfirmedFail = true
      return Promise.resolve(false)
    }
    failing.add(outcome)
    return outcome
  }
  const safeSend = (method: string, params?: object) => {
    try {
      void send(wc, method, params).catch(() => {})
    } catch {}
  }
  const onMessage = (_event: unknown, method: string, params: { requestId: string; request: { url: string; method: string }; resourceType: string }) => {
    if (method !== 'Fetch.requestPaused') return
    undecided.add(params.requestId)
    void decide({ url: params.request.url, method: params.request.method, navigation: params.resourceType === 'Document', canCarryData: CARRIERS.includes(params.resourceType) })
      .catch((): GuardDecision => false)
      .then((decision) => {
        if (!undecided.delete(params.requestId)) return
        let allowed = false
        const onContinued = typeof decision === 'object' ? decision.onContinued : undefined
        const onFailed = typeof decision === 'object' ? decision.onFailed : undefined
        try { allowed = typeof decision === 'function' ? decision() : typeof decision === 'object' ? decision.allow() : decision } catch { allowed = false }
        if (!allowed) {
          void trackFail(params.requestId)
          return
        }
        const handleContinueFailure = () => {
          try {
            if (!wc.isDestroyed()) void trackFail(params.requestId)
          } finally {
            try { onFailed?.() } catch {}
          }
        }
        try {
          return send(wc, 'Fetch.continueRequest', { requestId: params.requestId }).then(
            () => { try { onContinued?.() } catch {} },
            handleContinueFailure
          )
        } catch {
          handleContinueFailure()
          return undefined
        }
      })
      .catch(() => {})
  }
  const stop = () => {
    guards.delete(wc)
    if (!wc.isDestroyed()) {
      try {
        wc.debugger.removeListener('message', onMessage)
        wc.debugger.removeListener('detach', stop)
      } catch {}
    }
  }
  wc.debugger.on('message', onMessage)
  wc.debugger.on('detach', stop)
  // Fetch.disable lets every paused request go on, so every paused or failing request is confirmed failed first.
  const lift = () => {
    try {
      stop()
      const pending = [...undecided]
      undecided.clear()
      if (wc.isDestroyed()) {
        try { release() } catch {}
        return
      }
      if (!pending.length && !failing.size && (!unconfirmedFail || !wc.isLoading())) {
        safeSend('Fetch.disable')
        try { release() } catch {}
        return
      }
      const drainPromise = new Promise<void>((resolveDrain) => {
        let finished = false
        let drainResolved = false
        let anyFailError = unconfirmedFail
        let cancelStopWait: (() => void) | undefined
        const releaseWaiters = () => {
          if (drainResolved) return
          drainResolved = true
          resolveDrain()
        }
        const onTimeout = () => {
          if (finished) return
          uncertain.add(wc)
          releaseWaiters()
        }
        const startFail = (requestId: string) => {
          const outcome = trackFail(requestId)
          void outcome.then((ok) => { if (!ok) anyFailError = true })
          return outcome
        }
        const drainListener = (_event: unknown, method: string, params: { requestId: string }) => {
          if (method === 'Fetch.requestPaused') void startFail(params.requestId)
        }
        const finishLift = () => {
          if (finished) return
          finished = true
          clearTimeout(timer)
          cancelStopWait?.()
          uncertain.delete(wc)
          if (!wc.isDestroyed()) {
            try {
              wc.debugger.removeListener('message', drainListener)
              wc.debugger.removeListener('detach', finishLift)
            } catch {}
          }
          wc.removeListener('destroyed', finishLift)
          if (isAttached()) safeSend('Fetch.disable')
          try { release() } catch {}
          releaseWaiters()
        }
        const drainFailing = async (initial: Promise<boolean>[] = []): Promise<void> => {
          let batch = initial.length ? initial : [...failing]
          while (!finished && batch.length > 0) {
            const results = await Promise.all(batch)
            if (results.some((ok) => !ok)) anyFailError = true
            batch = [...failing]
          }
        }
        const waitForStop = (): Promise<void> =>
          new Promise<void>((resolveStop) => {
            if (finished || !isAttached() || !wc.isLoading()) {
              resolveStop()
              return
            }
            const onStop = () => {
              cancelStopWait = undefined
              wc.removeListener('did-stop-loading', onStop)
              wc.removeListener('destroyed', onStop)
              if (!wc.isDestroyed()) {
                try { wc.debugger.removeListener('detach', onStop) } catch {}
              }
              resolveStop()
            }
            cancelStopWait = onStop
            wc.once('did-stop-loading', onStop)
            wc.once('destroyed', onStop)
            wc.debugger.once('detach', onStop)
            try { (wc as { stop?: () => void }).stop?.() } catch {}
            if (wc.isDestroyed() || !wc.isLoading()) onStop()
          })
        wc.debugger.on('message', drainListener)
        wc.once('destroyed', finishLift)
        wc.debugger.once('detach', finishLift)
        const timer = setTimeout(onTimeout, DRAIN_STOP_TIMEOUT_MS)
        timer.unref()
        const initial = [...failing, ...pending.map(startFail)]
        void (async () => {
          await drainFailing(initial)
          while (!finished && anyFailError && isAttached() && wc.isLoading()) {
            anyFailError = false
            await waitForStop()
            await drainFailing()
          }
          if (!finished) await drainFailing()
          finishLift()
        })()
      }).finally(() => {
        if (draining.get(wc) === drainPromise) draining.delete(wc)
      })
      draining.set(wc, drainPromise)
    } catch {
      try { release() } catch {}
    }
  }
  try {
    await send(wc, 'Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
  } catch {
    lift()
    return false
  }
  if (!isAttached()) {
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
