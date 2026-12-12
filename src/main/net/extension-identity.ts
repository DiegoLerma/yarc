import { BrowserWindow, type Session } from 'electron'
import type { Shortcuts } from '../../shared/keymap'
import { popupOptions, popupTitle, wirePopup } from '../core/popup'
import { clampNonInteractiveTimeout, isAllowedAuthUrl, isAuthRedirectMatch } from './extension-identity-url'

export interface WebAuthFlowDetails {
  url: string
  interactive?: boolean
  abortOnLoadForNonInteractive?: boolean
  timeoutMsForNonInteractive?: number
}

const MAX_FLOWS_PER_EXTENSION = 4
/** Chromium's net::ERR_ABORTED when we cancel navigation on catching the redirect URL. */
const ERR_ABORTED = -3

const activeFlowsBySession = new WeakMap<Session, Map<string, number>>()

function sessionFlows(session: Session): Map<string, number> {
  let map = activeFlowsBySession.get(session)
  if (!map) {
    map = new Map()
    activeFlowsBySession.set(session, map)
  }
  return map
}

export function launchWebAuthFlow(
  session: Session,
  extensionId: string,
  details: WebAuthFlowDetails,
  shortcuts?: () => Shortcuts | undefined
): Promise<string> {
  if (typeof details?.url !== 'string' || !isAllowedAuthUrl(details.url)) {
    return Promise.reject(new Error('Invalid authorization URL.'))
  }
  if (isAuthRedirectMatch(details.url, extensionId)) {
    return Promise.resolve(details.url)
  }
  const flows = sessionFlows(session)
  const current = flows.get(extensionId) ?? 0
  if (current >= MAX_FLOWS_PER_EXTENSION) {
    return Promise.reject(new Error('Too many concurrent authentication flows.'))
  }
  flows.set(extensionId, current + 1)

  const interactive = Boolean(details.interactive)
  const abortOnLoad = details.abortOnLoadForNonInteractive !== false
  const timeoutMs = clampNonInteractiveTimeout(details.timeoutMsForNonInteractive)

  return new Promise<string>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const childWindows = new Set<BrowserWindow>()

    const authWindow = new BrowserWindow(popupOptions(session, { show: interactive, title: popupTitle(details.url) }))

    const finish = (outcome: { url: string } | { error: Error }): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      const remaining = (flows.get(extensionId) ?? 1) - 1
      if (remaining <= 0) flows.delete(extensionId)
      else flows.set(extensionId, remaining)
      if (!authWindow.isDestroyed()) authWindow.hide()
      const windowsToDestroy = [...childWindows, authWindow]
      childWindows.clear()
      // Defer destruction so synchronous navigation and setWindowOpenHandler delegates return first.
      setImmediate(() => {
        for (const win of windowsToDestroy) if (!win.isDestroyed()) win.destroy()
      })
      if ('url' in outcome) resolve(outcome.url)
      else reject(outcome.error)
    }

    const watchLoadFailures = (win: BrowserWindow, isRoot: boolean): void => {
      win.webContents.on('did-fail-load', (_event, errorCode, _errorDescription, validatedUrl, isMainFrame) => {
        if (!isMainFrame || errorCode === ERR_ABORTED) return
        if (isAuthRedirectMatch(validatedUrl, extensionId)) {
          finish({ url: validatedUrl })
          return
        }
        if (isRoot) finish({ error: new Error('Authorization page could not be loaded.') })
      })
    }

    wirePopup(authWindow, session, {
      allowUrl: isAllowedAuthUrl,
      allowChildPopup: () => interactive,
      childOptions: { parent: authWindow },
      shortcuts,
      onCandidateUrl: (candidateUrl, isMainFrame) => {
        if (!isMainFrame || !isAuthRedirectMatch(candidateUrl, extensionId)) return false
        finish({ url: candidateUrl })
        return true
      },
      onBlockedUrl: (_blockedUrl, isMainFrame) => {
        if (isMainFrame && !interactive) finish({ error: new Error('Authorization page could not be loaded.') })
      },
      onChildCreated: (child) => {
        if (settled) {
          if (!child.isDestroyed()) setImmediate(() => !child.isDestroyed() && child.destroy())
          return
        }
        childWindows.add(child)
        child.once('closed', () => childWindows.delete(child))
        watchLoadFailures(child, false)
      }
    })
    watchLoadFailures(authWindow, true)

    if (!interactive) {
      if (abortOnLoad) {
        authWindow.webContents.on('did-finish-load', () => finish({ error: new Error('User interaction required.') }))
      }
      timer = setTimeout(() => finish({ error: new Error('Authorization timed out.') }), timeoutMs)
    }
    authWindow.on('closed', () => finish({ error: new Error('The user did not approve access.') }))

    void authWindow.webContents.loadURL(details.url).catch((err: unknown) => {
      const code = (err as { errno?: number }).errno
      if (code === ERR_ABORTED || settled) return
      finish({ error: new Error('Authorization page could not be loaded.') })
    })
  })
}
