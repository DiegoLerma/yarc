import type { Question } from './questions'

export interface Running {
  name: string
  /** After a restart. */
  goesOn: boolean
  incognito: boolean
}

/** Two lines of the card, with the words after it. */
const LONGEST_NAME = 42
const shortName = (name: string) => (name.length > LONGEST_NAME ? `${name.slice(0, 26)}…${name.slice(-14)}` : name)

const stillDownloading = (names: string[]) => (names.length === 1 ? `${shortName(names[0])} is still downloading` : `${names.length} files are still downloading`)

export function quittingWhileDownloading(running: Running[]): Question {
  const message = stillDownloading(running.map(({ name }) => name))
  const lost = running.filter(({ goesOn }) => !goesOn)
  const one = running.length === 1
  if (!lost.length) return { message, detail: `${one ? 'It goes' : 'They go'} on when you open YARC again.`, button: 'Quit', harmless: true }
  const which = lost.length === running.length ? 'They' : lost.length === 1 ? 'One of them' : `${lost.length} of them`
  const alone = lost[0].incognito ? 'It stops if you quit now.' : 'This site can’t continue a download, so it would have to start again.'
  return { message, detail: one ? alone : `${which} can’t be continued later, and would have to start again.`, button: 'Quit Anyway' }
}

export const closingIncognitoWhileDownloading = (running: { name: string }[]): Question => ({
  message: stillDownloading(running.map(({ name }) => name)),
  detail: `${running.length === 1 ? 'It stops' : 'They stop'} if you close this window.`,
  button: 'Close Anyway'
})
