import { desktopCapturer, shell, systemPreferences, webContents, type DesktopCapturerSource, type Streams, type WebContents } from 'electron'
import { siteName } from '../../shared/permissions'
import type { ID, OverlayMode, ShareSource, SystemSources } from '../../shared/types'
import type { ShareReply, ShareRequest } from './share-requests'
import { newId } from './store'
import { captureSource } from './tab-captures'

const hasSystemAudioCapture = process.platform === 'win32'

type PickerMode = Extract<OverlayMode, { kind: 'share-picker' }>

interface Asked {
  id: string
  site: string
  asker: WebContents | undefined
  sources: ShareSource[]
  wantsSound: boolean
  reply: ShareReply
}

export interface ShareHost {
  showPicker(mode: PickerMode, asker: WebContents | undefined): void
  /** What may be offered to a page of this profile: the profile's other tabs. */
  tabsFor(profileId: ID, asker: WebContents | undefined): ShareSource[]
  shareTab(id: ID, asker: WebContents, site: string): Promise<WebContents | undefined>
  startsCapturing(asker: WebContents): void
}

export class SharePicker {
  private asked: Asked | undefined

  constructor(private host: ShareHost) {}

  ask(request: ShareRequest, reply: ShareReply, profileId: ID): void {
    if (!request.videoRequested) return reply(null)
    const asker = request.frame ? webContents.fromFrame(request.frame) : undefined
    const tabs = this.host.tabsFor(profileId, asker)
    if (this.asked) this.answer(this.asked.id)
    const id = newId()
    const site = siteName(request.securityOrigin)
    this.asked = { id, site, asker, sources: [...tabs], wantsSound: request.audioRequested, reply }
    const withSound: ShareSource['kind'][] = hasSystemAudioCapture ? ['tab', 'window', 'screen'] : ['tab']
    this.host.showPicker({ kind: 'share-picker', id, site, tabs, withSound: request.audioRequested ? withSound : [] }, asker)
  }

  /** Asked for only once the person goes to them: looking makes macOS ask for its permission, and Wayland open a picker of its own. */
  async systemSources(kind: 'window' | 'screen'): Promise<SystemSources> {
    const { asked } = this
    const sources = await windowsOrScreens(kind)
    asked?.sources.push(...sources)
    // Electron has no getMediaAccessStatus on Linux.
    const allowed = (systemPreferences.getMediaAccessStatus?.('screen') ?? 'granted') === 'granted'
    return allowed ? sources : 'not-allowed'
  }

  openScreenRecordingSettings(): Promise<void> {
    return shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture')
  }

  /** False when `id` isn't the picker waiting for an answer. */
  answer(id: string, sourceId?: string, withSound = false): boolean {
    const { asked } = this
    if (!asked || asked.id !== id) return false
    this.asked = undefined
    const source = asked.sources.find((offered) => offered.id === sourceId)
    void this.streams(asked, source, withSound && asked.wantsSound)
      .then((streams) => asked.reply(streams))
      .catch((err) => console.warn('[share] the page is gone', err))
    return true
  }

  private async streams({ asker, site }: Asked, source: ShareSource | undefined, withSound: boolean): Promise<Streams | null> {
    if (!source || !asker || asker.isDestroyed()) return null
    this.host.startsCapturing(asker)
    if (source.kind !== 'tab') return { video: { id: source.id, name: source.name }, ...(withSound && hasSystemAudioCapture && { audio: 'loopback' as const }) }
    const page = await this.host.shareTab(source.id, asker, site)
    if (!page) return null
    // The site can read this name; given the frame itself, Electron would tell it the tab's title.
    const video = { id: captureSource(page), name: 'Tab' }
    return { video, ...(withSound && { audio: page.mainFrame, enableLocalEcho: true }) }
  }
}

async function windowsOrScreens(kind: 'window' | 'screen'): Promise<ShareSource[]> {
  const sources = await desktopCapturer.getSources({ types: [kind], thumbnailSize: { width: 320, height: 200 } }).catch((err): DesktopCapturerSource[] => {
    console.warn(`[share] no ${kind}s to offer`, err)
    return []
  })
  return sources.map(({ id, name, thumbnail }) => ({
    id,
    name,
    kind,
    thumbnail: thumbnail.isEmpty() ? '' : `data:image/jpeg;base64,${thumbnail.toJPEG(70).toString('base64')}`
  }))
}
