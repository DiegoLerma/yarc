export interface TabInputEvent {
  type: string
  key?: string
  code?: string
  isComposing?: boolean
  control?: boolean
  meta?: boolean
  alt?: boolean
  shift?: boolean
  modifiers?: string[]
}

/** True for input likely to edit a form or text box, while ignoring scrolling keys like Space and arrows. */
export function isTypingInput(input: TabInputEvent, mac: boolean): boolean {
  if (input.isComposing) return true
  const mods = input.modifiers ?? []
  const control = input.control ?? (mods.includes('control') || mods.includes('ctrl'))
  const meta = input.meta ?? (mods.includes('meta') || mods.includes('command') || mods.includes('cmd'))
  const alt = input.alt ?? mods.includes('alt')
  if (input.type === 'char') return input.key !== ' '
  if (input.type !== 'keyDown' && input.type !== 'rawKeyDown') return false
  if (input.key === 'Backspace' || input.key === 'Delete') return !control && !meta && !alt
  const primaryMod = mac ? meta && !control : control && !meta
  const isPasteKey = input.key?.toLowerCase() === 'v' || (input.code === 'KeyV' && !/^[a-z]$/i.test(input.key ?? ''))
  if (primaryMod && !alt && isPasteKey) return true
  if (input.type === 'keyDown' && input.key && input.key.length === 1 && input.key !== ' ') {
    const plain = !control && !meta && !alt
    const optionOrAltGr = mac ? alt && !control && !meta : control && alt && !meta
    return plain || optionOrAltGr
  }
  return false
}
