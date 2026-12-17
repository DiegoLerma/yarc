import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { dayIcon, DYNAMIC_ICON_SLOTS, formatSlotTime, msUntilNextSlot, slotForDate } from '../../src/shared/amatista-cycle.ts'

test('the app icon follows local quarter hours and wraps at midnight', () => {
  const beforeNoon = new Date(2026, 5, 10, 11, 59, 29, 750)
  assert.equal(formatSlotTime(slotForDate(beforeNoon)), '11:45')
  assert.equal(msUntilNextSlot(beforeNoon), 30_250)
  assert.equal(dayIcon(slotForDate(new Date(2026, 5, 10, 12))), 'day-cycle/1200.png')
  const last = new Date(2026, 5, 10, 23, 59, 59, 999)
  assert.equal(formatSlotTime(slotForDate(last)), '23:45')
  const midnight = new Date(last.getTime() + msUntilNextSlot(last))
  assert.equal(formatSlotTime(slotForDate(midnight)), '00:00')
  assert.equal(msUntilNextSlot(midnight), 15 * 60_000)
})

test('every preview time has a matching 256-pixel app icon', () => {
  assert.equal(DYNAMIC_ICON_SLOTS, 96)
  for (let slot = 0; slot < DYNAMIC_ICON_SLOTS; slot++) {
    const time = new Date(2026, 5, 10, 0, slot * 15)
    assert.equal(slotForDate(time), slot)
    const file = dayIcon(slot)
    const image = readFileSync(join(import.meta.dirname, '../../src/renderer/public', file))
    assert.equal(image.toString('hex', 0, 8), '89504e470d0a1a0a', file)
    assert.equal(image.readUInt32BE(16), 256, file)
    assert.equal(image.readUInt32BE(20), 256, file)
  }
})
