import { BrowserWindow, dialog, shell, type Session, type WebContents } from 'electron'
import { execFile } from 'node:child_process'
import { externalPermissionKey } from '../../shared/permissions'
import { externalLinkInfo } from './external-link-info'
import type { SiteDecisions } from './site-permissions'

interface SavedLaunch {
  at: number
  gestureId: number
}

/** A page can't stack dialogs by launching links in a loop. */
const asking = new Set<number>()
const cancelledBySession = new WeakMap<Session, Map<string, number>>()
const lastLaunchByTab = new WeakMap<WebContents, Map<string, SavedLaunch>>()
const CANCEL_QUIET_MS = 30_000
const AUTO_LAUNCH_COOLDOWN_MS = 10_000

export interface OpenedForEditing {
  shownInFolder: boolean
  problem: string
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

export function isExternalGesture(input: { type: string; key?: string; isAutoRepeat?: boolean }): boolean {
  if (input.type === 'mouseDown' || input.type === 'touchEnd') return true
  if (input.type !== 'keyDown' && input.type !== 'rawKeyDown') return false
  return input.key === 'Enter' && !input.isAutoRepeat
}

export async function openExternalLink(
  from: WebContents,
  url: string,
  gestureId = 0,
  decisions?: SiteDecisions,
  onDecisionChanged?: () => void
): Promise<void> {
  const info = externalLinkInfo(url, from.isDestroyed() ? '' : from.getURL())
  if (info.blocked) return console.warn('[external] refused', info.scheme)
  const permissionKey = externalPermissionKey(info.scheme)
  const saved = info.canAlwaysAllow && decisions ? decisions.answer(info.origin, permissionKey) : undefined
  if (saved === false) return console.warn('[external] blocked', info.scheme)
  if (saved === true) {
    const now = Date.now()
    const launches = tableFor(lastLaunchByTab, from)
    const previous = launches.get(info.scheme)
    const freshGesture = gestureId > 0 && gestureId !== previous?.gestureId
    if (!freshGesture && previous && now - previous.at < AUTO_LAUNCH_COOLDOWN_MS) return
    launches.set(info.scheme, { at: now, gestureId })
    await shell.openExternal(url).catch((err: unknown) => console.warn('[external] no app for', info.scheme, err))
    return
  }
  if (from.isDestroyed() || asking.has(from.id)) return
  const userActivated = gestureId > 0
  const cancelKey = `${info.origin}|${info.scheme}`
  const cancelled = tableFor(cancelledBySession, from.session)
  if (!userActivated && Date.now() - (cancelled.get(cancelKey) ?? 0) < CANCEL_QUIET_MS) return
  const win = BrowserWindow.fromWebContents(from) ?? BrowserWindow.getFocusedWindow()
  const options = {
    type: 'question' as const,
    title: 'YARC',
    // Plain buttons; Windows would otherwise draw custom labels as big "command links".
    noLink: true,
    buttons: [`Open ${info.app}`, 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    message: `Open ${info.app}?`,
    detail: `${info.site || 'This page'} wants to open this link in another app:\n${url.length > 160 ? `${url.slice(0, 160)}…` : url}`,
    checkboxLabel: info.canAlwaysAllow && decisions ? `Always allow ${info.site} to open ${info.scheme}: links` : undefined
  }
  const id = from.id
  asking.add(id)
  let answer: Electron.MessageBoxReturnValue
  try {
    answer = await (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options))
  } finally {
    asking.delete(id)
  }
  const { response, checkboxChecked } = answer
  if (response !== 0) {
    cancelled.set(cancelKey, Date.now())
    return
  }
  if (checkboxChecked && info.canAlwaysAllow && decisions) {
    decisions.set(info.origin, permissionKey, 'allow')
    onDecisionChanged?.()
    tableFor(lastLaunchByTab, from).set(info.scheme, { at: Date.now(), gestureId })
  }
  await shell.openExternal(url).catch((err: unknown) => console.warn('[external] no app for', info.scheme, err))
}
