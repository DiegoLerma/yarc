const SUPPORTED_VERSIONS = new Set(['1.0', '1.1', '1.2', '1.3'])
const CDP_METHOD_PATTERN = /^[A-Za-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*$/
// Electron's wc.debugger runs as a trusted client without Chrome's ExtensionDevToolsClientHost restrictions, so YARC enforces a tab-scoped allowlist.
const ALLOWED_CDP_DOMAINS = new Set([
  'accessibility',
  'animation',
  'console',
  'css',
  'dom',
  'domdebugger',
  'domsnapshot',
  'emulation',
  'fetch',
  'input',
  'layertree',
  'log',
  'network',
  'overlay',
  'page',
  'performance',
  'profiler',
  'runtime'
])
const BLOCKED_CDP_METHODS = new Set([
  'dom.getfileinfo',
  'dom.setfileinputfiles',
  'network.clearbrowsercache',
  'network.clearbrowsercookies',
  'network.deletecookies',
  'network.getallcookies',
  'network.getcookies',
  'network.setcookie',
  'network.setcookies',
  'page.close',
  'page.setdownloadbehavior'
])
const EXTENSION_STORES = /(^|\.)chromewebstore\.google\.com$|^chrome\.google\.com$|^microsoftedge\.microsoft\.com$/
const EXTENSION_URL_PATTERN = /^chrome-extension:\/\/([a-p]{32})(?:\/|$)/

export type DebuggerDetachReason = 'target_closed' | 'canceled_by_user'

export function extensionIdOf(url: string | undefined): string | undefined {
  return EXTENSION_URL_PATTERN.exec(url ?? '')?.[1]
}

export function isSupportedDebuggerVersion(version: unknown): version is string {
  return typeof version === 'string' && SUPPORTED_VERSIONS.has(version.trim())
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
  extensionId: string,
  createdWorlds: ReadonlySet<number>
): boolean {
  if (!context || typeof context.id !== 'number') return false
  if (context.auxData?.isDefault === true) return true
  if (typeof context.origin === 'string' && extensionIdOf(context.origin) === extensionId) return true
  return createdWorlds.has(context.id)
}

/** V8 Inspector RemoteObjectId format is "<isolateId>.<executionContextId>.<objectIndex>". */
export function parseObjectIdContext(objectId: unknown): number | undefined {
  if (typeof objectId !== 'string') return undefined
  const match = /^-?\d+\.(\d+)\.\d+$/.exec(objectId)
  return match ? Number(match[1]) : undefined
}

function isAllowedFetchLocation(rawLocation: string): boolean {
  const trimmed = rawLocation.trim()
  if (!trimmed) return true
  if (trimmed.startsWith('//')) return isDebuggableHttpUrl(`https:${trimmed}`)
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) return isDebuggableHttpUrl(trimmed)
  return true
}

function checkResponseHeaders(rawMethod: string, headers: unknown): void {
  if (!Array.isArray(headers)) return
  for (const header of headers) {
    if (!header || typeof header !== 'object') continue
    const { name, value } = header as { name?: unknown; value?: unknown }
    if (typeof name === 'string' && name.toLowerCase() === 'location' && (typeof value !== 'string' || !isAllowedFetchLocation(value))) {
      throw new Error(`Debugger command "${rawMethod}" cannot redirect to a restricted URL.`)
    }
  }
}

function checkEncodedHeaderBlock(rawMethod: string, encoded: unknown, separator: '\0' | '\n'): void {
  if (encoded === undefined) return
  if (typeof encoded !== 'string') {
    throw new Error(`Debugger command "${rawMethod}" received invalid response headers.`)
  }
  const decoded = Buffer.from(encoded, 'base64').toString('latin1')
  const head = separator === '\n' ? decoded.split(/\r?\n\r?\n/, 1)[0] : decoded
  for (const line of head.split(separator === '\0' ? '\0' : /\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon === -1) continue
    if (line.slice(0, colon).trim().toLowerCase() === 'location' && !isAllowedFetchLocation(line.slice(colon + 1))) {
      throw new Error(`Debugger command "${rawMethod}" cannot redirect to a restricted URL.`)
    }
  }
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
  const lowerMethod = rawMethod.toLowerCase()
  const lowerDomain = lowerMethod.split('.')[0]
  if (!ALLOWED_CDP_DOMAINS.has(lowerDomain) || BLOCKED_CDP_METHODS.has(lowerMethod)) {
    throw new Error(`Debugger command "${rawMethod}" is not allowed.`)
  }
  let params: Record<string, unknown> | undefined
  if (rawParams !== undefined && rawParams !== null) {
    if (typeof rawParams !== 'object' || Array.isArray(rawParams)) {
      throw new Error('Debugger command parameters must be an object.')
    }
    params = rawParams as Record<string, unknown>
  }
  if (lowerMethod === 'page.navigate' && params?.url !== undefined) {
    if (typeof params.url !== 'string' || !isDebuggableTabUrl(params.url)) {
      throw new Error('Cannot navigate a debugged tab to a restricted URL.')
    }
  }
  if (lowerMethod === 'page.createisolatedworld' && (params?.grantUniveralAccess || params?.grantUniversalAccess)) {
    throw new Error('Debugger command "Page.createIsolatedWorld" cannot grant universal access.')
  }
  if (lowerMethod === 'runtime.addbinding') {
    if (params?.executionContextName !== undefined || typeof params?.executionContextId !== 'number') {
      throw new Error('Debugger command "Runtime.addBinding" requires an allowed executionContextId.')
    }
  }
  if ((lowerMethod === 'fetch.continuerequest' || lowerMethod === 'network.continueinterceptedrequest') && params?.url !== undefined) {
    if (typeof params.url !== 'string' || !isDebuggableHttpUrl(params.url)) {
      throw new Error(`Debugger command "${rawMethod}" only allows HTTP(S) URLs.`)
    }
  }
  if (lowerMethod === 'fetch.fulfillrequest' || lowerMethod === 'fetch.continueresponse') {
    checkResponseHeaders(rawMethod, params?.responseHeaders)
    checkEncodedHeaderBlock(rawMethod, params?.binaryResponseHeaders, '\0')
  }
  if (lowerMethod === 'network.continueinterceptedrequest') {
    checkEncodedHeaderBlock(rawMethod, params?.rawResponse, '\n')
  }
  if (lowerMethod === 'input.dispatchdragevent' && params?.data && typeof params.data === 'object') {
    const files = (params.data as { files?: unknown }).files
    if (files !== undefined && (!Array.isArray(files) || files.length > 0)) {
      throw new Error('Debugger command "Input.dispatchDragEvent" cannot attach local files.')
    }
  }
  if (lowerMethod === 'network.loadnetworkresource') {
    if (typeof params?.url !== 'string' || !isDebuggableHttpUrl(params.url)) {
      throw new Error('Debugger command "Network.loadNetworkResource" only allows HTTP(S) URLs.')
    }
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
