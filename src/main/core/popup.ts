import type { BrowserWindow, BrowserWindowConstructorOptions, Input, Session, WebContents } from 'electron'
import { commandForInput, type Shortcuts } from '../../shared/keymap'
import { hostOf, originOf } from '../../shared/url'
import { isMainFrameExternalNav, openExternalLink, trackExternalGestures } from './external-links'
import { letPageAskToStay } from './leave-page'
import { isNotSecure } from './shown-site'
import type { SiteDecisions } from './site-permissions'

export const WEB_SCHEMES = /^(https?|file|about|data|blob|chrome-extension|view-source|devtools|chrome):/i
/** Sites mark drag regions for their own desktop apps (Linear covers its whole page); Electron would apply them to our window, swallowing clicks. */
export const IGNORE_APP_REGIONS = '*, *::before, *::after { -webkit-app-region: no-drag !important; app-region: no-drag !important; }'
export const USER_ACTIVATION_MS = 5000
/** Chromium's net::ERR_ABORTED when the user stops or navigates away during a load. */
const ABORTED = -3

export function isActivationInput(input: Pick<Input, 'type'>): boolean {
  return (
    input.type === 'mouseDown' ||
    input.type === 'mouseUp' ||
    input.type === 'keyDown' ||
    input.type === 'rawKeyDown' ||
    input.type === 'touchEnd'
  )
}

export interface PopupWiringOptions {
  allowUrl?: (url: string) => boolean
  allowChildPopup?: (url: string, context: { userActivated: boolean; fromUrl: string }) => boolean
  onCandidateUrl?: (url: string, isMainFrame: boolean) => boolean
  onBlockedUrl?: (url: string, isMainFrame: boolean) => void
  onChildCreated?: (child: BrowserWindow) => void
  childOptions?: BrowserWindowConstructorOptions
  shortcuts?: () => Shortcuts | undefined
  siteDecisions?: () => SiteDecisions | undefined
  onSitePermissionsChanged?: () => void
}

/** From a page's second alert() or confirm() on, its box can stop the ones after it: each holds up the whole window. */
export const STOPPABLE_MESSAGES = { safeDialogs: true, safeDialogsMessage: 'Don’t let this page show more messages' }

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
      nodeIntegration: false,
      ...STOPPABLE_MESSAGES
    }
  }
}

/** What fits in the title of a sign-in window. The system cuts a longer one at its end, which says whose site it is. */
const TITLE_HOST_LENGTH = 32
const hostInTitle = (host: string): string => (host.length > TITLE_HOST_LENGTH ? `…${host.slice(-TITLE_HOST_LENGTH)}` : host)

/** Never the page's own title: a popup has no address bar to check. */
export function popupTitle(url: string, incognito = false): string {
  if (incognito) return `Incognito – ${popupTitle(url)}`
  const parsed = URL.parse(url)
  if (parsed && /^https?:$/.test(parsed.protocol)) return `${isNotSecure(url) ? 'Not Secure – ' : ''}${hostInTitle(parsed.host)}`
  return url.length > 80 ? `${url.slice(0, 80)}…` : url
}

/** Shares the opener tab's unrequested-popup limit while it stays on the same origin, then isolates the popup tree. */
export function childPopupGuard(
  openerWc: WebContents,
  initialLastPopup: number,
  cooldownMs: number,
  allowOnOpener: (url: string, fromUrl: string) => { allowed: boolean; lastPopup: number }
): NonNullable<PopupWiringOptions['allowChildPopup']> {
  const openerOrigin = originOf(openerWc.getURL())
  let lastPopup = initialLastPopup
  return (url, { userActivated, fromUrl }) => {
    if (userActivated) return true
    if (openerWc.isDestroyed() || originOf(openerWc.getURL()) !== openerOrigin) {
      if (Date.now() - lastPopup < cooldownMs) return false
      lastPopup = Date.now()
      return true
    }
    const result = allowOnOpener(url, fromUrl)
    lastPopup = result.lastPopup
    return result.allowed
  }
}

export function wirePopup(win: BrowserWindow, session: Session, options?: PopupWiringOptions): void {
  const wc = win.webContents
  let lastActivation = 0
  let statusTitle: string | undefined
  const userActivated = (): boolean => Date.now() - lastActivation < USER_ACTIVATION_MS
  const urlAllowed = (url: string): boolean => (options?.allowUrl ? options.allowUrl(url) : WEB_SCHEMES.test(url))
  const externalGestureId = trackExternalGestures(wc)
  letPageAskToStay(wc, win)
  const openExternal = (targetUrl: string, fromOwnMainFrame: boolean): void => {
    void openExternalLink(wc, targetUrl, {
      gestureId: externalGestureId(),
      fromOwnMainFrame,
      decisions: options?.siteDecisions?.(),
      onDecisionChanged: options?.onSitePermissionsChanged
    })
  }
  const show = (): void => {
    if (win.isDestroyed()) return
    if (statusTitle) {
      win.setTitle(statusTitle)
      return
    }
    const url = wc.getURL()
    if (url && urlAllowed(url)) win.setTitle(popupTitle(url, !session.isPersistent()))
  }
  wc.on('input-event', (_event, input) => {
    if (isActivationInput(input)) lastActivation = Date.now()
  })
  wc.on('page-title-updated', (event) => {
    event.preventDefault()
    show()
  })
  wc.on('did-navigate', () => {
    statusTitle = undefined
    show()
  })
  wc.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
    if (!isMainFrame) return
    statusTitle = undefined
    show()
  })
  wc.on('did-fail-load', (_event, errorCode, _errorDescription, url, isMainFrame) => {
    if (!isMainFrame || errorCode === ABORTED || win.isDestroyed()) return
    const site = hostOf(url) || hostOf(wc.getURL())
    statusTitle = site ? `Couldn’t load – ${site}` : 'Couldn’t load'
    show()
  })
  wc.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit' || win.isDestroyed()) return
    const site = hostOf(wc.getURL())
    statusTitle = site ? `Page stopped working – ${site}` : 'Page stopped working'
    show()
  })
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
    wc.on('will-navigate', (details) => {
      if (WEB_SCHEMES.test(details.url)) return
      details.preventDefault()
      openExternal(details.url, isMainFrameExternalNav(wc, details))
    })
  }

  wc.setWindowOpenHandler(({ url }) => {
    if (options?.onCandidateUrl?.(url, true)) return { action: 'deny' }
    if (!urlAllowed(url)) {
      if (!options?.allowUrl) openExternal(url, false)
      return { action: 'deny' }
    }
    if (options?.allowChildPopup && !options.allowChildPopup(url, { userActivated: userActivated(), fromUrl: wc.getURL() })) {
      return { action: 'deny' }
    }
    return { action: 'allow', overrideBrowserWindowOptions: popupOptions(session, options?.childOptions) }
  })
  wc.on('did-create-window', (child) => {
    options?.onChildCreated?.(child)
    if (!child.isDestroyed()) wirePopup(child, session, options)
  })
  show()
}
