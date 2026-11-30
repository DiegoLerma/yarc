import { expect, test } from '@playwright/test'
import { PAGE_IPC } from '../../src/shared/ipc'
import { app, base, dispatch, pageWithUrl, space, state, useApp } from './app'

useApp()

const EVERY_SITE = '*'
const site = () => new URL(base).host
const loaded = () => expect.poll(async () => (await state()).live[(await space()).activeItemId!]?.loading).toBe(false)
const inPage = <T>(code: string): Promise<T> => app.evaluate((_electron, source) => (globalThis as any).arcBrowser.activeTab().wc.mainFrame.executeJavaScript(source), code)
const reported = (name: string) => inPage<string | null>(`document.documentElement.getAttribute(${JSON.stringify(name)})`).then((written) => (written ? JSON.parse(written) : undefined))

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

async function open(path: string): Promise<void> {
  await dispatch({ type: 'open', url: `${base}/${path}`, where: 'tab' })
  await loaded()
}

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

const typeOf = (...names: string[]) => `{ ${names.map((name) => `${name}: typeof ${name}`).join(', ')} }`

test('wall 1, the page’s process: the script has no Node, no files and no system', async () => {
  await bendWithScript('wall-one', [site()], `document.documentElement.setAttribute('data-wall-one', JSON.stringify(${typeOf('require', 'process', 'module', 'Buffer', 'global', '__dirname')}))`)
  await open('wall-one')
  await expect.poll(() => reported('data-wall-one')).toEqual({ require: 'undefined', process: 'undefined', module: 'undefined', Buffer: 'undefined', global: 'undefined', __dirname: 'undefined' })
})

test('wall 2, a world of its own: nothing the preload, YARC’s page scripts, another Bend or the site set is there; only the page’s DOM is shared', async () => {
  const report = `document.addEventListener('walls-are-up', () => document.documentElement.setAttribute('data-wall-two', JSON.stringify(${typeOf('setByThePreload', 'setByYarc', 'setByAnotherBend', 'setByTheSite')})))`
  await bendWithScript('wall-two', [site()], report)
  await bendWithScript('wall-two-neighbour', [site()], 'globalThis.setByAnotherBend = 1; document.documentElement.setAttribute("data-neighbour", JSON.stringify(typeof setByAnotherBend))')
  await open('wall-two')
  await expect.poll(() => reported('data-neighbour')).toBe('number')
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
  await inPage('document.dispatchEvent(new Event("walls-are-up"))')
  await expect.poll(() => reported('data-wall-two')).toEqual({ setByThePreload: 'undefined', setByYarc: 'undefined', setByAnotherBend: 'undefined', setByTheSite: 'undefined' })
})

test('wall 3, nothing to call YARC with: no window.arc, no IPC, no extension API, and main answers a frame only about its own address', async () => {
  const names = ['arc', 'ipcRenderer', 'electron', 'browser']
  await bendWithScript('wall-three', [site()], `document.documentElement.setAttribute('data-wall-three', JSON.stringify({ ...${typeOf(...names)}, extensionApi: typeof globalThis.chrome?.runtime }))`)
  await open('wall-three')
  await expect.poll(() => reported('data-wall-three')).toEqual({ arc: 'undefined', ipcRenderer: 'undefined', electron: 'undefined', browser: 'undefined', extensionApi: 'undefined' })

  const forItsOwnAddress = await askAs('page')
  expect(forItsOwnAddress?.scripts.length).toBeGreaterThan(0)
  expect(await askAs('page', 'https://bank.test/account')).toBeNull()
  expect(await askAs('page', `${base}/another-page-of-the-same-site`)).toBeNull()
})

test('wall 4, never where YARC lives: a Bend for every site does nothing on yarc:// pages, and is refused for extension, DevTools and extension-store addresses', async () => {
  await bendWithScript('wall-four', [EVERY_SITE], 'document.documentElement.setAttribute("data-wall-four", "1")', 'html { outline: 3px solid red !important }')
  await open('wall-four')
  await expect.poll(() => inPage('document.documentElement.getAttribute("data-wall-four")')).toBe('1')
  expect(await inPage('getComputedStyle(document.documentElement).outlineStyle')).toBe('solid')

  const sidebar = await pageWithUrl('index.html')
  expect(sidebar.url()).toMatch(/^yarc:\/\/ui\//)
  expect(await sidebar.evaluate(() => [document.documentElement.getAttribute('data-wall-four'), getComputedStyle(document.documentElement).outlineStyle])).toEqual([null, 'none'])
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

test('frames: nothing of a Bend reaches a frame inside a page, whatever the Bend says, and main answers no frame that asks', async () => {
  const otherSite = site().replace('127.0.0.1', 'localhost')
  const marks = (name: string) => `document.documentElement.setAttribute("data-${name}", "ran")`
  await bendWithScript('this-site-with-frames', [site()], marks('this-site'), 'h1 { outline: 3px solid red !important }', true)
  await bendWithScript('other-site-with-frames', [otherSite], marks('other-site'), 'h1 { outline: 3px dashed blue !important }', true)
  await open('with-frames')

  const WHAT_REACHED_IT = `(() => {
    const ran = (name) => document.documentElement.getAttribute('data-' + name)
    return { thisSite: ran('this-site'), otherSite: ran('other-site'), outline: getComputedStyle(document.querySelector('h1')).outlineStyle }
  })()`
  const inFrameOf = (host: string) =>
    app.evaluate(
      async (_electron, [wanted, code]) => {
        const frame = (globalThis as any).arcBrowser.activeTab().wc.mainFrame.frames.find((child: { url: string }) => new URL(child.url).host === wanted)
        return frame ? Promise.race([frame.executeJavaScript(code), new Promise((resolve) => setTimeout(resolve, 1500))]) : 'no such frame'
      },
      [host, WHAT_REACHED_IT] as const
    )
  const untouched = { thisSite: null, otherSite: null, outline: 'none' }

  await expect.poll(() => inPage(WHAT_REACHED_IT)).toEqual({ thisSite: 'ran', otherSite: null, outline: 'solid' })
  await expect.poll(() => inFrameOf(site()), { message: 'a frame of the page’s own site' }).toEqual(untouched)
  await expect.poll(() => inFrameOf(otherSite), { message: 'a frame from another site, which has a Bend of its own' }).toEqual(untouched)

  const answerToAFrame = await app.evaluate(
    ({ ipcMain }, [channel, wanted]) => {
      const page = (globalThis as any).arcBrowser.activeTab().wc
      const frame = page.mainFrame.frames.find((child: { url: string }) => new URL(child.url).host === wanted)
      const event = { sender: page, senderFrame: frame, returnValue: 'unanswered' as unknown }
      ipcMain.emit(channel, event, frame.url)
      return event.returnValue
    },
    [PAGE_IPC.bends, otherSite] as const
  )
  expect(answerToAFrame).toBeNull()
})
