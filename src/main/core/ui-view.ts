// The only place a view gets the ui.js preload: it loads one of YARC's own pages and can't leave it.
import { BrowserWindow, systemPreferences, WebContentsView, type BrowserWindowConstructorOptions, type NativeImage, type WebContents } from 'electron'
import { join } from 'node:path'
import { IPC } from '../../shared/ipc'
import { guardUi, uiOrigin, uiPageUrl } from './ui-origin'

export type RendererPage = 'index' | 'overlay' | 'little' | 'prompt' | 'toast' | 'question' | 'float' | 'canvas' | 'agent-bar' | 'ai-chat'

let reduceMotion = false
const uiViews = new Set<WebContents>()
let windowIcon: NativeImage | undefined

export function setUiIcon(image: NativeImage): void {
  windowIcon = image
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && uiViews.has(win.webContents)) win.setIcon(image)
  }
}

export function setUiReduceMotion(on: boolean): void {
  if (on === reduceMotion) return
  reduceMotion = on
  for (const wc of uiViews) if (!wc.isDestroyed()) wc.send(IPC.reduceMotion, on)
}

export const motionReduced = (): boolean => reduceMotion || systemPreferences.getAnimationSettings().prefersReducedMotion

function uiWebPreferences() {
  return {
    preload: join(__dirname, '../preload/ui.js'),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    spellcheck: false,
    additionalArguments: [`--yarc-ui-origin=${uiOrigin()}`, ...(reduceMotion ? ['--yarc-reduce-motion'] : [])]
  }
}

function load(wc: WebContents, page: RendererPage, query?: Record<string, string>): void {
  guardUi(wc)
  uiViews.add(wc)
  wc.once('destroyed', () => uiViews.delete(wc))
  wc.on('did-finish-load', () => !wc.isDestroyed() && wc.send(IPC.reduceMotion, reduceMotion))
  void wc.loadURL(uiPageUrl(page, query))
}

export function uiView(page: RendererPage, query?: Record<string, string>): WebContentsView {
  const view = new WebContentsView({ webPreferences: uiWebPreferences() })
  load(view.webContents, page, query)
  return view
}

export function uiWindow(page: RendererPage, options: Omit<BrowserWindowConstructorOptions, 'webPreferences'>): BrowserWindow {
  const win = new BrowserWindow({ icon: windowIcon, ...options, webPreferences: uiWebPreferences() })
  load(win.webContents, page)
  return win
}
