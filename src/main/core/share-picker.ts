import { desktopCapturer, webContents, type DesktopCapturerSource, type DisplayMediaRequestHandlerHandlerRequest, type Session, type Streams, type WebContents } from 'electron'
import { siteName } from '../../shared/permissions'
import type { OverlayMode } from '../../shared/types'
import { newId } from './store'

const hasSystemAudioCapture = process.platform === 'win32'

type Reply = (streams: Streams | null) => void
type PickerMode = Extract<OverlayMode, { kind: 'share-picker' }>
const SHARE_VETO_MS = 60 * 60_000

export class SharePicker {
  private pending: { id: string; sources: Map<string, DesktopCapturerSource>; audio: boolean; page: WebContents | undefined; reply: Reply } | undefined
  private sharingPages = new Map<number, number>()
  private watched = new WeakSet<WebContents>()

  constructor(private show: (mode: PickerMode, page: WebContents | undefined) => void) {}

  isSharing(wcId: number, now = Date.now(), keepAlive = false): boolean {
    const sharedAt = this.sharingPages.get(wcId)
    if (sharedAt === undefined) return false
    if (keepAlive) {
      this.sharingPages.set(wcId, now)
      return true
    }
    if (now - sharedAt < SHARE_VETO_MS) return true
    this.sharingPages.delete(wcId)
    return false
  }

  answerFor(session: Session): void {
    // Not macOS's own picker (useSystemPicker) until Electron 46: Electron 45 shows it again whenever a page restarts the capture, as Meet does right after the first pick.
    session.setDisplayMediaRequestHandler((request, reply) => void this.pick(request, reply))
  }

  private async pick(req: DisplayMediaRequestHandlerHandlerRequest, reply: Reply): Promise<void> {
    if (!req.videoRequested) return reply(null)
    let sources: DesktopCapturerSource[]
    try {
      sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 200 } })
    } catch (err) {
      console.warn('[share] no screens or windows to offer', err)
      return reply(null)
    }
    if (!sources.length) return reply(null)
    if (this.pending) this.answer(this.pending.id)
    const id = newId()
    const page = req.frame ? webContents.fromFrame(req.frame) : undefined
    this.pending = { id, sources: new Map(sources.map((s) => [s.id, s])), audio: req.audioRequested, page, reply }
    this.show(
      {
        kind: 'share-picker',
        id,
        site: siteName(req.securityOrigin),
        systemAudio: req.audioRequested && hasSystemAudioCapture,
        sources: sources.map((s) => ({
          id: s.id,
          name: s.name,
          screen: s.id.startsWith('screen:'),
          thumbnail: s.thumbnail.isEmpty() ? '' : `data:image/jpeg;base64,${s.thumbnail.toJPEG(70).toString('base64')}`
        }))
      },
      page
    )
  }

  /** False when `id` isn't the picker waiting for an answer. */
  answer(id: string, sourceId?: string, systemAudio = false): boolean {
    const pick = this.pending
    if (!pick || pick.id !== id) return false
    this.pending = undefined
    const source = sourceId ? pick.sources.get(sourceId) : undefined
    let streams: Streams | null = null
    if (source) {
      streams = { video: source }
      if (systemAudio && pick.audio && hasSystemAudioCapture) streams.audio = 'loopback'
    }
    try {
      pick.reply(streams)
      if (streams && pick.page && !pick.page.isDestroyed()) this.markSharing(pick.page)
    } catch (err) {
      console.warn('[share] the page is gone', err)
    }
    return true
  }

  private markSharing(page: WebContents): void {
    const pageId = page.id
    this.sharingPages.set(pageId, Date.now())
    if (this.watched.has(page)) return
    this.watched.add(page)
    page.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) this.sharingPages.delete(pageId)
    })
    page.once('destroyed', () => this.sharingPages.delete(pageId))
  }
}
