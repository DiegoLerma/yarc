/** Sites a list says are written by AI: each host with the paths listed on it, `/` for all of it. */
export type AiSiteList = Map<string, string[]>

export const AI_SITE_LIST = { name: 'ai-ublock-blacklist', url: 'https://raw.githubusercontent.com/alvi-se/ai-ublock-blacklist/master/ublacklist.txt' }

/** The notice that hangs from the top edge of a listed page, and the room its view keeps under it: for its shadow, or for what Says who? tells. Also the lengths in the notice's styles. */
export const AI_NOTICE = { height: 40, shadowRoom: 24, explanationRoom: 112, explanationWidth: 320 }

const SOURCE = '# Reading file'
// The list's src/sheets are bulk imports from spreadsheets, and one listed apnews.com: only what was added by hand counts, and nothing does if the file stops saying which is which.
const ADDED_BY_HAND = /\.\/src\/(main\.json|grouped\/)/
const SITE = /^\*:\/\/\*\.([^/]+)(\/.*)\*$/

export function parseAiSiteList(text: string): AiSiteList {
  const sites: AiSiteList = new Map()
  let addedByHand = false
  for (const line of text.split('\n')) {
    if (line.startsWith(SOURCE)) addedByHand = ADDED_BY_HAND.test(line)
    const site = addedByHand ? SITE.exec(line.trim().toLowerCase()) : null
    if (site) sites.set(site[1], [...(sites.get(site[1]) ?? []), site[2]])
  }
  return sites
}

/** A listed host counts for its subdomains too. */
export function isAiListed(sites: AiSiteList, url: string): boolean {
  const page = URL.parse(url)
  if (!page || !/^https?:$/.test(page.protocol)) return false
  const labels = page.hostname.toLowerCase().split('.')
  const path = `${page.pathname.toLowerCase()}/`
  return labels.some((_label, start) => sites.get(labels.slice(start).join('.'))?.some((listed) => path.startsWith(listed)))
}
