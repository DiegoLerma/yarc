import type { WebContents } from 'electron'
import { IPC } from '../../shared/ipc'
import { findCanvas } from '../../shared/tree'
import type { Browser } from '../browser'

const CLICK_MOVES_KEYBOARD_WITHIN_MS = 100

interface Stop {
  view: WebContents | undefined
  enter(): void
  walksOwnAreasFirst?: boolean
}

function shownPages(browser: Browser): WebContents[] {
  return browser.cur.layout.views.flatMap(({ id, elsewhere }) => {
    if (elsewhere) return []
    const tab = browser.live.get(id)
    if (tab) return tab.problem ? [] : [tab.wc]
    return findCanvas(browser.state, id) ? [browser.canvases.page(id).wc] : []
  })
}

function stopsInWindow(browser: Browser, step: 1 | -1): Stop[] {
  const { window } = browser
  const pages: Stop[] = shownPages(browser).map((view) => ({ view, enter: () => view.focus() }))
  if (browser.cur.fullscreenTab) return pages
  const ui = window.win.webContents
  const enterUi = () => {
    ui.focus()
    ui.send(IPC.focusArea, { step, entering: true })
  }
  const bringOutSidebar = () => {
    browser.setOverlay({ kind: 'sidebar', focus: step }, false)
    window.overlay?.webContents.focus()
  }
  const hiddenSidebar: Stop = { view: window.overlayMode.kind === 'sidebar' ? window.overlay?.webContents : undefined, enter: bringOutSidebar, walksOwnAreasFirst: true }
  const aiChatWc = browser.cur.layout.aiChat ? window.aiChat?.webContents : undefined
  const aiChat: Stop[] = aiChatWc ? [{ view: aiChatWc, enter: () => aiChatWc.focus() }] : []
  const player = browser.media.floating
  const floating: Stop[] = player.controlsShown ? [{ view: player.controlsShown, enter: () => player.focus(step) }] : []
  return [...pages, ...aiChat, ...(browser.state.settings.sidebarVisible ? [] : [hiddenSidebar]), { view: ui, enter: enterUi, walksOwnAreasFirst: true }, ...floating]
}

const isSidebarOutForKeyboard = ({ window: { overlayMode } }: Browser): boolean => overlayMode.kind === 'sidebar' && !!overlayMode.focus

export function focusArea(browser: Browser, step: 1 | -1, uiAreasDone = false): void {
  if (browser.panelInFront() && browser.window.overlayMode.kind !== 'find') return
  const stops = stopsInWindow(browser, step)
  const at = stops.findIndex(({ view }) => view?.isFocused())
  if (stops[at]?.walksOwnAreasFirst && !uiAreasDone) return stops[at].view?.send(IPC.focusArea, { step, entering: false })
  if (isSidebarOutForKeyboard(browser)) browser.setOverlay({ kind: 'none' }, false)
  const from = at < 0 && step < 0 ? 0 : at
  if (stops[at]?.view === browser.media.floating.controlsShown) browser.focusWindow()
  stops[(from + step + stops.length) % stops.length]?.enter()
}

export function focusPage(browser: Browser): void {
  if (isSidebarOutForKeyboard(browser)) browser.setOverlay({ kind: 'none' })
  else browser.focusWhatIsShown()
}

/** Chromium also gives the keyboard to a page as it starts showing, with nobody clicking it. */
function pageTookKeyboardUnasked(browser: Browser): boolean {
  const tab = browser.cur.layout.views.map(({ id }) => browser.live.get(id)).find((shown) => shown?.wc.isFocused())
  return !!tab && Date.now() - tab.lastActivatedAt > CLICK_MOVES_KEYBOARD_WITHIN_MS
}

export function sidebarLostKeyboard(browser: Browser): void {
  const { win, overlay } = browser.window
  if (!isSidebarOutForKeyboard(browser) || !win.isFocused() || overlay?.webContents.isFocused()) return
  if (pageTookKeyboardUnasked(browser)) overlay?.webContents.focus()
  else browser.setOverlay({ kind: 'none' }, false)
}
