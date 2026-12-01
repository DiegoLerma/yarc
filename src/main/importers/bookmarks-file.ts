import { randomUUID } from 'node:crypto'
import type { PinnedNode, TabItem } from '../../shared/types'

/** A space as YARC's own export writes it (features/export-files.ts), so the file round-trips. */
export interface FileSpace {
  name: string
  emoji?: string
  color?: string
  color2?: string
  pinned: PinnedNode[]
  today: TabItem[]
}

export interface BookmarksFile {
  spaces: FileSpace[]
  /** Profile name (empty when the file has one profile) → its favorites. */
  favorites: { profile: string; items: TabItem[] }[]
  /** Everything else: a file from another browser, or folders not made by YARC. */
  loose: PinnedNode[]
}

interface RawFolder {
  name: string
  attributes: Record<string, string>
  children: (RawFolder | RawLink)[]
}

interface RawLink {
  url: string
  title: string
}

const TOKEN = /<H3([^>]*)>([\s\S]*?)<\/H3>|<A\s([^>]*)>([\s\S]*?)<\/A>|<DL\b[^>]*>|<\/DL>/gi
const MAX_DEPTH = 32

/** The Netscape bookmark file every browser exports: loose HTML, read as a stream of folders, links and lists. */
export function parseBookmarksHtml(html: string, now = Date.now()): BookmarksFile {
  const root: RawFolder = { name: '', attributes: {}, children: [] }
  const open: RawFolder[] = [root]
  let named: RawFolder | undefined
  for (const match of html.matchAll(TOKEN)) {
    const [token, folderAttributes, folderName, linkAttributes, linkTitle] = match
    const into = open[open.length - 1]
    if (folderName !== undefined) {
      named = { name: text(folderName), attributes: attributesOf(folderAttributes), children: [] }
      into.children.push(named)
    } else if (linkAttributes !== undefined) {
      const url = attributesOf(linkAttributes).HREF ?? ''
      if (/^(https?|file):/i.test(url)) into.children.push({ url, title: text(linkTitle) || url })
    } else if (token.startsWith('</')) {
      if (open.length > 1) open.pop()
    } else if (open.length <= MAX_DEPTH) {
      open.push(named ?? into)
      named = undefined
    }
  }
  const file: BookmarksFile = { spaces: [], favorites: [], loose: [] }
  for (const child of root.children) {
    if (!('children' in child)) file.loose.push(...pinnedFrom([child], now))
    else if ('YARC_SPACE' in child.attributes) file.spaces.push(spaceFrom(child, now))
    else if ('YARC_FAVORITES' in child.attributes) file.favorites.push({ profile: child.attributes.YARC_FAVORITES, items: tabsIn(child, now) })
    else file.loose.push(...pinnedFrom([child], now))
  }
  return file
}

function spaceFrom(folder: RawFolder, now: number): FileSpace {
  const { YARC_EMOJI: emoji, YARC_COLOR: color, YARC_COLOR2: color2 } = folder.attributes
  const name = emoji && folder.name.startsWith(emoji) ? folder.name.slice(emoji.length).trim() : folder.name
  const isToday = (child: RawFolder['children'][number]) => 'children' in child && 'YARC_TODAY' in child.attributes
  const today = folder.children.filter(isToday).flatMap((child) => tabsIn(child as RawFolder, now).map(({ savedUrl: _saved, ...tab }) => tab))
  return { name: name || 'Space', emoji, color: validColor(color), color2: validColor(color2), pinned: pinnedFrom(folder.children.filter((child) => !isToday(child)), now), today }
}

function pinnedFrom(children: RawFolder['children'], now: number): PinnedNode[] {
  return children.map((child): PinnedNode =>
    'children' in child
      ? { kind: 'folder', id: randomUUID(), name: child.name || 'Untitled folder', open: false, children: pinnedFrom(child.children, now) }
      : { kind: 'tab', ...tabFrom(child, now) }
  )
}

function tabsIn(folder: RawFolder, now: number): TabItem[] {
  return folder.children.flatMap((child) => ('children' in child ? tabsIn(child, now) : [tabFrom(child, now)]))
}

function tabFrom(link: RawLink, now: number): TabItem {
  return { id: randomUUID(), url: link.url, title: link.title, savedUrl: link.url, lastActive: now }
}

function attributesOf(source: string): Record<string, string> {
  const attributes = source.matchAll(/([A-Z_][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)
  return Object.fromEntries([...attributes].map(([, name, double, single, bare]) => [name.toUpperCase(), decode(double ?? single ?? bare)]))
}

function text(html: string): string {
  return decode(html).trim()
}

function decode(html: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
  return html.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] !== '#') return named[code.toLowerCase()] ?? entity
    const point = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : Number(code.slice(1))
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity
  })
}

const validColor = (color: string | undefined) => (color && /^#[0-9a-f]{3,8}$/i.test(color) ? color : undefined)
