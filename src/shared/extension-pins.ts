import type { ExtensionInfo, Profile } from './types.ts'

export function pinnedOf(profile: Profile, installed: ExtensionInfo[]): ExtensionInfo[] {
  return (profile.pinnedExtensions ?? []).flatMap((id) => installed.filter((extension) => extension.id === id))
}

export function hiddenPinsFirst<Extension extends { id: string }>(installed: Extension[], hiddenPins: string[]): Extension[] {
  const hidden = hiddenPins.flatMap((id) => installed.filter((extension) => extension.id === id))
  return [...hidden, ...installed.filter((extension) => !hiddenPins.includes(extension.id))]
}

export function withPin(pins: string[], id: string, pinned: boolean): string[] {
  if (!pinned) return pins.filter((pinnedId) => pinnedId !== id)
  return pins.includes(id) ? pins : [...pins, id]
}
