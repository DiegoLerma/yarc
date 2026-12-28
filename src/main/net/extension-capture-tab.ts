import type { Extension, WebContents } from 'electron'
import type { ExtensionAccess } from './extension-access'
import type { ExtensionApis } from './extension-apis'
import { hasAllUrlsPermission, webOriginOf } from './extension-capture-policy'

const WINDOW_ID_CURRENT = -2
const MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND = 2
const CAPTURE_QUOTA_WINDOW_MS = 1_000

export class ExtensionCaptureTab {
  private readonly captureTimestamps = new Map<string, number[]>()

  constructor(
    private readonly apis: ExtensionApis,
    private readonly access: ExtensionAccess,
    private readonly activeTabInWindow: (windowId?: number) => WebContents | undefined
  ) {
    apis.register('tabs.captureVisibleTab', (extension, args) => this.captureVisibleTab(extension, args[0], args[1]))
  }

  forgetExtension(extensionId: string): void {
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
    const wc = this.activeTabInWindow(windowId)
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
    if (this.access.onActiveTab(extension.id, wc.id, url)) return true
    // capturePage screenshots cross-origin subframes too, so Chrome requires all-sites host access (not a single host).
    return hasAllUrlsPermission(this.access.held(extension.id).origins)
  }
}
