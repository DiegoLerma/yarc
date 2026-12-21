import { PRACTICE_TAB_TITLE, SECOND_TAB_TITLE, type PracticeView } from '../../shared/practice'
import { bindingLabel } from '../../shared/keymap'
import { previousStep, skipStep, startTour, TOUR_CHECKLIST, type TourProgress, type TourStep } from '../../shared/tour'
import { spaceItems } from '../../shared/tree'
import type { ID, TabItem } from '../../shared/types'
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
    const practice = this.tab(false)
    if (practice) browser.activate(practice.id)
    else browser.tabs.newTab(practiceUrl(), { title: PRACTICE_TAB_TITLE })
    browser.tour = startTour(current)
    browser.setOverlay({ kind: 'tour' }, false)
    this.show(browser.tour)
  }

  /** The card comes back only over the page, not over another panel. */
  show(progress: TourProgress): void {
    const browser = this.browser
    browser.tour = progress
    if (progress.current === 'split' && !progress.done.includes('split')) {
      const second = this.tab(true)
      if (!second) browser.tabs.newTab(practiceUrl(true), { activate: false, title: SECOND_TAB_TITLE })
      else if (second.title === second.url) second.title = SECOND_TAB_TITLE
      const { splitId, views } = browser.cur.layout
      if (second && splitId && views.some((view) => view.id === second.id)) return browser.tourEvent('split')
    }
    const kind = browser.window.overlayMode.kind
    if (kind === 'tour' || kind === 'none') browser.setOverlay({ kind: 'tour' }, false)
    browser.emitSoon()
  }

  end(browse = false): void {
    const browser = this.browser
    browser.tour = undefined
    browser.setOverlay({ kind: 'none' })
    if (browse && isPracticeUrl(browser.activeTab()?.wc.getURL() ?? '')) browser.tabs.showStart()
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
    const content = window?.layout.content
    const guide = window?.main.overlayMode.kind === 'tour' ? window.main.overlay?.getBounds() : undefined
    const tour = this.browser.tour
    return {
      done: tour?.done ?? [],
      current: tour?.current,
      inSplit: !!window?.layout.splitId,
      seaFollowsSun: this.browser.state.settings.seaFollowsSun,
      seaHour: this.browser.seaHour,
      harbour: content && shown ? { ...content, x: content.x - shown.rect.x, y: content.y - shown.rect.y } : undefined,
      guideInset: guide && shown ? Math.max(0, shown.rect.y + shown.rect.height - guide.y) : 0,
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
  private tab(second: boolean): TabItem | undefined {
    return spaceItems(this.browser.state, this.browser.space)
      .find((item) => isPracticeUrl(item.url) && item.url.endsWith('?second') === second)
  }
}
