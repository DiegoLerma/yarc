import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DYNAMIC_ICON_SLOTS, formatSlotTime } from '../../src/shared/day-cycle.ts'
import { dayCycleSvg } from './artwork.mts'

export const drawings = Array.from({ length: DYNAMIC_ICON_SLOTS }, (_unused, slot) => ({
  name: formatSlotTime(slot).replace(':', ''),
  hour: slot * 24 / DYNAMIC_ICON_SLOTS
}))

if (import.meta.main) {
  const [directory, ...extra] = process.argv.slice(2)
  if (!directory || extra.length) throw new Error('Usage: node scripts/day-cycle/export.mjs <new directory>')
  try {
    mkdirSync(directory)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    console.error(`${directory} already exists. Choose a new directory to keep your edits.`)
    process.exit(1)
  }
  for (const { name, hour } of drawings) {
    const edited = join(import.meta.dirname, name + '.svg')
    const source = existsSync(edited) ? readFileSync(edited, 'utf8') : dayCycleSvg(hour)
    writeFileSync(join(directory, name + '.svg'), source)
  }
  console.log(`Exported ${drawings.length} editable SVGs to ${directory}`)
}
