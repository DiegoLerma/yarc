import { EXTENSION_STORES } from '../../shared/url.ts'

const SUPPORTED_VERSIONS = new Set(['1.0', '1.1', '1.2', '1.3'])
const CDP_METHOD_PATTERN = /^[A-Za-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*$/
const EXTENSION_URL_PATTERN = /^chrome-extension:\/\/([a-p]{32})(?:\/|$)/
export const MAX_DEBUGGER_NAME_LENGTH = 40

// Electron's wc.debugger runs as a trusted client without Chrome's ExtensionDevToolsClientHost restrictions,
// so YARC uses exact, case-sensitive method and event allowlists audited from Claude in Chrome (v1.0.118).
// Any unlisted or future Chromium CDP method/event is refused by default until audited.
const ALLOWED_CDP_METHODS = new Set([
  // DOM (read-only lookup & search)
  'DOM.describeNode',
  'DOM.discardSearchResults',
  'DOM.enable',
  'DOM.getNodeForLocation',
  'DOM.performSearch',
  // Emulation
  'Emulation.setFocusEmulationEnabled',
  // Input (synthetic input is excluded from YARC user-gesture detection; editing commands match Chrome parity)
  'Input.cancelDragging',
  'Input.dispatchKeyEvent',
  'Input.dispatchMouseEvent',
  'Input.insertText',
  // Network (read-only request metadata & SW bypass)
  'Network.disable',
  'Network.enable',
  'Network.setBypassServiceWorker',
  // Page (tab-scoped screenshots, screencast, frames, layout, dialogs, stop/focus)
  'Page.bringToFront',
  'Page.captureScreenshot',
  'Page.enable',
  'Page.getFrameTree',
  'Page.getLayoutMetrics',
  'Page.getNavigationHistory',
  'Page.handleJavaScriptDialog',
  'Page.screencastFrameAck',
  'Page.startScreencast',
  'Page.stopLoading',
  'Page.stopScreencast',
  // Runtime (tab-scoped evaluation; contexts & *ObjectId isolated per extension)
  'Runtime.enable',
  'Runtime.evaluate'
])

const ALLOWED_CDP_EVENTS = new Set([
  'Network.loadingFailed',
  'Network.loadingFinished',
  'Network.requestWillBeSent',
  'Network.responseReceived',
  'Page.downloadProgress',
  'Page.downloadWillBegin',
  'Page.frameNavigated',
  'Page.frameRequestedNavigation',
  'Page.frameStartedNavigating',
  'Page.javascriptDialogClosed',
  'Page.javascriptDialogOpening',
  'Page.navigatedWithinDocument',
  'Page.screencastFrame',
  'Page.windowOpen',
  'Runtime.consoleAPICalled',
  'Runtime.exceptionThrown',
  'Runtime.executionContextCreated',
  'Runtime.executionContextDestroyed',
  'Runtime.executionContextsCleared'
])

export type DebuggerDetachReason = 'target_closed' | 'canceled_by_user'

export function extensionIdOf(url: string | undefined): string | undefined {
  return EXTENSION_URL_PATTERN.exec(url ?? '')?.[1]
}

export function truncateExtensionName(name: string, max = MAX_DEBUGGER_NAME_LENGTH): string {
  const clean = name.trim().replaceAll(/\s+/g, ' ')
  const chars = [...clean]
  if (chars.length <= max) return clean
  return `${chars.slice(0, Math.max(1, max - 1)).join('').trimEnd()}…`
}

export function isSupportedDebuggerVersion(version: unknown): version is string {
  return typeof version === 'string' && SUPPORTED_VERSIONS.has(version.trim())
}

export function isAllowedCdpEvent(method: string): boolean {
  return ALLOWED_CDP_EVENTS.has(method)
}

function isDebuggableHttpUrl(rawUrl: string): boolean {
  const parsed = URL.parse(rawUrl)
  if (!parsed) return false
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  return !EXTENSION_STORES.test(parsed.hostname.toLowerCase().replace(/\.+$/, ''))
}

export function isDebuggableTabUrl(rawUrl: string): boolean {
  if (rawUrl === 'about:blank' || rawUrl.startsWith('about:blank#')) return true
  return isDebuggableHttpUrl(rawUrl)
}

export function isDebuggableOrigin(origin: string | undefined): boolean {
  if (!origin || origin === 'null') return true
  return isDebuggableHttpUrl(origin)
}

export function isRestrictedSubframeUrl(rawUrl: string, extensionId: string): boolean {
  if (!rawUrl || rawUrl === 'about:blank' || rawUrl === 'about:srcdoc' || rawUrl.startsWith('about:blank#')) return false
  if (rawUrl.startsWith('blob:')) return isRestrictedSubframeUrl(rawUrl.slice(5), extensionId)
  if (rawUrl.startsWith('data:')) return false
  const frameExtId = extensionIdOf(rawUrl)
  if (frameExtId) return frameExtId !== extensionId
  return !isDebuggableHttpUrl(rawUrl)
}

export function isRestrictedSubframeOrigin(origin: string | undefined, extensionId: string): boolean {
  if (!origin || origin === 'null') return false
  return isRestrictedSubframeUrl(origin, extensionId)
}

export function isAllowedExecutionContext(
  context: { id?: unknown; origin?: unknown; auxData?: { isDefault?: unknown } } | undefined,
  extensionId: string
): boolean {
  if (!context || typeof context.id !== 'number') return false
  if (context.auxData?.isDefault === true) {
    return !isRestrictedSubframeOrigin(typeof context.origin === 'string' ? context.origin : undefined, extensionId)
  }
  return typeof context.origin === 'string' && extensionIdOf(context.origin) === extensionId
}

/** V8 Inspector RemoteObjectId format is "<isolateId>.<executionContextId>.<objectIndex>". */
export function parseObjectIdContext(objectId: unknown): number | undefined {
  if (typeof objectId !== 'string') return undefined
  const match = /^-?\d+\.(\d+)\.\d+$/.exec(objectId)
  return match ? Number(match[1]) : undefined
}

export function parseTargetTabId(rawTarget: unknown): number {
  if (!rawTarget || typeof rawTarget !== 'object') {
    throw new Error('Either tabId or targetId must be specified.')
  }
  const target = rawTarget as { tabId?: unknown; targetId?: unknown; extensionId?: unknown }
  if (target.extensionId !== undefined) {
    throw new Error('Debugging extension targets is not supported.')
  }
  if (target.tabId !== undefined) {
    if (typeof target.tabId !== 'number' || !Number.isInteger(target.tabId) || target.tabId < 0) {
      throw new Error(`Invalid tab id: ${String(target.tabId)}.`)
    }
    return target.tabId
  }
  if (typeof target.targetId === 'string') {
    const match = /^tab-(\d+)$/.exec(target.targetId)
    if (match) return Number(match[1])
    throw new Error(`No target with id: ${target.targetId}.`)
  }
  throw new Error('Either tabId or targetId must be specified.')
}

export function validateCdpCommand(rawMethod: unknown, rawParams: unknown): { method: string; params?: Record<string, unknown> } {
  if (typeof rawMethod !== 'string' || !CDP_METHOD_PATTERN.test(rawMethod)) {
    throw new Error(`Invalid debugger command: ${String(rawMethod)}.`)
  }
  if (!ALLOWED_CDP_METHODS.has(rawMethod)) {
    throw new Error(`Debugger command "${rawMethod}" is not allowed.`)
  }
  let params: Record<string, unknown> | undefined
  if (rawParams !== undefined && rawParams !== null) {
    if (typeof rawParams !== 'object' || Array.isArray(rawParams)) {
      throw new Error('Debugger command parameters must be an object.')
    }
    params = rawParams as Record<string, unknown>
  }
  return { method: rawMethod, params }
}

export function mapDetachReason(electronReason: string): DebuggerDetachReason {
  const normalized = electronReason.toLowerCase().replaceAll(/[\s.]+/g, '_')
  if (
    normalized.includes('target_closed') ||
    normalized.includes('render_process_gone') ||
    normalized.includes('crashed') ||
    normalized.includes('oom')
  ) {
    return 'target_closed'
  }
  return 'canceled_by_user'
}
