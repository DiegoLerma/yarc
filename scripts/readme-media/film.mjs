import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve as absolute } from 'node:path'
import { ElectronBlocker } from '@ghostery/adblocker-electron'
import { _electron } from '@playwright/test'
import { losslessArguments } from './develop.mjs'
import { openCamera } from './film-camera.mjs'
import { holdPage } from './film-page.mjs'
import { openTable } from './film-table.mjs'

const ROOT = join(import.meta.dirname, '../..')
const SITE = join(import.meta.dirname, 'site')
const FRAMES_IN_FLIGHT = 4
const POINTER_SIZE = 1.25
const PRESS_SECONDS = 0.08
const UNEVEN_TYPING_SECONDS = [0.13, 0.1, 0.17, 0.11, 0.09, 0.15, 0.12]
const inCode = (value) => JSON.stringify(value).replace(/</g, '\\u003c')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const startsAndStopsGently = (part) => part ** 3 * (part * (part * 6 - 15) + 10)

async function serveSite() {
  const files = new Map(readdirSync(SITE).map((name) => [`/${name}`, readFileSync(join(SITE, name))]))
  const server = createServer(async (request, response) => {
    const path = request.url.split('?')[0]
    await server.heldBack
    const isPage = !extname(path)
    const file = files.get(isPage ? `${path}.html` : path)
    if (!file) return response.writeHead(404).end()
    if (isPage) response.setHeader('content-type', 'text/html; charset=utf-8')
    response.end(file)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return server
}

function freshProfileThatDownloadsNoLists() {
  const folder = mkdtempSync(join(tmpdir(), 'yarc-film-'))
  mkdirSync(join(folder, 'adblock'))
  writeFileSync(join(folder, 'adblock', 'lists.bin'), ElectronBlocker.parse('||doubleclick.net^').serialize())
  mkdirSync(join(folder, 'ai-hints'))
  writeFileSync(join(folder, 'ai-hints', 'sites.txt'), '# Reading file ./src/main.json\n*://*.invalid/*\n')
  return folder
}

const launch = ({ profile, port, scale, hour, appearance }) =>
  _electron.launch({
    args: [
      join(ROOT, 'out/main/index.js'),
      `--host-resolver-rules=MAP *.test 127.0.0.1:${port}, EXCLUDE 127.0.0.1, EXCLUDE localhost, MAP * ~NOTFOUND`,
      '--force-color-profile=srgb',
      // On a screen less sharp than the film, Chromium would look for what is under a resting pointer in the wrong place.
      `--force-device-scale-factor=${scale}`,
      // Letters without the coloured edges that only fit one kind of screen.
      '--disable-lcd-text',
      // Chromium stops drawing a window that is off the screen or behind another one.
      '--disable-features=CalculateNativeWinOcclusion',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding'
    ],
    cwd: ROOT,
    colorScheme: appearance,
    env: { ...process.env, YARC_USER_DATA: profile, YARC_TEST: '1', YARC_SEA_HOUR: String(hour) }
  })

export async function openFilm({ out, size = { width: 1360, height: 860 }, scale = 2, fps = 60, hour = 17, appearance = 'light', settings = {} }) {
  mkdirSync(out, { recursive: true })
  const [server, profile] = [await serveSite(), freshProfileThatDownloadsNoLists()]
  const app = await launch({ profile, port: server.address().port, scale, hour, appearance })
  const evaluate = (run, given) => app.evaluate(run, given)
  const dispatch = (action) => evaluate((_electron, wanted) => globalThis.arcBrowser.dispatch(wanted), action)
  const camera = (step, ...given) => evaluate((_electron, [name, values]) => globalThis.camera[name](...values), [step, given])
  const atTable = (code) => camera('atTable', code)

  await app.firstWindow()
  while (!(await evaluate(() => globalThis.arcBrowser?.window.win.isVisible()))) await sleep(50)
  // The start page's search field would show the shortcut for a new tab, which is another one on a Mac.
  await dispatch({ type: 'settings', patch: { addressInSidebar: true, titleBarLocked: false, startSurfaceHidden: true, shortcuts: { newTab: [] }, theme: appearance, ...settings } })
  const windowIsReady = () => evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length === 1 && globalThis.arcBrowser.window.win.isVisible())
  while (!(await windowIsReady())) await sleep(50)
  await evaluate((_electron, { width, height }) => globalThis.arcBrowser.window.win.setBounds({ x: -2 * width, y: 0, width, height }), size)

  let seconds = 0
  let frames = 0
  let shots = 0
  let pointer
  let pressing = false
  let pressed = 0
  let clip
  let shareOfKept = 0

  const dayOfTheDemoSites = new Date(2026, 8, 23)
  const clockStart = dayOfTheDemoSites.getTime() + hour * 3_600_000
  const table = { width: size.width * scale, height: size.height * scale, scale, windowColour: appearance === 'dark' ? '#1f1e24' : '#e9e7f3' }
  const parts = { size, scale, pageCode: `(${holdPage})(${clockStart})`, tableCode: `(${openTable})(${JSON.stringify(table)})` }
  await evaluate((electron, [code, given]) => (0, eval)(`(${code})`)(electron, given), [openCamera.toString(), parts])
  await camera('settle')
  // What the window started before the camera was there runs on the real clock.
  await evaluate(() => globalThis.arcBrowser.window.win.webContents.reload())
  await camera('settle')

  async function shoot(onFilm = !!clip, passing = 1 / fps) {
    seconds += passing
    pressed = Math.min(1, Math.max(0, pressed + ((pressing ? 1 : -1) * passing) / PRESS_SECONDS))
    await camera('shoot', { seconds, pointer: pointer && { ...pointer, size: POINTER_SIZE * (1 - 0.12 * startsAndStopsGently(pressed)) }, shareOfKept, onFilm })
    shareOfKept = 0
    if (onFilm) frames++
    if (++shots % FRAMES_IN_FLIGHT === 0) await atTable(`table.drawn(${shots - FRAMES_IN_FLIGHT})`)
  }

  const film = {
    app,
    size,
    fps,
    evaluate,
    dispatch,
    address: (host, page) => `http://${host}/${page}`,
    state: () => evaluate(() => JSON.parse(JSON.stringify(globalThis.arcBrowser.state))),
    async tab(part) {
      const { spaces, profiles, activeSpaceId } = await film.state()
      const { pinned, today, profileId } = spaces.find(({ id }) => id === activeSpaceId)
      const { favorites } = profiles.find(({ id }) => id === profileId)
      return [...favorites, ...pinned, ...today].flatMap((item) => item.children ?? [item]).find(({ url }) => url?.includes(part))
    },
    async open(host, page, name) {
      await film.act(() => dispatch({ type: 'open', url: film.address(host, page), where: 'tab' }))
      const id = await evaluate(() => globalThis.arcBrowser.space.activeItemId)
      if (name) await dispatch({ type: 'rename', id, title: name })
      return id
    },
    async find(selector, text) {
      const found = await camera('find', selector, text)
      if (!found) throw new Error(`nothing on screen is ${selector}${text ? ` with "${text}"` : ''}`)
      return found
    },

    async start(name, { at } = {}) {
      if (at) pointer = typeof at === 'string' ? await film.find(at) : at
      await film.cut(() => pointer && camera('mouse', 'mouseMove', pointer))
      const file = join(absolute(out), name)
      const master = `${file}.mkv`
      await atTable(`table.load(${JSON.stringify(losslessArguments(master, table, fps))})`)
      frames = 0
      clip = { file, master, started: Date.now() }
    },
    async wait(time, during) {
      const count = Math.round(time * fps)
      for (let frame = 1; frame <= count; frame++) {
        await during?.(frame / count)
        await shoot()
      }
    },
    async mix(share, change) {
      await shoot(false, 0)
      await camera('keep')
      await change()
      shareOfKept = share
    },
    async act(change) {
      const answer = await change()
      await camera('settle')
      return answer
    },
    async openSlowly(target, { time, ...options }) {
      let arrive
      server.heldBack = new Promise((resolve) => (arrive = resolve))
      await camera('expectSlowPages', true)
      await film.press(target, options)
      await film.wait(time)
      await camera('expectSlowPages', false)
      await film.act(arrive)
    },
    async moveTo(target, { text, time, bend = 0.06 } = {}) {
      const to = typeof target === 'string' ? await film.find(target, text) : target
      const from = pointer ?? to
      const [across, down] = [to.x - from.x, to.y - from.y]
      const distance = Math.hypot(across, down)
      const count = distance < 1 ? 0 : Math.round((time ?? 0.35 + distance / 1600) * fps)
      for (let frame = 1; frame <= count; frame++) {
        const part = startsAndStopsGently(frame / count)
        const aside = Math.sin(Math.PI * part) * bend
        pointer = { x: from.x + across * part + down * aside, y: from.y + down * part - across * aside }
        // As on a screen, where what follows the pointer has come a frame further when the pointer moves again.
        await camera('advance', seconds + 1 / fps)
        await camera('mouse', 'mouseMove', pointer)
        await shoot()
      }
      pointer = { x: to.x, y: to.y }
      await camera('mouse', 'mouseMove', pointer)
    },
    async press(target, options) {
      await film.moveTo(target, options)
      await film.wait(0.1)
      pressing = true
      await film.act(() => camera('mouse', 'mouseDown', pointer))
      await film.wait(PRESS_SECONDS)
      await film.drop()
    },
    async grab(target, options) {
      await film.moveTo(target, options)
      await film.wait(0.15)
      await film.act(() => camera('grab', pointer))
    },
    drop() {
      pressing = false
      return film.act(() => camera('mouse', 'mouseUp', pointer))
    },
    async type(text) {
      for (const [index, character] of [...text].entries()) {
        await film.act(() => camera('key', character))
        await film.wait(UNEVEN_TYPING_SECONDS[index % UNEVEN_TYPING_SECONDS.length])
      }
    },
    key: (name, modifiers) => film.act(() => camera('key', name, modifiers)),
    hidePointer: () => void (pointer = undefined),
    async still(name, { withPointer = false } = {}) {
      const file = join(absolute(out), name)
      // What a Bend does to a page leaves no trace that the camera notices.
      await camera('shoot', { seconds, pointer: withPointer ? { ...pointer, size: POINTER_SIZE } : undefined, onFilm: false, everyViewAnew: true })
      shots++
      await atTable(`table.drawn(${shots}).then(() => table.still(${inCode(file)}))`)
      return file
    },
    async cut(change, time = 10) {
      if (change) await film.act(change)
      await shoot(false)
      seconds += time
      await shoot(false)
      await camera('settle')
      await shoot(false)
    },
    async end() {
      if (!clip) return
      const { file, master, started } = clip
      clip = undefined
      await atTable(`table.drawn(${shots}).then(() => table.develop())`)
      return { file, master, frames, fps, width: table.width, height: table.height, shotIn: (Date.now() - started) / 1000 }
    },
    async close() {
      await app.close()
      server.close()
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
    }
  }
  return film
}
