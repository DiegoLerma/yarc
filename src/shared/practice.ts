import type { TourStep } from './tour.ts'
import type { Rect } from './types.ts'

export const PRACTICE_TAB_TITLE = 'Practice tab'
export const SECOND_TAB_TITLE = 'Second tab'

/** Everything YARC tells the practice page, through one event on its window. */
export interface PracticeView {
  done: TourStep[]
  current?: TourStep
  inSplit: boolean
  seaFollowsSun: boolean
  seaHour?: number
  /** One harbour across the panes, in this tab's coordinates. */
  harbour?: Rect
  guideInset: number
  /** Each step's shortcut as this user has it, or how to do it. */
  keys: Record<TourStep, string>
}

export const PRACTICE_EVENT = 'yarc-practice'
/** The last view YARC sent stays on the page's window under this name, for a page that listened too late. */
export const PRACTICE_VIEW = 'yarcPracticeView'
