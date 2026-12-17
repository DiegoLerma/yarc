export const APP_ICON_MODES = [
  { value: 'classic', label: 'Classic' },
  { value: 'dynamic', label: 'Day cycle' }
] as const
export type AppIconMode = (typeof APP_ICON_MODES)[number]['value']

const SLOT_MINUTES = 15
export const DYNAMIC_ICON_SLOTS = (24 * 60) / SLOT_MINUTES

export function slotForDate(date = new Date()): number {
  return Math.floor((date.getHours() * 60 + date.getMinutes()) / SLOT_MINUTES)
}

export function msUntilNextSlot(date: Date): number {
  return (SLOT_MINUTES - date.getMinutes() % SLOT_MINUTES) * 60_000 - date.getSeconds() * 1000 - date.getMilliseconds()
}

export function formatSlotTime(slot: number): string {
  const minutes = slot * SLOT_MINUTES
  return String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0')
}

export function dayIcon(slot: number): string {
  return `day-cycle/${formatSlotTime(slot).replace(':', '')}.png`
}
