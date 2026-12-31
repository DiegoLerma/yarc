import { arrangementOf, faviconsIn, sameArrangement, takeBack, type SidebarArrangement, type SidebarStep } from '../../shared/sidebar-undo'
import type { ID } from '../../shared/types'
import { gatherAllSplits, paneIds, removeFromSplits } from '../../shared/split'
import { findItem, profileOfItem, spaceCanvases, spaceItems } from '../../shared/tree'
import type { Browser } from '../browser'

const MAX_STEPS = 50

/** The sidebar ahead of a change, and the tab that was selected then. */
export interface BeforeChange {
  arrangement: SidebarArrangement
  spaceId: ID
  selected?: ID
}

/** The changes to the sidebar that can be taken back, newest last. */
export class SidebarUndo {
  private steps: (SidebarStep & { id: number; was: BeforeChange })[] = []
  private lastId = 0
  private readonly browser: Browser

  constructor(browser: Browser) {
    this.browser = browser
  }

  beforeChange(): BeforeChange {
    return { arrangement: arrangementOf(this.browser.state), spaceId: this.browser.space.id, selected: this.browser.space.activeItemId }
  }

  /** Once the change is made: the step's number, or nothing when the change moved nothing. */
  remember(was: BeforeChange): number | undefined {
    const after = arrangementOf(this.browser.state)
    if (sameArrangement(was.arrangement, after)) return undefined
    this.steps.push({ id: ++this.lastId, before: was.arrangement, after, was })
    if (this.steps.length > MAX_STEPS) this.steps.shift()
    return this.lastId
  }

  hasSteps(): boolean {
    return this.steps.length > 0
  }

  undoLast(): void {
    if (!this.steps.length) return this.browser.toast('Nothing to undo')
    this.takeBackLast()
  }

  /** From the toast that told of step `id`: only that step, and only while nothing came after it. */
  undoStep(id: number): void {
    if (this.steps.at(-1)?.id === id) return this.takeBackLast()
    if (this.steps.some((step) => step.id === id)) this.browser.toast('Other changes came after this one: undo those first')
  }

  referencedFavicons(): string[] {
    return this.steps.flatMap((step) => [...faviconsIn(step.before), ...faviconsIn(step.after)])
  }

  private takeBackLast(): void {
    const browser = this.browser
    const step = this.steps.pop()
    if (!step) return
    const profileOf = (id: ID) => profileOfItem(browser.state, id)
    const profilesBefore = [...browser.live.keys()].map((id) => ({ id, profileId: profileOf(id) }))
    const canvasProfiles = () => browser.state.spaces.flatMap((space) => spaceCanvases(space).map((canvas) => ({ id: canvas.id, profileId: space.profileId })))
    const canvasesBefore = new Map(canvasProfiles().map((canvas) => [canvas.id, canvas.profileId]))
    const { cameBack, left } = takeBack(browser.state, step)
    const canvasesToMove = canvasProfiles().filter(({ id, profileId }) => (canvasesBefore.get(id) ?? profileId) !== profileId)
    // A page keeps the session it was made in: back in a space of another profile, it would show that space the wrong logins.
    for (const { id, profileId } of profilesBefore) if (profileOf(id) !== profileId) browser.dropLive(id)
    for (const id of left) browser.forgetSleep(id)
    for (const space of browser.state.spaces) {
      const inSpace = new Set([...spaceItems(browser.state, space), ...spaceCanvases(space)].map(({ id }) => id))
      for (const id of space.splits.flatMap(({ root }) => paneIds(root))) if (!inSpace.has(id)) space.splits = removeFromSplits(space.splits, id)
      if (space.splits.length) Object.assign(space, gatherAllSplits(space))
      if (space.activeItemId && !inSpace.has(space.activeItemId)) space.activeItemId = undefined
    }
    browser.reconcileBlankWindows()
    const returned = cameBack.flatMap((id) => findItem(browser.state, id) ?? [])
    for (const { item, loc } of returned) {
      if (loc.kind === 'today') browser.tabs.cameBack(item.id)
      browser.closedPages?.takeBack(item, profileOfItem(browser.state, item.id))
    }
    const here = returned.filter(({ loc }) => loc.kind === 'favorite' || loc.spaceId === browser.space.id).map(({ item }) => item.id)
    const selectedThen = step.was.spaceId === browser.space.id ? here.find((id) => id === step.was.selected) : undefined
    const toSelect = selectedThen ?? (!browser.space.activeItemId && here.length === 1 ? here[0] : undefined)
    if (toSelect) browser.activate(toSelect)
    browser.relayout()
    // A canvas's files live in its profile's folder: back in a space of another profile, they go with it. Last, so a move that fails leaves the rest of the undo done.
    for (const { id, profileId } of canvasesToMove) {
      try {
        browser.canvases.moveFiles(id, canvasesBefore.get(id)!, profileId)
      } catch (err) {
        console.error('[undo] could not move a canvas back to its profile:', (err as NodeJS.ErrnoException).code ?? (err as Error).name)
        browser.toast('A canvas’s files couldn’t be moved back with it. Move the canvas to its other space again to get them.')
      }
    }
  }
}
