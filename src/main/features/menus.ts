import { app, BrowserWindow, clipboard, Menu, type ContextMenuParams, type MenuItemConstructorOptions } from 'electron'
import { IPC, type EditRequest } from '../../shared/ipc'
import { paneIds, splitMenuModel } from '../../shared/split'
import { findCanvas, findFolder, findItem, foldersTakingTabs, isAwayFromSaved, spaceCanvases } from '../../shared/tree'
import { themeChoices } from '../../shared/settings'
import { SEARCH_ENGINES, searchUrl } from '../../shared/url'
import { bindingLabel, commandTitle, effectiveKeymap, PAGE_FIRST, pageComesFirst, type CommandId } from '../../shared/keymap'
import type { Browser } from '../browser'
import { chromeInstalled } from '../core/chrome'
import { findPdfViewer } from '../core/page-scripts'
import type { LiveTab } from '../core/tab'
import type { PinnedFolder, Settings } from '../../shared/types'
import { mediaMenuItems } from './media-menu'
import { canRun, needsPage } from './can-run'
import { readerTitle, savePage } from './page-actions'
import { originSpaceIdForTab } from './blank-state'
import { canOpenTabInNewWindow, openTabInBlankWindow, returnAllFromBlank, returnTabFromBlank } from './window-detach'

const WEB_LINK = /^https?:/i

/** A submenu of the space's canvases, and a new one, for what a page offers to put on a canvas. */
function addToCanvasItem(browser: Browser, label: string, add: (canvasId: string) => void): MenuItemConstructorOptions {
  const canvases = spaceCanvases(browser.space)
  return {
    label,
    submenu: [
      ...canvases.map((canvas) => ({ label: canvas.name, click: () => add(canvas.id) })),
      ...(canvases.length ? [{ type: 'separator' as const }] : []),
      { label: 'New Canvas', click: () => add('new') }
    ]
  }
}

export function buildContextMenu(browser: Browser, tab: LiveTab, p: ContextMenuParams): Menu {
  const wc = tab.wc
  const items: MenuItemConstructorOptions[] = []
  const sep = () => {
    if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' })
  }
  const isLittleWindow = tab.host !== browser && !browser.wins.some((window) => window.open && window.peek?.tab === tab)
  const canOpenInTab = !isLittleWindow || !!browser.spaceForProfile(tab.profileId)
  const openInTab = (url: string, where: 'tab' | 'background' | 'split') => {
    if (!isLittleWindow) return browser.tabs.open(url, where, { openerId: tab.itemId })
    if (!browser.spaceForProfile(tab.profileId)) {
      browser.toast('No Space uses this profile')
      return
    }
    const open = () => {
      const targetSpace = browser.spaceForProfile(tab.profileId)
      if (!targetSpace) return
      if (where === 'split') {
        if (browser.space.profileId !== tab.profileId) browser.spaces.switchSpace(targetSpace.id)
        const item = browser.tabs.newTab(url, { activate: false, spaceId: browser.space.id, inBlank: false })
        return browser.splits.splitWith(item.id)
      }
      browser.tabs.newTab(url, { activate: where === 'tab', spaceId: targetSpace.id, inBlank: false })
    }
    const main = browser.preferredMainWindow()
    if (main) {
      browser.inWin(main, open)
      if (where !== 'background') main.main.win.focus()
    } else {
      browser.ensureWindow()
      open()
      if (where !== 'background') browser.focusWindow()
    }
  }

  if (p.linkURL) {
    // Loaded from main, which Chromium doesn't stop from opening local URLs a web page could never navigate to itself.
    if (WEB_LINK.test(p.linkURL) || (/^file:/i.test(p.linkURL) && /^file:/i.test(p.pageURL))) {
      items.push({ label: 'Open Link in New Tab', enabled: canOpenInTab, click: () => openInTab(p.linkURL, 'background') })
      if (WEB_LINK.test(p.linkURL) && tab.host === browser) items.push({ label: 'Open Link in Peek', click: () => browser.peekLink(tab, p.linkURL) })
      items.push(
        { label: 'Open Link in Split View', enabled: canOpenInTab, click: () => (browser.cur.blank ? openInTab(p.linkURL, 'split') : void browser.dispatch({ type: 'open', url: p.linkURL, where: 'split' })) },
        { label: 'Open Link in a Little Window', click: () => browser.openLittle(p.linkURL) },
        { label: 'Open Link in Incognito Window', click: () => browser.openIncognito(p.linkURL) }
      )
    }
    if (WEB_LINK.test(p.linkURL)) items.push({ label: 'Save Link As…', click: () => browser.downloads.saveAs(wc, p.linkURL) })
    items.push({ label: 'Copy Link', click: () => clipboard.writeText(p.linkURL) })
    sep()
  }
  if (p.mediaType === 'image' && p.srcURL) {
    if (WEB_LINK.test(p.srcURL) || /^(data:image\/|blob:https?:)/i.test(p.srcURL)) {
      items.push({ label: 'Open Image in New Tab', enabled: canOpenInTab, click: () => openInTab(p.srcURL, 'background') })
    }
    if (!browser.incognito && !browser.cur.blank && (WEB_LINK.test(p.srcURL) || /^data:image\//i.test(p.srcURL))) {
      items.push(addToCanvasItem(browser, 'Add Image to Canvas', (canvasId) => void browser.canvases.addImage(tab, p.srcURL, canvasId)))
    }
    items.push(
      { label: 'Save Image As…', click: () => browser.downloads.saveAs(wc, p.srcURL) },
      { label: 'Copy Image', click: () => wc.copyImageAt(p.x, p.y) },
      { label: 'Copy Image Address', click: () => clipboard.writeText(p.srcURL) }
    )
    sep()
  }
  const historyAndReload: MenuItemConstructorOptions[] = [
    { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
    { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
    { label: 'Reload', click: () => tab.reload() }
  ]
  if (p.mediaType === 'video' || p.mediaType === 'audio') {
    items.push(...mediaMenuItems(browser, tab, p))
    sep()
    if (!p.linkURL) items.push(...historyAndReload)
    sep()
  }
  if (p.isEditable) {
    for (const suggestion of p.dictionarySuggestions.slice(0, 5)) {
      items.push({ label: suggestion, click: () => wc.replaceMisspelling(suggestion) })
    }
    if (p.misspelledWord) {
      items.push({ label: 'Add to Dictionary', click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) })
      sep()
    }
    items.push(
      { role: 'undo', enabled: p.editFlags.canUndo },
      { role: 'redo', enabled: p.editFlags.canRedo },
      { type: 'separator' },
      { role: 'cut', enabled: p.editFlags.canCut },
      { role: 'copy', enabled: p.editFlags.canCopy },
      { role: 'paste', enabled: p.editFlags.canPaste },
      { role: 'pasteAndMatchStyle', enabled: p.editFlags.canPaste },
      { role: 'selectAll' }
    )
    sep()
  } else if (p.selectionText.trim()) {
    const text = p.selectionText.trim()
    const engine = browser.store.state.settings.searchEngine
    const short = text.length > 24 ? `${text.slice(0, 24)}…` : text
    items.push(
      { role: 'copy' },
      { label: `Search ${SEARCH_ENGINES[engine].name} for “${short}”`, enabled: canOpenInTab, click: () => openInTab(searchUrl(text, engine), 'tab') }
    )
    if (!browser.incognito && !browser.cur.blank) {
      if ((tab.host === browser || tab.host === browser.cur.peek) && tab.profileId === browser.space.profileId) {
        items.push(
          { label: `Ask AI about “${short}”`, click: () => browser.askAiSelection(text, p.pageURL, wc.getTitle(), false, tab.profileId) },
          { label: 'Summarize Selection with AI', click: () => browser.askAiSelection(text, p.pageURL, wc.getTitle(), true, tab.profileId) }
        )
      }
      items.push(addToCanvasItem(browser, 'Add Selection to Canvas', (canvasId) => void browser.canvases.addSelection(tab, text, canvasId)))
    }
    sep()
  }
  const pdfViewer = findPdfViewer(wc, p.frame)
  if (!p.linkURL && !p.isEditable && !p.selectionText.trim() && (pdfViewer || p.mediaType === 'none')) {
    items.push(
      ...historyAndReload,
      { type: 'separator' },
      ...(pdfViewer
        ? [{ label: 'Save PDF As…', click: () => void savePage(browser, tab, 'shownPdf', p.frame) }]
        : [
            { label: 'Save Page As…', click: () => void savePage(browser, tab, 'html') },
            { label: 'Save as PDF…', click: () => void savePage(browser, tab, 'pdf') }
          ]),
      { label: 'Print…', click: () => wc.print() },
      { type: 'separator' },
      { label: 'Copy URL', click: () => browser.dispatch({ type: 'copyUrl' }) }
    )
    if (chromeInstalled()) items.push({ label: 'Open in Chrome', click: () => browser.dispatch({ type: 'openInChrome', id: tab.itemId }) })
    if (!pdfViewer) {
      items.push(
        { type: 'separator' },
        { label: 'View Page Source', enabled: canOpenInTab, click: () => (browser.cur.blank ? openInTab(`view-source:${wc.getURL()}`, 'tab') : viewSource(browser, tab)) }
      )
    }
    sep()
  }
  const fromExtensions = browser.extensions.contextMenuItems(tab, p)
  if (fromExtensions.length) {
    sep()
    items.push(...(fromExtensions as unknown as MenuItemConstructorOptions[]))
    sep()
  }
  items.push({ label: 'Inspect', click: () => browser.inspect(tab, p.x, p.y) })
  return Menu.buildFromTemplate(items)
}

export function viewSource(browser: Browser, tab: LiveTab): void {
  browser.tabs.open(`view-source:${tab.address}`, 'tab', { openerId: tab.itemId })
}

/** Waits until a reopened window shows: showing moves focus, which would close a just-opened command bar. */
function commandRunner(menuOwner: Browser): (cmd: CommandId) => () => void {
  return (cmd) => () => {
    const focusedWindow = BrowserWindow.getFocusedWindow()
    const pageWindow = needsPage(cmd) ? focusedWindow : null
    const controllers = menuOwner.everyController()
    const focusedController = focusedWindow ? controllers.find((controller) => controller.isMainWindow(focusedWindow)) : undefined
    const browser = pageWindow ? focusedController : cmd === 'toggleAiChat' ? (focusedController ?? menuOwner) : menuOwner
    if (!browser) {
      const little = controllers.flatMap((controller) => controller.openLittles()).find(({ win }) => win === pageWindow)
      return little?.whatCommandDoes(cmd)?.()
    }
    browser.useFocused()
    const win = browser.window?.win
    if (win && !win.isDestroyed()) {
      browser.focusWindow()
      return browser.runCommand(cmd)
    }
    if (needsPage(cmd)) return
    browser.openWindow()
    browser.window.win.once('show', () => browser.runCommand(cmd))
  }
}

export function installDockMenu(browser: Browser): void {
  if (process.platform !== 'darwin') return
  const littles = () => browser.openLittles()
  const build = () => {
    const open = littles().length > 0
    app.dock?.setMenu(
      Menu.buildFromTemplate([
        { label: commandTitle('newWindow'), click: () => browser.openNewWindow() },
        { label: commandTitle('newIncognitoWindow'), click: () => browser.openIncognito() },
        { label: commandTitle('littleArc'), click: () => browser.openLittle() },
        { type: 'separator' },
        { label: 'Show Little Windows', enabled: open, click: () => littles().forEach((l) => l.win.show()) },
        { label: 'Close Little Windows', enabled: open, click: () => littles().forEach((l) => l.win.close()) }
      ])
    )
  }
  build()
  app.on('browser-window-created', (_e, win) => {
    setImmediate(build)
    win.on('closed', () => setImmediate(build))
  })
}

export function installAppMenu(browser: Browser): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null)
    for (const controller of browser.everyController()) {
      for (const { open, main } of controller.wins) if (open) installPageFirstKeys(controller, main.win)
      for (const { win } of controller.openLittles()) installPageFirstKeys(controller, win)
    }
    return
  }
  const g = appMenuGroups(browser)
  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        ...g.about,
        { type: 'separator' },
        g.settings,
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    { label: 'File', submenu: [...g.windows, { type: 'separator' }, ...g.transfer, { type: 'separator' }, ...g.page] },
    { role: 'editMenu' },
    { label: 'View', submenu: [g.toggleSidebar, g.toggleAiChat, { role: 'togglefullscreen' }, g.readPage, g.viewSource, g.devtools] },
    { label: 'Tab', submenu: g.tab },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/** Windows, Linux: a frameless window never shows its menu, but the keys in it work. */
export function installPageFirstKeys(browser: Browser, win: BrowserWindow): void {
  const submenu = PAGE_FIRST.map((id) => ({ label: commandTitle(id), accelerator: menuKeys(browser, id), click: commandRunner(browser)(id) }))
  win.setMenu(Menu.buildFromTemplate([{ label: 'Page', submenu }]))
}

function menuKeys(browser: Browser, id: CommandId): string | undefined {
  const { shortcuts } = browser.state.settings
  return pageComesFirst(id, shortcuts) ? effectiveKeymap(process.platform === 'darwin', shortcuts).get(id)?.[0] : undefined
}

/** The sidebar's menu button, for platforms without a menu bar. */
export function buildAppMenu(browser: Browser): Menu {
  const g = appMenuGroups(browser)
  const sep = { type: 'separator' as const }
  return Menu.buildFromTemplate([
    ...g.windows,
    sep,
    ...g.page,
    { label: 'Tab', submenu: g.tab },
    sep,
    { label: 'Import and Export', submenu: g.transfer },
    sep,
    g.fullScreen,
    g.toggleAiChat,
    { ...g.readPage, label: readerTitle(browser) },
    g.viewSource,
    g.devtools,
    sep,
    ...g.about,
    sep,
    g.settings,
    sep,
    { role: 'quit', label: 'Exit' }
  ])
}

/** Shared by the macOS menu bar and the sidebar's menu button. */
function appMenuGroups(browser: Browser) {
  const run = commandRunner(browser)
  const isMac = process.platform === 'darwin'
  // Shown, not registered: keymap.ts already handles every other shortcut. macOS can't show keys without registering them.
  const keys = (id: CommandId) =>
    isMac ? { accelerator: menuKeys(browser, id) } : { accelerator: bindingLabel(id, false, browser.state.settings.shortcuts) || undefined, registerAccelerator: false }
  const item = (id: CommandId, label = commandTitle(id), click = run(id)): MenuItemConstructorOptions => ({ label, click, enabled: isMac || canRun(browser, id), ...keys(id) })
  const opensDialog = (id: CommandId) => item(id, `${commandTitle(id)}…`)
  const { state } = browser.updater.status
  const update =
    state === 'available' ? item('installUpdate', 'Update Available…') : state === 'ready' ? item('installUpdate', 'Restart to Update') : item('checkForUpdates')
  return {
    about: [update, item('whatsNew', "What's New"), item('tour', 'Take the Tour')],
    settings: opensDialog('settings'),
    windows: [
      item('newTab'),
      item('newWindow', undefined, () => browser.openNewWindow()),
      item('newIncognitoWindow', undefined, () => browser.openIncognito()),
      item('littleArc'),
      item('newSpace')
    ],
    transfer: [
      opensDialog('importArc'),
      opensDialog('importZen'),
      item('importChrome', 'Import from Chrome…'),
      { type: 'separator' as const },
      opensDialog('exportBookmarks'),
      opensDialog('exportEverything')
    ],
    page: [opensDialog('savePage'), opensDialog('savePagePdf'), opensDialog('print')],
    tab: [opensDialog('renameTab'), item('muteTab'), item('duplicate'), item('togglePin'), { type: 'separator' as const }, item('reopenClosed'), item('closeTab')],
    toggleSidebar: item('toggleSidebar'),
    toggleAiChat: item('toggleAiChat'),
    fullScreen: item('fullScreen'),
    readPage: item('readPage'),
    viewSource: item('viewSource'),
    devtools: item('devtools')
  }
}

export function requestEdit(browser: Browser, req: EditRequest): void {
  browser.window.ui.send(IPC.edit, req)
}

export function buildItemMenu(browser: Browser, id: string): Menu | undefined {
  const state = browser.store.state
  const found = findItem(state, id)
  if (!found) return undefined
  const { item, loc } = found
  const live = browser.live.get(id)
  const url = live?.address || item.url
  const dispatchAction = (action: Parameters<Browser['dispatch']>[0]) => () => void browser.dispatch(action)
  const origin = browser.cur

  if (origin.blank) {
    const blank = origin.blank
    const space = browser.store.activeSpace
    const originSpace = browser.store.space(originSpaceIdForTab(state, blank, id))
    const returnLabel = originSpace ? `Return to ${originSpace.name}` : 'Return to Main Window'
    const items: MenuItemConstructorOptions[] = [
      { label: returnLabel, enabled: canOpenTabInNewWindow(origin, id), click: () => void returnTabFromBlank(browser, id) },
      ...(blank.held.length > 1
        ? [{ label: 'Return All Tabs', enabled: !origin.fullscreenTab, click: () => returnAllFromBlank(browser, origin, { closeWindow: true, openMainIfMissing: true }) }]
        : []),
      { type: 'separator' }
    ]
    if (space.activeItemId && space.activeItemId !== id) items.push({ label: 'Open in Split View', click: dispatchAction({ type: 'splitWith', id }) })
    if (space.splits.some((split) => paneIds(split.root).includes(id))) items.push({ label: 'Remove from Split View', click: dispatchAction({ type: 'unsplit', id }) })
    items.push(
      { label: 'Duplicate', click: dispatchAction({ type: 'duplicate', id }) },
      { label: 'Copy URL', click: () => clipboard.writeText(url) },
      { label: 'Rename…', click: () => requestEdit(browser, { kind: 'rename', id }) }
    )
    if (live?.info().audible || live?.muted) items.push({ label: live.muted ? 'Unmute Tab' : 'Mute Tab', click: dispatchAction({ type: 'mute', id }) })
    items.push({ label: 'Open in Chrome', click: dispatchAction({ type: 'openInChrome', id }) }, { type: 'separator' })
    items.push({ label: loc.kind === 'today' ? 'Close Tab' : 'Close (keep in sidebar)', click: dispatchAction({ type: 'close', id }) })
    return Menu.buildFromTemplate(items)
  }

  const holder = browser.blankWindowHolding(id)
  if (holder) {
    return Menu.buildFromTemplate([
      {
        label: 'Focus Blank Window',
        click: () => {
          const current = browser.blankWindowHolding(id)
          const activeInCurrent = current?.blank
            ? current === browser.cur
              ? browser.space.activeItemId
              : current.view.selected[current.blank.homeSpaceId]
            : undefined
          if (current && current.open && !current.main.win.isDestroyed() && activeInCurrent === id) {
            if (current.main.win.isMinimized()) current.main.win.restore()
            current.main.win.focus()
          } else {
            browser.activate(id)
          }
        }
      },
      { label: 'Bring Back to This Window', enabled: canOpenTabInNewWindow(holder, id), click: () => void returnTabFromBlank(browser, id, { target: origin }) },
      { type: 'separator' },
      { label: 'Copy URL', click: () => clipboard.writeText(url) },
      { label: 'Open in Chrome', click: dispatchAction({ type: 'openInChrome', id }) }
    ])
  }
  const space = browser.store.activeSpace
  const items: MenuItemConstructorOptions[] = []
  if (loc.kind === 'today') {
    items.push({ label: 'Pin Tab', click: dispatchAction({ type: 'togglePin', id }) }, { label: 'Add to Favorites', click: dispatchAction({ type: 'addFavorite', id }) })
  } else if (loc.kind === 'pinned') {
    items.push({ label: 'Unpin Tab', click: dispatchAction({ type: 'togglePin', id }) }, { label: 'Add to Favorites', click: dispatchAction({ type: 'addFavorite', id }) })
  } else {
    items.push({ label: 'Remove from Favorites', click: dispatchAction({ type: 'move', id, to: { section: 'today', index: 0 } }) })
  }
  if (item.savedUrl && isAwayFromSaved(item, url)) items.push({ label: 'Back to Pinned URL', click: dispatchAction({ type: 'resetToSaved', id }) })
  items.push({ type: 'separator' })
  if (space.activeItemId && space.activeItemId !== id) items.push({ label: 'Open in Split View', click: dispatchAction({ type: 'splitWith', id }) })
  if (space.splits.some((split) => paneIds(split.root).includes(id))) items.push({ label: 'Remove from Split View', click: dispatchAction({ type: 'unsplit', id }) })
  if (!browser.incognito) {
    items.push({
      label: 'Move to Blank Window',
      enabled: canOpenTabInNewWindow(origin, id),
      click: () => void openTabInBlankWindow(browser, id, { origin })
    })
  }
  items.push(
    { label: 'Duplicate', click: dispatchAction({ type: 'duplicate', id }) },
    { label: 'Copy URL', click: () => clipboard.writeText(url) }
  )
  if (loc.kind !== 'favorite') items.push({ label: 'Rename…', click: () => requestEdit(browser, { kind: 'rename', id }) })
  if (loc.kind !== 'favorite') items.push(moveToFolderItem(browser, id, loc.kind === 'pinned' ? loc.folder : undefined))
  if (loc.kind !== 'favorite' && state.spaces.length > 1) {
    items.push({
      label: 'Move to Space',
      submenu: state.spaces
        .filter((other) => other.id !== loc.spaceId)
        .map((other) => ({ label: `${other.emoji ?? ''} ${other.name}`.trim(), click: dispatchAction({ type: 'moveToSpace', id, spaceId: other.id }) }))
    })
  }
  const seenBy = browser.sharing?.sitesSeeing(id)
  if (seenBy) items.push({ label: `Stop Sharing with ${labelShowing(seenBy)}`, click: dispatchAction({ type: 'stopSharing', id }) })
  if (live?.info().audible || live?.muted) items.push({ label: live.muted ? 'Unmute Tab' : 'Mute Tab', click: dispatchAction({ type: 'mute', id }) })
  items.push({ label: 'Open in Chrome', click: dispatchAction({ type: 'openInChrome', id }) }, { type: 'separator' })
  if (loc.kind !== 'today' && live) items.push({ label: 'Unload Tab', click: dispatchAction({ type: 'unload', id }) })
  items.push({ label: loc.kind === 'today' ? 'Close Tab' : 'Close (keep in sidebar)', click: dispatchAction({ type: 'close', id }) })
  return Menu.buildFromTemplate(items)
}

// A single & in a menu marks the next letter as its key, and isn't shown.
const labelShowing = (name: string): string => name.replaceAll('&', '&&')

function moveToFolderItem(browser: Browser, tabId: string, current: PinnedFolder | undefined): MenuItemConstructorOptions {
  const folders = foldersTakingTabs(browser.space, current)
  return {
    label: 'Move to Folder',
    submenu: [
      ...folders.map((folder) => ({
        label: labelShowing(folder.name),
        click: () => void browser.dispatch({ type: 'move', id: tabId, to: { section: 'pinned', folderId: folder.id, index: folder.children.length } })
      })),
      ...(folders.length ? [{ type: 'separator' as const }] : []),
      { label: 'New Folder', click: () => void browser.dispatch({ type: 'newFolder', tabId }) }
    ]
  }
}

const PAGES_IN_MENU = 12
const PAGE_TITLE_LENGTH = 60

/** The pages Back or Forward leads to, nearest first. */
export function buildPagesMenu(browser: Browser, tab: LiveTab, step: 'back' | 'forward'): Menu {
  const history = tab.wc.navigationHistory
  const current = history.getActiveIndex()
  const pages = history.getAllEntries().map(({ title, url }, index) => {
    const name = title || url
    const short = name.length > PAGE_TITLE_LENGTH ? `${name.slice(0, PAGE_TITLE_LENGTH)}…` : name
    return { label: labelShowing(short), click: () => history.goToIndex(index) }
  })
  const reachable = step === 'back' ? pages.slice(0, current).reverse() : pages.slice(current + 1)
  return Menu.buildFromTemplate([...reachable.slice(0, PAGES_IN_MENU), { type: 'separator' }, { label: 'Show Full History', click: () => browser.runCommand('history') }])
}

export function buildSplitMenu(browser: Browser, id: string): Menu | undefined {
  const origin = browser.cur
  const split = browser.store.activeSpace.splits.find((candidate) => paneIds(candidate.root).includes(id))
  if (!split) return undefined
  const model = splitMenuModel(split.root, id)
  const dispatchAction = (action: Parameters<Browser['dispatch']>[0]) => () => void browser.dispatch(action)
  const windowItem: MenuItemConstructorOptions | undefined = origin.blank
    ? { label: 'Return Tab to Space', enabled: canOpenTabInNewWindow(origin, id), click: () => void returnTabFromBlank(browser, id) }
    : !browser.incognito
      ? {
          label: 'Move Tab to Blank Window',
          enabled: canOpenTabInNewWindow(origin, id),
          click: () => void openTabInBlankWindow(browser, id, { origin })
        }
      : undefined
  return Menu.buildFromTemplate([
    { label: model.moveBack.label, enabled: model.moveBack.enabled, click: dispatchAction({ type: 'moveInSplit', id, delta: -1 }) },
    { label: model.moveForward.label, enabled: model.moveForward.enabled, click: dispatchAction({ type: 'moveInSplit', id, delta: 1 }) },
    { type: 'separator' },
    { label: model.addAfter.label, enabled: model.canAdd, click: dispatchAction({ type: 'addSplit', id, side: model.addAfter.side }) },
    { label: model.addBefore.label, enabled: model.canAdd, click: dispatchAction({ type: 'addSplit', id, side: model.addBefore.side }) },
    { type: 'separator' },
    { label: 'Separate Tab from Split', click: dispatchAction({ type: 'separateFromSplit', id }) },
    ...(windowItem ? [windowItem] : []),
    { label: model.convert, click: dispatchAction({ type: 'flipSplit', id }) }
  ])
}

export function buildCanvasMenu(browser: Browser, id: string): Menu | undefined {
  const hit = findCanvas(browser.store.state, id)
  if (!hit) return undefined
  const state = browser.store.state
  const items: MenuItemConstructorOptions[] = [{ label: 'Rename…', click: () => requestEdit(browser, { kind: 'renameCanvas', id }) }]
  if (hit.canvas.temporary) {
    items.unshift({
      label: 'Keep This Canvas',
      click: () => {
        browser.canvases.keep(id)
        browser.changed()
      }
    })
  }
  if (state.spaces.length > 1) {
    items.push({
      label: 'Move to Space',
      submenu: state.spaces.filter((s) => s.id !== hit.space.id).map((s) => ({ label: `${s.emoji ?? ''} ${s.name}`.trim(), click: () => void browser.dispatch({ type: 'moveToSpace', id, spaceId: s.id }) }))
    })
  }
  items.push(
    { type: 'separator' },
    {
      label: 'Delete Canvas…',
      click: async () => {
        const yes = await browser.ask({ message: `Delete the canvas “${hit.canvas.name}”?`, detail: 'Its files stay in the profile’s trash folder for 30 days.', button: 'Delete' })
        if (!yes) return
        browser.canvases.delete(id)
        browser.relayoutAll()
        browser.changed()
      }
    }
  )
  return Menu.buildFromTemplate(items)
}

export function buildFolderMenu(browser: Browser, id: string): Menu | undefined {
  const folder = findFolder(browser.store.activeSpace, id)
  if (!folder) return undefined
  const toggle: MenuItemConstructorOptions = { label: folder.open ? 'Collapse Folder' : 'Expand Folder', click: () => void browser.dispatch({ type: 'toggleFolder', id }) }
  const rename: MenuItemConstructorOptions = { label: 'Rename…', click: () => requestEdit(browser, { kind: 'renameFolder', id }) }
  if (folder.live) {
    return Menu.buildFromTemplate([
      toggle,
      { label: 'Refresh Now', click: () => void browser.dispatch({ type: 'refreshLiveFolder', id }) },
      { label: 'Edit Live Folder…', click: () => browser.setOverlay({ kind: 'live-folder', folderId: id }) },
      rename,
      { type: 'separator' },
      { label: 'Delete Live Folder', click: () => void browser.dispatch({ type: 'deleteFolder', id }) }
    ])
  }
  return Menu.buildFromTemplate([
    toggle,
    rename,
    { type: 'separator' },
    { label: 'Delete Folder (keep tabs)', click: () => void browser.dispatch({ type: 'deleteFolder', id }) }
  ])
}

export function buildSidebarMenu(browser: Browser): Menu {
  const { settings } = browser.store.state
  const patch = (changes: Partial<Settings>) => void browser.dispatch({ type: 'settings', patch: changes })
  return Menu.buildFromTemplate([
    { label: 'New Folder', click: () => void browser.dispatch({ type: 'newFolder' }) },
    { label: 'New Space…', click: () => browser.setOverlay({ kind: 'space-editor' }) },
    { label: 'Edit Space…', click: () => browser.setOverlay({ kind: 'space-editor', spaceId: browser.store.activeSpace.id }) },
    { type: 'separator' },
    {
      label: 'Appearance',
      submenu: themeChoices(browser.incognito).map(({ value, label }) => ({ label, type: 'radio', checked: settings.theme === value, click: () => patch({ theme: value }) }))
    },
    { type: 'separator' },
    { label: 'Sidebar on the Left', type: 'radio', checked: !settings.sidebarRight, click: () => patch({ sidebarRight: false }) },
    { label: 'Sidebar on the Right', type: 'radio', checked: settings.sidebarRight, click: () => patch({ sidebarRight: true }) },
    ...(process.platform === 'darwin'
      ? []
      : [
          { type: 'separator' as const },
          { label: 'Address in the Sidebar', type: 'checkbox' as const, checked: settings.addressInSidebar, click: () => patch({ addressInSidebar: !settings.addressInSidebar }) },
          { label: 'Lock the Title Bar', type: 'checkbox' as const, visible: settings.addressInSidebar, checked: settings.titleBarLocked, click: () => patch({ titleBarLocked: !settings.titleBarLocked }) }
        ])
  ])
}

export function buildSpaceMenu(browser: Browser, id: string): Menu | undefined {
  const space = browser.store.space(id)
  if (!space) return undefined
  const state = browser.store.state
  const profile = browser.store.profile(space.profileId)
  const index = state.spaces.indexOf(space)
  const moveTo = (place: number) => void browser.dispatch({ type: 'moveSpace', id, index: place })
  return Menu.buildFromTemplate([
    { label: 'Edit Space…', click: () => browser.setOverlay({ kind: 'space-editor', spaceId: id }) },
    { label: `Profile: ${profile?.name ?? '?'}`, enabled: false },
    { type: 'separator' },
    { label: 'Move Left', enabled: index > 0, click: () => moveTo(index - 1) },
    { label: 'Move Right', enabled: index < state.spaces.length - 1, click: () => moveTo(index + 1) },
    { type: 'separator' },
    {
      label: 'Delete Space…',
      enabled: state.spaces.length > 1,
      click: () => void browser.dispatch({ type: 'deleteSpace', id, ask: true })
    }
  ])
}
