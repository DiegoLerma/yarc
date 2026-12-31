// What every shortcut, command and UI action does.
import { app, dialog, type BrowserWindow, type Event, type Input, type Menu, type Point } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Action } from '../../shared/actions'
import { IPC } from '../../shared/ipc'
import { GET_STARTED, markGetStartedUsed } from '../../shared/get-started'
import { commandForInput, pageComesFirst, type CommandId } from '../../shared/keymap'
import { validSettingsPatch } from '../../shared/settings'
import { resizeGroup, splitOf } from '../../shared/split'
import { findCanvas, findFolder, findItem, spaceItems } from '../../shared/tree'
import type { ID, OverlayMode, PinnedFolder } from '../../shared/types'
import { hostOf } from '../../shared/url'
import type { Browser } from '../browser'
import { openInChrome } from '../core/chrome'
import { logError } from '../core/log'
import { showLogFile } from '../core/log-folder'
import { newId } from '../core/store'
import type { LiveTab } from '../core/tab'
import { canRun, needsPage } from './can-run'
import { finishOnboarding, importForWelcome } from './onboarding'
import { FLOATING_DEMO_URL } from './floating-demo'
import { focusArea, focusPage } from './focus-areas'
import {
  buildAppMenu,
  buildCanvasMenu,
  buildFolderMenu,
  buildItemMenu,
  buildPagesMenu,
  buildSidebarMenu,
  buildSpaceMenu,
  buildSplitMenu,
  installAppMenu,
  requestEdit,
  viewSource
} from './menus'
import { runPageAction, savePage, toggleReader, zoomPage } from './page-actions'
import { CLEARING_THE_ARCHIVE, deletingSpace, removingExtension, type Question } from './questions'
import { isAllowedBlankAction, isAllowedBlankCommand, originSpaceIdForTab } from './blank-state'
import { handleCrossWindowSidebarDrop, handleCrossWindowSpaceDrop, openTabInBlankWindow, returnAllFromBlank, returnTabFromBlank } from './window-detach'

const isMac = process.platform === 'darwin'

/** Find on a canvas goes to its own page, which searches the board's texts. */
const CANVAS_FIND_OPS = { find: 'open', findNext: 'next', findPrev: 'previous' } as const
const isFindCommand = (cmd: string): cmd is keyof typeof CANVAS_FIND_OPS => cmd in CANVAS_FIND_OPS

export const COMMAND_ACTIONS: Partial<Record<CommandId, Action>> = {
  sitePanel: { type: 'sitePanel' },
  newTab: { type: 'overlay', mode: { kind: 'command', target: 'tab' } },
  splitAdd: { type: 'overlay', mode: { kind: 'command', target: 'split' } },
  find: { type: 'overlay', mode: { kind: 'find' } },
  history: { type: 'overlay', mode: { kind: 'library', tab: 'history' } },
  downloads: { type: 'overlay', mode: { kind: 'library', tab: 'downloads' } },
  library: { type: 'overlay', mode: { kind: 'library', tab: 'archive' } },
  settings: { type: 'overlay', mode: { kind: 'settings' } },
  trafficControl: { type: 'overlay', mode: { kind: 'settings', section: 'traffic' } },
  historySync: { type: 'overlay', mode: { kind: 'settings', section: 'sync' } },
  agentSettings: { type: 'overlay', mode: { kind: 'settings', section: 'agents' } },
  toggleAiChat: { type: 'toggleAiChat' },
  summarizePage: { type: 'summarizePage' },
  newSpace: { type: 'overlay', mode: { kind: 'space-editor' } },
  tour: { type: 'startTour' },
  toggleSidebar: { type: 'toggleSidebar' },
  lockTitleBar: { type: 'lockTitleBar' },
  copyUrl: { type: 'copyUrl' },
  copyUrlMarkdown: { type: 'copyUrl', markdown: true },
  littleArc: { type: 'littleArc' },
  reopenClosed: { type: 'reopenClosed' },
  undoSidebar: { type: 'undo' },
  clearToday: { type: 'clearToday' },
  showStart: { type: 'showStart' },
  nextSpace: { type: 'switchSpaceRelative', delta: 1 },
  prevSpace: { type: 'switchSpaceRelative', delta: -1 },
  splitClose: { type: 'unsplit' },
  devtools: { type: 'devtools' },
  reload: { type: 'reload' },
  hardReload: { type: 'reload', hard: true },
  stop: { type: 'stop' },
  back: { type: 'back' },
  forward: { type: 'forward' },
  zoomIn: { type: 'zoom', delta: 1 },
  zoomOut: { type: 'zoom', delta: -1 },
  zoomReset: { type: 'zoom', delta: 0 },
  newFolder: { type: 'newFolder' },
  newLiveFolder: { type: 'overlay', mode: { kind: 'live-folder' } },
  openInChrome: { type: 'openInChrome' },
  importArc: { type: 'import', source: 'arc' },
  importZen: { type: 'import', source: 'zen' },
  importChrome: { type: 'import', source: 'chrome' },
  exportBookmarks: { type: 'exportBookmarks' },
  exportEverything: { type: 'exportEverything' },
  extensions: { type: 'extensionsStore' },
  bendSite: { type: 'bend', op: 'new' },
  zapSomething: { type: 'bend', op: 'zapSomething' },
  allBends: { type: 'overlay', mode: { kind: 'library', tab: 'bends' } },
  reloadWithoutBends: { type: 'bend', op: 'reloadWithout' }
}

const LEFT_OPEN_BY_CLOSE_TAB = new Set<OverlayMode['kind']>(['find', 'title-bar', 'split-drop'])
/** Any other panel covers the page. */
const PAGE_STAYS_IN_USE_BESIDE = new Set<OverlayMode['kind']>([...LEFT_OPEN_BY_CLOSE_TAB, 'command', 'switcher', 'peek', 'extensions', 'adblock', 'site', 'ai-hints', 'bends', 'bend-editor'])
const CHANGES_THE_TAB_SHOWN =
  /^((space|tab)\d|(next|prev)(Tab|Space)|togglePin|clearToday|reopenClosed|showStart|duplicate|splitClose|devtools|reload|hardReload|reloadWithoutBends|stop|back|forward|zoom(In|Out|Reset))$/

const panelCoversPage = (browser: Browser): boolean => browser.panelInFront() && !PAGE_STAYS_IN_USE_BESIDE.has(browser.window.overlayMode.kind)

async function exportBookmarks(browser: Browser): Promise<void> {
  const state = (browser.main ?? browser).state
  const defaultPath = join(app.getPath('downloads'), `YARC bookmarks ${new Date().toISOString().slice(0, 10)}.html`)
  const { canceled, filePath } = await dialog.showSaveDialog(browser.window.win, { defaultPath, filters: [{ name: 'Bookmarks', extensions: ['html'] }] })
  if (canceled || !filePath) return
  try {
    const { bookmarksHtml } = await import('./export-files')
    const exported = state.spaces.length
    await writeFile(filePath, bookmarksHtml(state))
    browser.toast(`Exported ${exported === 1 ? '1 space' : `${exported} spaces`} as bookmarks`)
  } catch (err) {
    browser.toast(`Export failed: ${(err as Error).message}`)
  }
}

async function floatingPlayerDemo(browser: Browser): Promise<void> {
  if (!browser.state.settings.floatVideos) return browser.toast('Turn on floating videos in Settings first')
  const window = browser.cur
  const from = browser.space.activeItemId
  const demo = browser.tabs.newTab(FLOATING_DEMO_URL)
  demo.title = 'Floating Player Demo'
  const tab = browser.live.get(demo.id)
  for (let attempt = 0; attempt < 50 && tab && !tab.playing && !tab.destroyed; attempt++) await sleep(100)
  if (!tab?.playing) return
  await sleep(1200)
  browser.resumeIn(window, () => {
    if (browser.space.activeItemId !== demo.id) return
    if (from && findItem(browser.state, from)) browser.activate(from)
    else browser.toast('Switch to another tab to see the video float')
  })
}

const SWITCHER_CARDS = 8

function recentTabs(browser: Browser): ID[] {
  const ids = new Set(spaceItems(browser.state, browser.space).map((item) => item.id))
  return [...new Set([...browser.tabs.mru.filter((id) => ids.has(id)), ...ids])]
}

/** Chromium drops a view's key-ups after a key-down the browser handled, until its next key-down: send one so releasing Ctrl gets through. */
function letSwitcherSeeRelease(browser: Browser): void {
  const window = browser.cur
  const overlay = window.main.overlay?.webContents
  if (!overlay) return
  setImmediate(() => {
    if (window.main.overlayMode.kind === 'switcher' && !overlay.isDestroyed()) overlay.sendInputEvent({ type: 'keyDown', keyCode: 'Control', modifiers: ['control'] })
  })
}

const RUN_ONCE_WHILE_HELD = new Set<CommandId>(['clearToday', 'fullScreen', 'newTab', 'editUrl'])

function opensTheBarShown(cmd: string, mode: OverlayMode): boolean {
  if (mode.kind !== 'command') return false
  return cmd === 'editUrl' ? !!mode.editCurrent : cmd === 'newTab' && !mode.editCurrent && mode.target !== 'split'
}

export function handleInput(browser: Browser, event: Event, input: Input): void {
  const switcher = browser.window.overlayMode
  if (switcher.kind === 'switcher' && input.type === 'keyUp' && (input.key === 'Control' || input.key === 'Meta')) {
    browser.setOverlay({ kind: 'none' }, false)
    return browser.activate(switcher.order[switcher.index])
  }
  if (browser.recordingShortcut) return
  if (input.type === 'keyDown' && input.key === 'Escape' && browser.panelInFront()) {
    event.preventDefault()
    return dismissPanel(browser)
  }
  const { shortcuts } = browser.state.settings
  const cmd = commandForInput(input, isMac, shortcuts)
  if (!cmd || pageComesFirst(cmd, shortcuts)) return
  if (cmd === 'returnTabToSpace' && !browser.cur?.blank) return
  const panelsOwnSearch = isFindCommand(cmd) && panelCoversPage(browser)
  if (panelsOwnSearch) return
  event.preventDefault()
  if (input.isAutoRepeat && RUN_ONCE_WHILE_HELD.has(cmd as CommandId)) return
  if (opensTheBarShown(cmd, browser.window.overlayMode)) return browser.setOverlay({ kind: 'none' })
  runCommand(browser, cmd)
}

// DevTools binds these keys itself: its own search, element picker and panel history, and F11 to step into a function.
const DEVTOOLS_OWN_KEYS = new Set<CommandId>(['find', 'findNext', 'findPrev', 'copyUrl', 'back', 'forward', 'fullScreen'])

export function handleDevtoolsInput(browser: Browser, event: Event, input: Input): void {
  const cmd = commandForInput(input, isMac, browser.state.settings.shortcuts)
  if (cmd && DEVTOOLS_OWN_KEYS.has(cmd as CommandId)) return
  handleInput(browser, event, input)
}

export function runCommand(browser: Browser, cmd: CommandId | string): void {
  const blank = browser.cur?.blank
  if (blank && !isAllowedBlankCommand(cmd)) return browser.toast('Not in a Blank Window')
  if (cmd === 'closeTab' && browser.panelInFront() && !LEFT_OPEN_BY_CLOSE_TAB.has(browser.window.overlayMode.kind)) return dismissPanel(browser)
  if (CHANGES_THE_TAB_SHOWN.test(cmd) && panelCoversPage(browser)) return
  if (canRun(browser, cmd as CommandId) && markGetStartedUsed(browser.state, cmd)) browser.changed()
  const tab = browser.activeTab()
  const activeItemId = browser.space.activeItemId
  const canvasId = tab || blank ? undefined : activeItemId
  if (canvasId && isFindCommand(cmd) && findCanvas(browser.state, canvasId)) return browser.canvases.find(canvasId, CANVAS_FIND_OPS[cmd])
  const findsWithNoPageToSearch = isFindCommand(cmd) && !tab
  if (findsWithNoPageToSearch) return
  if (cmd === 'splitAdd' && browser.splits.sayIfFull()) return
  const action = Object.hasOwn(COMMAND_ACTIONS, cmd) && COMMAND_ACTIONS[cmd as CommandId]
  if (action) return void dispatch(browser, action)
  const space = browser.space
  const heldElsewhere = blank ? undefined : browser.heldTabIds()
  const visibleIds = (): ID[] =>
    blank
      ? [...blank.held]
      : spaceItems(browser.state, space)
          .filter((item) => !heldElsewhere?.has(item.id) || !!item.savedUrl || browser.state.profiles.some((profile) => profile.favorites.includes(item)))
          .map((item) => item.id)
  const localIds = (): ID[] =>
    blank ? [...blank.held] : spaceItems(browser.state, space).filter((item) => !heldElsewhere?.has(item.id)).map((item) => item.id)
  const num = /^(space|tab)(\d)$/.exec(cmd)
  if (num) {
    const index = Number(num[2]) - 1
    if (num[1] === 'space') {
      const numbered = browser.state.spaces[index]
      if (numbered) browser.spaces.switchSpace(numbered.id)
    } else {
      const ids = visibleIds()
      const targetId = cmd === 'tab9' ? ids[ids.length - 1] : ids[index]
      if (targetId) browser.activate(targetId)
    }
    return
  }
  switch (cmd as CommandId) {
    case 'editUrl':
      // The command bar replaces Peek; edit the Peek page's URL as a real tab.
      if (browser.cur.peek) browser.expandPeek()
      return browser.setOverlay({ kind: 'command', target: 'current', editCurrent: true, initial: tab?.address ?? '' })
    case 'newWindow':
      return browser.openNewWindow()
    case 'openTabInNewWindow':
      if (browser.incognito) return
      if (browser.cur.peek) return browser.toast('Open Peek as a tab first')
      if (browser.cur.fullscreenTab) return browser.toast('Exit full screen first')
      if (!activeItemId || !findItem(browser.state, activeItemId)) return browser.toast('Open a tab first')
      return void openTabInBlankWindow(browser, activeItemId)
    case 'returnTabToSpace':
      if (browser.cur.peek) return browser.toast('Open Peek as a tab first')
      if (browser.cur.fullscreenTab) return browser.toast('Exit full screen first')
      return void returnTabFromBlank(browser)
    case 'newIncognitoWindow':
      return void browser.openIncognito()
    case 'closeTab':
      if (browser.cur.peek) return browser.closePeek()
      if (activeItemId) void browser.dispatch({ type: 'close', id: activeItemId })
      return
    case 'togglePin':
      if (browser.cur.peek) browser.expandPeek()
      if (activeItemId) void browser.dispatch({ type: 'togglePin', id: activeItemId })
      return
    case 'nextTab':
    case 'prevTab': {
      const ids = localIds()
      if (!ids.length) return
      const index = ids.findIndex((id) => id === activeItemId)
      const next = ids[(index + (cmd === 'nextTab' ? 1 : -1) + ids.length) % ids.length]
      return browser.activate(next)
    }
    case 'switcherNext':
    case 'switcherPrev': {
      const shown = browser.window.overlayMode
      const order =
        shown.kind === 'switcher'
          ? shown.order
          : (blank
              ? [...browser.tabs.mru.filter((id) => blank.held.includes(id)), ...blank.held.filter((id) => !browser.tabs.mru.includes(id))]
              : recentTabs(browser)
            ).slice(0, SWITCHER_CARDS)
      const index = shown.kind === 'switcher' ? shown.index : 0
      if (order.length < 2) return
      browser.setOverlay({ kind: 'switcher', order, index: (index + (cmd === 'switcherNext' ? 1 : -1) + order.length) % order.length })
      letSwitcherSeeRelease(browser)
      return
    }
    case 'findNext':
    case 'findPrev':
      browser.setOverlay({ kind: 'find' })
      browser.window.sendToOverlay(IPC.find, { step: cmd === 'findNext' ? 1 : -1 })
      return
    case 'duplicate':
      if (tab) {
        const spaceId = blank ? originSpaceIdForTab(browser.state, blank, tab.itemId) : undefined
        browser.tabs.newTab(tab.wc.getURL(), { spaceId, openerId: tab.itemId, inBlank: !!blank })
      }
      return
    case 'print':
      return tab?.wc.print()
    case 'savePage':
      return void (tab && savePage(browser, tab, 'html'))
    case 'savePagePdf':
      return void (tab && savePage(browser, tab, 'pdf'))
    case 'readPage':
      return void (tab && toggleReader(browser, tab))
    case 'viewSource':
      return tab && viewSource(browser, tab)
    case 'fullScreen':
      return browser.window.win.setFullScreen(!browser.window.win.isFullScreen())
    case 'muteTab':
      return toggleMute(browser, tab)
    case 'renameTab':
      if (!canRun(browser, 'renameTab')) return
      if (!browser.state.settings.sidebarVisible) return browser.toast('Show the sidebar to rename a tab')
      return requestEdit(browser, { kind: 'rename', id: space.activeItemId! })
    case 'focusPage':
      return focusPage(browser)
    case 'focusNextArea':
      return focusArea(browser, 1)
    case 'focusPreviousArea':
      return focusArea(browser, -1)
    case 'setDefaultBrowser':
      return browser.makeDefaultBrowser()
    case 'checkForUpdates':
      return void browser.updater.check(true)
    case 'installUpdate':
      return void browser.updater.apply()
    case 'newCanvas':
      return browser.newCanvas()
    case 'capture':
      return browser.startCapture()
    case 'editSpace':
      return browser.setOverlay({ kind: 'space-editor', spaceId: browser.space.id })
    case 'clearData':
      return browser.incognito ? browser.toast('An incognito window clears everything when it closes') : browser.setOverlay({ kind: 'clear-data' })
    case 'whatsNew':
      return browser.whatsNew.openWhatsNew()
    case 'floatingPlayerDemo':
      return void floatingPlayerDemo(browser)
  }
}

export function toggleMute(browser: Browser, tab: LiveTab | undefined): void {
  if (tab) tab.muted = !tab.muted
  browser.emitSoon()
}

const PANE_BAR_ACTIONS = new Set<Action['type']>(['back', 'forward', 'pagesMenu', 'reload', 'stop', 'copyUrl', 'devtools', 'devtoolsPopOut'])

function tabWithId(browser: Browser, id: ID): LiveTab | undefined {
  const peeked = browser.cur.peek?.tab
  return peeked?.itemId === id ? peeked : browser.live.get(id)
}

function tabFor(browser: Browser, action: Action): LiveTab | undefined {
  const id = PANE_BAR_ACTIONS.has(action.type) && 'id' in action ? action.id : undefined
  return id ? tabWithId(browser, id) : browser.activeTab()
}

/** Without a question it runs at once; with one, only on yes, and in the window that was asked. Done once what it ran is done. */
async function afterYes(browser: Browser, question: Question | undefined, run: () => void | Promise<void>): Promise<void> {
  const window = browser.cur
  if (question && !(await browser.ask(question))) return
  let running: void | Promise<void> = undefined
  browser.resumeIn(window, () => {
    running = run()
  })
  await running
}

const UNDOABLE = new Set<Action['type']>(['close', 'clearToday', 'move', 'moveToSpace', 'togglePin', 'addFavorite', 'newFolder', 'renameFolder', 'deleteFolder', 'moveSpace'])
/** These take much away at once, with no question first: they say so, with a way back. */
const SAYS_IT_CAN_BE_UNDONE: Partial<Record<Action['type'], string>> = { deleteFolder: 'Folder deleted' }

const CLEAR_ARMED_TOAST_MS = 4500

function sayClearToday(browser: Browser, step: number | undefined): void {
  const held = browser.heldTabIds()
  const kept = browser.space.today.filter((item) => !held.has(item.id)).length
  if (step !== undefined) {
    if (kept === 0) return browser.toast('Today cleared', { key: 'clearToday', press: { kind: 'undo', step } })
    const message = kept === 1 ? 'Kept 1 tab in use · Clear again to close it' : `Kept ${kept} tabs in use · Clear again to close all`
    return browser.toast(message, { key: 'clearToday', press: { kind: 'undo', step } })
  }
  if (!browser.tabs.isClearArmed(browser.state, browser.cur)) return
  const message = kept === 1 ? 'This tab is in use · Clear again to close it' : `All ${kept} tabs are in use · Clear again to close all`
  browser.toast(message, { key: 'clearToday', ms: CLEAR_ARMED_TOAST_MS })
}

export async function dispatch(browser: Browser, action: Action): Promise<void> {
  if (browser.cur?.blank && !isAllowedBlankAction(action)) return
  if (browser.cur?.blank || !UNDOABLE.has(action.type)) return perform(browser, action)
  const before = browser.sidebarUndo.beforeChange()
  await perform(browser, action)
  const step = browser.sidebarUndo.remember(before)
  if (action.type === 'clearToday') return sayClearToday(browser, step)
  if (action.type === 'close') return (await browser.keepingClosedPage)?.offerUndo(action.id, step)
  const said = SAYS_IT_CAN_BE_UNDONE[action.type]
  if (step !== undefined && said) browser.toast(said, { press: { kind: 'undo', step } })
}

export async function zoomTab(browser: Browser, tab: LiveTab, delta: 1 | -1 | 0): Promise<void> {
  const window = browser.cur
  const said = await zoomPage(tab.wc, delta)
  if (said) browser.resumeIn(window, () => browser.toast(said, { key: 'zoom' }))
  browser.emitSoon()
}

async function perform(browser: Browser, action: Action): Promise<void> {
  const tab = tabFor(browser, action)
  const space = browser.space
  switch (action.type) {
    case 'activate':
      return browser.activate(action.id)
    case 'close':
      return browser.tabs.close(action.id)
    case 'open':
      if (action.where === 'split' && browser.splits.sayIfFull(action.splitAt?.target)) return
      browser.setOverlay({ kind: 'none' }, false)
      return browser.tabs.open(action.url, action.where, { splitAt: action.splitAt, addedHttps: action.addedHttps })
    case 'openPages':
      return void browser.tabs.openPages(action.addresses)
    case 'reopenClosed':
      return browser.tabs.reopenClosed()
    case 'showLog':
      return showLogFile()
    case 'undo':
      return browser.sidebarUndo.undoLast()
    case 'togglePin':
      return browser.tabs.togglePin(action.id)
    case 'addFavorite':
      return browser.tabs.addFavorite(action.id)
    case 'resetToSaved':
      return browser.tabs.resetToSaved(action.id)
    case 'duplicate': {
      const item = findItem(browser.state, action.id)?.item
      if (item) {
        const spaceId = browser.cur?.blank ? originSpaceIdForTab(browser.state, browser.cur.blank, action.id) : undefined
        browser.tabs.newTab(browser.live.get(action.id)?.wc.getURL() || item.url, { spaceId, openerId: action.id, inBlank: !!browser.cur?.blank })
      }
      return
    }
    case 'rename': {
      const item = findItem(browser.state, action.id)?.item
      if (!item) return
      item.savedTitle = action.title.trim() || undefined
      return browser.changed()
    }
    case 'move':
      if (handleCrossWindowSidebarDrop(browser, action.id, action.to)) return
      return browser.tabs.move(action.id, action.to)
    case 'moveToSpace':
      if (handleCrossWindowSpaceDrop(browser, action.id, action.spaceId)) return
      return browser.tabs.moveToSpace(action.id, action.spaceId)
    case 'clearToday':
      return browser.tabs.clearToday()
    case 'showStart':
      return browser.tabs.showStart()
    case 'unload':
      browser.tabs.unload(action.id)
      return (await browser.keepingClosedPage)?.offerUndo(action.id)
    case 'mute':
      return toggleMute(browser, browser.live.get(action.id))
    case 'openDespiteCertificate':
      return tabWithId(browser, action.id)?.openDespiteCertificate(action.refusedCertificate)
    case 'openWithoutHttps':
      return tabWithId(browser, action.id)?.openWithoutHttps()
    case 'waitForPage':
      return tabWithId(browser, action.id)?.waitForPage()
    case 'media':
      return browser.media.card(action.id, action.op)
    case 'pagesMenu': {
      const origin = browser.sidebarOrigin(browser.window.win) ?? { x: 0, y: 0 }
      return tab && buildPagesMenu(browser, tab, action.step).popup({ window: browser.window.win, x: Math.round(action.x + origin.x), y: Math.round(action.y + origin.y) })
    }
    case 'back':
    case 'forward':
    case 'reload':
    case 'stop':
    case 'copyUrl':
    case 'devtools': {
      if (!tab) return
      if ((action.type === 'back' || action.type === 'forward') && action.behind) return openBehind(browser, tab, action.type)
      if (action.type === 'devtools' && browser.docksDevtools(tab)) return browser.devtools.toggle(tab)
      const toast = await runPageAction(tab, action)
      return toast ? browser.toast(toast) : undefined
    }
    case 'zoom':
      return tab && zoomTab(browser, tab, action.delta)
    case 'find':
      return tab && browser.cur.search.find(tab, action)
    case 'devtoolsPopOut':
      return tab && browser.devtools.popOut(tab)
    case 'closeSidePanel':
      return browser.closeSidePanel()
    case 'detachDebugger':
      return browser.detachDebugger(action.id, action.profileId, action.extensionId)
    case 'newFolder': {
      const folder: PinnedFolder = { kind: 'folder', id: newId(), name: action.name || 'New Folder', open: true, children: [] }
      space.pinned.unshift(folder)
      if (action.tabId) browser.tabs.move(action.tabId, { section: 'pinned', folderId: folder.id, index: 0 })
      browser.changed()
      if (action.name || !browser.state.settings.sidebarVisible) return
      browser.emit()
      return requestEdit(browser, { kind: 'renameFolder', id: folder.id })
    }
    case 'toggleFolder': {
      const folder = findFolder(space, action.id)
      if (folder) folder.open = !folder.open
      if (folder?.open && folder.live) browser.liveFolders.opened(folder.id)
      return browser.changed()
    }
    case 'renameFolder': {
      const folder = findFolder(space, action.id)
      if (folder) folder.name = action.name.trim() || folder.name
      return browser.changed()
    }
    case 'deleteFolder':
      return browser.spaces.deleteFolder(space, action.id)
    case 'saveLiveFolder':
      return browser.spaces.saveLiveFolder(space, action.id, action.name, action.source)
    case 'refreshLiveFolder':
      return void browser.liveFolders.refresh(action.id)
    case 'switchSpace':
      return browser.spaces.switchSpace(action.id)
    case 'switchSpaceRelative': {
      const list = browser.state.spaces
      const index = list.findIndex((other) => other.id === space.id)
      const next = list[index + action.delta]
      if (next) browser.spaces.switchSpace(next.id)
      return
    }
    case 'moveSpace':
      return browser.spaces.moveSpace(action.id, action.index)
    case 'createSpace': {
      browser.setOverlay({ kind: 'none' }, false)
      const created = browser.spaces.createSpace(action)
      browser.historySync?.profilesChanged()
      return created
    }
    case 'updateSpace':
      return browser.spaces.updateSpace(action)
    case 'deleteSpace':
      return afterYes(browser, action.ask ? deletingSpace(browser, action.id) : undefined, () => {
        browser.spaces.deleteSpace(action.id)
        if (browser.window.overlayMode.kind === 'space-editor') browser.setOverlay({ kind: 'none' })
      })
    case 'renameProfile': {
      const profile = browser.store.profile(action.id)
      if (profile) profile.name = action.name
      browser.historySync?.profilesChanged()
      return browser.changed()
    }
    case 'splitWith':
      if (browser.splits.sayIfFull(action.at?.target, action.id)) return
      if (browser.window.overlayMode.kind === 'command') browser.setOverlay({ kind: 'none' }, false)
      return browser.splits.splitWith(action.id, action.at)
    case 'splitMenu':
      return buildSplitMenu(browser, action.id)?.popup({ window: browser.window.win, x: Math.round(action.x), y: Math.round(action.y) })
    case 'moveInSplit':
      return browser.splits.moveInSplit(action.id, action.delta)
    case 'addSplit':
      if (!splitOf(space.splits, action.id)) return
      return browser.setOverlay({ kind: 'command', target: 'split', splitAt: { target: action.id, side: action.side } })
    case 'separateFromSplit':
      return browser.splits.separateFromSplit(action.id)
    case 'flipSplit':
      return browser.splits.flipSplit(action.id)
    case 'unsplit':
      return browser.splits.unsplit(action.id)
    case 'placeInSplit':
      browser.setTabDrag(undefined)
      return browser.splits.placeInSplit(action.id, action.target, action.side)
    case 'tabDrag':
      return browser.setTabDrag(action.id)
    case 'moveToBlankWindow':
      return void openTabInBlankWindow(browser, action.id)
    case 'returnFromBlank':
      if (action.all) return returnAllFromBlank(browser, browser.cur, { closeWindow: true, openMainIfMissing: true })
      return void returnTabFromBlank(browser, action.id)
    case 'resizeSplit': {
      const split = space.splits.find((other) => other.id === action.splitId)
      const root = split && resizeGroup(split.root, action.path, action.sizes)
      if (!split || !root) return
      split.root = root
      return browser.relayout()
    }
    case 'toggleSidebar':
      return toggleSidebar(browser)
    case 'sidebarDrawn':
      return browser.window.uncoverSidebar()
    case 'peekingSidebarDrawn':
      return browser.peekingSidebarDrawn()
    case 'sidebarReveal': {
      if (browser.state.settings.sidebarVisible || browser.cur.sidebarReveal === action.show || browser.panelInFront()) return
      browser.cur.sidebarReveal = action.show
      return browser.setOverlay(action.show ? { kind: 'sidebar' } : { kind: 'none' }, false)
    }
    case 'focusPastUi':
      return focusArea(browser, action.step, true)
    case 'showTitleBar':
      if (!browser.window.ownButtons || browser.state.settings.titleBarLocked || !browser.pageInFront() || browser.window.win.isFullScreen()) return
      return browser.setOverlay({ kind: 'title-bar' }, false)
    case 'lockTitleBar':
      if (!browser.window.ownButtons) return
      return changeSettings(browser, { titleBarLocked: !browser.state.settings.titleBarLocked })
    case 'windowButton':
      return pressWindowButton(browser.window.win, action.button)
    case 'overlay':
      if (action.mode.kind === 'none') return closePanel(browser)
      if (
        browser.cur.blank &&
        (action.mode.kind === 'settings' ||
          action.mode.kind === 'space-editor' ||
          action.mode.kind === 'live-folder' ||
          (action.mode.kind === 'library' && action.mode.tab === 'spaces'))
      ) {
        browser.ensureWindow()
        browser.focusWindow()
      }
      return browser.setOverlay(action.mode)
    case 'highlightInSwitcher': {
      const switcher = browser.window.overlayMode
      return switcher.kind === 'switcher' ? browser.setOverlay({ ...switcher, index: action.index }) : undefined
    }
    case 'dismissPanel':
      return browser.panelInFront() ? dismissPanel(browser) : undefined
    case 'panelFailed':
      logError(`the ${action.panel} panel failed`, action.error)
      if (browser.window.overlayMode.kind === action.panel) browser.setOverlay({ kind: 'none' }, false)
      return browser.toast('Something went wrong in that panel, so it closed. Try opening it again.')
    case 'previewSpaceColors':
      browser.colorPreview = { window: browser.cur, spaceId: action.spaceId, background: action.background, gallery: action.gallery, color: action.color, color2: action.color2 || undefined }
      return browser.emitSoon()
    case 'finishOnboarding':
      return finishOnboarding(browser, action.tour)
    case 'startTour':
      return browser.practice.start(action.step)
    case 'moveTourCard':
      return browser.practice.move(action.to)
    case 'endTour':
      return browser.practice.end(action.browse)
    case 'settings':
      if (action.patch.aiHints !== undefined) setAiHintsEverywhere(browser, action.patch.aiHints)
      return changeSettings(browser, action.patch)
    case 'recordShortcut':
      browser.recordingShortcut = action.on === true
      return
    case 'littleArc':
      return void browser.openLittle(action.url)
    case 'peek':
      if (action.op === 'close') return browser.closePeek()
      return browser.expandPeek(action.op === 'split')
    case 'openInChrome':
      return openTabInChrome(browser, action.id ? browser.live.get(action.id) : tab, action.id)
    case 'stopFind':
      tab?.wc.stopFindInPage('keepSelection')
      return closePanel(browser)
    case 'downloadOpen':
      return browser.downloads.open(action.id, action.reveal, browser.window.win)
    case 'sharePick':
      if (browser.sharing?.picker.answer(action.id, action.sourceId, action.withSound === true) && browser.window.overlayMode.kind === 'share-picker') browser.setOverlay({ kind: 'none' })
      return
    case 'openScreenRecordingSettings':
      return browser.sharing?.picker.openScreenRecordingSettings()
    case 'stopSharing':
      return browser.sharing?.stop(action.id)
    case 'downloadPause':
      return browser.downloads.pause(action.id)
    case 'downloadResume':
      return browser.downloads.resume(action.id)
    case 'downloadCancel':
      return browser.downloads.cancel(action.id)
    case 'downloadsClear':
      return browser.downloads.clear()
    case 'archiveRestore':
      return browser.tabs.restoreArchived(action.id)
    case 'bringBackPutAway':
      return browser.tabs.putAway.bringBack(action.id)
    case 'bringBackAllPutAway':
      return browser.tabs.putAway.bringAllBack()
    case 'hidePutAway':
      return browser.tabs.putAway.hideLine()
    case 'syncPickFolder':
      return (browser.main ?? browser).historySync?.pickFolder()
    case 'syncICloud':
      return (browser.main ?? browser).historySync?.useICloud()
    case 'syncNearby':
      return (browser.main ?? browser).historySync?.setUpNearby()
    case 'syncCloud':
      return (browser.main ?? browser).historySync?.signInToDrive(action.drive)
    case 'syncServer':
      return (browser.main ?? browser).historySync?.setUpServer(action.url, action.username, action.password)
    case 'syncSignIn':
      return (browser.main ?? browser).historySync?.signInAgain()
    case 'syncConnect':
      return (browser.main ?? browser).historySync?.connect(action.password, action.create)
    case 'syncChangePassword':
      return (browser.main ?? browser).historySync?.changePassword(action.password)
    case 'syncProfile':
      return (browser.main ?? browser).historySync?.setProfileSync(action.id, action.on)
    case 'syncLinkSpaces':
      return (browser.main ?? browser).historySync?.linkSpaces(action.links)
    case 'syncNow':
      return (browser.main ?? browser).historySync?.syncNow()
    case 'syncDeviceName':
      return (browser.main ?? browser).historySync?.setDeviceName(action.name)
    case 'syncCancel':
      return (browser.main ?? browser).historySync?.cancelSetup()
    case 'syncOff':
      return (browser.main ?? browser).historySync?.turnOff()
    case 'archiveClear':
      return afterYes(browser, action.ask ? CLEARING_THE_ARCHIVE : undefined, () => browser.tabs.clearArchive())
    case 'import': {
      if (!action.keepOverlay) browser.setOverlay({ kind: 'none' }, false)
      const window = browser.cur
      const summary = await (await import('../importers')).runImport(browser, action.source, action.path)
      browser.historySync?.profilesChanged()
      if (summary) browser.resumeIn(window, () => browser.toast(summary))
      return
    }
    case 'exportBookmarks':
      browser.setOverlay({ kind: 'none' }, false)
      return exportBookmarks(browser)
    case 'exportEverything':
      browser.setOverlay({ kind: 'none' }, false)
      return (await import('./export-everything')).exportEverything(browser)
    case 'importChoices': {
      if (browser.window.overlayMode.kind === 'onboarding') return importForWelcome(browser, action.ids)
      const window = browser.cur
      const outcomes = await (await import('../importers')).importChoices(browser, browser.imports.chosen(action.ids))
      const summary = outcomes.map((outcome) => outcome.summary).join('. ')
      if (summary) browser.resumeIn(window, () => browser.toast(summary))
      browser.historySync?.profilesChanged()
      return
    }
    case 'relaunchUpdate':
      return void browser.updater.apply(true)
    case 'command': {
      const isAboutPeek = !!browser.cur.peek && needsPage(action.id as CommandId)
      if (!action.keepOverlay && !isAboutPeek) browser.setOverlay({ kind: 'none' }, false)
      return runCommand(browser, action.id)
    }
    case 'adblockToggleSite':
      return toggleAdblockOn(browser, action.id ? browser.live.get(action.id) : tab)
    case 'sitePermission':
      if (browser.store.profile(action.profileId) && browser.profiles.setSitePermission(action.profileId, action.origin, action.key, action.setting)) browser.emitSoon()
      return
    case 'sitePanel':
    case 'forgetSite': {
      const window = browser.cur
      const { forgetSite, openSitePanel } = await import('./site-panel')
      return browser.resumeIn(window, () => void (action.type === 'sitePanel' ? openSitePanel(browser, action.anchor) : forgetSite(browser, String(action.profileId), String(action.origin))))
    }
    case 'extensionPin':
      return browser.setExtensionPin(action.profileId, action.extensionId, action.pinned)
    case 'adblockPopover': {
      if (!tab) return
      // Any other overlay closes Peek, which would take the popover's page with it.
      if (browser.cur.peek) return toggleAdblockOn(browser, tab)
      const origin = browser.sidebarOrigin(browser.window.win) ?? { x: 0, y: 0 }
      return browser.setOverlay({ kind: 'adblock', itemId: tab.itemId, anchor: { ...action.anchor, x: action.anchor.x + origin.x, y: action.anchor.y + origin.y } })
    }
    case 'adblockOff':
      browser.setOverlay({ kind: 'none' }, false)
      setAdblockEverywhere(browser, false)
      return browser.toast('Ad blocking is off everywhere', { press: { kind: 'adblockOn', turnedOff: ++adblockTurnedOff } })
    case 'adblockOn':
      // Every window shares the setting: an Undo left over from an earlier Turn Off Everywhere must not undo a later one.
      if (action.turnedOff !== adblockTurnedOff) return browser.toast('Ad blocking was turned off again since. Turn it on in Settings.')
      return setAdblockEverywhere(browser, true)
    case 'aiHintsPopover': {
      const origin = browser.sidebarOrigin(browser.window.win) ?? { x: 0, y: 0 }
      return browser.setOverlay({ kind: 'ai-hints', itemId: action.id, anchor: { ...action.anchor, x: action.anchor.x + origin.x, y: action.anchor.y + origin.y } })
    }
    case 'aiHintsExplain': {
      const notice = browser.window.overlayMode
      if (notice.kind !== 'ai-notice') return
      notice.explained = action.on
      return browser.setOverlay(notice, false)
    }
    case 'aiHintsSiteOff':
      return switchAiHintsOffOn(browser, browser.live.get(action.id))
    case 'aiHintsQuietSite':
      return quietAiNoticesOn(browser, browser.live.get(action.id))
    case 'aiHintsOff':
      browser.setOverlay({ kind: 'none' }, false)
      setAiHintsEverywhere(browser, false)
      return browser.toast('AI hints are off everywhere', { press: { kind: 'aiHintsOn', turnedOff: ++aiHintsTurnedOff } })
    case 'aiHintsOn':
      // As for ad blocking: an Undo left over from an earlier Turn Off Everywhere must not undo a later one.
      if (action.turnedOff !== aiHintsTurnedOff) return browser.toast('AI hints were turned off again since. Turn them on in Settings.')
      return setAiHintsEverywhere(browser, true)
    case 'extensionsPopover': {
      if (browser.cur.peek) browser.expandPeek()
      const overSidebar = browser.window.overlayMode.kind === 'sidebar' && puzzleButtonInSidebar(browser)
      return browser.setOverlay({ kind: 'extensions', profileId: action.profileId, hiddenPins: action.hiddenPins, anchor: action.anchor, overSidebar })
    }
    case 'itemMenu':
      return popUpFromSidebar(browser, buildItemMenu(browser, action.id), action)
    case 'folderMenu':
      return popUpFromSidebar(browser, buildFolderMenu(browser, action.id), action)
    case 'canvasMenu':
      return popUpFromSidebar(browser, buildCanvasMenu(browser, action.id), action)
    case 'appMenu': {
      const origin = browser.sidebarOrigin(browser.window.win) ?? { x: 0, y: 0 }
      return buildAppMenu(browser).popup({ window: browser.window.win, x: Math.round(Number(action.x) + origin.x), y: Math.round(Number(action.y) + origin.y) })
    }
    case 'renameCanvas':
      browser.canvases.rename(action.id, String(action.name))
      return browser.changed()
    case 'agentNewToken':
      return browser.agent?.newToken()
    case 'agentCopyCommand':
      return browser.agent?.copyCommand(action.format)
    case 'agentCopyUrl':
      return browser.agent?.copyUrl()
    case 'agentNote':
      browser.setOverlay({ kind: 'none' }, false)
      return browser.agent?.addNote(String(action.itemId), String(action.text), action.pick)
    case 'hideWhatsNew':
      browser.whatsNew.markWhatsNewSeen()
      return browser.changed()
    case 'rememberPick':
      if (!browser.incognito) browser.profiles.get(browser.space.profileId).history.picks.learn(action.typed, action.targets)
      return
    case 'removeSuggestion': {
      const { history } = browser.profiles.get(browser.space.profileId)
      return (await import('./search')).removeSuggestion(history, action.typed, action.row)
    }
    case 'hideGetStarted':
      GET_STARTED.forEach((id) => markGetStartedUsed(browser.state, id))
      return browser.changed()
    case 'openBoard':
      return browser.whatsNew.openBoard(String(action.spotlight))
    case 'capture': {
      const mode = browser.window.overlayMode
      browser.setOverlay({ kind: 'none' }, false)
      const page = browser.activeTab()
      if (mode.kind !== 'capture' || !page || browser.incognito) return
      if (browser.cur.blank && action.to !== 'copy' && action.to !== 'save') return
      return browser.canvases.capture(page, action.rect, action.to, action.whole)
    }
    case 'clickSpaceIcon':
    case 'spaceMenu':
      if (action.type === 'clickSpaceIcon' && action.id !== browser.state.activeSpaceId) {
        return browser.spaces.switchSpace(action.id)
      }
      return popUpFromSidebar(browser, buildSpaceMenu(browser, action.id), action)
    case 'sidebarMenu':
      return popUpFromSidebar(browser, buildSidebarMenu(browser), action)
    case 'extensionsStore':
      browser.setOverlay({ kind: 'none' }, false)
      browser.tabs.newTab('https://chromewebstore.google.com/category/extensions')
      return
    case 'loadUnpackedExtension':
      return loadUnpackedExtension(browser, action.profileId)
    case 'reloadExtension':
      return toastWhenLoaded(browser, browser.cur, browser.extensions.reload(action.profileId, action.id), 'Reloaded')
    case 'extensionOptions': {
      const optionsUrl = browser.extensionList[action.profileId]?.find((extension) => extension.id === action.id)?.optionsUrl
      if (!optionsUrl) return
      browser.setOverlay({ kind: 'none' }, false)
      browser.tabs.newTab(optionsUrl)
      return
    }
    case 'answerExtensionUpdate': {
      const window = browser.cur
      return browser.extensions.answerUpdate(action.profileId, action.id, action.wants, action.allowed).catch((err: unknown) => {
        console.warn('[extensions] update failed', err)
        browser.resumeIn(window, () => browser.toast('Couldn’t update the extension. The version you have keeps working.'))
      })
    }
    case 'removeExtension':
      return afterYes(browser, action.ask ? removingExtension(browser, action.profileId, action.id) : undefined, () => browser.extensions.remove(action.profileId, action.id))
    case 'bend':
      return browser.bends.run(browser, action)
    case 'toggleAiChat':
      return browser.toggleAiChat()
    case 'summarizePage':
      return browser.summarizePage()
  }
}

function openBehind(browser: Browser, tab: LiveTab, step: 'back' | 'forward'): void {
  const { navigationHistory } = tab.wc
  const page = navigationHistory.getEntryAtIndex(navigationHistory.getActiveIndex() + (step === 'back' ? -1 : 1))
  if (page) browser.tabs.newTab(page.url, { title: page.title, activate: false, openerId: tab.itemId })
}

async function loadUnpackedExtension(browser: Browser, profileId: ID): Promise<void> {
  const window = browser.cur
  const { canceled, filePaths } = await dialog.showOpenDialog(browser.window.win, { title: 'Load an unpacked extension', buttonLabel: 'Load', properties: ['openDirectory'] })
  if (canceled || !filePaths[0]) return
  await toastWhenLoaded(browser, window, browser.extensions.loadUnpacked(profileId, filePaths[0]), 'Loaded')
}

async function toastWhenLoaded(browser: Browser, window: Browser['cur'], loading: Promise<string>, done: string): Promise<void> {
  const toastText = await loading.then(
    (name) => `${done} ${name}`,
    (error: Error) => `Couldn’t load it: ${error.message}`
  )
  browser.resumeIn(window, () => browser.toast(toastText))
}

const puzzleButtonInSidebar = (browser: Browser): boolean => isMac || browser.state.settings.addressInSidebar

function popUpFromSidebar(browser: Browser, menu: Menu | undefined, at: Point): void {
  const origin = browser.window.sidebarOrigin()
  menu?.popup({ window: browser.window.win, x: Math.round(Number(at.x) + origin.x), y: Math.round(Number(at.y) + origin.y) })
}

function dismissPanel(browser: Browser): void {
  const mode = browser.window.overlayMode
  if (mode.kind === 'bend-editor' && mode.picking) return browser.setOverlay({ ...mode, picking: false, repick: undefined })
  if (mode.kind === 'settings' && mode.searching) return browser.setOverlay({ ...mode, searching: false })
  if (mode.kind !== 'onboarding') return closePanel(browser)
  const skippedTheImport = mode.screen !== 'aboard' && !browser.lastImport
  finishOnboarding(browser, false)
  if (skippedTheImport) browser.toast('Welcome skipped. Bring your tabs over from Arc, Chrome or Zen any time in Settings › Import.')
}

function closePanel(browser: Browser): void {
  const current = browser.window.overlayMode
  if (current.kind === 'extensions' && current.overSidebar && !browser.state.settings.sidebarVisible) return backToPeekingSidebar(browser)
  if (browser.cur.peek?.finding) return browser.findInPeek(false)
  browser.setOverlay({ kind: 'none' })
}

/** The reveal watcher, not the list, decides when the sidebar goes: the pointer may still be over it. */
function backToPeekingSidebar(browser: Browser): void {
  const listHadKeyboard = !!browser.window.overlay?.webContents.isFocused()
  browser.setOverlay({ kind: 'sidebar' }, false)
  browser.cur.sidebarReveal = true
  if (listHadKeyboard) browser.focusWhatIsShown()
}

function toggleSidebar(browser: Browser): void {
  const settings = browser.state.settings
  settings.sidebarVisible = !settings.sidebarVisible
  browser.changed()
  browser.slideWithSidebar()
  if (browser.tour && browser.window.overlayMode.kind === 'none') browser.setOverlay({ kind: 'tour' }, false)
  browser.tourEvent('toggleSidebar')
}

function pressWindowButton(win: BrowserWindow, button: Extract<Action, { type: 'windowButton' }>['button']): void {
  if (button === 'minimize') return win.minimize()
  if (button === 'close') return win.close()
  if (win.isMaximized()) win.unmaximize()
  else win.maximize()
}

let adblockTurnedOff = 0

function setAdblockEverywhere(browser: Browser, on: boolean): void {
  // Incognito shares the main blocker, and syncing it takes the whole allowlist: the main settings go last so theirs is the one in force.
  for (const owner of new Set([browser, browser.main ?? browser])) changeSettings(owner, { adblock: on })
  browser.emitAll()
}

let aiHintsTurnedOff = 0

function setAiHintsEverywhere(browser: Browser, on: boolean): void {
  for (const owner of browser.everyController()) changeSettings(owner, { aiHints: on })
  browser.emitAll()
}

const MOVES_PAGES = ['sidebarRight', 'sidebarWidth', 'titleBarLocked', 'sidePanelWidth', 'devtoolsBottom', 'devtoolsWidth', 'devtoolsHeight'] as const

function changeSettings(browser: Browser, patch: Extract<Action, { type: 'settings' }>['patch']): void {
  const clean = validSettingsPatch(browser.state.settings, patch, isMac)
  Object.assign(browser.state.settings, clean)
  browser.adblock.sync(browser.state.settings)
  // Every window shares the list, and only the main settings say whether it is kept up to date.
  if (!browser.main) browser.aiHints.sync(browser.state.settings.aiHints)
  if (patch.aiHints !== undefined) browser.dropAiNoticesSwitchedOff()
  if (clean.theme !== undefined) browser.syncTheme()
  if (patch.shortcuts) installAppMenu(browser.main ?? browser)
  if (patch.autoUpdate !== undefined) browser.updater.sync()
  if (clean.reduceMotion !== undefined || clean.appIcon !== undefined) browser.syncAppearance(clean)
  if (patch.agentControl !== undefined || patch.agentPort !== undefined) void browser.agent?.sync()
  if (patch.syncSpaces !== undefined) browser.historySync?.spacesSwitched()
  if (patch.titleBarLocked && browser.window.overlayMode.kind === 'title-bar') browser.setOverlay({ kind: 'none' }, false)
  if (MOVES_PAGES.some((name) => patch[name] !== undefined)) browser.relayoutOtherWindowsSoon()
  browser.relayout()
  if (patch.addressInSidebar !== undefined) browser.reopenWindows()
}

async function openTabInChrome(browser: Browser, tab: LiveTab | undefined, id?: ID): Promise<void> {
  const url = tab?.wc.getURL() || (id ? findItem(browser.state, id)?.item.url : undefined)
  if (!url) return
  const ok = await openInChrome(url)
  browser.toast(ok ? 'Opened in Chrome' : 'Chrome was not found on this computer')
}

function toggleAdblockOn(browser: Browser, tab: LiveTab | undefined): void {
  const toggled = tab && browser.adblock.toggleSite(browser.state.settings, tab.wc)
  if (!toggled) return
  browser.toast(toggled.allowed ? `Ads allowed on ${toggled.host}` : `Blocking ads on ${toggled.host}`)
  browser.changed()
}

function switchAiHintsOffOn(browser: Browser, tab: LiveTab | undefined): void {
  const host = tab && hostOf(tab.wc.getURL())
  const settings = browser.state.settings
  if (!host || settings.aiHintsOff.includes(host)) return
  settings.aiHintsOff = [...settings.aiHintsOff, host]
  browser.toast(`No AI hints on ${host}. Settings brings them back.`)
  browser.dropAiNoticesSwitchedOff()
  browser.changed()
}

function quietAiNoticesOn(browser: Browser, tab: LiveTab | undefined): void {
  const host = tab && hostOf(tab.wc.getURL())
  const settings = browser.state.settings
  browser.setOverlay({ kind: 'none' }, false)
  if (!host || settings.aiHintsQuiet.includes(host)) return
  settings.aiHintsQuiet = [...settings.aiHintsQuiet, host]
  browser.toast(`No more AI notices on ${host}. Its tab keeps the badge.`)
  browser.changed()
}
