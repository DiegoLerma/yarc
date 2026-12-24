import type { PageProblem } from './page-problems'
import type { ShownSite } from './types'

export interface HistoryRow {
  url: string
  title: string
  time: number
  visitCount: number
  /** The device that made the visit: an id from `historyDevices`, '' for this computer. */
  device: string
  favicon?: string
}

/** A computer whose visits are in a profile's history. `id` is '' for this one. */
export interface HistoryDevice {
  id: string
  name: string
  platform: 'mac' | 'windows' | 'linux' | 'unknown'
}

export interface LittleState {
  url: string
  site?: ShownSite
  notSecure?: boolean
  title: string
  favicon?: string
  loading: boolean
  problem?: PageProblem
  canGoBack: boolean
  field?: 'address' | 'find'
  barColor: string
  spaceColor: string
  profileName: string
  /** The space "Open in" moves the page to. */
  spaceName: string
  /** Other spaces with this profile exist, so "Open in…" has a menu. */
  moreSpaces: boolean
}
