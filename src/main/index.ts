import { app, BrowserWindow, crashReporter, dialog, powerMonitor } from 'electron'
import { rmSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Browser } from './browser'
import { PERSONAL_DESKTOP } from './core/app-icon-files'
import { refuseCertificateErrors } from './core/certificate-exceptions'
import { askForClientCertificates } from './core/client-certificates'
import { syncLinuxDesktopEntry } from './core/default-browser'
import { FaviconCache } from './core/favicon-cache'
import { Extensions } from './net/extensions'
import { urlArg } from './core/launch-args'
import { startLog } from './core/log'
import { perf, savePerfReport } from './core/perf'
import { installAppMenu, installDockMenu } from './features/menus'
import { profileDir } from './core/profile-dir'
import { Profiles } from './core/profiles'
import { UnreadableStateError } from './core/store'
import { registerSchemes, serveUi } from './core/ui-origin'
import { browserUserAgent, googleSignInAgent } from './core/useragent'

// Another program could start YARC with a DevTools port and read every page and cookie.
if (app.isPackaged && ['remote-debugging-port', 'remote-debugging-pipe'].some((s) => app.commandLine.hasSwitch(s))) {
  console.error('YARC does not allow remote debugging')
  process.exit(1)
}

// Electron derives the Linux window class from its desktop name, ignoring
// --class. Set it before any windows exist so the pinned launcher owns them.
if (process.platform === 'linux' && app.isPackaged && app.getVersion().includes('+personal.')) {
  app.setDesktopName(PERSONAL_DESKTOP)
}

// Chromium offers pages FedCM, but Electron has no sign-in prompt for it: Google's library asks it, gets "dismissed" and never opens its popup.
app.commandLine.appendSwitch('disable-blink-features', 'FedCm')

if (process.env.YARC_USER_DATA) app.setPath('userData', process.env.YARC_USER_DATA)
else app.setPath('userData', profileDir(app.getPath('appData'), app.isPackaged ? 'YARC' : 'YARC (dev)'))
// v0.4.4 had an assistant that kept the user's API keys in these files; it is gone, and so are they.
for (const provider of ['anthropic', 'openai']) rmSync(join(app.getPath('userData'), `assistant-key-${provider}`), { force: true })
startLog(join(app.isPackaged && !process.env.YARC_USER_DATA ? app.getPath('logs') : join(app.getPath('userData'), 'logs'), 'main.log'))
// Electron's crash dialog waits for a click that never comes in a test run.
if (process.env.YARC_TEST)
  process.on('uncaughtException', (err) => {
    // Not console.error: on macOS a write to a pipe is asynchronous, and app.exit ends the process before it goes out.
    writeSync(2, `Uncaught exception: ${err.stack ?? err}\n`)
    app.exit(1)
  })
// CI's e2e job only: macOS on the runners leaves no crash report, so the app writes its own (kept on disk, never uploaded).
if (process.env.YARC_CRASH_DUMPS) {
  app.setPath('crashDumps', process.env.YARC_CRASH_DUMPS)
  crashReporter.start({ uploadToServer: false })
}

app.userAgentFallback = browserUserAgent(app.userAgentFallback)
registerSchemes()
askForClientCertificates()
refuseCertificateErrors()
app.setAboutPanelOptions({
  applicationName: 'YARC',
  applicationVersion: app.getVersion(),
  copyright: 'Copyright © 2026 YARC contributors. GPL-3.0-or-later.',
  credits: "Not affiliated with The Browser Company. 'Arc' is a trademark of The Browser Company."
})
app.on('web-contents-created', (_e, wc) => {
  // A <webview> could carry its own preload and preferences.
  wc.on('will-attach-webview', (e) => e.preventDefault())
  // Chrome hides local addresses behind mDNS names; Electron's default gives any page every network interface's IP.
  wc.setWebRTCIPHandlingPolicy('default_public_interface_only')
  wc.on('did-start-navigation', (e) => {
    if (!e.isMainFrame || e.isSameDocument) return
    const current = wc.getUserAgent()
    const fallback = wc.session.getUserAgent()
    if (current === googleSignInAgent(e.url, fallback, process.versions.chrome)) return
    if (current !== fallback) wc.setUserAgent(fallback)
  })
})
// electron-builder's appId. A run from source gets its own: Windows gives the taskbar button to any Start Menu shortcut with the same ID.
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'org.arcshell.browser' : 'org.arcshell.browser.dev')

function openBrowser(favicons: FaviconCache): Browser | undefined {
  try {
    return new Browser(undefined, favicons)
  } catch (err) {
    if (!(err instanceof UnreadableStateError)) throw err
    console.error('[store] could not read state, quitting so that nothing is saved over it', err)
    dialog.showErrorBox(
      'YARC couldn’t read your spaces and tabs',
      `YARC will quit, so that nothing is saved over them. Another program, such as a virus scanner or a backup, may be using the file. Wait a moment, then open YARC again.\n\n${err.message}`
    )
    app.quit()
    return undefined
  }
}

type LaunchTask = 'newTab' | 'newWindow' | 'littleArc' | 'incognito'
function taskArg(argv: string[]): LaunchTask | undefined {
  if (argv.includes('--new-tab')) return 'newTab'
  if (argv.includes('--new-window')) return 'newWindow'
  if (argv.includes('--little-arc')) return 'littleArc'
  if (argv.includes('--incognito')) return 'incognito'
  return undefined
}

function runTask(browser: Browser, task: LaunchTask): void {
  if (task === 'littleArc') return void browser.openLittle()
  if (task === 'incognito') return void browser.openIncognito()
  if (task === 'newWindow') return browser.openNewWindow()
  browser.focusWindow()
  browser.runCommand('newTab')
}

function installJumpList(): void {
  if (process.platform !== 'win32' || !app.isPackaged) return
  const task = (args: string, title: string, description: string) => ({
    program: process.execPath,
    arguments: args,
    iconPath: process.execPath,
    iconIndex: 0,
    title,
    description
  })
  app.setUserTasks([
    task('--new-tab', 'New Tab', 'Open the command bar in YARC'),
    task('--new-window', 'New Window', 'Open another YARC window'),
    task('--little-arc', 'New Little Window', 'Open a small window for a quick lookup'),
    task('--incognito', 'New Incognito Window', 'Browse without saving history, cookies or site data')
  ])
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  syncLinuxDesktopEntry()
  let browser: Browser | undefined
  const pendingUrls = [urlArg(process.argv, process.cwd())].filter((u) => u !== undefined)
  let pendingTask: LaunchTask | undefined = taskArg(process.argv)
  let computerShutsDown = false
  const openUrl = (url: string): void => {
    if (browser) browser.openExternalUrl(url)
    else pendingUrls.push(url)
  }

  app.on('second-instance', (_e, argv, cwd) => {
    const url = urlArg(argv, cwd)
    const task = taskArg(argv)
    if (url) openUrl(url)
    else if (!browser) pendingTask = task ?? pendingTask
    else if (task) runTask(browser, task)
    else browser.focusWindow()
  })

  // Possibly before ready.
  app.on('open-url', (e, url) => {
    e.preventDefault()
    openUrl(url)
  })

  app.on('open-file', (e, path) => {
    e.preventDefault()
    openUrl(pathToFileURL(path).href)
  })

  app.whenReady().then(async () => {
    perf?.mark('app ready')
    perf?.watchStalls()
    Profiles.purgeDeleted()
    const favicons = new FaviconCache(join(app.getPath('userData'), 'Favicons'))
    serveUi(favicons)
    Extensions.prepareUiSession()
    const b = openBrowser(favicons)
    if (!b) return
    perf?.mark('state read')
    await b.restoreSessions()
    perf?.mark('cookies restored')
    browser = b
    if (process.env.YARC_TEST) Object.assign(globalThis, { arcBrowser: browser, arcPerf: perf })
    installAppMenu(browser)
    installDockMenu(browser)
    browser.start()
    perf?.mark('windows opened')
    installJumpList()
    if (pendingUrls.length) for (const url of pendingUrls.splice(0)) browser.openExternalUrl(url)
    else if (pendingTask) runTask(browser, pendingTask)
    pendingTask = undefined

    powerMonitor.on('shutdown', () => {
      computerShutsDown = true
    })
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) browser?.openWindow()
      else browser?.focusWindow()
    })
  })

  app.on('before-quit', (event) => {
    if (browser?.runningDownloads().length && !computerShutsDown) {
      event.preventDefault()
      return void browser.mayQuit().then((yes) => yes && app.quit())
    }
    browser?.shutdown()
    savePerfReport()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
