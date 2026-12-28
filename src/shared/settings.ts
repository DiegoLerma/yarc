import { APP_ICON_MODES } from './day-cycle.ts'
import { validShortcuts } from './keymap.ts'
import { validRoutes } from './link-routes.ts'
import { TEXT_SIZE } from './reader.ts'
import type { Settings } from './types.ts'
import { SEARCH_ENGINES } from './url.ts'

const THEMES = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' }
] as const satisfies readonly { value: Settings['theme']; label: string }[]

// Electron reports the main browser's colour scheme to every window, including incognito.
const INCOGNITO_THEMES = THEMES.map((theme) => theme.value === 'system' ? { ...theme, label: 'Match YARC' } : theme)
export const themeChoices = (incognito: boolean) => incognito ? INCOGNITO_THEMES : THEMES

const ENUMS: Partial<Record<keyof Settings, readonly string[]>> = {
  theme: THEMES.map((theme) => theme.value),
  appIcon: APP_ICON_MODES.map((mode) => mode.value),
  searchEngine: Object.keys(SEARCH_ENGINES)
}

export function validSettingsPatch(current: Settings, patch: unknown, mac: boolean): Partial<Settings> {
  const clean: Record<string, unknown> = {}
  if (!patch || typeof patch !== 'object') return clean
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(current, key)) continue
    const now = (current as unknown as Record<string, unknown>)[key]
    if (key === 'shortcuts') {
      const shortcuts = validShortcuts(value, mac)
      if (shortcuts) clean[key] = shortcuts
      continue
    }
    if (key === 'linkRoutes') {
      const routes = validRoutes(value)
      if (routes) clean[key] = routes
      continue
    }
    if (Array.isArray(now)) {
      if (Array.isArray(value) && value.every((v) => typeof v === 'string')) clean[key] = value
      continue
    }
    if (typeof value !== typeof now) continue
    if (typeof value === 'number' && !Number.isFinite(value)) continue
    if (key === 'agentPort' && !(Number.isInteger(value) && (value as number) >= 1024 && (value as number) <= 65535)) continue
    if (key === 'readerTextSize' && ((value as number) < TEXT_SIZE.smallest || (value as number) > TEXT_SIZE.largest)) continue
    const allowed = ENUMS[key as keyof Settings]
    if (allowed && !allowed.includes(value as string)) continue
    clean[key] = value
  }
  return clean as Partial<Settings>
}
