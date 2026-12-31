import type { BrowserWindowConstructorOptions, ContextMenuParams, Event, Input, Result } from 'electron'
import { getDomain } from 'tldts-experimental'
import { matches } from '../../shared/keymap'
import type { ID } from '../../shared/types'
import type { Browser } from '../browser'
import { buildContextMenu } from './menus'
import type { ProfileRuntime } from '../core/profiles'
import { LiveTab, type OpenDisposition, type TabChange, type TabHost } from '../core/tab'

export class Peek implements TabHost {
  readonly tab: LiveTab
  finding = false
  readonly originSpaceId: ID
  private done = false

  constructor(
    private browser: Browser,
    profile: ProfileRuntime,
    url: string,
    originSpaceId: ID
  ) {
    this.originSpaceId = originSpaceId
    this.tab = new LiveTab(this, 'peek', profile.id, profile.session, url)
    // Until the first page arrives, the overlay's spinner shows through.
    this.tab.view.setBackgroundColor('#00000000')
    this.tab.wc.once('did-navigate', () => this.tab.view.setBackgroundColor('#ffffff'))
    browser.extensions.addTab(this.tab, browser.window.win)
  }

  release(): LiveTab {
    this.done = true
    if (this.finding) this.tab.wc.stopFindInPage('keepSelection')
    this.tab.host = this.browser
    return this.tab
  }

  destroy(): void {
    this.done = true
    this.tab.destroy()
  }

  onTabChanged = (tab: LiveTab, change: TabChange) => this.browser.onPeekChanged(tab, change)
  onTabProblem = (tab: LiveTab) => this.browser.onPeekProblem(tab)
  storeFavicon = (dataUrl: string) => this.browser.storeFavicon(dataUrl)
  onFoundInPage = (tab: LiveTab, result: Result) => this.browser.onFoundInPage(tab, result)
  onTabZoom = (tab: LiveTab, delta: 1 | -1) => this.browser.onTabZoom(tab, delta)
  canAdoptOpenedPage = (opener: LiveTab) => this.browser.canAdoptOpenedPage(opener)
  adoptOpenedPage = (opener: LiveTab, options: BrowserWindowConstructorOptions | undefined, disposition: OpenDisposition, url: string) =>
    this.browser.adoptOpenedPage(opener, options, disposition, url)
  shortcuts = () => this.browser.shortcuts()
  siteDecisions = (profileId: string) => this.browser.siteDecisions(profileId)
  onSitePermissionsChanged = () => this.browser.onSitePermissionsChanged()
  onTabFocus(): void {}

  onTabInput(tab: LiveTab, e: Event, input: Input): void {
    const closesReader = tab.reader === 'open' && input.key === 'Escape'
    if (closesReader) return
    if (input.type === 'keyDown' && matches(input, process.platform === 'darwin' ? 'Cmd+O' : 'Ctrl+O')) {
      e.preventDefault()
      return this.browser.expandPeek()
    }
    this.browser.handleInput(e, input)
  }

  onTabDestroyed(): void {
    const pageClosedItself = !this.done
    if (pageClosedItself) this.browser.closePeek()
  }

  onTabFullscreen(tab: LiveTab, on: boolean): void {
    // A real tab owns the full-screen layout.
    if (!on) return
    this.browser.expandPeek()
    this.browser.onTabFullscreen(tab, on)
  }

  showContextMenu(tab: LiveTab, params: ContextMenuParams): void {
    buildContextMenu(this.browser, tab, params).popup({ window: this.browser.window.win })
  }
}

/** mail.google.com and calendar.google.com are one site. */
export function sameSite(a: string, b: string): boolean {
  const site = (url: string) => {
    return getDomain(url) ?? URL.parse(url)?.hostname ?? url
  }
  return site(a) === site(b)
}
