import { looksLikeAMessage } from '../../shared/message.ts'
import { isNetworkFolder, toUrl } from './typed-address.ts'

const BETWEEN_WORDS = /[\s"“”<>`]+|(?<=[(['*:,;])(?=https?:\/\/)/i
const OPENING_PUNCTUATION = /^[\p{Ps}\p{Pi}'*]+/u
const UP_TO_CLOSING_PUNCTUATION = /^.*[\P{P}\-_/#%&@]/u

function withoutPunctuation(word: string): string {
  const opened = word.replace(OPENING_PUNCTUATION, '')
  const bare = UP_TO_CLOSING_PUNCTUATION.exec(opened)?.[0] ?? ''
  const closed = `${bare})`
  return bare.lastIndexOf('(') > bare.lastIndexOf(')') && opened.startsWith(closed) ? closed : bare
}

const isWebAddress = (word: string): boolean => /^https?:$/.test(URL.parse(toUrl(word) ?? '')?.protocol ?? '')

function isLink(word: string): boolean {
  const [site, path] = word.split('/')
  return path !== undefined && !!toUrl(site) && isWebAddress(word)
}

/** As they are written in the text, because opening one asks whether it said https://. */
export function addressesIn(text: string): string[] {
  if (toUrl(text)) return []
  const words = text.split(BETWEEN_WORDS).map(withoutPunctuation).filter((word) => /[\p{L}\p{N}]/u.test(word))
  const found = words.every(isWebAddress) ? words : words.filter(isLink)
  return [...new Map(found.map((word) => [toUrl(word), word])).values()]
}

export function mayAskForSuggestions(text: string): boolean {
  return !!text && !looksLikeAMessage(text) && !toUrl(text) && !isNetworkFolder(text) && !addressesIn(text).length
}
