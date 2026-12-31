import { appendPaneIn, flipSplit, gatherAllSplits, isFullSplit, MAX_PANES, movePane, paneIds, placePaneIn, removeFromSplits, splitOf, type Side } from '../../shared/split'
import { findItem, spaceItems } from '../../shared/tree'
import type { ID, Space, Split, SplitAt } from '../../shared/types'
import type { Browser } from '../browser'
import { newId } from '../core/store'
import { gatherAllBlankSplits } from './blank-state'

export class Splits {
  private readonly browser: Browser

  constructor(browser: Browser) {
    this.browser = browser
  }

  sayIfFull(target = this.browser.space.activeItemId, added?: ID): boolean {
    const full = !!target && isFullSplit(this.browser.space.splits, target, added)
    if (full) this.browser.toast(`Split View holds up to ${MAX_PANES} tabs`)
    return full
  }

  splitWith(id: ID, at?: SplitAt): void {
    const blank = this.browser.cur?.blank
    const found = findItem(this.browser.state, id)
    if (!found) return
    const space = this.browser.space
    const active = space.activeItemId
    if (blank) {
      if (!blank.held.includes(id)) return
      if (at && blank.held.includes(at.target) && at.target !== id) return this.placeInSplit(id, at.target, at.side)
      if (!active || active === id || !blank.held.includes(active)) return this.browser.activate(id)
      return this.showSplit(space, appendPaneIn(space.splits, active, id, newId()), id)
    }
    if (this.browser.blankWindowHolding(id)) return this.browser.toast('Tab is open in a Blank Window')
    if (found.loc.kind !== 'favorite' && found.loc.spaceId !== space.id) this.browser.tabs.moveToSpace(id, space.id)
    if (at && findItem(this.browser.state, at.target) && at.target !== id && !this.browser.blankWindowHolding(at.target)) {
      return this.placeInSplit(id, at.target, at.side)
    }
    if (!active || active === id || !findItem(this.browser.state, active) || this.browser.blankWindowHolding(active)) return this.browser.activate(id)
    this.showSplit(space, appendPaneIn(space.splits, active, id, newId()), id)
  }

  /** Shows `id` on `side` of `target`, joining or moving within target's split; does nothing when that split is full. */
  placeInSplit(id: ID, target: ID, side: Side): void {
    if (id === target) return
    const blank = this.browser.cur?.blank
    const space = this.browser.space
    if (blank) {
      if (!blank.held.includes(id) || !blank.held.includes(target)) return
    } else {
      if (this.browser.blankWindowHolding(id) || this.browser.blankWindowHolding(target)) return
      const held = this.browser.heldTabIds()
      const visible = new Set(spaceItems(this.browser.state, space).map((item) => item.id).filter((itemId) => !held.has(itemId)))
      if (!visible.has(id) || !visible.has(target)) return
    }
    const splits = placePaneIn(space.splits, target, id, side, newId())
    if (splits) this.showSplit(space, splits, id)
  }

  showSplit(space: Space, splits: Split[], id: ID): void {
    space.splits = splits
    if (this.browser.cur?.blank) gatherAllBlankSplits(this.browser.cur.blank, space.splits)
    else Object.assign(space, gatherAllSplits(space))
    this.browser.activate(id)
    this.browser.tourEvent('split')
  }

  moveInSplit(id: ID, delta: -1 | 1): void {
    const split = splitOf(this.browser.space.splits, id)
    const root = split && movePane(split.root, id, delta)
    if (!split || !root) return
    split.root = root
    this.browser.relayout()
  }

  flipSplit(id: ID): void {
    const split = splitOf(this.browser.space.splits, id)
    if (!split) return
    split.root = flipSplit(split.root)
    this.browser.relayout()
  }

  separateFromSplit(id: ID): void {
    const space = this.browser.space
    if (!splitOf(space.splits, id)) return
    space.splits = removeFromSplits(space.splits, id)
    if (this.browser.cur?.blank) gatherAllBlankSplits(this.browser.cur.blank, space.splits)
    else if (space.splits.length) Object.assign(space, gatherAllSplits(space))
    this.browser.activate(id)
  }

  unsplit(id?: ID): void {
    const space = this.browser.space
    const target = id ?? space.activeItemId
    space.splits = space.splits.filter((split) => !target || !paneIds(split.root).includes(target))
    this.browser.relayout()
  }
}
