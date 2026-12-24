import { LOOP_SECONDS } from './develop.mjs'

const MORNING = 9.5
const NOON = 13
const SUNSET = 17.2
const NIGHT = 22

export const activate = async (film, part) => {
  const { id } = await film.tab(part)
  await film.act(() => film.dispatch({ type: 'activate', id }))
}

const until = async (film, isReady) => {
  while (!(await film.evaluate(isReady))) await film.wait(1 / film.fps)
}

export async function moveIn(film) {
  const { dispatch, open } = film
  const favorite = async (host, page) => dispatch({ type: 'addFavorite', id: await open(host, page) })
  const pin = async (host, page, title) => {
    const id = await open(host, page, title)
    await dispatch({ type: 'togglePin', id })
  }
  const folder = async (name, host, page) => dispatch({ type: 'newFolder', name, tabId: await open(host, page) })

  await dispatch({ type: 'hideGetStarted' })
  await favorite('mailbox.test', 'mail')
  await favorite('tunes.test', 'music')
  await favorite('huestudio.test', 'palette')
  await pin('trailhead.test', 'photo', 'Golden hour walk')
  await folder('Weekend away', 'tally.test', 'chart')
  await film.evaluate(() => void globalThis.arcBrowser.canvases.create(globalThis.arcBrowser.space, 'Lisbon trip'))
  await open('hourly.test', 'clock')
  await open('skyline.test', 'weather')
  await dispatch({ type: 'showStart' })
  const { activeSpaceId: personal } = await film.state()

  await dispatch({ type: 'createSpace', name: 'Work', emoji: '💼', color: '#2f8f7f', background: 'gallery', gallery: 'nordland', profileId: 'new' })
  await favorite('mailbox.test', 'mail')
  await favorite('hourly.test', 'clock')
  await favorite('taskly.test', 'tasks')
  await pin('paper.test', 'notes', 'Design notes')
  await folder('Winter timetable', 'taskly.test', 'tasks')
  await open('paper.test', 'notes', 'Twelve interviews')
  await open('huestudio.test', 'palette', 'Pier colours')
  await dispatch({ type: 'showStart' })

  await dispatch({ type: 'createSpace', name: 'Reading', emoji: '📖', color: '#b8578a', background: 'gallery', gallery: 'seto', profileId: 'new' })
  await favorite('trailhead.test', 'photo')
  await favorite('paper.test', 'notes')
  await pin('trailhead.test', 'photo', 'Autumn walks')
  await pin('paper.test', 'notes', 'Books to finish')
  await open('trailhead.test', 'photo', 'The lemon garden')
  await open('trailhead.test', 'photo', 'Last boat home')
  await dispatch({ type: 'showStart' })

  await film.act(() => dispatch({ type: 'switchSpace', id: personal }))
}

async function fillBoardAroundItsMiddle(film, canvas) {
  const captured = { photo: [-720, -470], mail: [-720, -60], clock: [260, -470], palette: [-230, 190], music: [260, 190] }
  for (const page of Object.keys(captured)) {
    await film.cut(() => activate(film, page))
    await film.evaluate(async (_electron, given) => {
      const { canvases } = globalThis.arcBrowser
      const tab = globalThis.arcBrowser.activeTab()
      const card = await tab.wc.executeJavaScript('(({ x, y, width, height }) => ({ x, y, width, height }))(document.getElementById("card").getBoundingClientRect())')
      await canvases.capture(tab, card, given)
    }, canvas)
  }
  await film.cut(() => film.dispatch({ type: 'activate', id: canvas }))
  await film.evaluate((_electron, [id, places]) => {
    const { canvases } = globalThis.arcBrowser
    const scene = canvases.files(id).readScene()
    const title = scene.items.find((item) => item.kind === 'text')
    const cards = scene.items.filter((item) => item.kind === 'capture')
    for (const card of cards) [card.x, card.y] = places[card.source.url.match(/\w+$/)[0]]
    Object.assign(title, { x: -220, y: -440 })
    const text = (name, x, y, words, look) => ({ id: name, kind: 'text', x, y, width: 280, height: 40, text: words, size: 'body', color: 'ink', ...look })
    const note = (name, x, y, wrapWidth, words) => text(name, x, y, words, { card: true, width: wrapWidth, wrapWidth })
    const items = [
      title,
      { id: 'underline', kind: 'draw', color: 'orange', x: -220, y: -388, width: 200, height: 10, drawnWidth: 440, drawnHeight: 12, points: [0, 7, 44, 2, 92, 9, 138, 3, 186, 10, 234, 3, 282, 9, 330, 3, 378, 10, 440, 6] },
      text('dates', -220, -355, 'Friday 25 to Monday 28 September'),
      ...cards,
      text('when', -712, -122, 'On the wall by seven', { size: 'heading', color: 'orange' }),
      note('saturday', -726, 296, 472, '# This weekend\nFriday: dinner in Alfama at eight.\nSaturday: ferry at 18:10, sit on the right.'),
      note('pack', 254, -114, 452, '# Pack\n[x] Ferry tickets\n[x] Tram cards\n[ ] Rain jacket for Sunday\n[ ] A book for the boat')
    ]
    canvases.files(id).writeScene({ ...scene, items, view: { x: 546, y: 410, zoom: 0.7 } })
    canvases.page(id).wc.reload()
  }, [canvas, captured])
  await film.cut()
}

const floatVideo = async (film, place) => {
  await until(film, () => globalThis.arcBrowser.media.floating.window?.isVisible())
  await film.cut(() => film.evaluate((_electron, at) => globalThis.camera.placeOverFilmedWindow(globalThis.arcBrowser.media.floating.window, at), place))
}

// A tab dropped left of the middle of a page opens on the left, so it is carried straight through the middle.
async function openBesideThePage(film, title) {
  await film.grab('.row', { text: title })
  const from = await film.find('.row', title)
  const { x, y, width, height } = await film.evaluate(() => globalThis.arcBrowser.cur.layout.content)
  const middle = { x: x + width / 2, y: y + height / 2 }
  const to = x + 0.845 * width
  await film.moveTo({ x: to, y: from.y + ((middle.y - from.y) * (to - from.x)) / (middle.x - from.x) }, { time: 1.3, bend: 0 })
  await film.wait(0.5)
  await film.drop()
}

const PAGE_LOADS_SECONDS = 0.25

const DAY_SECONDS = 9
const SUN_LOW_SECONDS = 2.7
const LONGER_LOOKS = [{ hour: 7, longer: 3.5 }, { hour: 17.6, longer: 2.5 }, { hour: 21.5, longer: 0.5 }]
const MINUTES = Array.from({ length: 1440 }, (_unused, minute) => (8 + minute / 60) % 24)
const endOfMinute = MINUTES.map((now) => LONGER_LOOKS.reduce((time, { hour, longer }) => time + longer * Math.exp(-((now - hour) ** 2) / 1.5), 1))
endOfMinute.forEach((time, minute) => (endOfMinute[minute] = time + (endOfMinute[minute - 1] ?? 0)))

function hourAt(seconds) {
  const time = ((seconds / DAY_SECONDS) % 1) * endOfMinute.at(-1)
  const minute = endOfMinute.findIndex((end) => time < end)
  const start = endOfMinute[minute - 1] ?? 0
  return (MINUTES[minute] + (time - start) / (endOfMinute[minute] - start) / 60) % 24
}

const passedShare = (hour, { from, to }) => Math.min(1, Math.max(0, (hour - from) / (to - from)))
const windowTurnsLight = { from: 6.27, to: 6.43 }
const windowTurnsDark = { from: 18.85, to: 19.18 }
const daylightAt = (hour) => passedShare(hour, windowTurnsLight) - passedShare(hour, windowTurnsDark)

export const scenes = {
  'start-page': {
    hour: hourAt(0),
    fps: 30,
    async play(film) {
      const setClock = (hour) =>
        film.act(() =>
          film.evaluate((_electron, seaHour) => {
            const browser = globalThis.arcBrowser
            browser.seaHour = seaHour
            browser.window.setAppearance(browser.appearance())
            browser.emitAll()
          }, hour)
        )
      const inInterface = (code) => film.act(() => film.evaluate((_electron, wanted) => globalThis.arcBrowser.window.win.webContents.executeJavaScript(wanted), code))
      const appear = (appearance) => inInterface(`document.documentElement.dataset.appearance = '${appearance}'`)
      const showHour = async (hour) => {
        await setClock(hour)
        const daylight = daylightAt(hour)
        if (daylight < 1) await appear('dark')
        if (daylight === 1) await appear('light')
        else if (daylight > 0) await film.mix(1 - daylight, () => appear('light'))
      }
      film.hidePointer()
      await film.evaluate(() => globalThis.arcBrowser.window.win.webContents.insertCSS('* { transition: none !important }'))
      // A picture the app hasn't shown yet comes a frame late.
      for (const hour of [NOON, SUNSET, 18.7, NIGHT, 3, 6.5, hourAt(0)]) await film.cut(() => showHour(hour))
      await film.start('start-page')
      const passDay = (from, to) => film.wait(to - from, (part) => showHour(hourAt(from + part * (to - from))))
      await passDay(0, SUN_LOW_SECONDS)
      await film.still('start-page')
      await passDay(SUN_LOW_SECONDS, DAY_SECONDS + LOOP_SECONDS)
    }
  },

  spaces: {
    hour: SUNSET,
    async play(film) {
      const rest = { x: 930, y: 640 }
      await film.start('spaces', { at: rest })
      await film.wait(0.8)
      await film.press('.space-dot[title="Work"]')
      await film.wait(1.3)
      await film.press('.space-dot[title="Reading"]')
      await film.wait(1.3)
      await film.still('spaces')
      await film.press('.space-dot[title="Personal"]')
      await film.wait(0.3)
      await film.moveTo(rest)
      await film.wait(0.9)
    }
  },

  'split-view': {
    hour: MORNING,
    async play(film) {
      await activate(film, 'mail')
      const rest = { x: 700, y: 610 }
      const close = '.pane-bar.active button[title^="Close Tab"]'
      await film.start('split-view', { at: rest })
      await film.wait(0.5)
      await openBesideThePage(film, 'Golden hour walk')
      await film.wait(0.6)
      await film.moveTo(rest, { time: 0.9 })
      await film.wait(1.4)
      await film.still('split-view')
      await film.press(close)
      await film.wait(0.3)
      await film.moveTo(rest)
      await film.wait(0.5)
    }
  },

  peek: {
    hour: NIGHT,
    appearance: 'dark',
    async play(film) {
      await activate(film, 'palette')
      const rest = { x: 860, y: 560 }
      await film.start('peek', { at: rest })
      await film.wait(0.7)
      await film.openSlowly('#link', { time: PAGE_LOADS_SECONDS })
      await film.wait(1.9)
      await film.still('peek')
      await film.press('.peek-buttons button')
      await film.wait(0.3)
      await film.moveTo(rest)
      await film.wait(0.7)
    }
  },

  'command-bar': {
    hour: SUNSET,
    async play(film) {
      await activate(film, 'photo')
      film.hidePointer()
      await film.start('command-bar')
      await film.wait(0.8)
      for (const words of ['sky', 'golden']) {
        await film.act(() => film.dispatch({ type: 'command', id: 'newTab' }))
        await film.wait(0.5)
        await film.type(words)
        await film.wait(0.5)
        await film.still('command-bar')
        await film.key('Enter')
        await film.wait(1.4)
      }
    }
  },

  canvases: {
    hour: 18.05,
    async play(film) {
      const canvas = await film.evaluate(() => globalThis.arcBrowser.space.pinned.find(({ kind }) => kind === 'canvas').id)
      await fillBoardAroundItsMiddle(film, canvas)
      await activate(film, 'weather')
      const card = await film.find('#card')
      const rest = { x: card.x + 24, y: card.y + 14 }
      await film.start('canvases', { at: rest })
      await film.wait(0.4)
      await film.act(() => film.dispatch({ type: 'command', id: 'capture' }))
      await film.wait(0.2)
      await film.press(card, { time: 0.5 })
      await film.wait(0.2)
      await film.press('.capture-target button', { text: 'Lisbon trip' })
      await film.wait(0.2)
      await film.press('.row', { text: 'Lisbon trip' })
      await film.wait(0.4)
      await film.moveTo('.card', { text: 'Hourly' })
      await film.press('.card button[title="Show the live page"]')
      await film.wait(1.4)
      await film.still('canvases')
      await film.press('.row', { text: 'Lisbon weather' })
      await film.moveTo(rest)
      await film.wait(0.5)
    }
  },

  'floating-player': {
    hour: SUNSET,
    async play(film) {
      const work = await film.evaluate(() => globalThis.arcBrowser.state.spaces.find(({ name }) => name === 'Work').id)
      await film.act(() => film.dispatch({ type: 'switchSpace', id: work }))
      await film.open('matinee.test', 'video')
      await until(film, () => globalThis.arcBrowser.activeTab().playing)
      await activate(film, 'notes')
      await floatVideo(film, { x: 912, y: 594, width: 416, height: 234 })
      await film.moveTo({ x: 1156, y: 736 })
      await film.wait(0.3)
      await film.still('floating-player', { withPointer: true })
    }
  }
}

async function moveInAsOnTheHomepageTour(film) {
  const { dispatch } = film
  const { activeSpaceId: travel, profiles } = await film.state()
  const tab = async (icon, title) => {
    const page = `<title>${title}</title><link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 32 32%22><text y=%2226%22 font-size=%2226%22>${icon}</text></svg>">`
    await film.act(() => dispatch({ type: 'open', url: `data:text/html;charset=utf-8,${encodeURIComponent(page)}`, where: 'tab' }))
    return film.evaluate(() => globalThis.arcBrowser.space.activeItemId)
  }

  await dispatch({ type: 'hideGetStarted' })
  await dispatch({ type: 'updateSpace', id: travel, name: 'Travel', emoji: '🧭' })
  for (const [icon, title] of [['✉️', 'Mail'], ['📅', 'Calendar'], ['🎵', 'Music']]) await dispatch({ type: 'addFavorite', id: await tab(icon, title) })
  for (const [icon, title] of [['🗺️', 'Saved places'], ['🚆', 'Train tickets'], ['📝', 'Weekend itinerary']]) await dispatch({ type: 'togglePin', id: await tab(icon, title) })
  await tab('🥾', 'Hiking trails')
  await film.open('cloud.test', 'ortisei')
  await tab('⛰️', 'The Dolomites')
  for (const [name, emoji] of [['Design', '🎨'], ['Home', '🌿']]) await dispatch({ type: 'createSpace', name, emoji, color: '#7a5ccf', profileId: profiles[0].id })
  await film.open('matinee.test', 'video')
  await until(film, () => globalThis.arcBrowser.activeTab().playing)
  await film.act(() => dispatch({ type: 'switchSpace', id: travel }))
}

async function connectAssistant(film, name) {
  await film.act(() => film.dispatch({ type: 'settings', patch: { agentControl: true } }))
  await until(film, () => globalThis.arcBrowser.agent.connect().listening)
  const { address, token } = await film.evaluate(() => ({ address: globalThis.arcBrowser.agent.connect().address, token: globalThis.arcBrowser.agent.token }))
  const ask = (method, params, session) =>
    fetch(address, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, ...session },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    })
  const { headers } = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } })
  return async (tool, given) => {
    const { result } = await (await ask('tools/call', { name: tool, arguments: given }, { 'mcp-session-id': headers.get('mcp-session-id') })).json()
    if (result.isError) throw new Error(result.content[0].text)
  }
}

export const siteScenes = {
  'little-window': {
    hour: MORNING,
    async play(film) {
      await film.act(() => film.dispatch({ type: 'open', url: film.address('trailhead.test', 'photo'), where: 'little' }))
      await film.cut(() => film.evaluate(() => globalThis.camera.placeOverFilmedWindow([...globalThis.arcBrowser.littles][0].win, { x: 286, y: 84, width: 920, height: 590 })))
      await film.still('little-window')
    }
  },

  'site-demo': {
    hour: SUNSET,
    async play(film) {
      const rest = { x: 930, y: 640 }
      const { id: weather } = await film.tab('weather')
      await film.dispatch({ type: 'close', id: weather })
      await film.cut(() => film.dispatch({ type: 'archiveClear' }))
      await film.start('site-demo', { at: rest })
      await film.wait(0.9)
      await film.press('.start-search')
      await film.wait(0.4)
      await film.type('sky')
      await film.wait(0.4)
      await film.press('.result', { text: 'Lisbon weather' })
      await film.wait(1.2)
      await openBesideThePage(film, 'Golden hour walk')
      await film.wait(1.6)
      await film.press('.space-dot[title="Work"]')
      await film.wait(1.2)
      await film.press('.row', { text: 'Sprint board' })
      await film.wait(1.4)
      await film.press('.space-dot[title="Personal"]')
      await film.wait(0.8)
      await film.press('.favorite:nth-child(3)')
      await film.wait(0.7)
      await film.openSlowly('#link', { time: PAGE_LOADS_SECONDS })
      await film.wait(1.7)
      await film.press('.peek-buttons button')
      await film.wait(0.5)
      await film.moveTo('.row', { text: 'Lisbon weather' })
      await film.press('.row:hover .close')
      await film.wait(0.4)
      await film.press('button[title^="Start Page"]')
      await film.wait(0.3)
      await film.moveTo(rest)
      await film.wait(0.9)
    }
  },

  sidebar: {
    hour: SUNSET,
    async play(film) {
      const { dispatch, open } = film
      for (const [host, page] of [['taskly.test', 'tasks'], ['paper.test', 'notes'], ['hourly.test', 'clock']]) await dispatch({ type: 'addFavorite', id: await open(host, page) })
      await film.cut(() => activate(film, 'weather'))
      await film.still('sidebar')
    }
  },

  'agents-working': {
    hour: MORNING,
    async play(film) {
      const work = await film.evaluate(() => globalThis.arcBrowser.state.spaces.find(({ name }) => name === 'Work').id)
      await film.act(() => film.dispatch({ type: 'switchSpace', id: work }))
      await film.act(() => film.dispatch({ type: 'updateSpace', id: work, agentAccess: 'read' }))
      const { id: board } = await film.evaluate(() => globalThis.arcBrowser.space.pinned.find(({ children }) => children).children[0])
      await film.cut(() => film.dispatch({ type: 'activate', id: board }))
      const call = await connectAssistant(film, 'Ternway AI')
      const { id: notes } = await film.tab('notes')
      await film.act(() => call('read_page', { tab_id: notes }))
      // It only reads: YARC lets no assistant act in a page while the camera has the page's debugger.
      await film.act(() => call('read_page', { tab_id: board }))
      await film.cut(undefined, 0.5)
      await film.still('agents-working')
    }
  },

  'bend-editor': {
    hour: NOON,
    async play(film) {
      await activate(film, 'photo')
      await film.act(() => film.dispatch({ type: 'bend', op: 'new' }))
      const { bendId: id } = await film.evaluate(() => globalThis.arcBrowser.window.overlayMode)
      const look = { appearance: 'dark', font: { family: 'Palatino', fallbacks: ['Palatino Linotype', 'Book Antiqua', 'serif'] } }
      const zaps = [{ selector: 'header .join', mode: 'hide', label: 'Subscribe' }]
      await film.cut(() => film.dispatch({ type: 'bend', op: 'save', bend: { bend: 1, id, name: 'Trailhead after dark', sites: ['trailhead.test'], look, zaps } }))
      await film.still('bend-editor')
    }
  },

  'tour-player': {
    hour: 17.75,
    size: { width: 1120, height: 700 },
    siteWidth: 2240,
    settings: { sidebarWidth: 230 },
    moveIn: moveInAsOnTheHomepageTour,
    async play(film) {
      await activate(film, 'ortisei')
      await floatVideo(film, { x: 736, y: 28, width: 352, height: 198 })
      await film.moveTo({ x: 944, y: 146 })
      await film.wait(0.3)
      await film.still('tour-player', { withPointer: true })
    }
  }
}
