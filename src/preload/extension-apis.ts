// Registered before electron-chrome-extensions' preload, which freezes `chrome`.
import { contextBridge, ipcRenderer } from 'electron'
import { PAGE_IPC } from '../shared/ipc'

type Reply = { value?: unknown; error?: string }
type Invoke = (method: string, args: unknown[]) => Promise<Reply>
type Subscribe = (listener: (eventName: string, eventArgs: unknown[]) => void) => void

// Serialized into the extension's main world: cannot reference module-level bindings.
function install(invoke: Invoke, subscribe: Subscribe, isPageFrame: boolean): void {
  type ChromeManifest = { permissions?: unknown; optional_permissions?: unknown }
  type ChromeRuntime = {
    id?: string
    lastError?: { message: string } | undefined
    getManifest?: () => ChromeManifest
    getContexts?: (filter: unknown, callback?: (contexts: unknown[]) => void) => Promise<unknown[]> | undefined
    ContextType?: Record<string, string>
  }
  type ChromeGlobal = {
    runtime?: ChromeRuntime
    identity?: Record<string, unknown>
    gcm?: Record<string, unknown>
    sidePanel?: Record<string, unknown>
    debugger?: Record<string, unknown>
    tabs?: Record<string, unknown>
  }
  type Callback = (...args: unknown[]) => void
  const chrome = (globalThis as { chrome?: ChromeGlobal }).chrome
  const extensionId = chrome?.runtime?.id
  if (!chrome || !extensionId) return
  const manifest = typeof chrome.runtime?.getManifest === 'function' ? chrome.runtime.getManifest() : undefined
  const manifestPerms = [
    ...(Array.isArray(manifest?.permissions) ? manifest.permissions : []),
    ...(Array.isArray(manifest?.optional_permissions) ? manifest.optional_permissions : [])
  ]

  let pageSubscribed = false
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  subscribe((eventName, eventArgs) => {
    const bucket = listeners.get(eventName)
    if (!bucket) return
    const spread = Array.isArray(eventArgs) ? eventArgs : [eventArgs]
    for (const listener of [...bucket]) {
      try {
        listener(...spread)
      } catch (err) {
        console.error(err)
      }
    }
  })

  const makeEvent = (eventName: string) => {
    const bucket = new Set<(...args: unknown[]) => void>()
    listeners.set(eventName, bucket)
    return {
      addListener(listener: (...args: unknown[]) => void) {
        if (typeof listener !== 'function') return
        bucket.add(listener)
        if (isPageFrame && !pageSubscribed) {
          pageSubscribed = true
          void invoke('apis.listen', []).catch(() => {})
        }
      },
      removeListener(listener: (...args: unknown[]) => void) {
        bucket.delete(listener)
      },
      hasListener(listener: (...args: unknown[]) => void) {
        return bucket.has(listener)
      },
      hasListeners() {
        return bucket.size > 0
      }
    }
  }

  const runWithLastError = (message: string, callback: () => void): void => {
    // electron-chrome-extensions replaces chrome.runtime after this preload runs, so read it live.
    const runtime = chrome.runtime
    if (!runtime) {
      callback()
      return
    }
    const previous = Object.getOwnPropertyDescriptor(runtime, 'lastError')
    let defined = false
    let assigned = false
    try {
      Object.defineProperty(runtime, 'lastError', { value: { message }, configurable: true, writable: true, enumerable: true })
      defined = true
    } catch {
      try {
        runtime.lastError = { message }
        assigned = true
      } catch {}
    }
    try {
      callback()
    } finally {
      if (defined) {
        if (previous) Object.defineProperty(runtime, 'lastError', previous)
        else delete runtime.lastError
      } else if (assigned) {
        try {
          runtime.lastError = previous?.value
        } catch {}
      }
    }
  }

  const takeCallback = (args: unknown[]) => (typeof args.at(-1) === 'function' ? (args.pop() as Callback) : undefined)

  const settle = (pending: Promise<Reply>, callback: Callback | undefined) => {
    if (!callback) {
      return pending.then((reply) => {
        if (reply.error !== undefined) throw new Error(reply.error)
        return reply.value
      })
    }
    pending.then(
      (reply) => {
        if (reply.error !== undefined) {
          runWithLastError(reply.error, () => callback())
        } else if (reply.value === undefined) {
          callback()
        } else {
          callback(reply.value)
        }
      },
      (err: unknown) => {
        runWithLastError(err instanceof Error ? err.message : String(err), () => callback())
      }
    )
    return undefined
  }

  const call =
    (method: string) =>
    (...rawArgs: unknown[]) => {
      const callback = takeCallback(rawArgs)
      let pending: Promise<Reply>
      try {
        pending = invoke(method, rawArgs)
      } catch (err) {
        pending = Promise.reject(err)
      }
      return settle(pending, callback)
    }

  // Answered later, as Chrome does: code that reads state it sets up right after the call would otherwise run first.
  const answer =
    (reply: (args: unknown[]) => Reply) =>
    (...rawArgs: unknown[]) => {
      const callback = takeCallback(rawArgs)
      return settle(Promise.resolve(reply(rawArgs)), callback)
    }

  const silentEvent = () => {
    const listeners = new Set<unknown>()
    return {
      addListener: (listener: unknown) => void listeners.add(listener),
      removeListener: (listener: unknown) => void listeners.delete(listener),
      hasListener: (listener: unknown) => listeners.has(listener),
      hasListeners: () => listeners.size > 0
    }
  }

  if (manifestPerms.includes('tabGroups')) {
    const tabGroupsApi = {
      TAB_GROUP_ID_NONE: -1,
      Color: {
        GREY: 'grey',
        BLUE: 'blue',
        RED: 'red',
        YELLOW: 'yellow',
        GREEN: 'green',
        PINK: 'pink',
        PURPLE: 'purple',
        CYAN: 'cyan',
        ORANGE: 'orange'
      },
      get: call('tabGroups.get'),
      query: call('tabGroups.query'),
      update: call('tabGroups.update'),
      onCreated: makeEvent('tabGroups.onCreated'),
      onUpdated: makeEvent('tabGroups.onUpdated'),
      onMoved: makeEvent('tabGroups.onMoved'),
      onRemoved: makeEvent('tabGroups.onRemoved')
    }
    Object.defineProperty(chrome, 'tabGroups', { value: tabGroupsApi, enumerable: true, configurable: true })
  }

  const identityApi = {
    getRedirectURL(path?: string) {
      const cleanPath = path == null ? '' : String(path).replace(/^\/+/, '')
      return `https://${extensionId}.chromiumapp.org/${cleanPath}`
    },
    launchWebAuthFlow: call('identity.launchWebAuthFlow')
  }
  Object.defineProperty(chrome, 'identity', { value: identityApi, enumerable: true, configurable: true })

  const sidePanelApi = {
    setOptions: call('sidePanel.setOptions'),
    getOptions: call('sidePanel.getOptions'),
    open: call('sidePanel.open'),
    close: call('sidePanel.close'),
    setPanelBehavior: call('sidePanel.setPanelBehavior'),
    getPanelBehavior: call('sidePanel.getPanelBehavior')
  }
  Object.defineProperty(chrome, 'sidePanel', { value: sidePanelApi, enumerable: true, configurable: true })

  // Chromium's own answers without Google's push service (gcm_api.cc, instance_id_api.cc); Superhuman's extension subscribes at startup.
  if (!chrome.gcm && manifestPerms.includes('gcm')) {
    const instanceIdDisabled = answer(() => ({ error: 'Instance ID is currently disabled.' }))
    const gcmApi = {
      MAX_MESSAGE_SIZE: 4096,
      register: answer(() => ({ error: 'Server error occurred.' })),
      unregister: answer(() => ({ error: 'Function was called with invalid parameters.' })),
      send: answer(([message]) => ({ value: (message as { messageId?: unknown } | undefined)?.messageId })),
      onMessage: silentEvent(),
      onMessagesDeleted: silentEvent(),
      onSendError: silentEvent()
    }
    const instanceIdApi = {
      getID: instanceIdDisabled,
      getCreationTime: instanceIdDisabled,
      getToken: instanceIdDisabled,
      deleteToken: instanceIdDisabled,
      deleteID: instanceIdDisabled,
      onTokenRefresh: silentEvent()
    }
    Object.defineProperty(chrome, 'gcm', { value: gcmApi, enumerable: true, configurable: true })
    Object.defineProperty(chrome, 'instanceID', { value: instanceIdApi, enumerable: true, configurable: true })
  }

  if (manifestPerms.includes('debugger')) {
    const debuggerApi = {
      attach: call('debugger.attach'),
      detach: call('debugger.detach'),
      sendCommand: call('debugger.sendCommand'),
      getTargets: call('debugger.getTargets'),
      onEvent: makeEvent('debugger.onEvent'),
      onDetach: makeEvent('debugger.onDetach')
    }
    Object.defineProperty(chrome, 'debugger', { value: debuggerApi, enumerable: true, configurable: true })
  }

  const captureVisibleTab = (...rawArgs: unknown[]) => {
    const callback = typeof rawArgs.at(-1) === 'function' ? (rawArgs.pop() as (...args: unknown[]) => void) : undefined
    while (rawArgs.length > 0 && rawArgs.at(-1) === undefined) rawArgs.pop()
    let windowId: unknown
    let options: unknown
    if (rawArgs.length === 1 && rawArgs[0] !== null && typeof rawArgs[0] === 'object') {
      options = rawArgs[0]
    } else {
      windowId = rawArgs[0]
      options = rawArgs[1]
    }
    const forward = callback ? [windowId, options, callback] : [windowId, options]
    return call('tabs.captureVisibleTab')(...forward)
  }
  const tabsBase: Record<string, unknown> = chrome.tabs ?? {}
  if (!chrome.tabs) Object.defineProperty(chrome, 'tabs', { value: tabsBase, enumerable: true, configurable: true })
  Object.assign(tabsBase, {
    TAB_ID_NONE: -1,
    ...(manifestPerms.includes('tabGroups') ? { group: call('tabs.group'), ungroup: call('tabs.ungroup') } : {}),
    MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND: 2,
    captureVisibleTab
  })

  const baseRuntime = chrome.runtime
  if (!baseRuntime) return
  const nativeGetContexts = typeof baseRuntime.getContexts === 'function' ? baseRuntime.getContexts.bind(baseRuntime) : undefined

  const getContexts = (filter: unknown, callback?: (contexts: unknown[]) => void) => {
    const queryFilter = filter && typeof filter === 'object' ? filter : {}
    const merged = (async (): Promise<{ value?: unknown; error?: string }> => {
      const [nativeList, panelReply] = await Promise.all([
        nativeGetContexts ? new Promise((resolve) => resolve(nativeGetContexts(queryFilter))).catch(() => []) : Promise.resolve([]),
        invoke('runtime.getContexts', [queryFilter])
      ])
      if (panelReply.error !== undefined) return { error: panelReply.error }
      const panelList = Array.isArray(panelReply.value) ? panelReply.value : []
      const seen = new Set<string>()
      const combined: unknown[] = []
      for (const item of [...(Array.isArray(nativeList) ? nativeList : []), ...panelList]) {
        const id = item && typeof item === 'object' && 'contextId' in item ? String((item as { contextId: unknown }).contextId) : ''
        if (id && seen.has(id)) continue
        if (id) seen.add(id)
        combined.push(item)
      }
      return { value: combined }
    })()
    return settle(merged, callback as ((...args: unknown[]) => void) | undefined)
  }

  const contextTypes = {
    TAB: 'TAB',
    POPUP: 'POPUP',
    BACKGROUND: 'BACKGROUND',
    OFFSCREEN_DOCUMENT: 'OFFSCREEN_DOCUMENT',
    SIDE_PANEL: 'SIDE_PANEL',
    DEVELOPER_TOOLS: 'DEVELOPER_TOOLS'
  }
  try {
    Object.defineProperty(baseRuntime, 'getContexts', { value: getContexts, enumerable: true, configurable: true })
    if (!baseRuntime.ContextType) {
      Object.defineProperty(baseRuntime, 'ContextType', { value: contextTypes, enumerable: true, configurable: true })
    }
  } catch {}
}

const isTopLevelExtensionFrame = typeof window !== 'undefined' && location.href.startsWith('chrome-extension://') && window === window.top
if (process.type === 'service-worker' || isTopLevelExtensionFrame) {
  const invoke: Invoke = (method, args) => ipcRenderer.invoke(PAGE_IPC.extensionApi, method, args)
  const subscribe: Subscribe = (listener) => {
    ipcRenderer.on(PAGE_IPC.extensionEvent, (_event, eventName: string, eventArgs: unknown[]) => listener(eventName, eventArgs))
  }
  contextBridge.executeInMainWorld({ func: install, args: [invoke, subscribe, isTopLevelExtensionFrame] })
}
