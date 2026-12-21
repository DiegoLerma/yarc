import type { TourStep } from './tour.ts'

/** Everything YARC tells the practice page, through one event on its window. */
export interface PracticeView {
  done: TourStep[]
  /** Its window is in front and the page shows, so the waves move. */
  moving: boolean
  seaFollowsSun: boolean
  seaHour?: number
  /** Where the page sits in its window, so its sea lines up with the window's. */
  offset: { x: number; y: number }
  window: { width: number; height: number }
  /** Each step's shortcut as this user has it, or how to do it. */
  keys: Record<TourStep, string>
}

export const PRACTICE_EVENT = 'yarc-practice'
/** The last view YARC sent stays on the page's window under this name, for a page that listened too late. */
export const PRACTICE_VIEW = 'yarcPracticeView'
