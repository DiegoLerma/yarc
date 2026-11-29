import type { PersistedState, PinnedNode, TabItem } from '../../shared/types'

const escape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const link = (tab: TabItem, pad: string): string => `${pad}<DT><A HREF="${escape(tab.savedUrl ?? tab.url)}">${escape(tab.savedTitle ?? tab.title)}</A>\n`

// Other browsers ignore attributes they don't know; YARC reads these back (importers/bookmarks-file.ts).
function folder(name: string, body: string, pad: string, attributes: Record<string, string | undefined> = {}): string {
  const extra = Object.entries(attributes).flatMap(([key, value]) => (value === undefined ? [] : [` ${key}="${escape(value)}"`])).join('')
  return `${pad}<DT><H3${extra}>${escape(name)}</H3>\n${pad}<DL><p>\n${body}${pad}</DL><p>\n`
}

function pinned(nodes: PinnedNode[], pad: string): string {
  return nodes
    .map((n) => (n.kind === 'tab' ? link(n, pad) : n.kind === 'folder' ? folder(n.name, pinned(n.children, `${pad}    `), pad) : ''))
    .join('')
}

/** The Netscape bookmark file every browser imports: a folder per space with its pinned tabs, and each profile's favorites. */
export function bookmarksHtml(state: Pick<PersistedState, 'profiles' | 'spaces'>): string {
  const pad = '    '
  const favorites = state.profiles
    .filter((profile) => profile.favorites.length)
    .map((profile) =>
      folder(state.profiles.length > 1 ? `Favorites (${profile.name})` : 'Favorites', profile.favorites.map((favorite) => link(favorite, pad + pad)).join(''), pad, {
        YARC_FAVORITES: state.profiles.length > 1 ? profile.name : ''
      })
    )
  const spaces = state.spaces.map((space) =>
    folder(space.emoji ? `${space.emoji} ${space.name}` : space.name, pinned(space.pinned, pad + pad), pad, {
      YARC_SPACE: '',
      YARC_EMOJI: space.emoji,
      YARC_COLOR: space.color,
      YARC_COLOR2: space.color2
    })
  )
  return [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>Bookmarks</TITLE>',
    '<H1>Bookmarks</H1>',
    '<DL><p>',
    `${favorites.join('')}${spaces.join('')}</DL><p>`,
    ''
  ].join('\n')
}
