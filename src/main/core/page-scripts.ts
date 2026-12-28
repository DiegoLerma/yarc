// Everything YARC runs inside a web page. In isolated worlds: the page's scripts can't see or replace them, though they share the DOM.
import type { WebContents, WebFrameMain } from 'electron'
import type { FloatProgress } from '../../shared/ipc'
import { PRACTICE_EVENT, PRACTICE_VIEW, type PracticeView } from '../../shared/practice'
import type { Reader, ReaderLight, ReaderLook } from '../../shared/reader'
import type { TypedText } from './typed-text'
import { isPracticeUrl } from './ui-origin'

const PICK_WORLD = 1847
const SCROLL_WORLD = 1848
/** Also of the scripts for video and sound: what plays in the reader is closed to every other world. */
const READER_WORLD = 1849
type MediaScripts = typeof import('./media-scripts')

export interface VideoSize {
  width: number
  height: number
}

// Chromium wants a user gesture for play() and unmuting. Only for what someone pressed: with one, the page itself can open windows.
async function runOnMedia<T>(wc: WebContents, choose: (scripts: MediaScripts) => string, userGesture = false): Promise<T | null> {
  const code = choose(await import('./media-scripts'))
  if (wc.isDestroyed()) return null
  return wc.executeJavaScriptInIsolatedWorld(READER_WORLD, [{ code }], userGesture).then(
    (result) => (result ?? null) as T | null,
    () => null
  )
}

export interface SaidSong {
  title: string
  artist: string
  artworkUrl: string
}

export const songOnPage = (wc: WebContents) => runOnMedia<SaidSong>(wc, ({ SONG }) => SONG)

/** Resolves to the key removeInsertedCSS takes. */
export const styleFloatingVideo = async (wc: WebContents): Promise<string> => wc.insertCSS((await import('./media-scripts')).FLOAT_CSS, { cssOrigin: 'user' })
export const probeMedia = (wc: WebContents) => runOnMedia<VideoSize | 'audio'>(wc, ({ PROBE }) => PROBE)
export const liftVideo = (wc: WebContents) => runOnMedia<VideoSize>(wc, ({ LIFT }) => LIFT)
export const lowerVideo = (wc: WebContents) => runOnMedia<void>(wc, ({ LOWER }) => LOWER)
export const toggleMedia = (wc: WebContents) => runOnMedia<void>(wc, ({ TOGGLE }) => TOGGLE, true)
export const pauseMedia = (wc: WebContents) => runOnMedia<void>(wc, ({ PAUSE }) => PAUSE)
export const unmuteMedia = (wc: WebContents) => runOnMedia<void>(wc, ({ UNMUTE }) => UNMUTE, true)
export const skipMedia = (wc: WebContents, seconds: number) => runOnMedia<void>(wc, ({ skipBy }) => skipBy(seconds))
export const seekMedia = (wc: WebContents, time: number) => runOnMedia<void>(wc, ({ seekTo }) => seekTo(time))
export const mediaProgress = (wc: WebContents) => runOnMedia<FloatProgress>(wc, ({ PROGRESS }) => PROGRESS)

/** Whether the site answered with no page at all. Not the size alone: a service worker's answer has none. */
export const sentNothing = (wc: WebContents): Promise<boolean> =>
  wc.executeJavaScriptInIsolatedWorld(PICK_WORLD, [{ code: "performance.getEntriesByType('navigation')[0]?.decodedBodySize === 0 && !document.body?.hasChildNodes()" }])

// Both async, because Electron throws at once for a page or frame whose process is gone.
async function askEveryFrame<T>(wc: WebContents, code: string): Promise<(T | undefined)[]> {
  const ask = async (frame: WebFrameMain) => (await frame.executeJavaScript(code)) as T
  return Promise.all(wc.mainFrame.framesInSubtree.map((frame) => ask(frame).catch(() => undefined)))
}

// Electron offers a frame no isolated world, so a page can fake this answer: it may only decide about that page itself.
export async function typedTextIn(wc: WebContents): Promise<TypedText> {
  const { FIND_TYPED_TEXT } = await import('./typed-text')
  const answers = await askEveryFrame<TypedText>(wc, FIND_TYPED_TEXT)
  return { text: answers.some((typed) => typed?.text), password: answers.some((typed) => typed?.password) }
}

async function askReader<T>(wc: WebContents, script: (scripts: typeof import('./reader-scripts')) => string | Promise<string>): Promise<T> {
  const code = await script(await import('./reader-scripts'))
  return wc.executeJavaScriptInIsolatedWorld(READER_WORLD, [{ code }]) as Promise<T>
}

export const lookForReader = (wc: WebContents) => askReader<Reader | null>(wc, (scripts) => scripts.LOOK_FOR_READER)

export async function openReader(wc: WebContents, look: ReaderLook, light: ReaderLight, still: boolean): Promise<boolean> {
  const { PAGE_WHILE_READING } = await import('./reader-style')
  await wc.insertCSS(PAGE_WHILE_READING, { cssOrigin: 'user' })
  return askReader(wc, (scripts) => scripts.openingReader(look, light, still))
}

/** Electron never settles this when the page goes away. */
export const readerChange = (wc: WebContents) => askReader<ReaderLook | null>(wc, (scripts) => scripts.READER_CHANGE)
export const lightReader = (wc: WebContents, light: ReaderLight) => askReader<void>(wc, (scripts) => scripts.lightingReader(light))
export const closeReader = (wc: WebContents) => askReader<void>(wc, (scripts) => scripts.CLOSE_READER)

async function runInEveryFrame(wc: WebContents, choose: (scripts: MediaScripts) => string): Promise<void> {
  await askEveryFrame(wc, choose(await import('./media-scripts'))).catch(() => {})
}

export const leaveFullScreen = (wc: WebContents) => runInEveryFrame(wc, (scripts) => scripts.LEAVE_FULL_SCREEN)
export const leavePictureInPicture = (wc: WebContents) => runInEveryFrame(wc, (scripts) => scripts.LEAVE_PICTURE_IN_PICTURE)
export const holdMedia = (wc: WebContents) => runInEveryFrame(wc, (scripts) => scripts.HOLD_MEDIA)
export const playHeldMedia = (wc: WebContents) => runInEveryFrame(wc, (scripts) => scripts.PLAY_HELD_MEDIA)

/** In the frame itself, or with the reader open in the whole page: Electron offers a frame no isolated world, and has a page wait until it has loaded. */
async function runOnClickedMedia(clickedIn: WebFrameMain | WebContents, choose: (scripts: MediaScripts) => string, userGesture = false): Promise<unknown> {
  if ('mainFrame' in clickedIn) return runOnMedia(clickedIn, choose, userGesture)
  return clickedIn.executeJavaScript(choose(await import('./media-scripts')), userGesture).catch(() => undefined)
}

export const markClickedMedia = (clickedIn: WebFrameMain | WebContents, byKeyboard: boolean) => runOnClickedMedia(clickedIn, ({ markClicked }) => markClicked(byKeyboard))

/** With a user gesture, which play() and picture in picture need. */
export const changeClickedMedia = (clickedIn: WebFrameMain | WebContents, change: keyof MediaScripts['CHANGES']) => runOnClickedMedia(clickedIn, ({ CHANGES }) => CHANGES[change], true)

export const stopFrames = (wc: WebContents): Promise<unknown> => askEveryFrame(wc, 'if (window !== top) stop()')

export const selectedText = (wc: WebContents): Promise<string> => wc.executeJavaScriptInIsolatedWorld(PICK_WORLD, [{ code: 'getSelection().toString()' }])

export interface PageViewport {
  width: number
  height: number
  x: number
  y: number
}

/** `x` and `y` are the scroll position. */
export const viewportOf = (wc: WebContents): Promise<PageViewport> =>
  wc.executeJavaScriptInIsolatedWorld(PICK_WORLD, [{ code: '({ width: innerWidth, height: innerHeight, x: scrollX, y: scrollY })' }])

/** In the page's CSS pixels. Skips elements too small to be worth a capture or nearly as big as the page; `depth` steps out to ancestors. */
export function elementBoxAt(wc: WebContents, x: number, y: number, depth: number): Promise<{ x: number; y: number; w: number; h: number } | null> {
  const code = `(() => {
      const vw = innerWidth, vh = innerHeight
      const seen = []
      for (let el = document.elementFromPoint(${Number(x)}, ${Number(y)}); el && el !== document.documentElement; el = el.parentElement) {
        const r = el.getBoundingClientRect()
        const left = Math.max(0, r.left), top = Math.max(0, r.top)
        const w = Math.min(vw, r.right) - left, h = Math.min(vh, r.bottom) - top
        if (w < 24 || h < 24 || w * h > vw * vh * 0.85) continue
        const last = seen[seen.length - 1]
        if (last && Math.abs(last.w - w) < 2 && Math.abs(last.h - h) < 2) continue
        seen.push({ x: left, y: top, w, h })
      }
      return seen[Math.min(${Math.max(0, Math.floor(Number(depth) || 0))}, seen.length - 1)] ?? null
    })()`
  return wc.executeJavaScriptInIsolatedWorld(PICK_WORLD, [{ code }])
}

/** The page only draws what's near its viewport, so a crop of the document needs its scroll kept. */
export function holdScrollAt(wc: WebContents, x: number, y: number): Promise<void> {
  const to = `scrollTo(${Number(x)}, ${Number(y)})`
  return wc.executeJavaScriptInIsolatedWorld(SCROLL_WORLD, [{ code: `${to}; addEventListener('scroll', () => ${to}, { passive: true })` }])
}

export interface ZapTarget {
  box: { x: number; y: number; width: number; height: number }
  candidates: { selector: string; count: number }[]
  alike?: { selector: string; count: number }
  label: string
  anchors: { role?: string; tag?: string; text?: string }
}

// Build tools generate class names nobody recognises, so readable names come first.
const ZAP_TARGET = (x: number, y: number, depth: number): string => `(() => {
  const chain = []
  for (let element = document.elementFromPoint(${x}, ${y}); element && element !== document.documentElement && element !== document.body; element = element.parentElement) {
    const rect = element.getBoundingClientRect()
    if (rect.width < 4 || rect.height < 4) continue
    const inner = chain[chain.length - 1]
    if (inner && Math.abs(inner.rect.width - rect.width) < 2 && Math.abs(inner.rect.height - rect.height) < 2) chain.pop()
    chain.push({ element, rect })
  }
  const hit = chain[Math.min(${depth}, chain.length - 1)]
  if (!hit) return null
  const target = hit.element
  const tag = target.localName
  const readable = (name) => /^[a-zA-Z][\\w-]{1,40}$/.test(name) && !/\\d{3,}|[0-9a-f]{6,}|^(css|sc|jsx|svelte|emotion|chakra|mui|tw)-|__[\\w-]{5,}$|^_|[a-z][A-Z][a-z]*[A-Z0-9]{2,}/.test(name)
  const count = (selector) => { try { return document.querySelectorAll(selector).length } catch { return 0 } }
  const quoted = (value) => '"' + value.replace(/["\\\\]/g, '\\\\$&') + '"'
  const named = (element) => {
    const names = []
    if (element.id && readable(element.id)) names.push('#' + CSS.escape(element.id))
    for (const attribute of ['data-testid', 'data-test', 'data-qa', 'aria-label', 'role', 'name']) {
      const value = element.getAttribute(attribute)
      if (value && value.length <= 60 && !/[\\n\\r\\f]/.test(value)) names.push(element.localName + '[' + attribute + '=' + quoted(value) + ']')
    }
    const classes = [...element.classList].filter(readable).slice(0, 3)
    if (classes.length > 1) names.push(element.localName + '.' + classes.map((name) => CSS.escape(name)).join('.'))
    for (const name of classes) names.push(element.localName + '.' + CSS.escape(name))
    return names
  }
  const place = (element) => {
    const twins = [...(element.parentElement?.children ?? [])].filter((sibling) => sibling.localName === element.localName)
    return element.localName + (twins.length > 1 ? ':nth-of-type(' + (twins.indexOf(element) + 1) + ')' : '')
  }
  const path = () => {
    const steps = []
    for (let element = target; element && element !== document.body && steps.length < 6; element = element.parentElement) {
      const known = named(element).find((selector) => count(selector) === 1)
      steps.unshift(known && element !== target ? known : place(element))
      if (known && element !== target) break
    }
    return steps.join(' > ')
  }
  const own = named(target)
  const parents = target.parentElement ? named(target.parentElement).slice(0, 2) : []
  const selectors = [...own, ...parents.flatMap((parent) => own.slice(0, 3).map((selector) => parent + ' > ' + selector)), ...parents.map((parent) => parent + ' > ' + place(target)), path(), tag]
  const candidates = [...new Set(selectors)].map((selector) => ({ selector, count: count(selector) })).filter((candidate) => candidate.count > 0 && target.matches(candidate.selector)).slice(0, 15)
  const alone = candidates.filter((candidate) => candidate.count === 1)
  const shared = candidates.filter((candidate) => candidate.count > 1 && candidate.selector !== tag).sort((one, other) => one.count - other.count)
  const text = (target.getAttribute('aria-label') || target.querySelector('h1, h2, h3, h4, strong, [role="heading"]')?.textContent || target.textContent || '').trim().replace(/\\s+/g, ' ')
  const role = target.getAttribute('role')
  const left = Math.max(0, hit.rect.left), top = Math.max(0, hit.rect.top)
  return {
    box: { x: left, y: top, width: Math.min(innerWidth, hit.rect.right) - left, height: Math.min(innerHeight, hit.rect.bottom) - top },
    candidates: [...alone, ...shared, ...candidates.filter((candidate) => candidate.selector === tag && candidate.count > 1)],
    alike: shared[0],
    label: text.slice(0, 40) || tag,
    anchors: { ...(role ? { role } : {}), tag, ...(text ? { text: text.slice(0, 40) } : {}) }
  }
})()`

export function zapTargetAt(wc: WebContents, x: number, y: number, depth: number): Promise<ZapTarget | null> {
  return wc.executeJavaScriptInIsolatedWorld(PICK_WORLD, [{ code: ZAP_TARGET(Number(x) || 0, Number(y) || 0, Math.max(0, Math.floor(Number(depth) || 0))) }])
}

export const PDF_VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai'

export function findPdfViewer(wc: WebContents, clickedFrame?: WebFrameMain | null): WebFrameMain | undefined {
  if (wc.isCrashed()) return undefined
  // Electron throws for the origin of a frame whose process is gone.
  return [...wc.mainFrame.frames, clickedFrame, clickedFrame?.parent].find((candidate) => candidate && !candidate.isDestroyed() && candidate.origin === PDF_VIEWER) ?? undefined
}

/** Also before its viewer is there. Asked of the frame: Electron has a page wait until it has loaded. */
export const isPdf = async (wc: WebContents): Promise<boolean> => (await wc.mainFrame.executeJavaScript('document.contentType')) === 'application/pdf'

/** Only comes once the page has time for it: one that hangs says nothing. */
export const pageAnswers = async (wc: WebContents): Promise<void> => void (await wc.mainFrame.executeJavaScript('0'))

// Not isolated: the viewer's objects are Chromium's own, and once an Electron update changes them this rejects.
const runInPdfViewer = async (viewer: WebFrameMain, code: string) =>
  viewer.executeJavaScript(`(async () => { const viewer = document.querySelector('pdf-viewer'); ${code} })()`)

export function zoomPdf(viewer: WebFrameMain, delta: 1 | -1 | 0): Promise<number> {
  const zoom = delta ? (delta > 0 ? 'zoomIn' : 'zoomOut') : 'fitToWidth'
  return runInPdfViewer(viewer, `viewer.viewport.${zoom}(); return Math.round(viewer.viewport.getZoom() * 100)`) as Promise<number>
}

// The viewer's page is there a moment before its script is.
export const pdfMayHaveEdits = (viewer: WebFrameMain) =>
  runInPdfViewer(viewer, `return !!customElements.get('pdf-viewer') && !(viewer.hasCommittedEdits_?.() === false && viewer.formFieldFocus_ === 'none')`) as Promise<boolean>

// Two copies at once end the process of a PDF that comes in several blocks, and what was filled in is lost with it.
export const copyPdfWithEdits = (viewer: WebFrameMain) =>
  runInPdfViewer(
    viewer,
    `if (viewer?.loadState_ === 'failed') throw new Error('The PDF didn’t open')
    if (viewer?.loadState_ !== 'success') return 'still opening'
    const copy = async (kind) => {
      const parts = []
      for (let copied = 0, total = 0; !parts.length || copied < total; ) {
        const block = await viewer.currentController.getSaveDataBlock(kind, copied, Math.min(total - copied, 16e6))
        total ||= block.totalFileSize
        if (!block.dataToSave.byteLength) throw new Error('The PDF is cut short')
        copied += block.dataToSave.byteLength
        parts.push(block.dataToSave)
      }
      return new Blob(parts, { type: 'application/pdf' })
    }
    if (viewer.yarcIsCopying) return 'copying already'
    viewer.yarcIsCopying = true
    try {
      const drawnOn = viewer.hasInk2AnnotationEdits_()
      await viewer.maybeCommitActiveTextbox_()
      // The viewer only hears of the field you are still in once it saves.
      if (viewer.formFieldFocus_ !== 'none') await copy('EDITED')
      const kind = drawnOn ? 'ANNOTATION' : viewer.hasEdits_ ? 'EDITED' : 'ORIGINAL'
      const { fileName } = await viewer.currentController.getSuggestedFileName(kind)
      return { name: fileName.replace(/(\\.pdf)?$/i, '.pdf'), url: URL.createObjectURL(await copy(kind)) }
    } finally {
      viewer.yarcIsCopying = false
    }`
  ) as Promise<{ name: string; url: string } | 'copying already' | 'still opening'>

/** The practice page has no preload: this is the only thing YARC says to it, and only while it is the practice page. */
export function tellPracticePage(wc: WebContents, view: PracticeView): void {
  if (wc.isDestroyed() || !isPracticeUrl(wc.getURL())) return
  void wc
    .executeJavaScript(`window.${PRACTICE_VIEW} = ${JSON.stringify(view)}; window.dispatchEvent(new CustomEvent('${PRACTICE_EVENT}', { detail: window.${PRACTICE_VIEW} }))`)
    .catch(() => {})
}

