// Registered before electron-chrome-extensions' preload, which freezes `chrome`.
import { contextBridge, ipcRenderer } from 'electron'
import { PAGE_IPC } from '../shared/ipc'

type Reply = { value?: unknown; error?: string }
type Invoke = (method: string, args: unknown[]) => Promise<Reply>

// Serialized into the extension's main world: cannot reference module-level bindings.
function install(invoke: Invoke): void {
  type ChromeRuntime = { id?: string; lastError?: { message: string } | undefined; getManifest?: () => { permissions?: unknown[]; optional_permissions?: unknown[] } }
  type ChromeGlobal = {
    runtime?: ChromeRuntime
    identity?: Record<string, unknown>
    gcm?: Record<string, unknown>
  }
  type Callback = (...args: unknown[]) => void
  const chrome = (globalThis as { chrome?: ChromeGlobal }).chrome
  const extensionId = chrome?.runtime?.id
  if (!chrome || !extensionId) return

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

  const identityApi = {
    getRedirectURL(path?: string) {
      const cleanPath = path == null ? '' : String(path).replace(/^\/+/, '')
      return `https://${extensionId}.chromiumapp.org/${cleanPath}`
    },
    launchWebAuthFlow: call('identity.launchWebAuthFlow')
  }
  Object.defineProperty(chrome, 'identity', { value: identityApi, enumerable: true, configurable: true })

  // Chromium's own answers without Google's push service (gcm_api.cc, instance_id_api.cc); Superhuman's extension subscribes at startup.
  const manifest = chrome.runtime?.getManifest?.()
  // YARC grants every optional permission an extension asks for, so one that may ask for gcm gets its answers from the start.
  if (!chrome.gcm && [...(manifest?.permissions ?? []), ...(manifest?.optional_permissions ?? [])].includes('gcm')) {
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
}

const isTopLevelExtensionFrame = typeof window !== 'undefined' && location.href.startsWith('chrome-extension://') && window === window.top
if (process.type === 'service-worker' || isTopLevelExtensionFrame) {
  const invoke: Invoke = (method, args) => ipcRenderer.invoke(PAGE_IPC.extensionApi, method, args)
  contextBridge.executeInMainWorld({ func: install, args: [invoke] })
}
