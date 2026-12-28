export function indexForKey(key: string, from: number, count: number, columns: number): number | undefined {
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  const row = columns < count ? columns : 1
  const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -row, ArrowDown: row }
  const step = steps[key]
  if (!step) return undefined
  const to = from + step
  if (Math.abs(step) === 1) return (to + count) % count
  return to >= 0 && to < count ? to : from
}
