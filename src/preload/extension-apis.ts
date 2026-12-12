// Registered before electron-chrome-extensions' preload, which freezes `chrome`.
import { contextBridge, ipcRenderer } from 'electron'
import { PAGE_IPC } from '../shared/ipc'

type Invoke = (method: string, args: unknown[]) => Promise<{ value?: unknown; error?: string }>
type Subscribe = (listener: (eventName: string, eventArgs: unknown[]) => void) => void

// Serialized into the extension's main world: cannot reference module-level bindings.
function install(invoke: Invoke, subscribe: Subscribe, isPageFrame: boolean): void {
  type ChromeManifest = { permissions?: unknown; optional_permissions?: unknown }
  type ChromeRuntime = { id?: string; lastError?: { message: string } | undefined; getManifest?: () => ChromeManifest }
  type ChromeGlobal = {
    runtime?: ChromeRuntime
    identity?: Record<string, unknown>
    debugger?: Record<string, unknown>
  }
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

  const call =
    (method: string) =>
    (...rawArgs: unknown[]) => {
      const callback = typeof rawArgs.at(-1) === 'function' ? (rawArgs.pop() as (...args: unknown[]) => void) : undefined
      let pending: Promise<{ value?: unknown; error?: string }>
      try {
        pending = invoke(method, rawArgs)
      } catch (err) {
        pending = Promise.reject(err)
      }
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

  const identityApi = {
    getRedirectURL(path?: string) {
      const cleanPath = path == null ? '' : String(path).replace(/^\/+/, '')
      return `https://${extensionId}.chromiumapp.org/${cleanPath}`
    },
    launchWebAuthFlow: call('identity.launchWebAuthFlow')
  }
  Object.defineProperty(chrome, 'identity', { value: identityApi, enumerable: true, configurable: true })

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
}

const isTopLevelExtensionFrame = typeof window !== 'undefined' && location.href.startsWith('chrome-extension://') && window === window.top
if (process.type === 'service-worker' || isTopLevelExtensionFrame) {
  const invoke: Invoke = (method, args) => ipcRenderer.invoke(PAGE_IPC.extensionApi, method, args)
  const subscribe: Subscribe = (listener) => {
    ipcRenderer.on(PAGE_IPC.extensionEvent, (_event, eventName: string, eventArgs: unknown[]) => listener(eventName, eventArgs))
  }
  contextBridge.executeInMainWorld({ func: install, args: [invoke, subscribe, isTopLevelExtensionFrame] })
}
