import type { PracticeView } from '../../shared/practice'
import { bindingLabel } from '../../shared/keymap'
import { previousStep, skipStep, startTour, TOUR_CHECKLIST, type TourProgress, type TourStep } from '../../shared/tour'
import { spaceItems } from '../../shared/tree'
import type { ID } from '../../shared/types'
import type { Browser } from '../browser'
import { tellPracticePage } from '../core/page-scripts'
import { isPracticeUrl, practiceUrl } from '../core/ui-origin'

export class Practice {
  private readonly browser: Browser
  private readonly told = new Map<ID, string>()

  constructor(browser: Browser) {
    this.browser = browser
  }

  start(current?: TourStep): void {
    const browser = this.browser
    const practice = this.tabs(false)[0]
    if (practice) browser.activate(practice)
    else browser.tabs.newTab(practiceUrl())
    browser.tour = startTour(current)
    browser.setOverlay({ kind: 'tour' }, false)
    this.show(browser.tour)
  }

  /** The card comes back only over the page, not over another panel. */
  show(progress: TourProgress): void {
    const browser = this.browser
    browser.tour = progress
    if (progress.current === 'split' && !this.tabs(true).length) browser.tabs.newTab(practiceUrl(true), { activate: false })
    const kind = browser.window.overlayMode.kind
    if (kind === 'tour' || kind === 'none') browser.setOverlay({ kind: 'tour' }, false)
    browser.emitSoon()
  }

  move(to: 'next' | 'back'): void {
    const progress = this.browser.tour
    if (progress) this.show(to === 'next' ? skipStep(progress) : previousStep(progress))
  }

  /** This runs on every emit, so a page hears only what changed for it. */
  tell(): void {
    for (const [id, tab] of this.browser.live) {
      if (tab.destroyed || tab.wc.isLoading() || !isPracticeUrl(tab.wc.getURL())) continue
      const view = this.viewFor(id)
      const said = JSON.stringify(view)
      if (this.told.get(id) === said) continue
      this.told.set(id, said)
      tellPracticePage(tab.wc, view)
    }
  }

  /** A page that loaded again has forgotten what it was told. */
  forget(id: ID): void {
    this.told.delete(id)
  }

  private viewFor(id: ID): PracticeView {
    const window = this.browser.windowShowing(id)
    const shown = window?.layout.views.find((view) => view.id === id)
    const win = window?.main.win
    const [width, height] = win && !win.isDestroyed() ? win.getContentSize() : [0, 0]
    return {
      done: this.browser.tour?.done ?? [],
      moving: !this.browser.state.settings.reduceMotion && !!shown && !!win && win.isFocused() && !win.isMinimized(),
      seaFollowsSun: this.browser.state.settings.seaFollowsSun,
      seaHour: this.browser.seaHour,
      offset: { x: shown?.rect.x ?? 0, y: shown?.rect.y ?? 0 },
      window: { width, height },
      keys: this.keys()
    }
  }

  private keys(): PracticeView['keys'] {
    const shortcuts = this.browser.state.settings.shortcuts
    const keyFor = (step: TourStep) => {
      const doneBy = TOUR_CHECKLIST[step].doneBy
      return doneBy === 'split' ? 'Drag a tab' : bindingLabel(doneBy, process.platform === 'darwin', shortcuts)
    }
    return { peek: keyFor('peek'), command: keyFor('command'), pin: keyFor('pin'), split: keyFor('split'), little: keyFor('little') }
  }

  /** In the space on screen, since the tour points at its sidebar. */
  private tabs(second: boolean): ID[] {
    return spaceItems(this.browser.state, this.browser.space)
      .filter((item) => isPracticeUrl(item.url) && item.url.endsWith('?second') === second)
      .map((item) => item.id)
  }
}
