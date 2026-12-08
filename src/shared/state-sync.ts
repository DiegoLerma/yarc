import type { AppState, ArchivedTab, Rect } from './types'

export type IncomingAppState = Omit<AppState, 'archive'> & { archive?: ArchivedTab[] }

export function sameRect(left: Rect | undefined, right: Rect | undefined): boolean {
  if (left === right) return true
  if (!left || !right) return false
  return left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height
}

function hasId(value: unknown): value is { id: string } {
  return !!value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string'
}

function keepEqual<T>(prev: T, next: T): T {
  if (Object.is(prev, next)) return prev
  if (!prev || !next || typeof prev !== 'object' || typeof next !== 'object') return next
  if (Array.isArray(prev) && Array.isArray(next)) {
    const byId = prev.length > 0 && hasId(prev[0]) ? new Map(prev.filter(hasId).map((item) => [item.id, item])) : undefined
    let changed = prev.length !== next.length
    const out = next.map((item, index) => {
      const existing = byId && hasId(item) ? byId.get(item.id) : prev[index]
      const kept = existing !== undefined ? keepEqual(existing, item) : item
      if (!changed && kept !== prev[index]) changed = true
      return kept
    })
    return (changed ? out : prev) as T
  }
  if (Array.isArray(prev) || Array.isArray(next)) return next
  const prevObj = prev as Record<string, unknown>
  const nextObj = next as Record<string, unknown>
  const nextKeys = Object.keys(nextObj)
  let changed = Object.keys(prevObj).length !== nextKeys.length
  const out: Record<string, unknown> = {}
  for (const key of nextKeys) {
    const hasPrev = Object.prototype.hasOwnProperty.call(prevObj, key)
    const kept = hasPrev ? keepEqual(prevObj[key], nextObj[key]) : nextObj[key]
    if (!changed && (!hasPrev || kept !== prevObj[key])) changed = true
    out[key] = kept
  }
  return (changed ? out : prev) as T
}

export function reconcileState(prev: AppState | undefined, next: IncomingAppState): AppState {
  if (!prev) return { ...next, archive: next.archive ?? [] }
  const incoming: AppState = { ...next, archive: next.archive === undefined ? prev.archive : next.archive }
  return keepEqual(prev, incoming)
}
