import type { ArchivedTab, ID, PutAway, Space, TabItem } from '../../shared/types'
import type { Browser } from '../browser'

const VISITS_BEFORE_LINE_LEAVES = 10
const MOST_PAGES_KEPT = 100

type PutAwayRow = ArchivedTab & { putAway: PutAway }

/** Today as it is once every tab put away is back. A tab whose next one was closed since comes last. */
export function orderOnceBack(today: ID[], away: Pick<PutAway, 'itemId' | 'nextId'>[]): ID[] {
  const known = new Set<ID | undefined>([...today, ...away.map(({ itemId }) => itemId)])
  const order: ID[] = []
  const addWithThoseBefore = (id: ID | undefined) => {
    for (const { itemId, nextId } of away) if (id ? nextId === id : !known.has(nextId)) addWithThoseBefore(itemId)
    if (id) order.push(id)
  }
  for (const id of [...today, undefined]) addWithThoseBefore(id)
  return order
}

const asTab = ({ url, title, favicon, archivedAt, putAway: { itemId, savedTitle } }: PutAwayRow): TabItem => ({ id: itemId, url, title, favicon, savedTitle, lastActive: archivedAt })

/** The Today tabs YARC archived by itself: the line in the sidebar that tells of them, and their way back. */
export class PutAwayTabs {
  private readonly browser: Browser

  constructor(browser: Browser) {
    this.browser = browser
  }

  add(tabs: TabItem[], space: Space): void {
    const { browser } = this
    const order = this.orderOnceBackIn(space)
    // The archive lists the newest first, so it ends up in the sidebar's order.
    for (const tab of tabs.toReversed()) {
      const page = browser.pageSnapshot(tab.id)
      browser.tabs.archive(tab, space.id).putAway = { itemId: tab.id, nextId: order[order.indexOf(tab.id) + 1], savedTitle: tab.savedTitle, visitsLeft: VISITS_BEFORE_LINE_LEAVES }
      browser.dropLive(tab.id)
      if (page) browser.wakeFrom(tab.id, page)
    }
    space.today = space.today.filter((tab) => !tabs.includes(tab))
  }

  onTheLine(spaceId: ID): TabItem[] {
    return this.rowsOnTheLine(spaceId).map(asTab)
  }

  itemIdsWithPage(): ID[] {
    return this.browser.state.archive.flatMap(({ putAway }) => putAway?.itemId ?? []).slice(0, MOST_PAGES_KEPT)
  }

  bringBack(id: ID): void {
    const { space } = this.browser
    this.returnToToday(this.rowsIn(space.id).filter(({ putAway }) => putAway.itemId === id))
    for (const { putAway } of this.rowsOnTheLine(space.id)) putAway.visitsLeft = VISITS_BEFORE_LINE_LEAVES
    this.browser.activate(id)
  }

  bringAllBack(): void {
    this.returnToToday(this.rowsOnTheLine(this.browser.space.id))
    this.browser.changed()
  }

  hideLine(): void {
    for (const { putAway } of this.rowsOnTheLine(this.browser.space.id)) putAway.visitsLeft = 0
    this.browser.changed()
  }

  countVisit(spaceId: ID): void {
    for (const { putAway } of this.rowsOnTheLine(spaceId)) putAway.visitsLeft--
  }

  private rowsIn(spaceId: ID): PutAwayRow[] {
    return this.browser.state.archive.filter((archived): archived is PutAwayRow => archived.spaceId === spaceId && !!archived.putAway)
  }

  private rowsOnTheLine(spaceId: ID): PutAwayRow[] {
    return this.rowsIn(spaceId).filter(({ putAway }) => putAway.visitsLeft)
  }

  private orderOnceBackIn({ id, today }: Space): ID[] {
    return orderOnceBack(
      today.map((tab) => tab.id),
      this.rowsIn(id).map(({ putAway }) => putAway)
    )
  }

  private returnToToday(rows: PutAwayRow[]): void {
    const { space, state } = this.browser
    const order = this.orderOnceBackIn(space)
    const returned = rows.map((row) => ({ ...asTab(row), lastActive: Date.now() }))
    const tabs = new Map([...space.today, ...returned].map((tab) => [tab.id, tab]))
    space.today = order.flatMap((id) => tabs.get(id) ?? [])
    state.archive = state.archive.filter((archived) => !rows.some(({ id }) => id === archived.id))
  }
}
