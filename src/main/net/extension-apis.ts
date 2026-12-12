import type { Extension, ServiceWorkerMain, Session } from 'electron'
import { PAGE_IPC } from '../../shared/ipc'
import type { Shortcuts } from '../../shared/keymap'
import { handlePage } from '../core/page-ipc'
import { launchWebAuthFlow, type WebAuthFlowDetails } from './extension-identity'

const API_CHANNEL = PAGE_IPC.extensionApi

export type ExtensionApiHandler = (extension: Extension, args: unknown[]) => unknown | Promise<unknown>

export interface ExtensionApisHost {
  granted(extensionId: string): { origins: string[]; permissions: string[] } | undefined
  shortcuts?(): Shortcuts | undefined
}

const bySession = new WeakMap<Session, ExtensionApis>()
let ipcListening = false

export function extensionIdOf(url: string | undefined): string | undefined {
  return /^chrome-extension:\/\/([a-p]{32})(?:\/|$)/.exec(url ?? '')?.[1]
}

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
    return apis.call(extensionId, String(method), Array.isArray(args) ? args : [])
  })
}

export class ExtensionApis {
  private readonly handlers = new Map<string, ExtensionApiHandler>()
  private readonly wiredWorkers = new WeakSet<ServiceWorkerMain>()

  constructor(
    readonly session: Session,
    private readonly host: ExtensionApisHost
  ) {
    bySession.set(session, this)
    listenOnIpc()
    session.serviceWorkers.on('running-status-changed', ({ runningStatus, versionId }) => {
      if (runningStatus === 'stopped' || runningStatus === 'stopping') return
      const worker = session.serviceWorkers.getWorkerFromVersionID(versionId)
      const extensionId = worker && extensionIdOf(worker.scope)
      if (!worker || !extensionId || this.wiredWorkers.has(worker)) return
      this.wiredWorkers.add(worker)
      worker.ipc.handle(API_CHANNEL, (_event, method: string, args: unknown) =>
        this.call(extensionId, String(method), Array.isArray(args) ? args : [])
      )
    })

    this.register('identity.launchWebAuthFlow', (extension, args) => {
      this.requirePermission(extension, 'identity')
      const details = (args[0] && typeof args[0] === 'object' ? args[0] : {}) as WebAuthFlowDetails
      return launchWebAuthFlow(this.session, extension.id, details, this.host.shortcuts)
    })
  }

  register(method: string, handler: ExtensionApiHandler): void {
    this.handlers.set(method, handler)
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
}
