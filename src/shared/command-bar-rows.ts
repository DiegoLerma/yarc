import type { SearchResult } from './types'

export const MAX_ROWS = 5
const SHORT_QUERY = 4

export function commandBarRows(query: string, found: SearchResult[], suggestions: string[]): SearchResult[] {
  const typedLetters = query.replace(/\s/g, '').length
  const firstSteps = found.filter((result) => result.section)
  const matches = found.filter((result) => !result.section && !result.lettersOnly)
  const lettersOnly = found.filter((result) => result.lettersOnly)
  const titles = new Set(matches.map((result) => result.title.toLowerCase()))
  const suggested = suggestions
    .filter((suggestion) => typedLetters && !titles.has(suggestion.toLowerCase()))
    .map((suggestion): SearchResult => ({ kind: 'suggestion', id: `sug:${suggestion}`, title: suggestion, url: suggestion }))
  const better = [...matches, ...suggested]
  const onlyTheTypedRow = better.length === 1
  const showsLettersOnly = onlyTheTypedRow || typedLetters >= SHORT_QUERY
  return [...better, ...(showsLettersOnly ? lettersOnly : [])].slice(0, MAX_ROWS).concat(firstSteps)
}
