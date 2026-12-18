// node scripts/day-cycle/export.mjs <new directory>
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dayCycleSvg } from './artwork.mts'

export const frames = Array.from({ length: 96 }, (_, slot) => {
  const hour = slot / 4
  const name = String(Math.floor(hour)).padStart(2, '0') + String(slot % 4 * 15).padStart(2, '0')
  return { name, hour }
})

// A hand-edited frame can live next to the generator without freezing all 96 drawings.
export function source({ name, hour }) {
  const edited = join(import.meta.dirname, name + '.svg')
  return existsSync(edited) ? readFileSync(edited, 'utf8') : dayCycleSvg(hour)
}

if (import.meta.main) {
  const [directory, ...extra] = process.argv.slice(2)
  if (!directory || extra.length) throw new Error('Usage: node scripts/day-cycle/export.mjs <new directory>')
  // Never regenerate over a designer's working files.
  try {
    mkdirSync(directory)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    console.error(`${directory} already exists. Choose a new directory to keep your edits.`)
    process.exit(1)
  }
  for (const frame of frames) writeFileSync(join(directory, frame.name + '.svg'), source(frame))
  console.log(`Exported ${frames.length} editable SVGs to ${directory}`)
}
