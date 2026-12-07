export interface TabInputEvent {
  type: string
  key: string
  code?: string
  isComposing?: boolean
  control: boolean
  meta: boolean
  alt: boolean
  shift?: boolean
}

export function isTypingInput(input: TabInputEvent, mac: boolean): boolean {
  if (input.type !== 'keyDown') return false
  if (input.isComposing) return true
  if (input.key === 'Backspace' || input.key === 'Delete') {
    const plain = !input.control && !input.meta && !input.alt
    const wordOrLine = mac ? (input.alt || input.meta) && !input.control : input.control && !input.meta && !input.alt
    return plain || wordOrLine
  }
  const primaryMod = mac ? input.meta && !input.control : input.control && !input.meta
  const isPasteKey = input.key.toLowerCase() === 'v' || (input.code === 'KeyV' && !/^[a-z]$/i.test(input.key))
  if (primaryMod && !input.alt && isPasteKey) return true
  if (input.key.length === 1 && input.key !== ' ') {
    const plain = !input.control && !input.meta && !input.alt
    const optionOrAltGr = mac ? input.alt && !input.control && !input.meta : input.control && input.alt && !input.meta
    return plain || optionOrAltGr
  }
  return false
}
