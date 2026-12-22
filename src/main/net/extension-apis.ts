import type { Extension, ServiceWorkerMain, Session, WebContents } from 'electron'
import { PAGE_IPC } from '../../shared/ipc'
import type { Shortcuts } from '../../shared/keymap'
import { handlePage } from '../core/page-ipc'
import { extensionIdOf } from './extension-debugger-policy'
import { launchWebAuthFlow, type WebAuthFlowDetails } from './extension-identity'

export { extensionIdOf } from './extension-debugger-policy'

const API_CHANNEL = PAGE_IPC.extensionApi
const EVENT_CHANNEL = PAGE_IPC.extensionEvent

export type ExtensionApiHandler = (extension: Extension, args: unknown[]) => unknown | Promise<unknown>

export interface ExtensionApisHost {
  granted(extensionId: string): { origins: string[]; permissions: string[] } | undefined
  shortcuts?(): Shortcuts | undefined
}

interface QueuedEvent {
  eventName: string
  eventArgs: unknown[]
}

const bySession = new WeakMap<Session, ExtensionApis>()
let ipcListening = false

function listenOnIpc(): void {
  if (ipcListening) return
  ipcListening = true
  handlePage(API_CHANNEL, (event, method, args) => {
    const extensionId = extensionIdOf(event.senderFrame?.origin)
    // Extension subframes embedded in web pages (web_accessible_resources) must not reach privileged APIs.
    if (!extensionId || event.senderFrame !== event.sender.mainFrame || extensionIdOf(event.sender.getURL()) !== extensionId) {
      return { error: 'Extension APIs are only available to top-level extension contexts.' }
    }
    const apis = bySession.get(event.sender.session)
    if (!apis) return { error: 'Extension APIs are only available to extensions.' }
    apis.trackPage(extensionId, event.sender)
    return apis.call(extensionId, String(method), Array.isArray(args) ? args : [])
  })
}

export class ExtensionApis {
  private readonly handlers = new Map<string, ExtensionApiHandler>()
  private readonly wiredWorkers = new WeakSet<ServiceWorkerMain>()
  private readonly runningWorkers = new Map<string, ServiceWorkerMain>()
  private readonly pendingWorkers = new Map<string, Promise<ServiceWorkerMain | undefined>>()
  private readonly pendingEvents = new Map<string, QueuedEvent[]>()
  private readonly workerVersions = new Map<number, string>()
  private readonly workerHolds = new Map<string, number>()
  private readonly workerTasks = new Map<string, { versionId: number; end: () => void }>()
  private readonly extensionPages = new Map<string, Set<WebContents>>()

  constructor(
    readonly session: Session,
    private readonly host: ExtensionApisHost
  ) {
    bySession.set(session, this)
    listenOnIpc()
    session.serviceWorkers.on('running-status-changed', ({ runningStatus, versionId }) => {
      if (runningStatus === 'stopped' || runningStatus === 'stopping') {
        const stoppedId = this.workerVersions.get(versionId)
        this.workerVersions.delete(versionId)
        if (stoppedId && this.runningWorkers.get(stoppedId)?.versionId === versionId) {
          this.runningWorkers.delete(stoppedId)
        }
        if (stoppedId && this.workerTasks.get(stoppedId)?.versionId === versionId) {
          this.workerTasks.delete(stoppedId)
        }
        return
      }
      const worker = session.serviceWorkers.getWorkerFromVersionID(versionId)
      const extensionId = worker && extensionIdOf(worker.scope)
      if (!worker || !extensionId) return
      this.workerVersions.set(versionId, extensionId)
      if (runningStatus === 'running') {
        this.runningWorkers.set(extensionId, worker)
        this.ensureWorkerTask(extensionId, worker)
      }
      if (this.wiredWorkers.has(worker)) return
      this.wiredWorkers.add(worker)
      worker.ipc.handle(API_CHANNEL, (_event, method: string, args: unknown) =>
        this.call(extensionId, String(method), Array.isArray(args) ? args : [])
      )
    })

    this.register('apis.listen', () => undefined)
    this.register('identity.launchWebAuthFlow', (extension, args) => {
      this.requirePermission(extension, 'identity')
      const details = (args[0] && typeof args[0] === 'object' ? args[0] : {}) as WebAuthFlowDetails
      return launchWebAuthFlow(this.session, extension.id, details, this.host.shortcuts)
    })
  }

  register(method: string, handler: ExtensionApiHandler): void {
    this.handlers.set(method, handler)
  }

  trackPage(extensionId: string, wc: WebContents): void {
    if (wc.isDestroyed()) return
    let pages = this.extensionPages.get(extensionId)
    if (!pages) {
      pages = new Set()
      this.extensionPages.set(extensionId, pages)
    }
    if (pages.has(wc)) return
    pages.add(wc)
    wc.once('destroyed', () => {
      pages.delete(wc)
      if (pages.size === 0 && this.extensionPages.get(extensionId) === pages) this.extensionPages.delete(extensionId)
    })
  }

  /** Keep an extension's service worker alive across long-lived sessions such as chrome.debugger. */
  holdWorker(extensionId: string): () => void {
    this.workerHolds.set(extensionId, (this.workerHolds.get(extensionId) ?? 0) + 1)
    const running = this.runningWorkers.get(extensionId)
    if (running) this.ensureWorkerTask(extensionId, running)
    let released = false
    return () => {
      if (released) return
      released = true
      const left = (this.workerHolds.get(extensionId) ?? 0) - 1
      if (left > 0) {
        this.workerHolds.set(extensionId, left)
        return
      }
      this.workerHolds.delete(extensionId)
      this.endWorkerTask(extensionId)
    }
  }

  forgetExtension(extensionId: string): void {
    this.runningWorkers.delete(extensionId)
    this.pendingWorkers.delete(extensionId)
    this.pendingEvents.delete(extensionId)
    this.extensionPages.delete(extensionId)
    this.workerHolds.delete(extensionId)
    this.endWorkerTask(extensionId)
    for (const [versionId, owner] of this.workerVersions) {
      if (owner === extensionId) this.workerVersions.delete(versionId)
    }
  }

  sendEvent(extensionId: string, eventName: string, eventArgs: unknown[]): void {
    const extension = this.session.extensions.getExtension(extensionId)
    if (!extension) return
    let sentToWorker = false
    // While a worker start is in flight, queue behind it so events stay in strict FIFO order.
    const running = this.pendingWorkers.has(extensionId) ? undefined : this.runningWorkers.get(extensionId)
    if (running) {
      try {
        running.send(EVENT_CHANNEL, eventName, eventArgs)
        sentToWorker = true
      } catch {
        this.runningWorkers.delete(extensionId)
      }
    }
    if (!sentToWorker && extension.manifest.background?.service_worker) {
      let queue = this.pendingEvents.get(extensionId)
      if (!queue) {
        queue = []
        this.pendingEvents.set(extensionId, queue)
      }
      queue.push({ eventName, eventArgs })
      if (!this.pendingWorkers.has(extensionId)) {
        const pending = this.session.serviceWorkers
          .startWorkerForScope(`chrome-extension://${extensionId}/`)
          .catch(() => undefined)
          .then((worker) => {
            if (this.pendingWorkers.get(extensionId) !== pending) return undefined
            this.pendingWorkers.delete(extensionId)
            const queued = this.pendingEvents.get(extensionId)
            this.pendingEvents.delete(extensionId)
            if (!worker || !this.session.extensions.getExtension(extensionId)) return undefined
            this.runningWorkers.set(extensionId, worker)
            this.workerVersions.set(worker.versionId, extensionId)
            this.ensureWorkerTask(extensionId, worker)
            for (const item of queued ?? []) {
              try {
                worker.send(EVENT_CHANNEL, item.eventName, item.eventArgs)
              } catch {}
            }
            return worker
          })
        this.pendingWorkers.set(extensionId, pending)
      }
    }
    const pages = this.extensionPages.get(extensionId)
    if (!pages) return
    for (const wc of pages) {
      if (wc.isDestroyed()) {
        pages.delete(wc)
        continue
      }
      if (extensionIdOf(wc.getURL()) !== extensionId) continue
      try {
        wc.send(EVENT_CHANNEL, eventName, eventArgs)
      } catch {}
    }
  }

  hasPermission(extension: Extension, permission: string): boolean {
    const manifestPermissions = (extension.manifest as { permissions?: string[] }).permissions ?? []
    if (manifestPermissions.includes(permission)) return true
    return this.host.granted(extension.id)?.permissions.includes(permission) ?? false
  }

  requirePermission(extension: Extension, permission: string): void {
    if (!this.hasPermission(extension, permission)) {
      throw new Error(`The extension needs the "${permission}" permission.`)
    }
  }

  async call(extensionId: string, method: string, args: unknown[]): Promise<{ value?: unknown; error?: string }> {
    try {
      const extension = this.session.extensions.getExtension(extensionId)
      if (!extension) throw new Error('Extension is not loaded.')
      const handler = this.handlers.get(method)
      if (!handler) throw new Error(`Unsupported extension API: ${method}.`)
      return { value: await handler(extension, args) }
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
  }

  private ensureWorkerTask(extensionId: string, worker: ServiceWorkerMain): void {
    if ((this.workerHolds.get(extensionId) ?? 0) <= 0) return
    if (this.workerTasks.get(extensionId)?.versionId === worker.versionId) return
    this.endWorkerTask(extensionId)
    try {
      const task = worker.startTask()
      this.workerTasks.set(extensionId, { versionId: worker.versionId, end: task.end })
    } catch {}
  }

  private endWorkerTask(extensionId: string): void {
    const task = this.workerTasks.get(extensionId)
    if (!task) return
    this.workerTasks.delete(extensionId)
    try {
      task.end()
    } catch {}
  }
}
