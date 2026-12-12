import type { Extension, WebContents } from 'electron'
import type { ExtensionApis } from './extension-apis'
import { ActiveTabGrants, hasAllUrlsPermission, webOriginOf } from './extension-capture-policy'

const WINDOW_ID_CURRENT = -2
const MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND = 2
const CAPTURE_QUOTA_WINDOW_MS = 1_000

export interface CaptureTabHost {
  activeTabInWindow(windowId?: number): WebContents | undefined
  granted(extensionId: string): { origins: string[]; permissions: string[] } | undefined
}

export class ExtensionCaptureTab {
  private readonly activeTabGrants = new ActiveTabGrants()
  private readonly watchedTabs = new WeakSet<WebContents>()
  private readonly captureTimestamps = new Map<string, number[]>()

  constructor(
    private readonly apis: ExtensionApis,
    private readonly host: CaptureTabHost
  ) {
    apis.register('tabs.captureVisibleTab', (extension, args) => this.captureVisibleTab(extension, args[0], args[1]))
  }

  grantActiveTab(extensionId: string, wc: WebContents): void {
    if (wc.isDestroyed()) return
    const extension = this.apis.session.extensions.getExtension(extensionId)
    if (!extension || !this.apis.hasPermission(extension, 'activeTab')) return
    const tabId = wc.id
    if (!this.activeTabGrants.grant(extensionId, tabId, wc.getURL())) return
    if (this.watchedTabs.has(wc)) return
    this.watchedTabs.add(wc)
    // Chrome revokes temporary activeTab access on any main-frame navigation or tab close.
    wc.on('did-navigate', () => this.activeTabGrants.clearTab(tabId))
    wc.once('destroyed', () => this.activeTabGrants.clearTab(tabId))
  }

  revokeExtension(extensionId: string): void {
    this.activeTabGrants.clearExtension(extensionId)
    this.captureTimestamps.delete(extensionId)
  }

  private async captureVisibleTab(extension: Extension, rawWindowId: unknown, rawOptions: unknown): Promise<string> {
    let windowId: number | undefined
    if (rawWindowId !== undefined && rawWindowId !== null) {
      if (typeof rawWindowId !== 'number' || !Number.isInteger(rawWindowId)) {
        throw new Error(`Invalid window id: ${String(rawWindowId)}.`)
      }
      windowId = rawWindowId === WINDOW_ID_CURRENT ? undefined : rawWindowId
    }
    const wc = this.host.activeTabInWindow(windowId)
    if (!wc || wc.isDestroyed()) throw new Error('No active tab in the target window.')
    const urlBefore = wc.getURL()
    if (!webOriginOf(urlBefore)) throw new Error('Cannot access contents of this page.')
    if (!this.canCapture(extension, wc, urlBefore)) {
      throw new Error('Either the "<all_urls>" or "activeTab" permission is required.')
    }
    const options = (rawOptions && typeof rawOptions === 'object' ? rawOptions : {}) as { format?: unknown; quality?: unknown }
    if (options.format !== undefined && options.format !== 'jpeg' && options.format !== 'png') {
      throw new Error(`Invalid capture format: ${String(options.format)}.`)
    }
    const format = options.format === 'png' ? 'png' : 'jpeg'
    const rawQuality = typeof options.quality === 'number' && Number.isFinite(options.quality) ? Math.round(options.quality) : 90
    const quality = Math.max(0, Math.min(100, rawQuality))
    const now = Date.now()
    const recent = (this.captureTimestamps.get(extension.id) ?? []).filter((timestamp) => now - timestamp < CAPTURE_QUOTA_WINDOW_MS)
    if (recent.length >= MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND) {
      this.captureTimestamps.set(extension.id, recent)
      throw new Error('This request exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.')
    }
    recent.push(now)
    this.captureTimestamps.set(extension.id, recent)
    const image = await wc.capturePage()
    // Re-check after the async capture so a mid-flight navigation or extension unload cannot leak another origin.
    const stillLoaded = this.apis.session.extensions.getExtension(extension.id)
    if (wc.isDestroyed() || !stillLoaded || !this.canCapture(stillLoaded, wc, wc.getURL())) {
      throw new Error('The tab navigated away from an allowed origin during capture.')
    }
    if (format === 'png') return image.toDataURL()
    return `data:image/jpeg;base64,${image.toJPEG(quality).toString('base64')}`
  }

  private canCapture(extension: Extension, wc: WebContents, url: string): boolean {
    if (!webOriginOf(url)) return false
    if (this.apis.hasPermission(extension, 'activeTab') && this.activeTabGrants.has(extension.id, wc.id, url)) {
      return true
    }
    // capturePage screenshots cross-origin subframes too, so Chrome requires all-sites host access (not a single host).
    const manifest = extension.manifest as { host_permissions?: string[]; permissions?: string[] }
    const patterns = [
      ...(manifest.host_permissions ?? []),
      ...(manifest.permissions ?? []),
      ...(this.host.granted(extension.id)?.origins ?? [])
    ]
    return hasAllUrlsPermission(patterns)
  }
}
