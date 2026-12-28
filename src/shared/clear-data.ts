export type ClearRange = 'hour' | 'day' | 'week' | 'all'

export const CLEAR_RANGES: { id: ClearRange; name: string }[] = [
  { id: 'hour', name: 'Last hour' },
  { id: 'day', name: 'Today' },
  { id: 'week', name: '7 days' },
  { id: 'all', name: 'All time' }
]

export type ClearKind = 'history' | 'archive' | 'cookies' | 'cache'

/** What the space in front's profile has to clear: `pages` and `archivedTabs` from a range, the cache whole. */
export interface Clearable {
  pages: number
  archivedTabs: number
  cacheBytes: number
}

const HOUR = 3600_000

export function rangeStart(range: ClearRange, now = Date.now()): number {
  switch (range) {
    case 'hour':
      return now - HOUR
    case 'day':
      return new Date(now).setHours(0, 0, 0, 0)
    case 'week':
      return now - 7 * 24 * HOUR
    case 'all':
      return 0
  }
}

export const counted = (amount: number, one: string): string => `${amount.toLocaleString('en-US')} ${one}${amount === 1 ? '' : 's'}`
