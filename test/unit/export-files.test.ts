import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bendFiles, bookmarksHtml, extensionsHtml, historyCsv } from '../../src/main/features/export-files.ts'
import type { Bend } from '../../src/shared/bends.ts'
import type { Profile, Space, TabItem } from '../../src/shared/types.ts'

const tab = (url: string, title: string, saved?: Partial<TabItem>): TabItem => ({ id: url, url, title, lastActive: 0, ...saved })

const space = (name: string, pinned: Space['pinned'], emoji?: string): Space => ({
  id: name,
  name,
  emoji,
  color: '#000000',
  profileId: 'p',
  pinned,
  today: [tab('https://today.example/', 'Today tab')],
  splits: []
})

test('exported bookmarks have a folder per space with its pinned tabs and folders, and the favorites', () => {
  const profiles: Profile[] = [{ id: 'p', name: 'Me', favorites: [tab('https://mail.example/', 'Mail')] }]
  const spaces = [
    space('Work', [
      { kind: 'tab', ...tab('https://now.example/page', 'Moved on', { savedUrl: 'https://docs.example/?a=1&b=2', savedTitle: 'Docs <home>' }) },
      { kind: 'folder', id: 'f', name: 'Reading', open: false, children: [{ kind: 'tab', ...tab('https://news.example/', 'News "daily"') }] },
      { kind: 'canvas', id: 'c', name: 'Board', lastActive: 0 }
    ], '💼'),
    space('Empty', [])
  ]
  const html = bookmarksHtml({ profiles, spaces })
  assert.match(html, /^<!DOCTYPE NETSCAPE-Bookmark-file-1>/)
  assert.ok(html.includes('<DT><H3 YARC_FAVORITES="">Favorites</H3>\n    <DL><p>\n        <DT><A HREF="https://mail.example/">Mail</A>\n    </DL><p>'))
  assert.ok(html.includes('<DT><H3 YARC_SPACE="" YARC_EMOJI="💼" YARC_COLOR="#000000">💼 Work</H3>'))
  assert.ok(html.includes('<A HREF="https://docs.example/?a=1&amp;b=2">Docs &lt;home&gt;</A>'))
  assert.ok(html.includes('        <DT><H3>Reading</H3>\n        <DL><p>\n            <DT><A HREF="https://news.example/">News &quot;daily&quot;</A>'))
  assert.ok(html.includes('<DT><H3 YARC_SPACE="" YARC_COLOR="#000000">Empty</H3>\n    <DL><p>\n        <DT><H3 YARC_TODAY="">Open tabs</H3>'))
  assert.ok(html.includes('<DT><H3 YARC_TODAY="">Open tabs</H3>\n        <DL><p>\n            <DT><A HREF="https://today.example/">Today tab</A>'))
  assert.ok(!html.includes('Board') && !html.includes('now.example'))
  assert.ok(html.trimEnd().endsWith('</DL><p>'))
})

test('exported bookmarks name the favorites by profile when there are several, and skip empty ones', () => {
  const profiles: Profile[] = [
    { id: 'a', name: 'Home', favorites: [tab('https://a.example/', 'A')] },
    { id: 'b', name: 'Work', favorites: [] }
  ]
  const html = bookmarksHtml({ profiles, spaces: [] })
  assert.ok(html.includes('<H3 YARC_FAVORITES="Home">Favorites (Home)</H3>'))
  assert.ok(!html.includes('Favorites (Work)'))
})

test('the exported extension list links each profile’s extensions to the Chrome Web Store', () => {
  const profiles: Profile[] = [
    { id: 'a', name: 'Home', favorites: [] },
    { id: 'b', name: 'Work', favorites: [] }
  ]
  const html = extensionsHtml(profiles, { a: [{ id: 'abc', name: 'Dark <Reader>' }] })
  assert.ok(html.includes('<DT><H3>Home</H3>\n    <DL><p>\n        <DT><A HREF="https://chromewebstore.google.com/detail/abc">Dark &lt;Reader&gt;</A>'))
  assert.ok(!html.includes('Work'))
})

test('exported history quotes every cell and keeps a title from running as a spreadsheet formula', () => {
  const csv = historyCsv([{ profile: 'Me', time: Date.UTC(2026, 0, 2), title: '=HYPERLINK("x")', url: 'https://a.example/?q=1,2' }])
  assert.equal(csv, 'Visited,Title,URL,Profile\r\n"2026-01-02T00:00:00.000Z","\'=HYPERLINK(""x"")","https://a.example/?q=1,2","Me"\r\n')
})

test('exported Bends save their styles and scripts under names that don’t collide', () => {
  const bend = (name: string, extra: Partial<Bend>): Bend => ({ id: name, name, sites: ['a.example'], when: {}, look: {}, zaps: [], css: '', order: 0, ...extra }) as Bend
  const files = bendFiles([bend('Quiet/news', { css: 'p { color: red }' }), bend('quiet news', { script: { code: 'alert(1)', runAt: 'ready' } } as Partial<Bend>), bend('Empty', {})])
  assert.deepEqual(files.map((file) => file.name), ['Quiet news.user.css', 'quiet news 2.user.js'])
  assert.match(files[0].content, /color: red/)
  assert.match(files[1].content, /@match\s+\*:\/\/a\.example\/\*/)
})

test('exported history lists every profile’s visits newest first', () => {
  const csv = historyCsv([
    { profile: 'A', time: 1, title: 'old', url: 'https://a.example/' },
    { profile: 'B', time: 2, title: 'new', url: 'https://b.example/' }
  ])
  assert.ok(csv.indexOf('"new"') < csv.indexOf('"old"'))
})

test('an exported Bend named after a Windows device does not become that device', () => {
  const bend = (name: string) => ({ id: name, name, sites: [], when: {}, look: {}, zaps: [], css: 'p {}', order: 0 }) as unknown as Bend
  assert.deepEqual(bendFiles([bend('nul'), bend('COM1.txt'), bend('Console')]).map((file) => file.name), ['Bend nul.user.css', 'Bend COM1.txt.user.css', 'Console.user.css'])
})
