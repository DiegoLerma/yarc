// Registered before electron-chrome-extensions' preload, which freezes `chrome`.
import { contextBridge, ipcRenderer } from 'electron'
import { PAGE_IPC } from '../shared/ipc'

type Invoke = (method: string, args: unknown[]) => Promise<{ value?: unknown; error?: string }>

// Serialized into the extension's main world: cannot reference module-level bindings.
function install(invoke: Invoke): void {
  type ChromeRuntime = { id?: string; lastError?: { message: string } | undefined }
  type ChromeGlobal = {
    runtime?: ChromeRuntime
    identity?: Record<string, unknown>
  }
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
}

const isTopLevelExtensionFrame = typeof window !== 'undefined' && location.href.startsWith('chrome-extension://') && window === window.top
if (process.type === 'service-worker' || isTopLevelExtensionFrame) {
  const invoke: Invoke = (method, args) => ipcRenderer.invoke(PAGE_IPC.extensionApi, method, args)
  contextBridge.executeInMainWorld({ func: install, args: [invoke] })
}
