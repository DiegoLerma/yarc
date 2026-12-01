import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bookmarksHtml } from '../../src/main/features/export-files.ts'
import { parseBookmarksHtml } from '../../src/main/importers/bookmarks-file.ts'
import type { PinnedNode, Profile, Space } from '../../src/shared/types.ts'

const outline = (nodes: PinnedNode[]): string[] =>
  nodes.map((node) => (node.kind === 'tab' ? `${node.title} <${node.savedUrl}>` : node.kind === 'folder' ? `[${node.name}: ${outline(node.children).join(', ')}]` : ''))

test('a file YARC exported comes back as its spaces, with emoji, colors, folders and favorites', () => {
  const profiles: Profile[] = [{ id: 'p', name: 'Me', favorites: [{ id: 'm', url: 'https://mail.example/', title: 'Mail', lastActive: 0 }] }]
  const spaces: Space[] = [
    {
      id: 'w',
      name: 'Work & play',
      emoji: '💼',
      color: '#4a6cf7',
      color2: '#8b5cf6',
      profileId: 'p',
      pinned: [
        { kind: 'tab', id: 't', url: 'https://docs.example/?a=1&b=2', title: 'Docs <home>', savedUrl: 'https://docs.example/?a=1&b=2', lastActive: 0 },
        { kind: 'folder', id: 'f', name: 'Reading', open: true, children: [{ kind: 'tab', id: 'n', url: 'https://news.example/', title: 'News', lastActive: 0 }] }
      ],
      today: [{ id: 'o', url: 'https://open.example/', title: 'Open now', lastActive: 0 }],
      splits: []
    }
  ]
  const file = parseBookmarksHtml(bookmarksHtml({ profiles, spaces }))
  assert.deepEqual(
    file.spaces.map(({ name, emoji, color, color2 }) => ({ name, emoji, color, color2 })),
    [{ name: 'Work & play', emoji: '💼', color: '#4a6cf7', color2: '#8b5cf6' }]
  )
  assert.deepEqual(outline(file.spaces[0].pinned), ['Docs <home> <https://docs.example/?a=1&b=2>', '[Reading: News <https://news.example/>]'])
  assert.deepEqual(file.favorites.map((group) => [group.profile, group.items.map((item) => item.url)]), [['', ['https://mail.example/']]])
  assert.deepEqual(file.loose, [])
})

test('a space’s open tabs come back open, not pinned', () => {
  const spaces: Space[] = [
    { id: 's', name: 'Home', color: '#000000', profileId: 'p', pinned: [], today: [{ id: 'o', url: 'https://open.example/', title: 'Open now', lastActive: 0 }], splits: [] }
  ]
  const [space] = parseBookmarksHtml(bookmarksHtml({ profiles: [], spaces })).spaces
  assert.deepEqual(space.pinned, [])
  assert.deepEqual(space.today.map((tab) => tab.url), ['https://open.example/'])
  assert.equal(space.today[0].savedUrl, undefined)
})

test('another browser’s file comes in as folders and links; scripts and browser pages are left out', () => {
  const firefox = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks Menu</H1>
<DL><p>
    <DT><A HREF="https://mozilla.org/" ADD_DATE="1">Mozilla &#8212; home</A>
    <DT><A HREF="javascript:alert(1)">A bookmarklet</A>
    <DT><A HREF="place:sort=8">Recent tags</A>
    <DT><H3 ADD_DATE="1" PERSONAL_TOOLBAR_FOLDER="true">Bookmarks Toolbar</H3>
    <DL><p>
        <DT><H3>Recipes</H3>
        <DL><p>
            <DT><A HREF="https://food.example/soup">Soup</A>
        </DL><p>
        <DT><A HREF="https://news.example/">News</A>
    </DL><p>
</DL>`
  const file = parseBookmarksHtml(firefox)
  assert.deepEqual(file.spaces, [])
  assert.deepEqual(outline(file.loose), ['Mozilla — home <https://mozilla.org/>', '[Bookmarks Toolbar: [Recipes: Soup <https://food.example/soup>], News <https://news.example/>]'])
})

test('a broken file reads as far as it makes sense', () => {
  assert.deepEqual(outline(parseBookmarksHtml('<DL><DT><H3>Open</H3><DL><DT><A HREF="https://a.example/">A</A>').loose), ['[Open: A <https://a.example/>]'])
  assert.deepEqual(parseBookmarksHtml('not a bookmarks file'), { spaces: [], favorites: [], loose: [] })
})

test('attributes in single quotes or without quotes are read too', () => {
  const html = `<DL><p><DT><A HREF='https://single.example/'>Single</A><DT><A HREF=https://bare.example/ ADD_DATE=1>Bare</A></DL><p>`
  assert.deepEqual(outline(parseBookmarksHtml(html).loose), ['Single <https://single.example/>', 'Bare <https://bare.example/>'])
})
