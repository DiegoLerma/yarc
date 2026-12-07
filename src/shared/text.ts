const NON_ASCII = /[^\x00-\x7f]/
// Combining Diacritical Marks only: leaves spacing symbols (^, `, ·) and non-Latin vowel marks intact.
const COMBINING_DIACRITICS = /[\u0300-\u036f]/g

/** Lowercase and strip Latin combining diacritics so accented and plain text match each other. */
export function foldText(text: string): string {
  const lowered = text.toLowerCase()
  return NON_ASCII.test(lowered) ? lowered.normalize('NFD').replace(COMBINING_DIACRITICS, '') : lowered
}

/** Only non-ASCII strings need a stored folded copy because SQLite LIKE already folds ASCII case. */
export function foldedOrNull(text: string): string | null {
  return NON_ASCII.test(text) ? foldText(text) : null
}
