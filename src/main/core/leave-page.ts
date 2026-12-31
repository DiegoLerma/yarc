// Chromium wants to know at once whether a page may be left. It is told yes, and the first request for the next page waits for the real answer.
import type { BrowserWindow, OnBeforeRequestListenerDetails, Session, WebContents } from 'electron'
import { skipServiceWorker } from './page-devtools'

/** Time to close a page that keeps trying to leave. */
const QUIET_AFTER_ANSWER_MS = 2000

type AskToLeave = (page: WebContents) => Promise<boolean>

const askersBySession = new WeakMap<Session, AskToLeave>()
const questionsToAsk = new WeakMap<WebContents, () => Promise<boolean>>()

export function askToLeaveWith(session: Session, ask: AskToLeave): void {
  askersBySession.set(session, ask)
}

export function letPageAskToStay(page: WebContents, popup?: BrowserWindow): void {
  let asking = false
  let answeredAt = -Infinity
  let leaves = false
  let windowIsClosing = false
  let endSkipping: (() => void) | undefined

  const ask = async (): Promise<boolean> => {
    asking = true
    leaves = (await askersBySession.get(page.session)?.(page)) ?? false
    asking = false
    answeredAt = performance.now()
    return leaves
  }

  const navigationEnded = (): void => {
    questionsToAsk.delete(page)
    endSkipping?.()
    endSkipping = undefined
  }

  popup?.on('close', () => (windowIsClosing = true))
  page.on('did-navigate', () => {
    navigationEnded()
    answeredAt = -Infinity
  })
  // Also without a new page: Stay, a download, or a link that opened in another tab instead.
  page.on('did-stop-loading', navigationEnded)
  page.on('will-prevent-unload', (event) => {
    const closesWindow = windowIsClosing
    windowIsClosing = false
    const answeredJustNow = performance.now() - answeredAt < QUIET_AFTER_ANSWER_MS
    if (asking || (answeredJustNow && !leaves)) return
    if (!answeredJustNow && closesWindow) return void ask().then((yes) => yes && popup?.destroy())
    event.preventDefault()
    if (answeredJustNow) return
    const userAgent = page.getUserAgent()
    let answer: Promise<boolean> | undefined
    questionsToAsk.set(page, () => (answer ??= ask().then((yes) => yes || stay(page, userAgent))))
    // A page its site's worker has at hand would come without a request to hold.
    endSkipping ??= skipServiceWorker(page)
  })
}

export async function mayLeaveFor({ webContents: page, resourceType }: OnBeforeRequestListenerDetails): Promise<boolean> {
  const ask = page && /^(main|sub)Frame$/.test(resourceType) && questionsToAsk.get(page)
  return ask ? ask() : true
}

function stay(page: WebContents, userAgent: string): false {
  if (page.isDestroyed()) return false
  // Refusing only the request would put an error page over this one.
  page.stop()
  // The next page's was set when the navigation started.
  if (page.getUserAgent() !== userAgent) page.setUserAgent(userAgent)
  return false
}
