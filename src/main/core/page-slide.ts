import type { Rectangle, View } from 'electron'
import { SIDEBAR_SLIDE_MS } from '../../shared/sidebar-geometry.ts'
import { sameRect } from '../../shared/state-sync.ts'

export interface ViewSlot {
  view: View
  rect: Rectangle
}

/** `distance`: what the whole way is, so turning round halfway takes half as long; 0 puts the pages in their new places at once. */
export interface SlideOrder {
  distance: number
  ended: () => void
}

/** Without a word from the UI, the pages go anyway. */
const PATIENCE_MS = 100
/** Windows rounds a timer up to 8 or 16 ms, half of a frame or a whole one. */
const STEP_MS = 4
/** CSS's ease-out, to within a hundredth. */
const distanceLeft = (progress: number): number => (1 - progress) ** 1.7

/** Moves views to their new places once the UI has drawn what they uncover. A page is laid out anew once: at the start if it grows, at the end if it shrinks. */
export class PageSlide {
  private timer: ReturnType<typeof setTimeout>
  private readonly slots: ViewSlot[]
  private readonly ended: () => void
  readonly duration: number
  private readonly paths: { view: View; start: Rectangle; to: number }[]
  private startedAt: number | undefined

  constructor(slots: ViewSlot[], { distance, ended }: SlideOrder) {
    this.slots = slots
    this.ended = ended
    this.paths = slots.map(({ view, rect }) => {
      const { x, width } = view.getBounds()
      return { view, start: { ...rect, x, width: Math.max(width, rect.width) }, to: rect.x }
    })
    const furthest = Math.max(...this.paths.map(({ start, to }) => Math.abs(start.x - to)))
    this.duration = distance && SIDEBAR_SLIDE_MS * Math.min(1, furthest / distance)
    if (this.duration) for (const { view, start } of this.paths) view.setBounds(start)
    this.timer = setTimeout(() => this.start(), PATIENCE_MS)
  }

  start(): void {
    this.startedAt ??= performance.now()
    clearTimeout(this.timer)
    const progress = this.duration ? (performance.now() - this.startedAt) / this.duration : 1
    if (progress >= 1) return this.finish()
    this.timer = setTimeout(() => this.start(), STEP_MS)
    for (const { view, start, to } of this.paths) view.setBounds({ ...start, x: Math.round(to + (start.x - to) * distanceLeft(progress)) })
  }

  headsFor(slots: ViewSlot[]): boolean {
    return slots.length === this.slots.length && slots.every(({ view, rect }, index) => view === this.slots[index].view && sameRect(rect, this.slots[index].rect))
  }

  stop(): void {
    clearTimeout(this.timer)
  }

  finish(): void {
    this.stop()
    this.ended()
    for (const { view, rect } of this.slots) view.setBounds(rect)
  }
}
