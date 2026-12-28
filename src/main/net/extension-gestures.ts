import { app, type Session } from 'electron'
import { extensionIdOf } from './extension-debugger-policy'

export const USER_GESTURE_MS = 5_000
const PRESSES = new Set(['mouseDown', 'keyDown', 'rawKeyDown', 'touchEnd'])

const bySession = new WeakMap<Session, ExtensionGestures>()
let watching = false

function watchExtensionPages(): void {
  if (watching) return
  watching = true
  app.on('web-contents-created', (_event, wc) => {
    const gestures = bySession.get(wc.session)
    if (!gestures) return
    let listening = false
    const maybeAttach = (): void => {
      if (listening || wc.isDestroyed() || !extensionIdOf(wc.getURL())) return
      listening = true
      wc.on('input-event', (_inputEvent, input) => {
        const pressed = PRESSES.has(input.type) && !input.modifiers?.includes('isautorepeat')
        const extensionId = pressed && !wc.isDestroyed() && extensionIdOf(wc.getURL())
        if (extensionId) gestures.record(extensionId)
      })
    }
    maybeAttach()
    wc.on('did-navigate', maybeAttach)
  })
}

/** When the user last clicked or typed in an extension: its pages, its button, its context menu items. */
export class ExtensionGestures {
  private readonly last = new Map<string, number>()
  private readonly spentOnQuestion = new Map<string, number>()

  constructor(session: Session) {
    bySession.set(session, this)
    watchExtensionPages()
  }

  record(extensionId: string): void {
    this.last.set(extensionId, Date.now())
  }

  latestAt(extensionId: string): number {
    return this.last.get(extensionId) ?? 0
  }

  /** Whether there was one just now; each allows one question. */
  spendOnQuestion(extensionId: string): boolean {
    const latest = this.latestAt(extensionId)
    const unspent = Date.now() - latest < USER_GESTURE_MS && latest !== this.spentOnQuestion.get(extensionId)
    this.spentOnQuestion.set(extensionId, latest)
    return unspent
  }

  forget(extensionId: string): void {
    this.last.delete(extensionId)
  }
}
