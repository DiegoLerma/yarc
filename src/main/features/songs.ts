import { isDeepStrictEqual } from 'node:util'
import type { ID, Song } from '../../shared/types'
import { songOnPage, type SaidSong } from '../core/page-scripts'
import type { LiveTab } from '../core/tab'
import { songArtwork } from '../net/song-artwork'

// A radio station changes its song without anything else about the page changing.
const ASK_AGAIN_AFTER_MS = 5000

/** What the pages with a media card say they play. */
export class Songs {
  private readonly tabsWithCard: () => LiveTab[]
  private readonly changed: () => void
  private readonly said = new Map<ID, SaidSong>()
  private readonly artwork = new Map<ID, string>()
  private asking: ReturnType<typeof setInterval> | undefined

  constructor(tabsWithCard: () => LiveTab[], changed: () => void) {
    this.tabsWithCard = tabsWithCard
    this.changed = changed
  }

  snapshot(ids: ID[]): Record<ID, Song> {
    return Object.fromEntries(
      ids.flatMap((id) => {
        const said = this.said.get(id)
        return said ? [[id, { title: said.title, artist: said.artist, artwork: this.artwork.get(id) }]] : []
      })
    )
  }

  async ask(tab: LiveTab): Promise<void> {
    this.asking ??= setInterval(() => this.askAgain(), ASK_AGAIN_AFTER_MS)
    const id = tab.itemId
    const said = await songOnPage(tab.wc)
    if (tab.destroyed || isDeepStrictEqual(said ?? undefined, this.said.get(id))) return
    if (said?.artworkUrl !== this.said.get(id)?.artworkUrl) this.artwork.delete(id)
    if (said) this.said.set(id, said)
    else this.said.delete(id)
    this.changed()
    if (said?.artworkUrl && !this.artwork.has(id)) void this.showArtwork(tab, said.artworkUrl)
  }

  private async showArtwork(tab: LiveTab, url: string): Promise<void> {
    const id = tab.itemId
    const artwork = await songArtwork(tab.session, url, tab.address)
    if (!artwork || this.said.get(id)?.artworkUrl !== url) return
    this.artwork.set(id, artwork)
    this.changed()
  }

  private askAgain(): void {
    const tabs = this.tabsWithCard()
    for (const tab of tabs) if (tab.playing) void this.ask(tab)
    if (tabs.length) return
    clearInterval(this.asking)
    this.asking = undefined
  }

  forget(id: ID): void {
    this.said.delete(id)
    this.artwork.delete(id)
  }
}
