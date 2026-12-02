import { expect, test, type Page } from '@playwright/test'
import { PAGE_IPC } from '../../src/shared/ipc'
import { app, base, openTab, otherSite, pageWithUrl, sidebar, useApp } from './app'

useApp()

const EVERY_SITE = '*'
const site = () => new URL(base).host

/** Puts a Bend in the library with its script already switched on here. */
async function bendWithScript(id: string, sites: string[], code: string, css = '', frames = false): Promise<void> {
  await app.evaluate(
    (_electron, bend) => {
      const browser = (globalThis as any).arcBrowser
      browser.bends.put(bend)
      browser.bends.run(browser, { op: 'scriptHere', id: bend.id, on: true })
    },
    { bend: 1, id, name: id, by: '', on: true, sites, when: { spaces: [], appearance: 'any', frames, incognito: false }, look: {}, zaps: [], css, script: { code, runAt: 'ready', on: true }, network: ['*'], order: 1 }
  )
}

async function openPage(path: string): Promise<Page> {
  await openTab(path)
  return pageWithUrl(path)
}

/** What a Bend's script wrote as JSON on the page's `data-<name>` attribute. */
const reportOf = async (tab: Page, name: string) => JSON.parse((await tab.locator('html').getAttribute(`data-${name}`)) ?? 'null')
const typeOf = (...names: string[]) => `{ ${names.map((name) => `${name}: typeof ${name}`).join(', ')} }`

/** What main answers when the page in front, or the sidebar, asks for its Bends as if it were at `claimedAddress`. */
const askAs = (asker: 'page' | 'sidebar', claimedAddress?: string) =>
  app.evaluate(
    ({ ipcMain }, [channel, asker, claimed]) => {
      const browser = (globalThis as any).arcBrowser
      const sender = asker === 'page' ? browser.activeTab().wc : browser.window.win.webContents
      const event = { sender, senderFrame: sender.mainFrame, returnValue: undefined as unknown }
      ipcMain.emit(channel, event, claimed ?? sender.mainFrame.url)
      return event.returnValue as { css: string; scripts: unknown[] } | null
    },
    [PAGE_IPC.bends, asker, claimedAddress] as const
  )

test('a Bend’s script can’t reach Node, files, the system, YARC or an extension API', async () => {
  await bendWithScript('wall-one', [site()], `document.documentElement.setAttribute('data-wall-one', JSON.stringify(${typeOf('require', 'process', 'module', 'Buffer', 'global', '__dirname')}))`)
  const names = ['arc', 'ipcRenderer', 'electron', 'browser']
  await bendWithScript('wall-three', [site()], `document.documentElement.setAttribute('data-wall-three', JSON.stringify({ ...${typeOf(...names)}, extensionApi: typeof globalThis.chrome?.runtime }))`)

  const tab = await openPage('/wall-one')

  await expect.poll(() => reportOf(tab, 'wall-one')).toEqual({ require: 'undefined', process: 'undefined', module: 'undefined', Buffer: 'undefined', global: 'undefined', __dirname: 'undefined' })
  await expect.poll(() => reportOf(tab, 'wall-three')).toEqual({ arc: 'undefined', ipcRenderer: 'undefined', electron: 'undefined', browser: 'undefined', extensionApi: 'undefined' })
})

test('a Bend’s script shares the page’s DOM but sees nothing the site, YARC or another Bend set', async () => {
  const listen = `document.addEventListener('walls-are-up', () => document.documentElement.setAttribute('data-wall-two', JSON.stringify(${typeOf('setByThePreload', 'setByYarc', 'setByAnotherBend', 'setByTheSite')})))`
  await bendWithScript('wall-two', [site()], `${listen}; document.documentElement.setAttribute('data-wall-two-listening', '')`)
  await bendWithScript('wall-two-neighbour', [site()], 'globalThis.setByAnotherBend = 1; document.documentElement.setAttribute("data-neighbour", JSON.stringify(typeof setByAnotherBend))')
  const tab = await openPage('/wall-two')
  await expect(tab.locator('html')).toHaveAttribute('data-wall-two-listening', '')
  await expect.poll(() => reportOf(tab, 'neighbour')).toBe('number')
  const setWhereOthersLive = await app.evaluate(async () => {
    const page = (globalThis as any).arcBrowser.activeTab().wc
    const ELECTRON_PRELOAD_WORLD = 999
    const YARC_PAGE_SCRIPT_WORLD = 1847
    return {
      preload: await page.executeJavaScriptInIsolatedWorld(ELECTRON_PRELOAD_WORLD, [{ code: 'globalThis.setByThePreload = 1; typeof setByThePreload' }]),
      yarc: await page.executeJavaScriptInIsolatedWorld(YARC_PAGE_SCRIPT_WORLD, [{ code: 'globalThis.setByYarc = 1; typeof setByYarc' }]),
      site: await page.executeJavaScript('window.setByTheSite = 1; typeof setByTheSite')
    }
  })
  expect(setWhereOthersLive).toEqual({ preload: 'number', yarc: 'number', site: 'number' })

  await tab.evaluate(() => document.dispatchEvent(new Event('walls-are-up')))

  await expect.poll(() => reportOf(tab, 'wall-two')).toEqual({ setByThePreload: 'undefined', setByYarc: 'undefined', setByAnotherBend: 'undefined', setByTheSite: 'undefined' })
})

test('a page is told only about the Bends for its own address, and YARC’s own, extension, DevTools, browser and file pages about none', async () => {
  await bendWithScript('own-address', [site()], 'console.log("here")')
  await bendWithScript('wall-four', [EVERY_SITE], 'document.documentElement.setAttribute("data-wall-four", "1")', 'html { outline: 3px solid red !important }')
  const tab = await openPage('/wall-four')
  await expect(tab.locator('html')).toHaveAttribute('data-wall-four', '1')
  await expect(tab.locator('html')).toHaveCSS('outline-style', 'solid')

  expect((await askAs('page'))?.scripts.length).toBeGreaterThan(0)
  expect(await askAs('page', 'https://bank.test/account')).toBeNull()
  expect(await askAs('page', `${base}/another-page-of-the-same-site`)).toBeNull()

  const ui = await sidebar()
  expect(ui.url()).toMatch(/^yarc:\/\/ui\//)

  await ui.reload()

  await expect(ui.getByRole('button', { name: 'Library' })).toBeVisible()
  expect(await ui.evaluate(() => [document.documentElement.getAttribute('data-wall-four'), getComputedStyle(document.documentElement).outlineStyle])).toEqual([null, 'none'])
  expect(await askAs('sidebar')).toBeNull()

  const refusedFor = (address: string) =>
    app.evaluate(
      ({ ipcMain }, [channel, url]) => {
        const frame = { url }
        const event = { sender: { mainFrame: frame, isDestroyed: () => false, session: (globalThis as any).arcBrowser.activeTab().wc.session }, senderFrame: frame, returnValue: 'unanswered' as unknown }
        ipcMain.emit(channel, event, url)
        return event.returnValue
      },
      [PAGE_IPC.bends, address] as const
    )

  for (const address of ['yarc://ui/overlay.html', 'chrome-extension://abcdefghijklmnop/popup.html', 'devtools://devtools/bundled/inspector.html', 'https://chromewebstore.google.com/category/extensions', 'chrome://settings/', 'file:///etc/hosts'])
    expect(await refusedFor(address), address).toBeNull()
})

const marks = (name: string) => `document.documentElement.setAttribute("data-${name}", "ran")`
const WHAT_REACHED_IT = `(() => {
  const ran = (name) => document.documentElement.getAttribute('data-' + name)
  return { thisSite: ran('this-site'), otherSite: ran('other-site'), outline: getComputedStyle(document.querySelector('h1')).outlineStyle }
})()`

/** A page with a frame from its own site and one from another; a Bend for each site, both saying they are for frames too. */
async function pageWithFramesAndBends(): Promise<Page> {
  await bendWithScript('this-site-with-frames', [site()], marks('this-site'), 'h1 { outline: 3px solid red !important }', true)
  await bendWithScript('other-site-with-frames', [new URL(otherSite()).host], marks('other-site'), 'h1 { outline: 3px dashed blue !important }', true)
  const tab = await openPage('/with-frames')
  for (const frame of ['#own-site', '#other-site']) await expect(tab.frameLocator(frame).locator('h1')).toHaveText('framed')
  return tab
}

test('a Bend changes only the page, never a frame inside it, and a frame is told about no Bends', async () => {
  const tab = await pageWithFramesAndBends()
  const inFrameOf = (url: string) => tab.frames().find((frame) => frame.url().startsWith(url))!.evaluate(WHAT_REACHED_IT)
  const untouched = { thisSite: null, otherSite: null, outline: 'none' }

  await expect.poll(() => tab.evaluate(WHAT_REACHED_IT)).toEqual({ thisSite: 'ran', otherSite: null, outline: 'solid' })

  expect(await inFrameOf(`${base}/framed`), 'a frame of the page’s own site').toEqual(untouched)
  expect(await inFrameOf(`${otherSite()}/framed`), 'a frame from another site, which has a Bend of its own').toEqual(untouched)

  const answerToAFrame = await app.evaluate(
    ({ ipcMain }, [channel, wanted]) => {
      const page = (globalThis as any).arcBrowser.activeTab().wc
      const frame = page.mainFrame.frames.find((child: { url: string }) => new URL(child.url).host === wanted)
      const event = { sender: page, senderFrame: frame, returnValue: 'unanswered' as unknown }
      ipcMain.emit(channel, event, frame.url)
      return event.returnValue
    },
    [PAGE_IPC.bends, new URL(otherSite()).host] as const
  )

  expect(answerToAFrame).toBeNull()
})
