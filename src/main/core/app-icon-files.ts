import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from './atomic-file.ts'

export const PERSONAL_DESKTOP = 'yarc-personal.desktop'
const THEME_ICON = 'yarc-personal-cycle'

/**
 * Rewrites `Icon=` inside `[Desktop Entry]` only, leaving actions and all other lines untouched.
 * Returns `undefined` if no change is needed or if `[Desktop Entry]` has no `Icon=` line.
 */
export function rewriteDesktopIcon(content: string, nextIcon: string): string | undefined {
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const lines = content.split(/\r?\n/)
  let inEntry = false
  let changed = false
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      inEntry = trimmed === '[Desktop Entry]'
      continue
    }
    if (!inEntry) continue
    if (lines[i].startsWith('Icon=')) {
      const replacement = `Icon=${nextIcon}`
      if (lines[i] === replacement) return undefined
      lines[i] = replacement
      changed = true
      break
    }
  }
  return changed ? lines.join(eol) : undefined
}

// Rewriting the launcher every quarter hour breaks GNOME's association
// between the pinned app and its open windows. Migrate it once, then only
// replace the image behind a stable, Personal-only icon name.
export function syncLinuxDesktopIcon(dataHome: string, sourcePng: string): boolean {
  const desktopPath = join(dataHome, 'applications', PERSONAL_DESKTOP)
  if (!existsSync(desktopPath)) return false

  const iconDir = join(dataHome, 'icons', 'hicolor', '256x256', 'apps')
  const target = join(iconDir, THEME_ICON + '.png')
  const bytes = readFileSync(sourcePng)
  const changed = !existsSync(target) || !readFileSync(target).equals(bytes)
  if (changed) {
    mkdirSync(iconDir, { recursive: true })
    writeFileAtomic(target, bytes)
  }

  const updated = rewriteDesktopIcon(readFileSync(desktopPath, 'utf8'), THEME_ICON)
  if (updated) writeFileAtomic(desktopPath, updated)
  return changed || updated !== undefined
}
