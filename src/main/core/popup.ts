import type { BrowserWindow, BrowserWindowConstructorOptions, Session } from 'electron'
import { commandForInput, type Shortcuts } from '../../shared/keymap'
import { isExternalGesture, openExternalLink } from './external-links'
import type { SiteDecisions } from './site-permissions'

export const WEB_SCHEMES = /^(https?|file|about|data|blob|chrome-extension|view-source|devtools|chrome):/i
/** Sites mark drag regions for their own desktop apps (Linear covers its whole page); Electron would apply them to our window, swallowing clicks. */
export const IGNORE_APP_REGIONS = '*, *::before, *::after { -webkit-app-region: no-drag !important; app-region: no-drag !important; }'
const EXTERNAL_GESTURE_MS = 5000

export interface PopupWiringOptions {
  allowUrl?: (url: string) => boolean
  allowChildPopup?: (url: string) => boolean
  onCandidateUrl?: (url: string, isMainFrame: boolean) => boolean
  onBlockedUrl?: (url: string, isMainFrame: boolean) => void
  onChildCreated?: (child: BrowserWindow) => void
  childOptions?: BrowserWindowConstructorOptions
  shortcuts?: () => Shortcuts | undefined
  siteDecisions?: () => SiteDecisions | undefined
  onSitePermissionsChanged?: () => void
}

export function popupOptions(session: Session, extra?: BrowserWindowConstructorOptions): BrowserWindowConstructorOptions {
  return {
    autoHideMenuBar: true,
    width: 520,
    height: 680,
    ...extra,
    webPreferences: {
      ...extra?.webPreferences,
      session,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  }
}

/** Never the page's own title: a popup has no address bar to check. */
export function popupTitle(url: string): string {
  const parsed = URL.parse(url)
  if (parsed?.protocol === 'https:') return parsed.host
  if (parsed?.protocol === 'http:') return `Not Secure – ${parsed.host}`
  return url.length > 80 ? `${url.slice(0, 80)}…` : url
}

export function wirePopup(win: BrowserWindow, session: Session, options?: PopupWiringOptions): void {
  const wc = win.webContents
  let lastExternalGesture = 0
  let externalGestureSeq = 0
  wc.on('input-event', (_event, input) => {
    if (isExternalGesture(input)) {
      lastExternalGesture = Date.now()
      externalGestureSeq++
    }
  })
  const openExternal = (targetUrl: string): void => {
    const gestureId = Date.now() - lastExternalGesture < EXTERNAL_GESTURE_MS ? externalGestureSeq : 0
    void openExternalLink(wc, targetUrl, gestureId, options?.siteDecisions?.(), options?.onSitePermissionsChanged)
  }
  const show = (): void => {
    const url = wc.getURL()
    if (url && !win.isDestroyed()) win.setTitle(popupTitle(url))
  }
  wc.on('page-title-updated', (event) => {
    event.preventDefault()
    show()
  })
  wc.on('did-navigate', show)
  wc.on('did-navigate-in-page', show)
  wc.on('dom-ready', () => void wc.insertCSS(IGNORE_APP_REGIONS, { cssOrigin: 'user' }).catch(() => {}))
  wc.on('before-input-event', (event, input) => {
    const command = commandForInput(input, process.platform === 'darwin', options?.shortcuts?.())
    if (command === 'closeTab') {
      event.preventDefault()
      if (!win.isDestroyed()) win.close()
    } else if (command === 'reload') {
      event.preventDefault()
      wc.reload()
    } else if (command === 'hardReload') {
      event.preventDefault()
      wc.reloadIgnoringCache()
    }
  })

  if (options?.allowUrl || options?.onCandidateUrl) {
    wc.on('will-redirect', (event) => {
      if (options.onCandidateUrl?.(event.url, event.isMainFrame)) {
        event.preventDefault()
        return
      }
      if (options.allowUrl && !options.allowUrl(event.url)) {
        event.preventDefault()
        options.onBlockedUrl?.(event.url, event.isMainFrame)
      }
    })
    // will-frame-navigate covers both main-frame and subframe navigations, unlike will-navigate.
    wc.on('will-frame-navigate', (event) => {
      if (options.onCandidateUrl?.(event.url, event.isMainFrame)) {
        event.preventDefault()
        return
      }
      if (!event.isMainFrame && (event.url === 'about:blank' || event.url === 'about:srcdoc')) return
      if (options.allowUrl && !options.allowUrl(event.url)) {
        event.preventDefault()
        options.onBlockedUrl?.(event.url, event.isMainFrame)
      }
    })
  } else {
    wc.on('will-navigate', (event, url) => {
      if (WEB_SCHEMES.test(url)) return
      event.preventDefault()
      openExternal(url)
    })
  }

  wc.setWindowOpenHandler(({ url }) => {
    if (options?.onCandidateUrl?.(url, true)) return { action: 'deny' }
    const allowed = options?.allowUrl ? options.allowUrl(url) : WEB_SCHEMES.test(url)
    if (!allowed) {
      if (!options?.allowUrl) openExternal(url)
      return { action: 'deny' }
    }
    if (options?.allowChildPopup && !options.allowChildPopup(url)) return { action: 'deny' }
    return { action: 'allow', overrideBrowserWindowOptions: popupOptions(session, options?.childOptions) }
  })
  wc.on('did-create-window', (child) => {
    options?.onChildCreated?.(child)
    if (!child.isDestroyed()) wirePopup(child, session, options)
  })
  show()
}
