// Runs in every page YARC shows, sent there as source text: it can use nothing from outside itself.
export function holdPage(clockStart) {
  if (globalThis.filmed) return
  const SHORT_TIMER_MS = 400
  const RealDate = Date
  const realTimeout = setTimeout.bind(globalThis)
  const realFrame = requestAnimationFrame.bind(globalThis)
  const realClear = clearTimeout.bind(globalThis)
  const waiting = new Map()
  const drawnByPage = new Map()
  const startOf = new WeakMap()
  const sources = new Map()
  const drawings = new Map()
  let time = 0
  let changes = 0
  let changesOnFilm = -1
  let loadingDrawings = 0
  let hovered

  globalThis.Date = class Date extends RealDate {
    constructor(...given) {
      super(...(given.length ? given : [Date.now()]))
    }
    static now = () => clockStart + time * 1000
  }
  globalThis.setTimeout = (run, delay = 0, ...given) => {
    const id = realTimeout(delay < SHORT_TIMER_MS ? run : () => {}, delay, ...given)
    if (delay >= SHORT_TIMER_MS) waiting.set(id, { due: time + delay / 1000, run: () => run(...given) })
    return id
  }
  globalThis.setInterval = (run, delay = 0, ...given) => {
    const id = realTimeout(() => {}, 0)
    waiting.set(id, { due: time + delay / 1000, every: Math.max(delay, 4) / 1000, run: () => run(...given) })
    return id
  }
  globalThis.clearTimeout = globalThis.clearInterval = (id) => {
    waiting.delete(id)
    realClear(id)
  }
  const isWebPage = !location.protocol.startsWith('yarc')
  if (isWebPage) {
    performance.now = () => time * 1000
    globalThis.requestAnimationFrame = (run) => {
      const id = realTimeout(() => {}, 0)
      drawnByPage.set(id, run)
      return id
    }
    globalThis.cancelAnimationFrame = (id) => drawnByPage.delete(id)
  }

  const styles = new CSSStyleSheet()
  styles.replaceSync(`
    @keyframes filmed-caret { 50% { caret-color: transparent } }
    :is(input, textarea, [contenteditable]) { caret-animation: manual }
    :is(input, textarea, [contenteditable]):focus { animation: filmed-caret 1.06s steps(1) infinite }
    img[data-filmed] { visibility: hidden !important }`)
  const drawingStyles = new CSSStyleSheet()
  drawingStyles.replaceSync(':host { position: absolute; display: block } svg { display: block; width: 100%; height: 100% }')

  const changed = () => void changes++
  const watch = () => {
    document.adoptedStyleSheets.push(styles)
    new MutationObserver(changed).observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
    for (const event of ['scroll', 'load', 'input', 'focusin', 'focusout', 'selectionchange', 'toggle']) document.addEventListener(event, changed, true)
    document.addEventListener('input', () => {
      for (const animation of document.activeElement?.getAnimations() ?? []) if (animation.animationName === 'filmed-caret') startOf.set(animation, time)
    })
  }
  if (document.documentElement) watch()
  else new MutationObserver((_, observer) => document.documentElement && (observer.disconnect(), watch())).observe(document, { childList: true })

  // An animated drawing in an <img> runs on a clock of its own; the same drawing inside the page can be held.
  async function drawInPage(image) {
    const { src } = image
    drawings.get(image)?.remove()
    drawings.set(image, undefined)
    if (!sources.has(src)) sources.set(src, fetch(src).then((response) => response.text(), () => ''))
    loadingDrawings++
    const source = await sources.get(src).finally(() => loadingDrawings--)
    if (!source.includes('@keyframes') || !image.isConnected || image.src !== src) return
    const drawing = document.createElement('filmed-drawing')
    const root = drawing.attachShadow({ mode: 'open' })
    root.adoptedStyleSheets = [drawingStyles]
    root.innerHTML = source
    drawing.source = src
    image.dataset.filmed = ''
    image.after(drawing)
    drawings.set(image, drawing)
  }

  async function placeDrawings() {
    for (const [image, drawing] of drawings) {
      if (image.isConnected) continue
      drawing?.remove()
      drawings.delete(image)
    }
    const isNew = (image) => image.src.endsWith('.svg') && (!drawings.has(image) || (drawings.get(image)?.source ?? image.src) !== image.src)
    await Promise.all([...document.images].filter(isNew).map(drawInPage))
    for (const [image, drawing] of drawings) {
      if (!drawing) continue
      const { left, top, width, height, opacity, scale, transformOrigin } = getComputedStyle(image)
      Object.assign(drawing.style, { left, top, width, height, opacity, scale, transformOrigin })
    }
  }

  const isStepped = (easing) => /^steps\((?!1\b)|^steps\(1[0-9]/.test(easing)

  // YARC draws some slow motion in steps (`steps(24)`) only to save power.
  function glide({ effect, animationName }) {
    if (animationName === 'filmed-caret') return
    if (isStepped(effect.getTiming().easing)) effect.updateTiming({ easing: 'linear' })
    const keyframes = effect.getKeyframes()
    const drawnFrameByFrame = keyframes.length > 10
    if (keyframes.some(({ easing }) => isStepped(easing) || (drawnFrameByFrame && easing.startsWith('steps')))) {
      effect.setKeyframes(keyframes.map((keyframe) => ({ ...keyframe, easing: 'linear' })))
    }
  }

  const everyAnimation = () => [document, ...[...drawings.values()].filter(Boolean).map((drawing) => drawing.shadowRoot)].flatMap((root) => root.getAnimations())
  // A view that was just put away draws no more frames.
  const nextFrame = () => new Promise((resolve) => (realFrame(resolve), realTimeout(resolve, 100)))

  function runTimers() {
    let anyRan = false
    for (const [id, timer] of [...waiting]) {
      if (timer.due > time || !waiting.has(id)) continue
      if (timer.every) timer.due += timer.every * (1 + Math.floor((time - timer.due) / timer.every))
      else waiting.delete(id)
      timer.run()
      anyRan = true
    }
    const frames = [...drawnByPage.values()]
    drawnByPage.clear()
    for (const run of frames) run(time * 1000)
    globalThis.filmTime?.(time)
    return anyRan
  }

  globalThis.filmed = {
    async step(seconds) {
      time = seconds
      const timerRan = runTimers()
      await placeDrawings()
      let moving = !!globalThis.filmTime || !!document.querySelector('canvas, video')
      let ended = false
      for (const animation of everyAnimation()) {
        if (animation.playState !== 'running' || !(animation.timeline instanceof DocumentTimeline)) continue
        if (!startOf.has(animation)) {
          startOf.set(animation, time - (animation.currentTime ?? 0) / 1000)
          glide(animation)
        }
        animation.currentTime = (time - startOf.get(animation)) * 1000
        moving = true
        ended ||= animation.playState === 'finished'
      }
      // The browser sends transitionend in the frame after the last one.
      if (ended) await nextFrame().then(nextFrame)
      const underPointer = [...document.querySelectorAll(':hover')].at(-1)
      const looksNew = moving || changes !== changesOnFilm || underPointer !== hovered
      changesOnFilm = changes
      hovered = underPointer
      return { looksNew, timerRan }
    },
    nextFrame,
    changes: () => changes,
    isLoading: () =>
      document.readyState !== 'complete' ||
      document.fonts.status !== 'loaded' ||
      loadingDrawings > 0 ||
      [...document.images].some((image) => !image.complete && image.loading !== 'lazy')
  }
}
