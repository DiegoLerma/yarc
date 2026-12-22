import { BrowserWindow, dialog, shell, type Session, type WebContents, type WebFrameMain } from 'electron'
import { execFile } from 'node:child_process'
import { externalPermissionKey } from '../../shared/permissions'
import { externalLinkInfo, isExternalGesture } from './external-link-info'
import type { SiteDecisions } from './site-permissions'

/** A page can't stack dialogs by launching links in a loop. */
const asking = new Set<number>()
const cancelledBySession = new WeakMap<Session, Map<string, number>>()
/** Per tab and origin+scheme, the gestureId of the most recent launch (0 = the one gesture-free launch allowed per tab). */
const lastLaunchByTab = new WeakMap<WebContents, Map<string, number>>()
const CANCEL_QUIET_MS = 30_000
const EXTERNAL_GESTURE_MS = 5000

export interface OpenedForEditing {
  shownInFolder: boolean
  problem: string
}

export interface ExternalLinkOptions {
  gestureId?: number
  fromOwnMainFrame?: boolean
  decisions?: SiteDecisions
  onDecisionChanged?: () => void
}

// On Windows a .js file's default action is Windows Script Host, which runs it with the user's whole account.
export function openForEditing(file: string): Promise<OpenedForEditing> {
  if (!/\.js$/i.test(file)) return shell.openPath(file).then((problem) => ({ shownInFolder: false, problem }))
  if (process.platform !== 'darwin') {
    shell.showItemInFolder(file)
    return Promise.resolve({ shownInFolder: true, problem: '' })
  }
  return new Promise((resolve) => execFile('open', ['-t', file], (failed) => resolve({ shownInFolder: false, problem: failed?.message ?? '' })))
}

function tableFor<K extends object, V>(store: WeakMap<K, Map<string, V>>, owner: K): Map<string, V> {
  let entries = store.get(owner)
  if (!entries) {
    entries = new Map()
    store.set(owner, entries)
  }
  return entries
}

export function createExternalGestureTracker(): { record(input: Electron.InputEvent): void; current(): number } {
  let lastAt = 0
  let seq = 0
  return {
    record(input: Electron.InputEvent): void {
      if (isExternalGesture(input)) {
        lastAt = Date.now()
        seq++
      }
    },
    current: () => (Date.now() - lastAt < EXTERNAL_GESTURE_MS ? seq : 0)
  }
}

export function trackExternalGestures(wc: WebContents): () => number {
  const tracker = createExternalGestureTracker()
  wc.on('input-event', (_event, input) => tracker.record(input))
  return tracker.current
}

export function isMainFrameExternalNav(
  wc: WebContents,
  details: { isMainFrame: boolean; initiator?: WebFrameMain | null }
): boolean {
  return details.isMainFrame && details.initiator === wc.mainFrame
}

export async function openExternalLink(from: WebContents, url: string, options: ExternalLinkOptions = {}): Promise<void> {
  const { gestureId = 0, fromOwnMainFrame = false, decisions, onDecisionChanged } = options
  const info = externalLinkInfo(url, from.isDestroyed() ? '' : from.getURL())
  if (info.blocked) return console.warn('[external] refused', info.scheme)
  const permissionKey = externalPermissionKey(info.scheme)
  const saved = info.canAlwaysAllow && decisions ? decisions.answer(info.origin, permissionKey) : undefined
  if (saved === false) return console.warn('[external] blocked', info.scheme)
  const siteSchemeKey = `${info.origin}|${info.scheme}`
  if (saved === true && fromOwnMainFrame) {
    const launches = tableFor(lastLaunchByTab, from)
    const previousGestureId = launches.get(siteSchemeKey)
    const freshGesture = gestureId > 0 && gestureId !== previousGestureId
    if (previousGestureId !== undefined && !freshGesture) return
    launches.set(siteSchemeKey, gestureId)
    await shell.openExternal(url).catch((err: unknown) => console.warn('[external] no app for', info.scheme, err))
    return
  }
  if (from.isDestroyed() || asking.has(from.id)) return
  const userActivated = gestureId > 0
  const cancelled = tableFor(cancelledBySession, from.session)
  if (!userActivated && Date.now() - (cancelled.get(siteSchemeKey) ?? 0) < CANCEL_QUIET_MS) return
  const canPersist = fromOwnMainFrame && info.canAlwaysAllow && Boolean(decisions)
  const requester = fromOwnMainFrame ? info.site || 'This page' : info.site ? `A page or frame on ${info.site}` : 'This page'
  const win = BrowserWindow.fromWebContents(from) ?? BrowserWindow.getFocusedWindow()
  const dialogOptions = {
    type: 'question' as const,
    title: 'YARC',
    // Plain buttons; Windows would otherwise draw custom labels as big "command links".
    noLink: true,
    buttons: [`Open ${info.app}`, 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    message: `Open ${info.app}?`,
    detail: `${requester} wants to open this link in another app:\n${url.length > 160 ? `${url.slice(0, 160)}…` : url}`,
    checkboxLabel: canPersist ? `Always allow ${info.site} to open ${info.scheme}: links` : undefined
  }
  const id = from.id
  asking.add(id)
  let answer: Electron.MessageBoxReturnValue
  try {
    answer = await (win ? dialog.showMessageBox(win, dialogOptions) : dialog.showMessageBox(dialogOptions))
  } finally {
    asking.delete(id)
  }
  const { response, checkboxChecked } = answer
  if (response !== 0) {
    cancelled.set(siteSchemeKey, Date.now())
    return
  }
  if (checkboxChecked && canPersist && decisions) {
    decisions.set(info.origin, permissionKey, 'allow')
    onDecisionChanged?.()
    tableFor(lastLaunchByTab, from).set(siteSchemeKey, gestureId)
  }
  await shell.openExternal(url).catch((err: unknown) => console.warn('[external] no app for', info.scheme, err))
}
