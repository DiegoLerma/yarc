import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { settingNamed } from '../../src/main/features/command-words.ts'
import { arrange, type Candidate } from '../../src/main/features/search-rank.ts'
import { BINDINGS } from '../../src/shared/keymap.ts'
import { cutAtMatches, findSettings, SETTINGS, SETTINGS_SECTIONS } from '../../src/shared/settings-list.ts'
import type { Settings, SettingsSection } from '../../src/shared/types.ts'

const settingsNow = (settings: Partial<Settings> = {}, platform: NodeJS.Platform = 'win32') => ({
  platform,
  incognito: false,
  settings: { aiHints: true, aiHintsOff: [], aiHintsQuiet: [], addressInSidebar: false, ...settings } as unknown as Settings
})
const foundBy = (typed: string, now = settingsNow()) => findSettings(typed, now).map((found) => found.title)

describe('searching Settings', () => {
  test('a setting is found by its name, by other words people use for it, and by what its explanation says', () => {
    const firstFor = {
      'search eng': 'Search engine',
      'dark mode': 'Theme',
      adblock: 'Block ads and trackers',
      'ad blocker': 'Block ads and trackers',
      'picture in picture': 'Float playing videos when you leave their tab',
      mouse: 'Address in the sidebar',
      cookies: 'Profiles',
      camera: 'Site Permissions',
      hotkeys: 'Keyboard Shortcuts',
      dropbox: 'Sync',
      bookmarks: 'Bookmarks file',
      safari: 'Bookmarks file',
      mcp: 'AI Apps',
      version: 'About'
    }
    for (const [typed, title] of Object.entries(firstFor)) assert.equal(foundBy(typed)[0], title, typed)
    assert.ok(foundBy('default browser').includes('Open links from other apps in a Little Window'))
  })

  test('what has the word in its name comes first, then what is also called that, then what mentions it', () => {
    assert.deepEqual(foundBy('import'), ['Import & Export', 'Arc', 'Zen', 'Chromium browsers', 'Bookmarks file', 'Export'])
  })

  test('every typed word has to begin a word, in any order and any case', () => {
    assert.deepEqual(foundBy('RIGHT side'), ['Sidebar on the right'])
    assert.deepEqual(foundBy('idebar'), [])
    assert.deepEqual(foundBy('sidebar banana'), [])
    assert.equal(foundBy('import & export')[0], 'Import & Export')
  })

  test('nothing typed, or only signs, finds nothing', () => {
    for (const typed of ['', '  ', '&', '(']) assert.deepEqual(foundBy(typed), [])
  })

  test('a setting is only found while its row is there', () => {
    assert.ok(foundBy('address').includes('Address in the sidebar'))
    assert.ok(!foundBy('address', settingsNow({}, 'darwin')).includes('Address in the sidebar'))
    assert.deepEqual(foundBy('boosts', settingsNow({}, 'darwin')), ['Boosts from Arc'])
    assert.deepEqual(foundBy('boosts'), [])
    assert.ok(!foundBy('title bar').includes('Lock the title bar'))
    assert.equal(foundBy('title bar', settingsNow({ addressInSidebar: true }))[0], 'Lock the title bar')
  })

  test('the typed words are marked in the name where they begin a word', () => {
    const marked = (title: string, typed: string) => cutAtMatches(title, typed).filter((piece) => piece.matched).map((piece) => piece.text)
    assert.deepEqual(marked('Little Window profile', 'win LITTLE'), ['Little', 'Win'])
    assert.deepEqual(marked('Theme', 'dark'), [])
  })

  test('no two settings share a name', () => {
    const titles: string[] = [...SETTINGS_SECTIONS.map((section) => section.label), ...Object.values(SETTINGS).map((setting) => setting.title)]
    assert.equal(new Set(titles).size, titles.length)
  })
})

describe('Settings sections in the command bar', () => {
  const section = (id: SettingsSection, label: string, words: string) => settingNamed(id, label, words, { type: 'overlay', mode: { kind: 'settings', section: id } })
  const rowsFor = (typed: string, others: Candidate[] = []) =>
    arrange(typed, { kind: 'suggestion', id: 'search', title: `Search "${typed}"` }, [section('profiles', 'Profiles', 'accounts'), section('sites', 'Site Permissions', ''), ...others]).map((row) => row.title)

  test('typing a section’s name offers it after the search', () => {
    assert.deepEqual(rowsFor('profiles'), ['Search "profiles"', 'Settings: Profiles'])
    assert.deepEqual(rowsFor('permis'), ['Search "permis"', 'Settings: Site Permissions'])
    assert.deepEqual(rowsFor('camera'), ['Search "camera"', 'Settings: Site Permissions'])
    assert.deepEqual(rowsFor('settings camera'), ['Search "settings camera"', 'Settings: Site Permissions'])
  })

  test('naming it as the bar does, with or without the colon, goes to it with Enter', () => {
    assert.deepEqual(rowsFor('settings: prof'), ['Settings: Profiles', 'Search "settings: prof"'])
    assert.deepEqual(rowsFor('settings profiles'), ['Settings: Profiles', 'Search "settings profiles"'])
  })

  test('it comes after every page, tab and command with the typed words', () => {
    const mentionsIt: Candidate = { source: 'archive', result: { kind: 'archive', id: 'arch:1', title: 'Our userprofiles', url: 'https://a.example/' } }
    assert.deepEqual(rowsFor('profiles', [mentionsIt]), ['Search "profiles"', 'Our userprofiles', 'Settings: Profiles'])
  })

  test('typing only “settings” doesn’t list them all', () => {
    assert.deepEqual(rowsFor('settings'), ['Search "settings"'])
  })

  test('the commands that open a section are called like the section', () => {
    const sections = new Set<string>(SETTINGS_SECTIONS.map((entry) => `Settings: ${entry.label}`))
    const commands = BINDINGS.filter((binding) => binding.title.startsWith('Settings: ')).map((binding) => binding.title)
    assert.equal(commands.length, 3)
    for (const title of commands) assert.ok(sections.has(title), title)
  })
})
