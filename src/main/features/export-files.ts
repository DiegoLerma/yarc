import { toUserCss, toUserJs } from '../../shared/bend-formats.ts'
import type { Bend } from '../../shared/bends.ts'
import type { ExtensionInfo, ID, PersistedState, PinnedNode, Profile, TabItem } from '../../shared/types'

const PAD = '    '

const escape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const link = (tab: TabItem, pad: string): string => `${pad}<DT><A HREF="${escape(tab.savedUrl ?? tab.url)}">${escape(tab.savedTitle ?? tab.title)}</A>\n`

// Other browsers ignore attributes they don't know; YARC reads these back (importers/bookmarks-file.ts).
function folder(name: string, body: string, pad: string, attributes: Record<string, string | undefined> = {}): string {
  const extra = Object.entries(attributes).flatMap(([key, value]) => (value === undefined ? [] : [` ${key}="${escape(value)}"`])).join('')
  return `${pad}<DT><H3${extra}>${escape(name)}</H3>\n${pad}<DL><p>\n${body}${pad}</DL><p>\n`
}

function pinned(nodes: PinnedNode[], pad: string): string {
  return nodes
    .map((n) => (n.kind === 'tab' ? link(n, pad) : n.kind === 'folder' ? folder(n.name, pinned(n.children, `${pad}${PAD}`), pad) : ''))
    .join('')
}

function openTabs(tabs: TabItem[], pad: string): string {
  return tabs.length ? folder('Open tabs', tabs.map((tab) => link(tab, `${pad}${PAD}`)).join(''), pad, { YARC_TODAY: '' }) : ''
}

function bookmarksFile(title: string, folders: string[]): string {
  return [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    `<TITLE>${title}</TITLE>`,
    `<H1>${title}</H1>`,
    '<DL><p>',
    `${folders.join('')}</DL><p>`,
    ''
  ].join('\n')
}

/** The Netscape bookmark file every browser imports: a folder per space with its pinned and open tabs, and each profile's favorites. */
export function bookmarksHtml(state: Pick<PersistedState, 'profiles' | 'spaces'>): string {
  const favorites = state.profiles
    .filter((profile) => profile.favorites.length)
    .map((profile) =>
      folder(state.profiles.length > 1 ? `Favorites (${profile.name})` : 'Favorites', profile.favorites.map((favorite) => link(favorite, PAD + PAD)).join(''), PAD, {
        YARC_FAVORITES: state.profiles.length > 1 ? profile.name : ''
      })
    )
  const spaces = state.spaces.map((space) =>
    folder(space.emoji ? `${space.emoji} ${space.name}` : space.name, pinned(space.pinned, PAD + PAD) + openTabs(space.today, PAD + PAD), PAD, {
      YARC_SPACE: '',
      YARC_EMOJI: space.emoji,
      YARC_COLOR: space.color,
      YARC_COLOR2: space.color2
    })
  )
  return bookmarksFile('Bookmarks', [...favorites, ...spaces])
}

/** Each profile's extensions as Chrome Web Store links, to install them again in another browser. */
export function extensionsHtml(profiles: Profile[], extensions: Record<ID, ExtensionInfo[]>): string {
  const inStore = (extension: ExtensionInfo): TabItem => ({ id: extension.id, url: `https://chromewebstore.google.com/detail/${extension.id}`, title: extension.name, lastActive: 0 })
  const folders = profiles
    .filter((profile) => extensions[profile.id]?.length)
    .map((profile) => folder(profile.name, extensions[profile.id].map((extension) => link(inStore(extension), PAD + PAD)).join(''), PAD))
  return bookmarksFile('Extensions', folders)
}

export interface VisitRow {
  profile: string
  time: number
  title: string
  url: string
}

// Spreadsheet apps run a cell that starts with one of these as a formula.
const cell = (value: string): string => `"${(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value).replace(/"/g, '""')}"`

export function historyCsv(visits: VisitRow[]): string {
  const rows = visits.toSorted((newer, older) => older.time - newer.time).map((visit) => [new Date(visit.time).toISOString(), visit.title, visit.url, visit.profile].map(cell).join(','))
  return `${['Visited,Title,URL,Profile', ...rows].join('\r\n')}\r\n`
}

// Windows opens the device, not a file, for these names whatever the extension.
const WINDOWS_DEVICES = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i

export function bendFiles(bends: Bend[]): { name: string; content: string }[] {
  const taken = new Set<string>()
  return bends.flatMap((bend) => {
    const cleaned = bend.name.replace(/[^\w .-]+/g, ' ').trim() || 'Bend'
    const plain = WINDOWS_DEVICES.test(cleaned) ? `Bend ${cleaned}` : cleaned
    let name = plain
    for (let copy = 2; taken.has(name.toLowerCase()); copy++) name = `${plain} ${copy}`
    taken.add(name.toLowerCase())
    const styled = bend.zaps.length > 0 || bend.css.trim() !== '' || Object.keys(bend.look).length > 0
    return [...(styled ? [{ name: `${name}.user.css`, content: toUserCss(bend) }] : []), ...(bend.script ? [{ name: `${name}.user.js`, content: toUserJs(bend) }] : [])]
  })
}
