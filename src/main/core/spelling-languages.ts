/** The system names a language with its region (nl-NL); Chromium has most dictionaries without one (nl). */
export function spellingLanguages(systemLanguages: string[], dictionaries: string[]): string[] {
  const found = systemLanguages.slice(0, 3).flatMap((language) => [language, language.split('-')[0]].find((name) => dictionaries.includes(name)) ?? [])
  return [...new Set(found)]
}
