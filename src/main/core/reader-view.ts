import type { ReaderLight, ReaderLook, TEXT_SIZE } from '../../shared/reader'
import type { ArticleTools } from './reader-article'

export interface OpenReader {
  shadow: ShadowRoot
  close(): void
  light(light: ReaderLight): void
  nextChange(): Promise<ReaderLook | null>
}

export interface ReaderDrawing {
  marker: string
  css: string
  fontInBase64: string
  boat: [shape: string, attributes: Record<string, string>][]
  leastLetters: number
  textSize: typeof TEXT_SIZE
  look: ReaderLook
  light: ReaderLight
  still: boolean
}

export type ReaderWorld = typeof globalThis & { yarcReader?: OpenReader }

/** Runs in the page, as articleTools does. */
export async function openReader({ find, copy }: ArticleTools, { marker, css, fontInBase64, boat, leastLetters, textSize, look, light, still }: ReaderDrawing): Promise<boolean> {
  const world = globalThis as ReaderWorld
  const face = new FontFace('YARC Space Grotesk', Uint8Array.from(atob(fontInBase64), (letter) => letter.charCodeAt(0)), { weight: '700' })
  await face.load().then(() => document.fonts.add(face), () => undefined)
  if (world.yarcReader) return true
  const root = find(leastLetters)
  if (!root) return false
  const article = copy(root)

  const make = <Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className: string, ...children: (Node | string)[]) => {
    const element = document.createElement(tag)
    if (className) element.className = className
    element.append(...children)
    return element
  }
  const button = (label: Node | string, press: () => void, name?: string) => {
    const element = make('button', '', label)
    if (name) element.ariaLabel = name
    element.addEventListener('click', press)
    return element
  }

  for (const table of article.body.querySelectorAll('table')) {
    const wide = make('div', 'wide')
    table.replaceWith(wide)
    wide.append(table)
  }
  const [smaller, larger] = [
    button(make('span', 'small-letter', 'A'), () => change({ size: Math.max(textSize.smallest, look.size - 1) }), 'Smaller text'),
    button(make('span', 'large-letter', 'A'), () => change({ size: Math.min(textSize.largest, look.size + 1) }), 'Larger text')
  ]
  const [serif, sans] = [button('Serif', () => change({ sans: false })), button('Sans', () => change({ sans: true }))]
  const timeLeft = make('span', 'time-left')
  const bar = make('div', 'bar', smaller, larger, make('i', ''), serif, sans, make('i', ''), timeLeft, button('Done', () => close()))
  bar.role = 'toolbar'
  bar.ariaLabel = 'Reading'

  const end = make('div', 'end')
  end.ariaHidden = 'true'
  const [picture, ...shapes] = boat.map(([shape, attributes]) => {
    const drawn = document.createElementNS('http://www.w3.org/2000/svg', shape)
    for (const [name, value] of Object.entries(attributes)) drawn.setAttribute(name, value)
    return drawn
  })
  picture!.append(...shapes)
  end.append(picture!)

  const fact = (words = '', className = '') => (words ? make('span', className, make('bdi', '', words), ' · ') : '')
  const line = make('p', 'line', fact(article.author), fact(article.date, 'date'), make('bdi', '', `${article.minutes} min read`))
  const text = make('article', '', make('p', 'site', make('bdi', '', article.site)), make('h1', '', article.title), line, make('div', 'body', article.body), end)
  text.lang = article.language
  text.dir = article.direction
  const scroller = make('div', still ? 'scroller still' : 'scroller', make('div', 'progress'), make('main', '', text), bar)
  scroller.tabIndex = -1

  const host = make('div', '')
  const shadow = host.attachShadow({ mode: 'closed' })
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(css)
  shadow.adoptedStyleSheets = [sheet]
  shadow.append(scroller)
  const dialog = make('dialog', '', host)
  dialog.setAttribute(marker, '')
  dialog.ariaLabel = article.title

  let waiting: ((change: ReaderLook | null) => void) | undefined
  let news: ReaderLook | null | undefined
  const tell = (change: ReaderLook | null) => {
    if (waiting) waiting(change)
    else news = change
    waiting = undefined
  }
  const nextChange = async () => {
    const missed = news
    news = undefined
    return missed === undefined ? new Promise<ReaderLook | null>((resolve) => (waiting = resolve)) : missed
  }

  const showLook = () => {
    scroller.style.setProperty('--size', `${look.size}px`)
    scroller.classList.toggle('sans', look.sans)
    serif.ariaPressed = String(!look.sans)
    sans.ariaPressed = String(look.sans)
    smaller.ariaDisabled = String(look.size <= textSize.smallest)
    larger.ariaDisabled = String(look.size >= textSize.largest)
  }
  const change = (changed: Partial<ReaderLook>) => {
    const stay = placeAt('copy')
    const before = stay?.copy.getBoundingClientRect().top ?? 0
    look = { ...look, ...changed }
    showLook()
    if (stay) scroller.scrollTop += stay.copy.getBoundingClientRect().top - before
    tell(look)
  }
  const showLight = ({ space, sky, horizon, dark }: ReaderLight) => {
    for (const [name, value] of Object.entries({ '--space': space, '--scene-sky': sky, '--scene-horizon': horizon })) scroller.style.setProperty(name, value)
    scroller.classList.toggle('dark', dark)
  }
  const showTimeLeft = () => {
    const ahead = scroller.scrollHeight - scroller.clientHeight
    const left = ahead > 1 ? Math.ceil(article.minutes * (1 - scroller.scrollTop / ahead) - 0.05) : 0
    timeLeft.textContent = left > 0 ? `${left} min left` : 'Finished'
  }

  // What Chromium says of a file whose server only sends it whole: it can go back to its start and nowhere else.
  const canOnlyStartOver = ({ seekable }: HTMLMediaElement) => seekable.length > 0 && !seekable.end(0)
  const goOnPlayingIn = (side: 'source' | 'copy') => {
    for (const { source, copy } of article.places) {
      if (!(source instanceof HTMLMediaElement && copy instanceof HTMLMediaElement) || copy.src !== source.currentSrc || !source.isConnected || canOnlyStartOver(source)) continue
      const [before, after] = side === 'copy' ? [source, copy] : [copy, source]
      const { currentTime, volume, muted, playbackRate, loop, paused } = before
      before.pause()
      Object.assign(after, { volume, muted, playbackRate, loop })
      // Chromium takes a film's poster away when it is moved, even to where it was.
      if (after.currentTime !== currentTime) after.currentTime = currentTime
      if (!paused) after.play().catch(() => undefined)
    }
  }
  // On many sites a film stays on the screen while the page scrolls.
  const placesInText = article.places.filter(({ copy }) => !copy.matches('video, audio, :has(video, audio)'))
  const placeAt = (side: 'source' | 'copy') => placesInText.find((place) => place[side].isConnected && place[side].getBoundingClientRect().bottom > innerHeight / 2)
  const goTo = (element?: Element) => element?.scrollIntoView({ block: 'center', behavior: 'instant' })

  let address = location.href
  const closeOnAnotherPage = ({ navigationType }: NavigationCurrentEntryChangeEvent) => {
    const isSamePage = location.href === address || (navigationType === 'replace' && location.pathname === new URL(address).pathname)
    if (!isSamePage) return close()
    address = location.href
  }
  const closeWhenTouched = () => {
    const isUntouched = dialog.parentNode === document.documentElement && dialog.childNodes.length === 1 && dialog.firstChild === host
    if (!isUntouched) close()
  }
  const watch = new MutationObserver(closeWhenTouched)
  // Select All starts at the page, which can't be selected behind the reader.
  const selectArticle = (event: Event) => {
    if (dialog.contains(event.target as Node)) return
    event.preventDefault()
    getSelection()?.selectAllChildren(text)
  }
  const stayOnTop = ({ target }: Event) => {
    if (target === dialog || !(target instanceof HTMLDialogElement) || !target.matches(':modal')) return
    const reached = scroller.scrollTop
    dialog.close()
    dialog.showModal()
    scroller.scrollTop = reached
    scroller.focus()
  }
  const close = () => {
    if (world.yarcReader !== reader) return
    world.yarcReader = undefined
    watch.disconnect()
    navigation.removeEventListener('currententrychange', closeOnAnotherPage)
    document.removeEventListener('toggle', stayOnTop, true)
    document.removeEventListener('selectstart', selectArticle, true)
    const reached = scroller.scrollTop !== openedAt ? placeAt('copy')?.source : undefined
    goOnPlayingIn('source')
    // Its window would stay, with a video that is on no page.
    if (shadow.pictureInPictureElement) void document.exitPictureInPicture()
    dialog.close()
    dialog.remove()
    goTo(reached)
    tell(null)
  }
  const reader: OpenReader = { shadow, close, light: showLight, nextChange }

  text.addEventListener('click', (event) => {
    const link = (event.target as Element).closest('a')
    if (!link?.hash || link.href.split('#')[0] !== location.href.split('#')[0]) return
    event.preventDefault()
    shadow.getElementById(decodeURIComponent(link.hash.slice(1)))?.scrollIntoView({ block: 'center' })
  })
  scroller.addEventListener('scroll', showTimeLeft, { passive: true })
  // The page would act on them: its own shortcuts, no right-click, a line added to what you copy.
  for (const type of ['keydown', 'keyup', 'keypress', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'click', 'contextmenu', 'wheel', 'touchstart', 'touchmove', 'copy', 'selectstart']) {
    dialog.addEventListener(type, (event) => event.stopPropagation())
  }
  dialog.addEventListener('close', () => dialog.open || close())
  document.addEventListener('toggle', stayOnTop, true)
  document.addEventListener('selectstart', selectArticle, true)
  navigation.addEventListener('currententrychange', closeOnAnotherPage)

  const hasBegun = (placesInText[0]?.source.getBoundingClientRect().top ?? 0) < -innerHeight / 2
  const reachedInPage = hasBegun ? placeAt('source')?.copy : undefined
  showLook()
  showLight(light)
  document.documentElement.append(dialog)
  dialog.showModal()
  for (const target of [document, document.documentElement, dialog]) watch.observe(target, { childList: true })
  goOnPlayingIn('copy')
  goTo(reachedInPage)
  const openedAt = scroller.scrollTop
  scroller.focus({ preventScroll: true })
  showTimeLeft()
  world.yarcReader = reader
  return true
}
