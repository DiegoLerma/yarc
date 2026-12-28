import type { ID } from '../../shared/types'

export const UNLOAD_HIDDEN_AFTER = 3600_000
export const UNLOAD_NEEDED_AFTER = 12 * 3600_000
export const MIN_HIDDEN_BEFORE_PRESSURE_MS = 15 * 60_000

const MAX_HIDDEN_UNDER_PRESSURE = 12
const MEMORY_PRESSURE_RATIO = 0.15
/** 2 GB in kilobytes (Electron's getSystemMemoryInfo reports KB). */
const MEMORY_PRESSURE_FLOOR_KB = 2 * 1024 * 1024

type TabPriority = 'today' | 'pinned' | 'favorite'

const PRIORITY_RANK: Record<TabPriority, number> = { today: 0, pinned: 1, favorite: 2 }

interface LoadedTabState {
  id: ID
  inUse: boolean
  protected?: boolean
  mayHoldText?: boolean
  mayNotify?: boolean
  priority?: TabPriority
  lastUsed?: number
  canEvictEarly?: boolean
}

interface MemorySnapshot {
  total: number
  free: number
  available?: number
  fileBacked?: number
  purgeable?: number
}

interface DueOptions {
  underPressure?: boolean
  maxHidden?: number
}

/** Available headroom in kilobytes from Electron's SystemMemoryInfo, accounting for each OS's reclaimable cache. */
export function availableMemoryKb(info: MemorySnapshot, platform: NodeJS.Platform): number {
  if (platform === 'linux' && typeof info.available === 'number') return info.available
  if (platform === 'darwin') return Math.min(info.total, info.free + (info.fileBacked ?? 0) + (info.purgeable ?? 0))
  return info.free
}

export function isUnderMemoryPressure(info: MemorySnapshot, platform: NodeJS.Platform): boolean {
  if (!info.total || info.total <= 0) return false
  const threshold = Math.min(info.total * MEMORY_PRESSURE_RATIO, MEMORY_PRESSURE_FLOOR_KB)
  return availableMemoryKb(info, platform) < threshold
}

/** How long each loaded tab has been out of every window, and which ones should sleep next. */
export class HiddenTabs {
  private since = new Map<ID, number>()

  shown(ids: ID[]): void {
    for (const id of ids) this.since.delete(id)
  }

  /** One housekeeping pass over the loaded tabs: those hidden long enough, plus oldest-used excess under memory pressure. */
  dueAt(now: number, loaded: LoadedTabState[], options: DueOptions = {}): ID[] {
    const due: ID[] = []
    const eligible: { id: ID; need: number; priority: number; lastUsed: number; since: number }[] = []
    let hiddenCount = 0
    for (const tab of loaded) {
      if (tab.inUse) {
        this.since.delete(tab.id)
        continue
      }
      const existing = this.since.get(tab.id)
      const hiddenSince = existing ?? now
      if (existing === undefined) this.since.set(tab.id, now)
      const need = tab.mayHoldText ? 2 : tab.mayNotify ? 1 : 0
      const sleepsAfter = !need ? UNLOAD_HIDDEN_AFTER : options.underPressure ? UNLOAD_NEEDED_AFTER : Infinity
      if (now - hiddenSince >= sleepsAfter) {
        due.push(tab.id)
        continue
      }
      hiddenCount++
      if (!tab.protected && tab.canEvictEarly !== false && now - hiddenSince >= MIN_HIDDEN_BEFORE_PRESSURE_MS) {
        eligible.push({ id: tab.id, need, priority: PRIORITY_RANK[tab.priority ?? 'today'], lastUsed: tab.lastUsed ?? hiddenSince, since: hiddenSince })
      }
    }
    if (options.underPressure) {
      const cap = Math.max(0, options.maxHidden ?? MAX_HIDDEN_UNDER_PRESSURE)
      const excess = hiddenCount - cap
      if (excess > 0 && eligible.length > 0) {
        eligible.sort(
          (first, second) => first.need - second.need || first.lastUsed - second.lastUsed || first.priority - second.priority || first.since - second.since
        )
        for (const tab of eligible.slice(0, excess)) due.push(tab.id)
      }
    }
    const dueSet = new Set(due)
    const kept = new Set(loaded.filter((tab) => !dueSet.has(tab.id)).map((tab) => tab.id))
    for (const id of this.since.keys()) if (!kept.has(id)) this.since.delete(id)
    return due
  }
}
