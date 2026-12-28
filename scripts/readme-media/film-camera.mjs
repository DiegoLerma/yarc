// Runs in YARC's main process, sent there as source text: it can use nothing from outside itself.
export function openCamera({ app, BaseWindow, BrowserWindow, WebContentsView }, { size, scale, pageCode, tableCode }) {
  const QUIET_MS = 180
  const GIVE_UP_MS = 15_000
  const CAPTION_BUTTONS_WIDTH = 138
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const browser = globalThis.arcBrowser
  const main = browser.window
  const radii = new WeakMap()
  const pointerKinds = new Map()
  const held = new WeakMap()
  const fittedTo = new Map()
  const outdated = new Set()
  const commands = new WeakMap()
  const crops = new Map()
  let hoveredView
  let trafficLights
  let dragged
  let pagesMayBeSlow = false

  const table = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false, partition: 'film' } })
  const tableOpen = table.loadURL('about:blank').then(() => table.webContents.executeJavaScript(tableCode))

  const setRadius = WebContentsView.prototype.setBorderRadius
  WebContentsView.prototype.setBorderRadius = function (radius) {
    radii.set(this, radius)
    setRadius.call(this, radius)
  }

  const send = (wc, method, params = {}) => commands.get(wc)(method, params)

  // A live card on a canvas shows a part of a larger page, which YARC asks Chromium for through this same debugger.
  function heedCrops(wc) {
    const sendCommand = wc.debugger.sendCommand.bind(wc.debugger)
    commands.set(wc, sendCommand)
    wc.debugger.sendCommand = async (method, params) => {
      if (method !== 'Emulation.setDeviceMetricsOverride') return sendCommand(method, params)
      crops.set(wc.id, params)
      fittedTo.delete(wc.id)
    }
  }

  async function hold(wc) {
    if (wc === table.webContents) return
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
    heedCrops(wc)
    wc.setBackgroundThrottling(false)
    wc.on('cursor-changed', (_event, type) => pointerKinds.set(wc.id, type))
    wc.once('destroyed', () => fittedTo.delete(wc.id))
    await Promise.all([
      send(wc, 'Page.enable'),
      send(wc, 'Animation.enable'),
      send(wc, 'Animation.setPlaybackRate', { playbackRate: 0 }),
      send(wc, 'Emulation.setFocusEmulationEnabled', { enabled: true }),
      send(wc, 'Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] }),
      send(wc, 'Page.addScriptToEvaluateOnNewDocument', { source: pageCode })
    ])
    if (wc.getURL()) await send(wc, 'Runtime.evaluate', { expression: pageCode })
    // A page with an emulated size no longer hears how much room the system's buttons take.
    wc.on('dom-ready', () => wc.getURL().endsWith('/little.html') && wc.insertCSS(`.win .little-bar { --caption-buttons: ${CAPTION_BUTTONS_WIDTH}px !important }`))
  }
  const holdOnce = (wc) => held.get(wc) ?? held.set(wc, hold(wc)).get(wc)

  const inCode = (value) => JSON.stringify(value).replace(/</g, '\\u003c')
  const inPage = async (wc, expression) => {
    const { result } = await send(wc, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    return result.value
  }

  const showsNothingYet = (wc) => pagesMayBeSlow && !wc.mainFrame.url

  function viewsFromTheBottomUp() {
    const found = []
    const mainAt = main.win.getContentBounds()
    const walk = (view, left, top) => {
      for (const child of view.children) {
        if (!child.getVisible()) continue
        const { x, y, width, height } = child.getBounds()
        if (child instanceof WebContentsView && width && height && !showsNothingYet(child.webContents)) found.push({ wc: child.webContents, left: left + x, top: top + y, width, height, radius: radii.get(child) ?? (child.webContents.getURL().startsWith('yarc://') ? 0 : 8) })
        walk(child, left + x, top + y)
      }
    }
    found.push({ wc: main.win.webContents, left: 0, top: 0, ...size, radius: 0 })
    walk(main.win.contentView, 0, 0)
    for (const win of BaseWindow.getAllWindows()) {
      if (win === main.win || win === table || !win.isVisible()) continue
      const { x, y, width, height } = win.getContentBounds()
      const [left, top] = [x - mainAt.x, y - mainAt.y]
      const lowest = found.length
      const buttons = process.platform === 'darwin' ? { x: left + 19, y: top + 16 } : { x: left + width - CAPTION_BUTTONS_WIDTH, y: top }
      if (win.webContents) found.push({ wc: win.webContents, left, top, width, height, buttons })
      walk(win.contentView, left, top)
      found[lowest].shadow = true
      for (const view of found.slice(lowest)) view.window = { left, top, width, height }
    }
    return found
  }

  async function fit({ wc, ...view }) {
    const { width, height } = crops.get(wc.id) ?? view
    const wanted = `${width}x${height}`
    if (fittedTo.get(wc.id) === wanted) return
    fittedTo.set(wc.id, wanted)
    outdated.add(wc.id)
    await send(wc, 'Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false })
    if (wc.getURL().startsWith('yarc://')) await send(wc, 'Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
  }

  async function moveEverythingTo(seconds) {
    const shown = viewsFromTheBottomUp()
    await Promise.all(shown.map(async (view) => (await holdOnce(view.wc), await fit(view))))
    const answers = await Promise.all(shown.map(({ wc }) => inPage(wc, `globalThis.filmed?.step(${seconds})`)))
    for (const [index, { wc }] of shown.entries()) if (answers[index]?.looksNew ?? true) outdated.add(wc.id)
    return { shown, timerRan: answers.some((answer) => answer?.timerRan) }
  }

  async function takePicture({ wc, ...place }) {
    const layer = { id: wc.id, ...place }
    if (!outdated.delete(wc.id)) return layer
    const crop = crops.get(wc.id)?.viewport
    const clip = crop && { ...crop, x: crop.x / scale, y: crop.y / scale }
    const { data } = await send(wc, 'Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, clip })
    return { ...layer, png: Buffer.from(data, 'base64') }
  }

  // The app looks at a page's top edge a moment after it has painted, to give the bar above it the same colour.
  const aPaneBarHasNoColour = () => browser.cur.layout.views.some(({ id, bar }) => bar && !browser.live.get(id)?.barColor)

  const viewAt = ({ x, y }) => viewsFromTheBottomUp().findLast(({ left, top, width, height }) => x >= left && y >= top && x < left + width && y < top + height)

  async function dragTo({ wc }, { x, y }, letGo) {
    const tell = (target, type) => send(target, 'Input.dispatchDragEvent', { type, x, y, data: dragged.data })
    if (dragged.over !== wc) {
      // Cancelling at the source ends the whole drag, so it only hears of the end.
      if (dragged.over && dragged.over !== dragged.source && !dragged.over.isDestroyed()) await tell(dragged.over, 'dragCancel')
      dragged.over = wc
      await tell(wc, 'dragEnter')
    }
    await tell(wc, letGo ? 'drop' : 'dragOver')
    if (!letGo) return
    if (dragged.source !== wc) await tell(dragged.source, 'dragCancel')
    dragged = undefined
  }

  globalThis.camera = {
    async open() {
      await tableOpen
      app.on('web-contents-created', (_event, wc) => setImmediate(() => wc.isDestroyed() || void holdOnce(wc).catch(() => {})))
      browser.onBattery = false
      // Nothing here has the real keyboard or needs the screen: other windows may come and go in front of it.
      main.win.isFocused = () => true
      main.win.removeAllListeners('blur')
      main.overlay.webContents.removeAllListeners('blur')
      main.size = () => size
      // macOS draws them itself, so no picture of a view has them.
      if (process.platform === 'darwin') main.setTrafficLights = (visible, at) => void (trafficLights = visible ? at : undefined)
      browser.relayoutAll()
      await Promise.all([main.overlay.webContents, ...viewsFromTheBottomUp().map(({ wc }) => wc)].map(holdOnce))
      browser.emitAll()
    },
    async settle() {
      const started = Date.now()
      let last
      let quietSince = started
      while (Date.now() - quietSince < QUIET_MS) {
        if (Date.now() - started > GIVE_UP_MS) throw new Error(`a page still loads or changes after ${GIVE_UP_MS / 1000} s: ${last}`)
        await sleep(20)
        const shown = viewsFromTheBottomUp()
        await Promise.all(shown.map(async (view) => (await holdOnce(view.wc), await fit(view))))
        const now = JSON.stringify([
          aPaneBarHasNoColour(),
          shown.map(({ wc, left, top, width, height }) => [wc.id, left, top, width, height]),
          await Promise.all(shown.map(({ wc }) => inPage(wc, 'globalThis.filmed ? [filmed.changes(), filmed.isLoading()] : [0, true]')))
        ])
        if (now === last && !now.includes('true')) continue
        last = now
        quietSince = Date.now()
      }
    },
    expectSlowPages: (slow) => void (pagesMayBeSlow = slow),
    keep: () => table.webContents.send('keep'),
    async advance(seconds) {
      const { shown, timerRan } = await moveEverythingTo(seconds)
      if (!timerRan) return shown
      // A view can go away with what its timer did, and a picture of one that is gone never comes.
      await globalThis.camera.settle()
      return (await moveEverythingTo(seconds)).shown
    },
    async shoot({ seconds, pointer, shareOfKept, onFilm, everyViewAnew }) {
      const shown = await globalThis.camera.advance(seconds)
      if (everyViewAnew) for (const { wc } of shown) outdated.add(wc.id)
      const layers = await Promise.all(shown.map(takePicture))
      const kind = { hand: 'hand', pointer: 'arrow', text: 'beam', crosshair: 'cross' }[pointer && pointerKinds.get(viewAt(pointer)?.wc.id)] ?? 'arrow'
      const carried = dragged && { x: pointer.x - dragged.across, y: pointer.y - dragged.down, width: dragged.width, height: dragged.height }
      table.webContents.send('frame', { layers, trafficLights, carried, pointer: pointer && { ...pointer, kind: dragged ? 'arrow' : kind }, shareOfKept, onFilm })
    },
    async mouse(type, point) {
      const view = viewAt(point)
      if (dragged) return dragTo(view, { x: point.x - view.left, y: point.y - view.top }, type === 'mouseUp')
      if (type === 'mouseMove' && hoveredView && hoveredView !== view.wc && !hoveredView.isDestroyed()) hoveredView.sendInputEvent({ type: 'mouseLeave', x: 0, y: 0 })
      hoveredView = view.wc
      view.wc.sendInputEvent({ type, x: Math.round(point.x - view.left), y: Math.round(point.y - view.top), button: 'left', clickCount: 1 })
      await inPage(view.wc, 'filmed.nextFrame().then(filmed.nextFrame)').catch(() => {})
    },
    async grab(point) {
      const { wc, left, top } = viewAt(point)
      const [x, y] = [Math.round(point.x - left), Math.round(point.y - top)]
      const piece = await inPage(wc, `(() => {
        const element = document.elementFromPoint(${x}, ${y})?.closest('[draggable=true]')
        if (!element) return
        const { x: left, y: top, width, height } = element.getBoundingClientRect()
        return { left, top, width, height, radius: parseFloat(getComputedStyle(element).borderRadius) || 0 }
      })()`)
      if (!piece) throw new Error(`nothing can be dragged at ${point.x}, ${point.y}`)
      table.webContents.send('carry', wc.id, piece)
      await send(wc, 'Input.setInterceptDrags', { enabled: true })
      const started = new Promise((resolve) => wc.debugger.on('message', (_event, method, { data }) => method === 'Input.dragIntercepted' && resolve(data)))
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
      // Chromium starts a drag once the pointer has gone a few pixels.
      for (const gone of [2, 5, 9]) {
        await sleep(30)
        wc.sendInputEvent({ type: 'mouseMove', x: x + gone, y, button: 'left', modifiers: ['leftButtonDown'] })
      }
      dragged = { ...piece, across: x - piece.left, down: y - piece.top, source: wc, data: await started }
    },
    key(keyCode, modifiers = []) {
      const target = main.overlayWantsKeyboard ? main.overlay.webContents : (browser.activeTab()?.wc ?? main.ui)
      const character = keyCode.length === 1 && !modifiers.some((modifier) => modifier !== 'shift')
      target.sendInputEvent({ type: 'keyDown', keyCode: keyCode === ' ' ? 'Space' : keyCode, modifiers })
      if (character) target.sendInputEvent({ type: 'char', keyCode, modifiers })
      target.sendInputEvent({ type: 'keyUp', keyCode: keyCode === ' ' ? 'Space' : keyCode, modifiers })
    },
    async find(selector, text) {
      const look = `(() => {
        const found = [...document.querySelectorAll(${inCode(selector)})].find((element) => element.checkVisibility() && element.textContent.includes(${inCode(text ?? '')}))
        if (!found) return
        const { x, y, width, height } = found.getBoundingClientRect()
        return { x, y, width, height }
      })()`
      for (const { wc, left, top } of viewsFromTheBottomUp().reverse()) {
        const rect = await inPage(wc, look)
        if (rect) return { x: left + rect.x + rect.width / 2, y: top + rect.y + rect.height / 2, left: left + rect.x, top: top + rect.y, width: rect.width, height: rect.height }
      }
    },
    placeOverFilmedWindow(win, { x, y, width, height }) {
      const mainAt = main.win.getContentBounds()
      const wanted = { x: mainAt.x + x, y: mainAt.y + y, width, height }
      win.setBounds(wanted)
      // Windows can make the inside of a window without a frame a few points larger than was asked.
      const inside = win.getContentBounds()
      win.setBounds(Object.fromEntries(Object.entries(wanted).map(([side, length]) => [side, 2 * length - inside[side]])))
    },
    atTable: (code) => table.webContents.executeJavaScript(code)
  }
  return globalThis.camera.open()
}
