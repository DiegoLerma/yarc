const NON_ASCII = /[^\x00-\x7f]/
// Only Latin base letters lose combining diacritics, then NFC recomposes Hangul/Greek/Cyrillic to match SQLite FTS5.
const LATIN_DIACRITICS = /(\p{Script=Latin})[\u0300-\u036f]+/gu

/** Lowercase and strip Latin combining diacritics so accented and plain text match each other. */
export function foldText(text: string): string {
  const lowered = text.toLowerCase()
  if (!NON_ASCII.test(lowered)) return lowered
  return lowered.normalize('NFD').replace(LATIN_DIACRITICS, '$1').normalize('NFC')
}

/** Only non-ASCII strings need a stored folded copy because SQLite LIKE already folds ASCII case. */
export function foldedOrNull(text: string): string | null {
  return NON_ASCII.test(text) ? foldText(text) : null
}
