import type { WebContents } from 'electron'
import { IPC, TOAST_MS } from '../../shared/ipc'

/** Sends toasts, and remembers each screen's last one for a screen that starts listening after it was sent. */
export class Toasts {
  private readonly sent = new WeakMap<WebContents, { text: string; at: number }>()

  send(screen: WebContents, text: string): void {
    if (screen.isDestroyed()) return
    this.sent.set(screen, { text, at: Date.now() })
    screen.send(IPC.toast, text)
  }

  /** The toast `screen` would still be showing, had it been listening. */
  showing(screen: WebContents): string | undefined {
    const last = this.sent.get(screen)
    return last && Date.now() - last.at < TOAST_MS ? last.text : undefined
  }
}
