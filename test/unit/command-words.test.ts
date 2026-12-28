// What people call things in the command bar (⌘T): which words run a command with Enter, which only show it below the search, and which are left to the search.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { commandNamed, moveTabTo, settingNamed, switchToSpace } from '../../src/main/features/command-words.ts'
import { arrange, type Candidate } from '../../src/main/features/search-rank.ts'
import { commandBarRows } from '../../src/shared/command-bar-rows.ts'
import { BINDINGS } from '../../src/shared/keymap.ts'
import { SETTINGS, SETTINGS_SECTIONS, type SettingId } from '../../src/shared/settings-list.ts'
import type { SearchResult } from '../../src/shared/types.ts'

const NOW = Date.parse('2026-11-20T12:00:00Z')

const NAMED_BY_WHAT_THEY_DO_NOW: Record<string, string> = { 'Toggle Sidebar': 'Hide Sidebar', 'Pin / Unpin Tab': 'Pin Tab', 'Mute / Unmute Tab': 'Mute Tab', 'Read This Page / Close Reader': 'Read This Page', 'Install Update': 'Restart to Update' }
const inSettings = (section: 'general') => ({ type: 'overlay', mode: { kind: 'settings', section } }) as const

/** A window with a tab in Personal, the spaces Work and Lisbon trip, and a folder Reading list. */
function everythingInTheBar(): Candidate[] {
  const commands = BINDINGS.filter((binding) => binding.palette).map(({ title }) => NAMED_BY_WHAT_THEY_DO_NOW[title] ?? title)
  const settings = (Object.keys(SETTINGS) as SettingId[]).filter((id) => SETTINGS[id].section === 'general')
  const spaces = [{ id: 'work', name: 'Work', emoji: '💼', color: '#2f8f83' }, { id: 'lisbon', name: 'Lisbon trip', color: '#d9704a' }]
  return [
    ...settings.map((id) => settingNamed(id, SETTINGS[id].title, SETTINGS[id].alsoCalled ?? '', inSettings('general'))),
    ...SETTINGS_SECTIONS.map(({ id, label, alsoCalled }) => settingNamed(id, label, alsoCalled, inSettings('general'))),
    ...[...commands, 'Go Back', 'Go Forward', 'Add to Favorites', 'Delete Space…'].map((title) => commandNamed({ id: `cmd:${title}`, title })),
    ...spaces.map(({ id, name }) => moveTabTo(name, { id })),
    moveTabTo('Reading list', { id: 'reading', icon: 'folder' }),
    moveTabTo('New Folder', { id: 'new', icon: 'folder' }),
    ...spaces.map(switchToSpace)
  ]
}

function typeInBar(typed: string, pages: Candidate[] = [], suggestions: string[] = []): string[] {
  const search: SearchResult = { kind: 'suggestion', id: `search:${typed}`, title: typed, url: typed }
  return commandBarRows(typed, arrange(typed, search, [...everythingInTheBar(), ...pages], NOW), suggestions).map((row) => (row.id === search.id ? `Search "${typed}"` : row.title))
}

describe('words that clearly mean a command run it with Enter', () => {
  const meant: Record<string, string[]> = {
    'Hide Sidebar': ['hide sidebar', 'hide the sidebar', 'toggle sidebar', 'close sidebar'],
    'Close Tab': ['close', 'close tab', 'close this tab'],
    'Close Split View': ['close split', 'exit split view', 'unsplit'],
    'Reopen Closed Tab': ['reopen tab', 'undo close tab', 'restore closed tab', 'reopen last closed tab'],
    'Undo Last Sidebar Change': ['undo', 'undo last'],
    'Pin Tab': ['pin', 'pin tab', 'pin this tab', 'bookmark this page', 'add bookmark'],
    'Add to Favorites': ['add to favorites', 'add to favourites', 'add this tab to favorites', 'favorite'],
    'Mute Tab': ['mute', 'mute tab', 'mute this tab', 'mute site'],
    'Move Tab to Work': ['move to', 'move to work', 'move tab to work', 'move this tab to work', 'send to work'],
    'Move Tab to Lisbon trip': ['move to lisbon'],
    'Move Tab to Reading list': ['move to reading list', 'move to read', 'add to reading list', 'pin to reading list'],
    'Move Tab to New Folder': ['move to new folder'],
    'Switch to Work': ['switch to work', 'go to work', 'focus on work', 'switch space'],
    'New Space': ['new space', 'create a new space'],
    'Edit Space': ['edit space', 'rename space', 'space color', 'edit theme'],
    'Delete Space…': ['delete space', 'delete this space'],
    'New Folder': ['new folder', 'create folder'],
    'New Incognito Window': ['incognito', 'private window', 'new private window'],
    'Clear Browsing Data…': ['clear history', 'clear cookies', 'delete history', 'clear browsing data'],
    'Clear Unpinned Tabs': ['clear', 'clear tabs', 'clear today', 'close all tabs'],
    'Show History': ['history', 'show history'],
    'Settings: Sync': ['history sync', 'sync history'],
    'Show Downloads': ['downloads', 'open downloads'],
    'Copy URL': ['copy link', 'copy url', 'copy address'],
    'Add Split View': ['split view', 'split screen'],
    'Find in Page': ['find in page', 'find on page', 'search page'],
    'Reload Page': ['reload', 'refresh', 'refresh page'],
    'Hard Reload': ['hard reload', 'hard refresh'],
    'Zoom In': ['zoom in', 'make text bigger'],
    'Actual Size': ['reset zoom'],
    'Go Back': ['go back'],
    'Full Screen': ['full screen', 'fullscreen'],
    'Duplicate Tab': ['duplicate', 'duplicate tab'],
    Print: ['print', 'print this page'],
    'Save as PDF': ['save as pdf', 'save this page as pdf', 'print to pdf'],
    'Read This Page': ['reader view', 'reading mode', 'read this page'],
    'View Page Source': ['view source', 'page source'],
    'Developer Tools': ['inspect', 'devtools', 'inspect element'],
    'Capture to Canvas': ['screenshot', 'take a screenshot'],
    'Bend This Site': ['bend', 'bend this site', 'boost', 'boost this site'],
    'All Bends': ['boosts', 'bends'],
    'Make YARC the Default Browser': ['default browser', 'make yarc the default browser'],
    Settings: ['setti', 'settings', 'preferences', 'open settings'],
    'Settings: Theme': ['theme', 'settings theme', 'dark mode', 'dark m', 'light mode', 'night mode', 'dark theme', 'switch to dark mode', 'turn on dark mode'],
    'Settings: Block ads and trackers': ['block ads', 'ad blocker', 'turn off ad blocker'],
    'Settings: Import & Export': ['import bookmarks', 'import history'],
    'Import from Chrome': ['import from chrome', 'import from edge'],
    'Settings: Search engine': ['search engine', 'default search engine', 'change search engine'],
    'Settings: Extensions': ['extensions', 'manage extensions'],
    'Settings: Site Permissions': ['site settings', 'site permissions'],
    'Settings: Keyboard Shortcuts': ['keyboard shortcuts', 'open shortcuts']
  }
  for (const [row, texts] of Object.entries(meant)) {
    test(row, () => assert.deepEqual(texts.map((typed) => [typed, typeInBar(typed)[0]]), texts.map((typed) => [typed, row])))
  }
})

test('while the reader is open, the words for reading and for closing it both close it', () => {
  const closeReader = commandNamed({ id: 'cmd:readPage', title: 'Close Reader' })
  const found = (typed: string) => arrange(typed, { kind: 'suggestion', id: 'search', title: typed, url: typed }, [closeReader], NOW)[0].title
  const words = ['close reader', 'close the reader', 'exit reader', 'exit reader mode', 'leave the reader', 'reader view', 'reading mode']
  assert.deepEqual(words.map(found), words.map(() => 'Close Reader'))
  assert.equal(found('reader'), 'reader', 'on its own more often a search')
})

test('words that people also search for stay a search, however many commands have them', () => {
  const searches = [
    'pin code', 'pin code sim card', 'pinterest', 'dark mode css', 'dark mode in excel', 'dark', 'dark souls', 'light', 'theme park', 'theme park tickets', 'themes for vscode',
    'move', 'move to amsterdam', 'moving to lisbon', 'mute swan', 'mute button teams', 'history of rome', 'history channel', 'clear skies', 'clear glass', 'clear cache iphone', 'close encounters',
    'open', 'open ai', 'open street map', 'new', 'new york times', 'new balance', 'new window curtains', 'new folder in outlook', 'zoom', 'zoom meeting', 'zoom background', 'next', 'next js', 'next bus', 'switch',
    'nintendo switch', 'switch games', 'make', 'make pancakes', 'find', 'find my iphone', 'find a dentist', 'full', 'full moon', 'full screen mode in word', 'copy', 'copy paste emoji', 'copyright', 'save', 'save the date',
    'print shop', 'print photos', 'block', 'block island', 'block ads on youtube', 'home', 'home depot', 'back', 'back pain', 'forward', 'work', 'work boots', 'share', 'share price', 'camera', 'camera shop',
    'location', 'library', 'library near me', 'profile picture', 'sync', 'update', 'help', 'the', 'favorite recipes', 'add to calendar', 'add to cart', 'pin to taskbar', 'switch to linux', 'import from china', 'delete', 'delete facebook account', 'duplicate key', 'refresh rate', 'reload ammo', 'undo send gmail',
    'inspect a car', 'screenshot windows 11', 'split', 'split the bill', 'space', 'space station', 'settings iphone', 'google', 'bing', 'extensions for hair', 'download', 'history books', 'tab', 'page', 'import', 'export', 'archive', 'bookmarks', 'music', 'volume',
    'bend oregon', 'boost mobile', 'undo tab chrome', 'incognito film', 'save as jpg', 'turn off iphone', 'go to sleep music', 'clear all cookies safari'
  ]
  assert.deepEqual(searches.filter((typed) => typeInBar(typed)[0] !== `Search "${typed}"`), [])
})

test('words that only hint at a command or a setting show it below the search', () => {
  const found: Record<string, string> = {
    dark: 'Settings: Theme', theme: 'Edit Space', color: 'Edit Space', background: 'Edit Space', adblock: 'Settings: Block ads and trackers', adblocker: 'Settings: Block ads and trackers', kagi: 'Settings: Search engine',
    camera: 'Settings: Site Permissions', location: 'Settings: Site Permissions', archive: 'Open Library', 'picture in picture': 'Settings: Float playing videos when you leave their tab', bookmarks: 'Export Spaces as Bookmarks',
    cookies: 'Clear Browsing Data…', cache: 'Clear Browsing Data…', sidebar: 'Hide Sidebar', work: 'Switch to Work', split: 'Add Split View', pdf: 'Save as PDF', icloud: 'Settings: Sync', plugins: 'Settings: Extensions', hotkeys: 'Settings: Keyboard Shortcuts', zoom: 'Zoom In', 'text size': 'Zoom In'
  }
  const suggestions = ['one', 'two', 'three', 'four'].map((word) => `${word} more`)
  assert.deepEqual(Object.entries(found).filter(([typed, row]) => !typeInBar(typed, [], suggestions).includes(row)), [])
})

test('when several commands are clearly meant they come before the search, which stays in the bar', () => {
  assert.deepEqual(typeInBar('theme').slice(0, 3), ['Settings: Theme', 'Edit Space', 'Search "theme"'])
  assert.deepEqual(typeInBar('save as').slice(0, 2), ['Save as PDF', 'Save Page As'])
  assert.deepEqual(typeInBar('move to'), ['Move Tab to Work', 'Move Tab to Lisbon trip', 'Move Tab to Reading list', 'Move Tab to New Folder', 'Search "move to"'])
})

test('a site in use whose address starts with the word keeps Enter, and so does a tab with that name', () => {
  const visited = (url: string, title: string): Candidate => ({ source: 'history', result: { kind: 'history', id: `hist:${url}`, title, url }, visitCount: 20, lastVisit: NOW, addresses: [url] })
  assert.equal(typeInBar('pin', [visited('https://pinboard.example/', 'Pinboard')])[0], 'Pinboard')
  assert.equal(typeInBar('theme', [visited('https://themes.example/', 'Themes')])[0], 'Themes')
  const tab: Candidate = { source: 'tab', result: { kind: 'tab', id: 'tab:1', title: 'History of Rome', url: 'https://rome.example/' }, loaded: true, visitCount: 1 }
  assert.equal(typeInBar('history', [tab])[0], 'History of Rome')
})

test('a common word leaves room for the search engine’s suggestions', () => {
  for (const typed of ['site', 'text', 'backup', 'dar', 'google', 'del', 'clear', 'open']) {
    const rows = typeInBar(typed, [], [`${typed} one`, `${typed} two`, `${typed} three`, `${typed} four`])
    assert.ok(rows.includes(`${typed} one`), `${typed}: ${rows.join(', ')}`)
  }
})

test('one or two letters find commands by their own names only', () => {
  assert.deepEqual(typeInBar('da'), ['Search "da"', 'Clear Browsing Data…'])
})
