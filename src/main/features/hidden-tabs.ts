import type { ID } from '../../shared/types'

export const UNLOAD_HIDDEN_AFTER = 3600_000

/** How long each loaded tab has been out of every window. */
export class HiddenTabs {
  private since = new Map<ID, number>()

  shown(ids: ID[]): void {
    for (const id of ids) this.since.delete(id)
  }

  /** One housekeeping pass over the loaded tabs: those hidden long enough to unload now. */
  dueAt(now: number, loaded: { id: ID; inUse: boolean }[]): ID[] {
    const due: ID[] = []
    for (const { id, inUse } of loaded) {
      const since = this.since.get(id)
      if (inUse) this.since.delete(id)
      else if (since === undefined) this.since.set(id, now)
      else if (now - since >= UNLOAD_HIDDEN_AFTER) due.push(id)
    }
    const kept = new Set(loaded.filter((tab) => !due.includes(tab.id)).map((tab) => tab.id))
    for (const id of this.since.keys()) if (!kept.has(id)) this.since.delete(id)
    return due
  }
}
