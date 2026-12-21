// What every shortcut, command and UI action does.
import { app, dialog, nativeTheme, type BrowserWindow, type Event, type Input } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Action } from '../../shared/actions'
import { IPC } from '../../shared/ipc'
import { markGetStartedUsed } from '../../shared/get-started'
import { commandForInput, matches, type CommandId } from '../../shared/keymap'
import { validSettingsPatch } from '../../shared/settings'
import { resizeGroup, splitOf } from '../../shared/split'
import { findCanvas, findFolder, findItem, spaceItems } from '../../shared/tree'
import { showsPeekingSidebar } from '../../shared/sidebar-geometry'
import type { ID } from '../../shared/types'
import { hostOf } from '../../shared/url'
import type { Browser } from '../browser'
import { openInChrome } from '../core/chrome'
import { showLogFile } from '../core/log-folder'
import { newId } from '../core/store'
import type { LiveTab } from '../core/tab'
import { importChoices, runImport } from '../importers'
import { finishOnboarding, importForWelcome } from './onboarding'
import { bookmarksHtml } from './export-files'
import { exportEverything } from './export-everything'
import { FLOATING_DEMO_URL } from './floating-demo'
import { buildAppMenu, buildCanvasMenu, buildFolderMenu, buildItemMenu, buildSidebarMenu, buildSpaceMenu, buildSplitMenu } from './menus'
import { runPageAction } from './page-actions'
import { CLEARING_THE_ARCHIVE, deletingSpace, removingExtension, type Question } from './questions'
import { isAllowedBlankAction, isAllowedBlankCommand, isMainWindowBlankCommand, originSpaceIdForTab } from './blank-state'
import { detachDraggedTab, handleCrossWindowSidebarDrop, handleCrossWindowSpaceDrop, openTabInBlankWindow, openTabInNewWindow, returnAllFromBlank, returnTabFromBlank } from './window-detach'

const isMac = process.platform === 'darwin'

/** Find on a canvas goes to its own page, which searches the board's texts. */
const CANVAS_FIND_OPS = { find: 'open', findNext: 'next', findPrev: 'previous' } as const

const COMMAND_ACTIONS: Partial<Record<CommandId, Action>> = {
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

async function exportBookmarks(browser: Browser): Promise<void> {
  const state = (browser.main ?? browser).state
  const defaultPath = join(app.getPath('downloads'), `YARC bookmarks ${new Date().toISOString().slice(0, 10)}.html`)
  const { canceled, filePath } = await dialog.showSaveDialog(browser.window.win, { defaultPath, filters: [{ name: 'Bookmarks', extensions: ['html'] }] })
  if (canceled || !filePath) return
  try {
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

/** Chromium drops a view's key-ups after a key-down the browser handled, until its next key-down: send one so releasing Ctrl gets through. */
function letSwitcherSeeRelease(browser: Browser): void {
  const window = browser.cur
  const overlay = window.main.overlay?.webContents
  if (!overlay) return
  setImmediate(() => {
    if (window.switcher && !overlay.isDestroyed()) overlay.sendInputEvent({ type: 'keyDown', keyCode: 'Control', modifiers: ['control'] })
  })
}

export function handleInput(browser: Browser, event: Event, input: Input): void {
  if (browser.cur.switcher && input.type === 'keyUp' && (input.key === 'Control' || input.key === 'Meta')) {
    const target = browser.cur.switcher.order[browser.cur.switcher.index]
    browser.cur.switcher = undefined
    browser.setOverlay({ kind: 'none' }, false)
    if (target) browser.activate(target)
    return
  }
  if (browser.recordingShortcut) return
  if (input.type === 'keyDown' && input.key === 'Escape' && browser.panelInFront()) {
    event.preventDefault()
    const mode = browser.window.overlayMode
    if (mode.kind === 'bend-editor' && mode.picking) return browser.setOverlay({ ...mode, picking: false, repick: undefined })
    if (mode.kind === 'onboarding') {
      const skippedTheImport = mode.screen !== 'aboard' && !browser.lastImport
      finishOnboarding(browser, false)
      if (skippedTheImport) browser.toast('Welcome skipped. Bring your tabs over from Arc, Chrome or Zen any time in Settings › Import.')
      return
    }
    return closePanel(browser)
  }
  const cmd = commandForInput(input, isMac, browser.state.settings.shortcuts)
  if (cmd && (!browser.cur.blank || isAllowedBlankCommand(cmd))) {
    event.preventDefault()
    if (cmd === 'clearToday' && input.isAutoRepeat) return
    runCommand(browser, cmd)
    return
  }
  if (input.type === 'keyDown' && browser.cur.blank && !browser.cur.peek && !browser.panelInFront() && matches(input, isMac ? 'Cmd+O' : 'Ctrl+O')) {
    event.preventDefault()
    if (browser.cur.fullscreenTab) return browser.toast('Exit full screen first')
    returnTabFromBlank(browser)
    return
  }
  if (cmd) event.preventDefault()
}

// DevTools binds these keys itself: its own search, element picker and panel history.
const DEVTOOLS_OWN_KEYS = new Set<CommandId>(['find', 'findNext', 'findPrev', 'copyUrl', 'back', 'forward'])

export function handleDevtoolsInput(browser: Browser, event: Event, input: Input): void {
  const cmd = commandForInput(input, isMac, browser.state.settings.shortcuts)
  if (cmd && DEVTOOLS_OWN_KEYS.has(cmd as CommandId)) return
  handleInput(browser, event, input)
}

export function runCommand(browser: Browser, cmd: CommandId | string): void {
  const blank = browser.cur?.blank
  if (blank && !isAllowedBlankCommand(cmd)) return
  if (blank && isMainWindowBlankCommand(cmd)) {
    browser.ensureWindow()
    browser.focusWindow()
    return runCommand(browser, cmd)
  }
  if (markGetStartedUsed(browser.state, cmd)) browser.changed()
  const tab = browser.activeTab()
  const activeItemId = blank ? blank.activeItemId : browser.space.activeItemId
  const canvasId = tab || blank ? undefined : activeItemId
  if (canvasId && cmd in CANVAS_FIND_OPS && findCanvas(browser.state, canvasId)) return browser.canvases.find(canvasId, CANVAS_FIND_OPS[cmd as keyof typeof CANVAS_FIND_OPS])
  const findsWithNoPageToSearch = cmd === 'find' && !tab
  if (findsWithNoPageToSearch) return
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
      return browser.setOverlay({ kind: 'command', target: 'current', editCurrent: true, initial: tab?.wc.getURL() ?? '' })
    case 'newWindow':
      return browser.openNewWindow()
    case 'openTabInNewWindow':
      if (browser.cur.peek) return browser.toast('Open Peek as a tab first')
      if (browser.cur.fullscreenTab) return browser.toast('Exit full screen first')
      if (!activeItemId || !findItem(browser.state, activeItemId)) return browser.toast('Open a tab first')
      return void openTabInNewWindow(browser, activeItemId)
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
      if (activeItemId) void browser.dispatch({ type: 'togglePin', id: activeItemId })
      return
    case 'nextTab':
    case 'prevTab': {
      const ids = visibleIds()
      if (!ids.length) return
      const index = ids.findIndex((id) => id === activeItemId)
      const next = ids[(index + (cmd === 'nextTab' ? 1 : -1) + ids.length) % ids.length]
      return browser.activate(next)
    }
    case 'switcherNext':
    case 'switcherPrev': {
      const ids = new Set(visibleIds())
      if (!browser.cur.switcher) {
        const order = [...browser.tabs.mru.filter((id) => ids.has(id)), ...[...ids].filter((id) => !browser.tabs.mru.includes(id))]
        if (order.length < 2) return
        browser.cur.switcher = { order, index: cmd === 'switcherNext' ? 1 : order.length - 1 }
      } else {
        const count = browser.cur.switcher.order.length
        browser.cur.switcher.index = (browser.cur.switcher.index + (cmd === 'switcherNext' ? 1 : -1) + count) % count
      }
      const switcher = browser.cur.switcher
      browser.setOverlay({ kind: 'switcher', order: switcher.order, index: switcher.index })
      browser.cur.switcher = switcher
      letSwitcherSeeRelease(browser)
      return
    }
    case 'findNext':
    case 'findPrev':
      browser.window.sendToOverlay(IPC.find, { step: cmd === 'findNext' ? 1 : -1 })
      return
    case 'duplicate':
      if (tab) {
        const spaceId = blank ? originSpaceIdForTab(browser.state, blank, tab.itemId) : undefined
        browser.tabs.newTab(tab.wc.getURL(), { spaceId, inBlank: !!blank, openerId: tab.itemId })
      }
      return
    case 'focusPage':
      return void tab?.wc.focus()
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
    case 'whatsNew':
      return browser.whatsNew.openWhatsNew()
    case 'floatingPlayerDemo':
      return void floatingPlayerDemo(browser)
  }
}

const PANE_BAR_ACTIONS = new Set<Action['type']>(['back', 'forward', 'reload', 'stop', 'copyUrl', 'devtools', 'devtoolsPopOut'])

function tabFor(browser: Browser, action: Action): LiveTab | undefined {
  const id = PANE_BAR_ACTIONS.has(action.type) && 'id' in action ? action.id : undefined
  return id ? browser.live.get(id) : browser.activeTab()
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

const UNDOABLE = new Set<Action['type']>(['close', 'clearToday', 'move', 'moveToSpace', 'togglePin', 'addFavorite', 'newFolder', 'renameFolder', 'deleteFolder'])
/** These take much away at once, with no question first: they say so, with a way back. */
const SAYS_IT_CAN_BE_UNDONE: Partial<Record<Action['type'], string>> = { deleteFolder: 'Folder deleted' }

const CLEAR_ARMED_TOAST_MS = 4500

function sayClearToday(browser: Browser, step: number | undefined): void {
  const kept = browser.space.today.length
  if (step !== undefined) {
    if (kept === 0) return browser.toast('Today cleared', { key: 'clearToday', press: { kind: 'undo', step } })
    const message = kept === 1 ? 'Kept 1 tab in use · Clear again to close it' : `Kept ${kept} tabs in use · Clear again to close all`
    return browser.toast(message, { key: 'clearToday', ms: CLEAR_ARMED_TOAST_MS, press: { kind: 'undo', step } })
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
  const said = SAYS_IT_CAN_BE_UNDONE[action.type]
  if (step !== undefined && said) browser.toast(said, { press: { kind: 'undo', step } })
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
      browser.setOverlay({ kind: 'none' }, false)
      return browser.tabs.open(action.url, action.where, { splitAt: action.splitAt })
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
        browser.tabs.newTab(browser.live.get(action.id)?.wc.getURL() || item.url, { spaceId, inBlank: !!browser.cur?.blank, openerId: action.id })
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
      return browser.tabs.unload(action.id)
    case 'mute': {
      const muted = browser.live.get(action.id)
      if (muted) muted.wc.setAudioMuted(!muted.wc.isAudioMuted())
      return browser.emitSoon()
    }
    case 'openDespiteCertificate':
      return browser.live.get(action.id)?.openDespiteCertificate(action.refusedCertificate)
    case 'media':
      return browser.media.card(action.id, action.op)
    case 'back':
    case 'forward':
    case 'reload':
    case 'stop':
    case 'zoom':
    case 'copyUrl':
    case 'devtools':
    case 'find': {
      if (!tab) return
      if (action.type === 'devtools' && browser.docksDevtools(tab)) return browser.devtools.toggle(tab)
      if (action.type === 'reload' && tab.crashed) return browser.reviveCrashed(tab)
      const toast = runPageAction(tab.wc, action)
      if (toast) browser.toast(toast)
      return action.type === 'zoom' ? browser.emitSoon() : undefined
    }
    case 'devtoolsPopOut':
      return tab && browser.devtools.popOut(tab)
    case 'closeSidePanel':
      return browser.closeSidePanel()
    case 'detachDebugger':
      return browser.detachDebugger(action.id, action.profileId, action.extensionId)
    case 'newFolder':
      space.pinned.unshift({ kind: 'folder', id: newId(), name: action.name || 'New Folder', open: true, children: [] })
      return browser.changed()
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
      return browser.splits.splitWith(action.id, action.at)
    case 'splitMenu':
      return buildSplitMenu(browser, action.id)?.popup({ window: browser.window.win, x: Math.round(action.x), y: Math.round(action.y) })
    case 'moveInSplit':
      return browser.splits.moveInSplit(action.id, action.delta)
    case 'addSplit':
      if (!splitOf(browser.cur.blank ? browser.cur.blank.splits : space.splits, action.id)) return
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
    case 'tabDragOut':
      return void detachDraggedTab(browser, action.id)
    case 'moveToBlankWindow':
      return void openTabInBlankWindow(browser, action.id)
    case 'returnFromBlank':
      if (action.all) return returnAllFromBlank(browser, browser.cur, { closeWindow: true, openMainIfMissing: true })
      return void returnTabFromBlank(browser, action.id)
    case 'resizeSplit': {
      const splitList = browser.cur.blank ? browser.cur.blank.splits : space.splits
      const split = splitList.find((other) => other.id === action.splitId)
      const root = split && resizeGroup(split.root, action.path, action.sizes)
      if (!split || !root) return
      split.root = root
      return browser.relayout()
    }
    case 'toggleSidebar':
      return toggleSidebar(browser)
    case 'sidebarReveal': {
      if (browser.sidebarVisible || browser.cur.sidebarReveal === action.show || browser.panelInFront()) return
      browser.cur.sidebarReveal = action.show
      return browser.setOverlay(action.show ? { kind: 'sidebar' } : { kind: 'none' }, false)
    }
    case 'showTitleBar':
      if (!browser.window.ownButtons || browser.state.settings.titleBarLocked || !browser.pageInFront() || browser.window.win.isFullScreen()) return
      return browser.setOverlay({ kind: 'title-bar' }, false)
    case 'lockTitleBar':
      if (!browser.window.ownButtons) return
      return changeSettings(browser, { titleBarLocked: !browser.state.settings.titleBarLocked })
    case 'windowButton':
      return pressWindowButton(browser.window.win, action.button)
    case 'overlay':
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
      return action.mode.kind === 'none' ? closePanel(browser) : browser.setOverlay(action.mode)
    case 'previewSpaceColors':
      browser.colorPreview = { window: browser.cur, spaceId: action.spaceId, color: action.color, color2: action.color2 || undefined }
      return browser.emitSoon()
    case 'finishOnboarding':
      return finishOnboarding(browser, action.tour)
    case 'startTour':
      return browser.practice.start(action.step)
    case 'moveTourCard':
      return browser.practice.move(action.to)
    case 'endTour':
      browser.tour = undefined
      return browser.setOverlay({ kind: 'none' })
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
      return browser.setOverlay({ kind: 'none' })
    case 'downloadOpen':
      return browser.downloads.open(action.id, action.reveal, browser.window.win)
    case 'sharePick':
      if (browser.answerSharePick(action.id, action.sourceId, action.systemAudio === true) && browser.window.overlayMode.kind === 'share-picker') browser.setOverlay({ kind: 'none' })
      return
    case 'downloadsClear':
      return browser.downloads.clearFinished()
    case 'archiveRestore':
      return browser.tabs.restoreArchived(action.id)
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
      return afterYes(browser, action.ask ? CLEARING_THE_ARCHIVE : undefined, () => {
        browser.state.archive = []
        browser.changed()
      })
    case 'import': {
      if (!action.keepOverlay) browser.setOverlay({ kind: 'none' }, false)
      const window = browser.cur
      const summary = await runImport(browser, action.source, action.path)
      browser.historySync?.profilesChanged()
      if (summary) browser.resumeIn(window, () => browser.toast(summary))
      return
    }
    case 'exportBookmarks':
      browser.setOverlay({ kind: 'none' }, false)
      return exportBookmarks(browser)
    case 'exportEverything':
      browser.setOverlay({ kind: 'none' }, false)
      return exportEverything(browser)
    case 'importChoices': {
      if (browser.window.overlayMode.kind === 'onboarding') return importForWelcome(browser, action.ids)
      const window = browser.cur
      const summary = await importChoices(browser, browser.imports.chosen(action.ids))
      if (summary) browser.resumeIn(window, () => browser.toast(summary))
      browser.historySync?.profilesChanged()
      return
    }
    case 'relaunchUpdate':
      return void browser.updater.apply(true)
    case 'command':
      if (!action.keepOverlay) browser.setOverlay({ kind: 'none' }, false)
      return runCommand(browser, action.id)
    case 'adblockToggleSite':
      return toggleAdblockOn(browser, action.id ? browser.live.get(action.id) : tab)
    case 'sitePermission':
      if (browser.store.profile(action.profileId) && browser.profiles.setSitePermission(action.profileId, action.origin, action.key, action.setting)) browser.emitSoon()
      return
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
      return buildItemMenu(browser, action.id)?.popup({ window: browser.window.win })
    case 'folderMenu':
      return buildFolderMenu(browser, action.id)?.popup({ window: browser.window.win })
    case 'canvasMenu':
      return buildCanvasMenu(browser, action.id)?.popup({ window: browser.window.win })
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
    case 'openBoard':
      return browser.whatsNew.openBoard(String(action.spotlight))
    case 'capture': {
      const mode = browser.window.overlayMode
      browser.setOverlay({ kind: 'none' }, false)
      const page = browser.activeTab()
      if (mode.kind !== 'capture' || !page || browser.incognito) return
      return browser.canvases.capture(page, action.rect, action.to, action.whole)
    }
    case 'clickSpaceIcon':
    case 'spaceMenu':
      if (action.type === 'clickSpaceIcon' && action.id !== browser.state.activeSpaceId) {
        return browser.spaces.switchSpace(action.id)
      }
      return buildSpaceMenu(browser, action.id)?.popup({ window: browser.window.win })
    case 'sidebarMenu':
      return buildSidebarMenu(browser).popup({ window: browser.window.win })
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

function closePanel(browser: Browser): void {
  const current = browser.window.overlayMode
  if (current.kind === 'extensions' && current.overSidebar && !browser.state.settings.sidebarVisible) return backToPeekingSidebar(browser)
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
  browser.sidebarVisible = !browser.sidebarVisible
  browser.cur.sidebarReveal = false
  if (showsPeekingSidebar(browser.window.overlayMode)) browser.window.setOverlay({ kind: 'none' }, undefined)
  browser.relayout()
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

function changeSettings(browser: Browser, patch: Extract<Action, { type: 'settings' }>['patch']): void {
  const clean = validSettingsPatch(browser.state.settings, patch, isMac)
  Object.assign(browser.state.settings, clean)
  browser.adblock.sync(browser.state.settings)
  // Every window shares the list, and only the main settings say whether it is kept up to date.
  if (!browser.main) browser.aiHints.sync(browser.state.settings.aiHints)
  if (patch.aiHints !== undefined) browser.dropAiNoticesSwitchedOff()
  if (patch.theme) nativeTheme.themeSource = patch.theme
  if (patch.autoUpdate !== undefined) browser.updater.sync()
  if (clean.reduceMotion !== undefined || clean.appIcon !== undefined) browser.syncAppearance(clean)
  if (patch.agentControl !== undefined || patch.agentPort !== undefined) void browser.agent?.sync()
  if (patch.syncSpaces !== undefined) browser.historySync?.spacesSwitched()
  if (patch.titleBarLocked && browser.window.overlayMode.kind === 'title-bar') browser.setOverlay({ kind: 'none' }, false)
  if (patch.sidebarRight !== undefined || patch.sidebarWidth !== undefined || patch.titleBarLocked !== undefined || patch.sidePanelWidth !== undefined || patch.aiChatWidth !== undefined) {
    for (const other of browser.wins) if (other !== browser.cur) browser.inWin(other, () => browser.layout())
  }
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
