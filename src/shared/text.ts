const NON_ASCII = /[^\x00-\x7f]/
const ASCII_UPPER = /[A-Z]/g
// Only Latin base letters lose combining diacritics, then NFC recomposes Hangul/Greek/Cyrillic so their letters stay distinct.
// Fold Greek final sigma (ς) to σ so uppercase prefix queries like ΚΟΣ still match ΚΟΣΜΟΣ.
const LATIN_DIACRITICS = /(\p{Script=Latin})[\u0300-\u036f]+/gu

export function foldText(text: string): string {
  const lowered = text.toLowerCase()
  if (!NON_ASCII.test(lowered)) return lowered
  return lowered.normalize('NFD').replace(LATIN_DIACRITICS, '$1').normalize('NFC').replaceAll('ς', 'σ')
}

// SQLite LIKE already folds ASCII case, so only strings whose folding changes non-ASCII characters need a stored copy.
export function foldedOrNull(text: string): string | null {
  if (!NON_ASCII.test(text)) return null
  const folded = foldText(text)
  return folded === text.replace(ASCII_UPPER, (letter) => letter.toLowerCase()) ? null : folded
}
