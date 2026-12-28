// Electron can only answer "denied" for a site nobody has answered yet (electron/electron#36232). Chrome says "default" and "prompt", and WhatsApp Web only offers notifications then.
import { contextBridge, ipcRenderer } from 'electron'
import { PAGE_IPC } from '../shared/ipc'

type Page = Window & typeof globalThis

// Serialized into the page's world before its first script: whatever it looks up later, the page can have replaced.
function answerLikeChrome(mayStillAsk: () => boolean): (frame: HTMLIFrameElement) => void {
  // V8 hands a page's own Error.prepareStackTrace every function on the stack that isn't strict.
  'use strict'
  const { Proxy } = window as Page
  const { apply, defineProperty, getOwnPropertyDescriptor } = Reflect
  const { captureStackTrace } = Error
  const findGetter = (owner: object, name: string) => getOwnPropertyDescriptor(owner, name)!.get!
  const readWindow = findGetter(HTMLIFrameElement.prototype, 'contentWindow')

  const answerIn = ({ Notification, PermissionStatus }: Page) => {
    const readNativePermission = findGetter(Notification, 'permission')
    const readName = findGetter(PermissionStatus.prototype, 'name')
    const readPermission = () => {
      const native = apply(readNativePermission, Notification, [])
      return native === 'denied' && mayStillAsk() ? 'default' : native
    }
    const readState = (readNativeState: () => PermissionState, status: PermissionStatus) => {
      try {
        if (apply(readName, status, []) !== 'notifications') return apply(readNativeState, status, [])
      } catch (error) {
        captureStackTrace(error as Error, readState)
        throw error
      }
      const permission = readPermission()
      return permission === 'default' ? 'prompt' : permission
    }
    const replaceGetter = (owner: object, name: string, read: (...given: never[]) => unknown) =>
      defineProperty(owner, name, { ...getOwnPropertyDescriptor(owner, name), get: new Proxy(findGetter(owner, name), { __proto__: null, apply: read } as object) })
    replaceGetter(Notification, 'permission', readPermission)
    replaceGetter(PermissionStatus.prototype, 'state', readState)
  }

  answerIn(window as Page)
  return (frame) => answerIn(apply(readWindow, frame, []))
}

if (window === window.top && window.isSecureContext && window.origin.startsWith('http')) {
  const answerInFrame: ReturnType<typeof answerLikeChrome> = contextBridge.executeInMainWorld({ func: answerLikeChrome, args: [() => ipcRenderer.sendSync(PAGE_IPC.mayAskToNotify)] })
  const answered = new WeakSet<object>()
  // Chromium loads an empty frame while it is added, before the page can compare itself with it.
  document.addEventListener(
    'load',
    ({ target }) => {
      if (!(target instanceof HTMLIFrameElement) || !target.contentDocument) return
      const { Notification } = target.contentWindow as Page
      if (answered.has(Notification)) return
      answered.add(Notification)
      answerInFrame(target)
    },
    true
  )
}
