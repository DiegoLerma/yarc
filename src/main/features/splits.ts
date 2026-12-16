import { appendPaneIn, flipSplit, gatherSplit, movePane, paneIds, placePaneIn, removeFromSplits, splitOf, type Side } from '../../shared/split'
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

  splitWith(id: ID, at?: SplitAt): void {
    const blank = this.browser.cur?.blank
    const found = findItem(this.browser.state, id)
    if (!found) return
    if (blank) {
      if (!blank.held.includes(id)) return
      const active = blank.activeItemId
      if (at && blank.held.includes(at.target) && at.target !== id) return this.placeInSplit(id, at.target, at.side)
      if (!active || active === id || !blank.held.includes(active)) return this.browser.activate(id)
      blank.splits = appendPaneIn(blank.splits, active, id, newId())
      gatherAllBlankSplits(blank)
      this.browser.activate(id)
      this.browser.tourEvent('split')
      return
    }
    if (this.browser.blankWindowHolding(id)) return
    const space = this.browser.space
    const active = space.activeItemId
    if (found.loc.kind !== 'favorite' && found.loc.spaceId !== space.id) this.browser.tabs.moveToSpace(id, space.id)
    if (at && findItem(this.browser.state, at.target) && at.target !== id && !this.browser.blankWindowHolding(at.target)) {
      return this.placeInSplit(id, at.target, at.side)
    }
    if (!active || active === id || !findItem(this.browser.state, active) || this.browser.blankWindowHolding(active)) return this.browser.activate(id)
    this.showSplit(space, appendPaneIn(space.splits, active, id, newId()), id)
  }

  /** Shows `id` on `side` of `target`, joining or moving within target's split; does nothing when that split is full. */
  placeInSplit(id: ID, target: ID, side: Side): void {
    const blank = this.browser.cur?.blank
    if (blank) {
      if (id === target || !blank.held.includes(id) || !blank.held.includes(target)) return
      const splits = placePaneIn(blank.splits, target, id, side, newId())
      if (!splits) return
      blank.splits = splits
      gatherAllBlankSplits(blank)
      this.browser.activate(id)
      this.browser.tourEvent('split')
      return
    }
    if (this.browser.blankWindowHolding(id) || this.browser.blankWindowHolding(target)) return
    const space = this.browser.space
    const held = this.browser.heldTabIds()
    const visible = new Set(spaceItems(this.browser.state, space).map((item) => item.id).filter((itemId) => !held.has(itemId)))
    if (id === target || !visible.has(id) || !visible.has(target)) return
    const splits = placePaneIn(space.splits, target, id, side, newId())
    if (splits) this.showSplit(space, splits, id)
  }

  showSplit(space: Space, splits: Split[], id: ID): void {
    space.splits = splits
    Object.assign(space, gatherSplit(space, id))
    this.browser.activate(id)
    this.browser.tourEvent('split')
  }

  moveInSplit(id: ID, delta: -1 | 1): void {
    const list = this.browser.cur?.blank ? this.browser.cur.blank.splits : this.browser.space.splits
    const split = splitOf(list, id)
    const root = split && movePane(split.root, id, delta)
    if (!split || !root) return
    split.root = root
    this.browser.relayout()
  }

  flipSplit(id: ID): void {
    const list = this.browser.cur?.blank ? this.browser.cur.blank.splits : this.browser.space.splits
    const split = splitOf(list, id)
    if (!split) return
    split.root = flipSplit(split.root)
    this.browser.relayout()
  }

  separateFromSplit(id: ID): void {
    const blank = this.browser.cur?.blank
    if (blank) {
      if (!splitOf(blank.splits, id)) return
      blank.splits = removeFromSplits(blank.splits, id)
      gatherAllBlankSplits(blank)
      return this.browser.activate(id)
    }
    const space = this.browser.space
    const existing = splitOf(space.splits, id)
    if (!existing) return
    const partner = paneIds(existing.root).find((paneId) => paneId !== id)
    space.splits = removeFromSplits(space.splits, id)
    if (partner && splitOf(space.splits, partner)) Object.assign(space, gatherSplit(space, partner))
    this.browser.activate(id)
  }

  unsplit(id?: ID): void {
    const blank = this.browser.cur?.blank
    if (blank) {
      const target = id ?? blank.activeItemId
      blank.splits = blank.splits.filter((split) => !target || !paneIds(split.root).includes(target))
      return this.browser.relayout()
    }
    const space = this.browser.space
    const target = id ?? space.activeItemId
    space.splits = space.splits.filter((split) => !target || !paneIds(split.root).includes(target))
    this.browser.relayout()
  }
}
