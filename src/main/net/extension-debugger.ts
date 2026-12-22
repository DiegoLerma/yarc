import type { Extension, WebContents } from 'electron'
import { attachExternalDebugger, detachExternalDebugger, sendExternalDebuggerCommand } from '../core/page-devtools'
import type { ExtensionApis } from './extension-apis'
import {
  extensionIdOf,
  isAllowedCdpEvent,
  isAllowedExecutionContext,
  isDebuggableOrigin,
  isDebuggableTabUrl,
  isRestrictedSubframeOrigin,
  isRestrictedSubframeUrl,
  isSupportedDebuggerVersion,
  mapDetachReason,
  parseObjectIdContext,
  parseTargetTabId,
  truncateExtensionName,
  validateCdpCommand,
  type DebuggerDetachReason
} from './extension-debugger-policy'

export interface DebuggerTabTarget {
  tabId: number
  wc: WebContents
  title: string
  url: string
}

export interface DebuggerIndicator {
  extensionId: string
  extensionName: string
}

export interface ExtensionDebuggerHost {
  tabForId(tabId: number): DebuggerTabTarget | undefined
  listTabs(): DebuggerTabTarget[]
  onDebuggerChanged(tabId: number): void
}

interface AttachedDebugger {
  tabId: number
  extensionId: string
  extensionName: string
  wc: WebContents
  unwatchNavigation: () => void
  releaseWorker: () => void
  runtimeEnabled: boolean
  allowedContexts: Set<number>
  allowedUniqueContexts: Set<string>
  blockedRequestIds: Set<string>
}

const MAX_BLOCKED_REQUEST_IDS = 2000

function recordBlockedRequest(session: AttachedDebugger, requestId: unknown): void {
  if (typeof requestId !== 'string' || !requestId) return
  if (session.blockedRequestIds.size >= MAX_BLOCKED_REQUEST_IDS) {
    const oldest = session.blockedRequestIds.values().next().value
    if (oldest !== undefined) session.blockedRequestIds.delete(oldest)
  }
  session.blockedRequestIds.add(requestId)
}

interface CdpStackTrace {
  callFrames?: Array<{ url?: unknown }>
  parent?: CdpStackTrace
}

function foreignExtensionOf(url: unknown, extensionId: string): boolean {
  if (typeof url !== 'string' || !url) return false
  const unwrapped = url.startsWith('blob:') ? url.slice(5) : url
  const owner = extensionIdOf(unwrapped)
  return Boolean(owner && owner !== extensionId)
}

function hasForeignExtensionUrl(extensionId: string, url: unknown, stack?: CdpStackTrace): boolean {
  if (foreignExtensionOf(url, extensionId)) return true
  for (let trace = stack; trace; trace = trace.parent) {
    for (const frame of trace.callFrames ?? []) {
      if (foreignExtensionOf(frame?.url, extensionId)) return true
    }
  }
  return false
}

function clearContexts(session: AttachedDebugger): void {
  session.allowedContexts.clear()
  session.allowedUniqueContexts.clear()
}

function isDebuggableTarget(wc: WebContents, extensionId: string): boolean {
  if (!isDebuggableTabUrl(wc.getURL())) return false
  const mainFrame = wc.mainFrame
  if (!mainFrame) return false
  if (!isDebuggableOrigin(mainFrame.origin)) return false
  for (const frame of mainFrame.framesInSubtree) {
    if (frame === mainFrame) continue
    if (isRestrictedSubframeUrl(frame.url, extensionId) || isRestrictedSubframeOrigin(frame.origin, extensionId)) return false
  }
  return true
}

function assertAllowedObjectId(session: AttachedDebugger, objectId: unknown): void {
  const contextId = parseObjectIdContext(objectId)
  if (contextId === undefined || !session.allowedContexts.has(contextId)) {
    throw new Error('Cannot access execution context.')
  }
}

function assertAllowedContextParams(session: AttachedDebugger, params: Record<string, unknown> | undefined): void {
  if (!params) return
  if (params.contextId !== undefined && (typeof params.contextId !== 'number' || !session.allowedContexts.has(params.contextId))) {
    throw new Error('Cannot access execution context.')
  }
  if (
    params.executionContextId !== undefined &&
    (typeof params.executionContextId !== 'number' || !session.allowedContexts.has(params.executionContextId))
  ) {
    throw new Error('Cannot access execution context.')
  }
  if (
    params.uniqueContextId !== undefined &&
    (typeof params.uniqueContextId !== 'string' || !session.allowedUniqueContexts.has(params.uniqueContextId))
  ) {
    throw new Error('Cannot access execution context.')
  }
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && (key === 'objectId' || key.endsWith('ObjectId'))) {
      assertAllowedObjectId(session, value)
    }
  }
  if (Array.isArray(params.arguments)) {
    for (const arg of params.arguments) {
      if (arg && typeof arg === 'object' && (arg as { objectId?: unknown }).objectId !== undefined) {
        assertAllowedObjectId(session, (arg as { objectId?: unknown }).objectId)
      }
    }
  }
}

function rememberDefaultWorldObject(session: AttachedDebugger, result: unknown): void {
  if (!result || typeof result !== 'object') return
  const payload = result as {
    result?: { objectId?: unknown }
    exceptionDetails?: { exception?: { objectId?: unknown } }
  }
  for (const objectId of [payload.result?.objectId, payload.exceptionDetails?.exception?.objectId]) {
    const contextId = parseObjectIdContext(objectId)
    if (contextId !== undefined) session.allowedContexts.add(contextId)
  }
}

export class ExtensionDebuggers {
  private readonly attached = new Map<number, AttachedDebugger>()

  constructor(
    private readonly apis: ExtensionApis,
    private readonly host: ExtensionDebuggerHost
  ) {
    apis.register('debugger.attach', (extension, args) => this.attach(extension, args))
    apis.register('debugger.detach', (extension, args) => this.detach(extension, args))
    apis.register('debugger.sendCommand', (extension, args) => this.sendCommand(extension, args))
    apis.register('debugger.getTargets', (extension) => this.getTargets(extension))
  }

  indicatorFor(tabId: number): DebuggerIndicator | undefined {
    const session = this.attached.get(tabId)
    if (!session || session.wc.isDestroyed()) return undefined
    return { extensionId: session.extensionId, extensionName: session.extensionName }
  }

  activeSessions(): Array<{ tabId: number; extensionId: string; extensionName: string }> {
    const active: Array<{ tabId: number; extensionId: string; extensionName: string }> = []
    for (const session of this.attached.values()) {
      if (!session.wc.isDestroyed()) {
        active.push({ tabId: session.tabId, extensionId: session.extensionId, extensionName: session.extensionName })
      }
    }
    return active
  }

  detachByUser(tabId: number): boolean {
    const session = this.attached.get(tabId)
    if (!session) return false
    this.releaseSession(session, 'canceled_by_user')
    return true
  }

  tabRemoved(tabId: number): void {
    const session = this.attached.get(tabId)
    if (!session) return
    this.releaseSession(session, 'target_closed')
  }

  detachExtension(extensionId: string, notify = true, excludeTabIds?: ReadonlySet<number>): void {
    for (const session of [...this.attached.values()]) {
      if (session.extensionId === extensionId && !excludeTabIds?.has(session.tabId)) {
        this.releaseSession(session, notify ? 'canceled_by_user' : undefined)
      }
    }
  }

  private attach(extension: Extension, args: unknown[]): undefined {
    this.apis.requirePermission(extension, 'debugger')
    const tabId = parseTargetTabId(args[0])
    if (!isSupportedDebuggerVersion(args[1])) {
      throw new Error(`Requested protocol version is not supported: ${String(args[1])}.`)
    }
    const target = this.host.tabForId(tabId)
    if (!target || target.wc.isDestroyed()) throw new Error(`No tab with id: ${tabId}.`)
    const wc = target.wc
    if (!isDebuggableTarget(wc, extension.id)) {
      throw new Error('Cannot attach to this target.')
    }
    const detachCurrent = (): void => {
      const current = this.attached.get(tabId)
      if (current?.extensionId === extension.id) this.releaseSession(current, 'canceled_by_user')
    }
    const checkNavigation = (isMainFrame: boolean, url: string): void => {
      if (isMainFrame ? !isDebuggableTabUrl(url) : isRestrictedSubframeUrl(url, extension.id)) {
        detachCurrent()
      }
    }
    // Detach before network requests start so Network.enable cannot observe a restricted origin like the Chrome Web Store.
    const onStartNav = (details: { isSameDocument: boolean; isMainFrame: boolean; url: string }) => {
      if (!details.isSameDocument) checkNavigation(details.isMainFrame, details.url)
    }
    const onRedirect = (details: { isMainFrame: boolean; url: string }) => {
      checkNavigation(details.isMainFrame, details.url)
    }
    const onDidNav = (_event: Electron.Event, url: string) => {
      if (!isDebuggableTabUrl(url) || !isDebuggableTarget(wc, extension.id)) {
        detachCurrent()
        return
      }
      const current = this.attached.get(tabId)
      if (current?.extensionId === extension.id) {
        current.blockedRequestIds.clear()
        if (!current.runtimeEnabled) clearContexts(current)
      }
    }
    const onFrameNav = (_event: Electron.Event, url: string, _code: number, _status: string, isMainFrame: boolean) => {
      if (!isMainFrame && (isRestrictedSubframeUrl(url, extension.id) || !isDebuggableTarget(wc, extension.id))) detachCurrent()
    }
    const unwatchNavigation = (): void => {
      if (wc.isDestroyed()) return
      wc.off('did-start-navigation', onStartNav)
      wc.off('did-redirect-navigation', onRedirect)
      wc.off('did-navigate', onDidNav)
      wc.off('did-frame-navigate', onFrameNav)
    }
    attachExternalDebugger(
      wc,
      extension.id,
      args[1].trim(),
      (cdpMethod, params) => {
        const current = this.attached.get(tabId)
        if (!current || current.extensionId !== extension.id) return
        if (!this.filterCdpEvent(current, cdpMethod, params ?? {})) return
        this.apis.sendEvent(extension.id, 'debugger.onEvent', [{ tabId }, cdpMethod, params ?? {}])
      },
      (rawReason) => {
        const current = this.attached.get(tabId)
        if (!current || current.extensionId !== extension.id) return
        this.attached.delete(tabId)
        current.unwatchNavigation()
        current.releaseWorker()
        this.host.onDebuggerChanged(tabId)
        this.apis.sendEvent(extension.id, 'debugger.onDetach', [{ tabId }, mapDetachReason(rawReason)])
      }
    )
    wc.on('did-start-navigation', onStartNav)
    wc.on('did-redirect-navigation', onRedirect)
    wc.on('did-navigate', onDidNav)
    wc.on('did-frame-navigate', onFrameNav)
    this.attached.set(tabId, {
      tabId,
      extensionId: extension.id,
      extensionName: truncateExtensionName(extension.name),
      wc,
      unwatchNavigation,
      releaseWorker: this.apis.holdWorker(extension.id),
      runtimeEnabled: false,
      allowedContexts: new Set(),
      allowedUniqueContexts: new Set(),
      blockedRequestIds: new Set()
    })
    this.host.onDebuggerChanged(tabId)
    return undefined
  }

  private detach(extension: Extension, args: unknown[]): undefined {
    this.apis.requirePermission(extension, 'debugger')
    const tabId = parseTargetTabId(args[0])
    const session = this.attached.get(tabId)
    if (!session || session.extensionId !== extension.id) {
      throw new Error(`Debugger is not attached to the tab with id: ${tabId}.`)
    }
    this.releaseSession(session)
    return undefined
  }

  private async sendCommand(extension: Extension, args: unknown[]): Promise<unknown> {
    this.apis.requirePermission(extension, 'debugger')
    const tabId = parseTargetTabId(args[0])
    const session = this.attached.get(tabId)
    if (!session || session.extensionId !== extension.id || session.wc.isDestroyed()) {
      throw new Error(`Debugger is not attached to the tab with id: ${tabId}.`)
    }
    if (!isDebuggableTarget(session.wc, extension.id)) {
      this.releaseSession(session, 'canceled_by_user')
      throw new Error('Cannot debug a restricted URL.')
    }
    const { method: cdpMethod, params } = validateCdpCommand(args[1], args[2])
    assertAllowedContextParams(session, params)
    const wasRuntimeEnabled = session.runtimeEnabled
    if (cdpMethod === 'Runtime.enable') session.runtimeEnabled = true
    try {
      const result = await sendExternalDebuggerCommand(session.wc, extension.id, cdpMethod, params)
      if (cdpMethod === 'Network.disable' && this.attached.get(tabId) === session) session.blockedRequestIds.clear()
      const implicitDefaultWorld =
        cdpMethod === 'Runtime.evaluate' && params?.contextId === undefined && params?.uniqueContextId === undefined
      if (implicitDefaultWorld && this.attached.get(tabId) === session) rememberDefaultWorldObject(session, result)
      return result
    } catch (err) {
      if (cdpMethod === 'Runtime.enable' && this.attached.get(tabId) === session) session.runtimeEnabled = wasRuntimeEnabled
      throw err
    }
  }

  private getTargets(extension: Extension) {
    this.apis.requirePermission(extension, 'debugger')
    return this.host
      .listTabs()
      .filter((tab) => !tab.wc.isDestroyed() && isDebuggableTarget(tab.wc, extension.id))
      .map((tab) => {
        const owner = this.attached.get(tab.tabId)
        return {
          type: 'page',
          id: `tab-${tab.tabId}`,
          tabId: tab.tabId,
          attached: Boolean(owner) || tab.wc.isDevToolsOpened(),
          title: tab.title,
          url: tab.url
        }
      })
  }

  private filterCdpEvent(session: AttachedDebugger, method: string, params: Record<string, unknown>): boolean {
    if (!isAllowedCdpEvent(method)) return false
    if (method === 'Runtime.executionContextsCleared') {
      clearContexts(session)
      return true
    }
    if (method === 'Runtime.executionContextCreated') {
      const context = params.context as { id?: number; origin?: string; uniqueId?: string; auxData?: { isDefault?: boolean } } | undefined
      if (isAllowedExecutionContext(context, session.extensionId)) {
        session.allowedContexts.add(context!.id!)
        if (typeof context!.uniqueId === 'string') session.allowedUniqueContexts.add(context!.uniqueId)
        return true
      }
      return false
    }
    if (method === 'Runtime.executionContextDestroyed') {
      const contextId = typeof params.executionContextId === 'number' ? params.executionContextId : undefined
      const uniqueId = typeof params.executionContextUniqueId === 'string' ? params.executionContextUniqueId : undefined
      const allowed =
        (contextId !== undefined && session.allowedContexts.has(contextId)) ||
        (uniqueId !== undefined && session.allowedUniqueContexts.has(uniqueId))
      if (contextId !== undefined) session.allowedContexts.delete(contextId)
      if (uniqueId !== undefined) session.allowedUniqueContexts.delete(uniqueId)
      return allowed
    }
    if (method === 'Runtime.consoleAPICalled') {
      return typeof params.executionContextId === 'number' && session.allowedContexts.has(params.executionContextId)
    }
    if (method === 'Runtime.exceptionThrown') {
      const details = params.exceptionDetails as
        | { executionContextId?: unknown; url?: unknown; stackTrace?: CdpStackTrace }
        | undefined
      if (typeof details?.executionContextId === 'number' && !session.allowedContexts.has(details.executionContextId)) {
        return false
      }
      return !hasForeignExtensionUrl(session.extensionId, details?.url, details?.stackTrace)
    }
    if (method.startsWith('Network.')) {
      if (typeof params.requestId === 'string' && session.blockedRequestIds.has(params.requestId)) return false
      if (method === 'Network.requestWillBeSent') {
        const request = params.request as { url?: unknown } | undefined
        const redirectResponse = params.redirectResponse as { url?: unknown } | undefined
        const initiator = params.initiator as { url?: unknown; stack?: CdpStackTrace } | undefined
        if (
          hasForeignExtensionUrl(session.extensionId, request?.url) ||
          hasForeignExtensionUrl(session.extensionId, redirectResponse?.url) ||
          hasForeignExtensionUrl(session.extensionId, initiator?.url, initiator?.stack)
        ) {
          recordBlockedRequest(session, params.requestId)
          return false
        }
      } else if (method === 'Network.responseReceived') {
        const response = params.response as { url?: unknown } | undefined
        if (hasForeignExtensionUrl(session.extensionId, response?.url)) {
          recordBlockedRequest(session, params.requestId)
          return false
        }
      }
    }
    return true
  }

  private releaseSession(session: AttachedDebugger, reason?: DebuggerDetachReason): void {
    if (this.attached.get(session.tabId) !== session) return
    this.attached.delete(session.tabId)
    session.unwatchNavigation()
    session.releaseWorker()
    detachExternalDebugger(session.wc, session.extensionId)
    this.host.onDebuggerChanged(session.tabId)
    if (reason) this.apis.sendEvent(session.extensionId, 'debugger.onDetach', [{ tabId: session.tabId }, reason])
  }
}
