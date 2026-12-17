import { WebContentsView, type Event, type Input, type Session, type WebContents } from 'electron'

const PANEL_RADIUS = 8
const USER_ACTIVATION_MS = 5_000
/** Extension pages could declare drag regions; Electron would apply them to our frameless window and swallow clicks. */
const IGNORE_APP_REGIONS = '*, *::before, *::after { -webkit-app-region: no-drag !important; app-region: no-drag !important; }'

export interface ExtensionPanelViewOptions {
  session: Session
  extensionId: string
  url: string
  onOpenExternalUrl: (url: string) => void
  onNavigated: (url: string) => void
  onClosed: () => void
  onInput: (event: Event, input: Input) => void
}

export interface ExtensionPanelView {
  readonly view: WebContentsView
  readonly wc: WebContents
  navigate: (nextUrl: string) => void
  destroy: () => void
}

function isSameExtensionUrl(rawUrl: string, extensionId: string): boolean {
  const parsed = URL.parse(rawUrl)
  return Boolean(parsed && parsed.protocol === 'chrome-extension:' && parsed.host === extensionId && !parsed.username && !parsed.password && !parsed.port)
}

function isAllowedSubframeUrl(rawUrl: string, extensionId: string): boolean {
  if (rawUrl === 'about:blank' || rawUrl === 'about:srcdoc') return true
  const parsed = URL.parse(rawUrl)
  if (!parsed) return false
  if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return true
  return isSameExtensionUrl(rawUrl, extensionId)
}

function isOpenableLinkUrl(rawUrl: string, extensionId: string, fromExtensionOrigin: boolean): boolean {
  const parsed = URL.parse(rawUrl)
  if (!parsed) return false
  if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return true
  return fromExtensionOrigin && isSameExtensionUrl(rawUrl, extensionId)
}

export function createExtensionPanelView(options: ExtensionPanelViewOptions): ExtensionPanelView {
  const { session, extensionId, onOpenExternalUrl, onNavigated, onClosed, onInput } = options
  if (!isSameExtensionUrl(options.url, extensionId)) {
    throw new Error('Side panel URL must belong to the owning extension.')
  }
  const view = new WebContentsView({
    webPreferences: {
      session,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  view.setBorderRadius(PANEL_RADIUS)
  const wc = view.webContents
  let closed = false
  let lastActivation = 0
  const notifyClosed = (): void => {
    if (closed) return
    closed = true
    onClosed()
  }

  wc.on('dom-ready', () => void wc.insertCSS(IGNORE_APP_REGIONS, { cssOrigin: 'user' }).catch(() => {}))
  wc.on('input-event', (_event, input) => {
    if (input.type === 'mouseDown' || input.type === 'mouseUp' || input.type === 'keyDown' || input.type === 'rawKeyDown' || input.type === 'touchEnd') {
      lastActivation = Date.now()
    }
  })
  wc.on('will-navigate', (event) => {
    if (!isSameExtensionUrl(event.url, extensionId)) event.preventDefault()
  })
  wc.on('will-frame-navigate', (event) => {
    const allowed = event.isMainFrame ? isSameExtensionUrl(event.url, extensionId) : isAllowedSubframeUrl(event.url, extensionId)
    if (!allowed) event.preventDefault()
  })
  wc.on('will-redirect', (event) => {
    const allowed = event.isMainFrame ? isSameExtensionUrl(event.url, extensionId) : isAllowedSubframeUrl(event.url, extensionId)
    if (!allowed) event.preventDefault()
  })
  wc.on('will-attach-webview', (event) => event.preventDefault())
  wc.setWindowOpenHandler(({ url, referrer }) => {
    // Require recent user input so embedded iframes or background timers cannot spam tabs; allow extension URLs only when referrer itself is from this extension (never fall back to wc.getURL() for noreferrer subframes).
    const activated = Date.now() - lastActivation < USER_ACTIVATION_MS
    const fromExtension = isSameExtensionUrl(referrer.url, extensionId)
    if (activated && isOpenableLinkUrl(url, extensionId, fromExtension)) onOpenExternalUrl(url)
    return { action: 'deny' }
  })
  wc.on('did-navigate', (_event, navigatedUrl) => onNavigated(navigatedUrl))
  wc.on('before-input-event', (event, input) => onInput(event, input))
  wc.on('render-process-gone', () => {
    if (!wc.isDestroyed()) wc.close()
    notifyClosed()
  })
  wc.once('destroyed', notifyClosed)

  void wc.loadURL(options.url).catch(() => {})

  return {
    view,
    wc,
    navigate(nextUrl: string): void {
      if (closed || wc.isDestroyed() || !isSameExtensionUrl(nextUrl, extensionId)) return
      if (wc.getURL() === nextUrl) return
      void wc.loadURL(nextUrl).catch(() => {})
    },
    destroy(): void {
      closed = true
      if (!wc.isDestroyed()) wc.close()
    }
  }
}
