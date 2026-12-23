// The command bar (⌘T): which rows it shows for what was typed, and in which order, like Arc.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { History } from '../../src/main/core/history.ts'
import { arrange, historyCandidates, searchedFor, type Candidate } from '../../src/main/features/search-rank.ts'
import { BINDINGS } from '../../src/shared/keymap.ts'
import { commandBarRows } from '../../src/shared/command-bar-rows.ts'
import type { SearchResult } from '../../src/shared/types.ts'

const NOW = Date.parse('2026-11-20T12:00:00Z')
const DAY = 864e5

const command = (title: string): Candidate => ({ source: 'command', result: { kind: 'command', id: `cmd:${title}`, title } })

const openTab = (title: string, url: string): Candidate => ({
  source: 'tab',
  result: { kind: 'tab', id: `tab:${url}`, title, url },
  loaded: true
})

function visited(url: string, title: string, { visits = 1, daysAgo = 1 } = {}): Candidate {
  return { source: 'history', result: { kind: 'history', id: `hist:${url}`, title, url }, visitCount: visits, lastVisit: NOW - daysAgo * DAY }
}

const canvasNamed = (title: string): Candidate => ({
  source: 'canvas',
  result: { kind: 'canvas', id: `canvas:${title}`, title, target: title }
})

const archived = (title: string, url: string): Candidate => ({ source: 'archive', result: { kind: 'archive', id: `arch:${url}`, title, url } })

/** The rows the bar shows for `typed`, by title; the search for what was typed reads `Search "…"`. */
function typeInBar(typed: string, everything: Candidate[]): string[] {
  const searchRow: SearchResult = { kind: 'suggestion', id: `search:${typed}`, title: typed, url: typed, subtitle: 'Search Google' }
  return arrange(typed, searchRow, everything, NOW).map((row) => (row === searchRow ? `Search "${typed}"` : row.title))
}

describe('the top hit, above the search for what was typed', () => {
  test("typing a command's first letters puts that command first", () => {
    const rows = typeInBar('setti', [
      visited('https://dev.azure.com/org/_settings/permissions', 'Settings · Permissions', { visits: 139 }),
      openTab('Settings · Overview', 'https://dev.azure.com/org/_settings/'),
      command('Settings')
    ])
    assert.deepEqual(rows, ['Settings', 'Search "setti"', 'Settings · Overview', 'Settings · Permissions'])
  })

  test('an open tab whose name starts with what was typed is the top hit', () => {
    assert.deepEqual(typeInBar('inbox', [openTab('Inbox (3)', 'https://mail.google.com/')]), ['Inbox (3)', 'Search "inbox"'])
  })

  test('a visited site whose address starts with what was typed is the top hit, so its address completes inline', () => {
    assert.deepEqual(typeInBar('git', [visited('https://github.com/', 'GitHub')]), ['GitHub', 'Search "git"'])
  })

  test("typing a site's name completes to its front page when that was visited, not to its busiest page", () => {
    const rows = typeInBar('linear', [
      visited('https://linear.app/team/cycle', 'Cycle 31', { visits: 150 }),
      visited('https://linear.app/', 'Linear', { visits: 2 })
    ])
    assert.deepEqual(rows, ['Linear', 'Search "linear"', 'Cycle 31'])
  })

  test('the search comes first when nothing starts with what was typed', () => {
    assert.deepEqual(typeInBar('perm', [openTab('Settings · Permissions', 'https://dev.azure.com/org/_settings/permissions')]), [
      'Search "perm"',
      'Settings · Permissions'
    ])
  })

  test('a visited page whose title starts with what was typed comes after the search, because Enter would not show where it goes', () => {
    const pipelines = visited('https://dev.azure.com/org/_build', 'Pipelines - Recent', { visits: 2552 })
    assert.deepEqual(typeInBar('pipe', [pipelines]), ['Search "pipe"', 'Pipelines - Recent'])
  })

  test('a typed address stays first, before history on that site', () => {
    const typedAddress: SearchResult = { kind: 'url', id: 'url:https://github.com', title: 'https://github.com', url: 'https://github.com' }
    const rows = arrange('github.com', typedAddress, [visited('https://github.com/yenebeb/yarc', 'yarc')], NOW)
    assert.deepEqual(rows.map((r) => r.title), ['https://github.com', 'yarc'])
  })

  test('a visited site or open tab beats a command when what was typed is only a short prefix', () => {
    const exRows = typeInBar('ex', [
      command('Export Everything'),
      command('Export Spaces as Bookmarks'),
      visited('https://exa.example/', 'Exa', { visits: 2 })
    ])
    assert.deepEqual(exRows, ['Exa', 'Search "ex"', 'Export Everything', 'Export Spaces as Bookmarks'])

    const neRows = typeInBar('ne', [command('New Space'), visited('https://netflix.example/', 'Netflix', { visits: 20 })])
    assert.deepEqual(neRows, ['Netflix', 'Search "ne"', 'New Space'])

    const booRows = typeInBar('boo', [
      { source: 'command', alias: 'Boosts', result: { kind: 'command', id: 'cmd:allBends', title: 'All Bends' } },
      visited('https://booking.example/', 'Booking', { visits: 5 })
    ])
    assert.deepEqual(booRows, ['Booking', 'Search "boo"', 'All Bends'])

    const tabRows = typeInBar('ex', [command('Export Everything'), openTab('Exa Docs', 'https://exa.example/docs')])
    assert.deepEqual(tabRows, ['Exa Docs', 'Search "ex"', 'Export Everything'])
  })

  test('a short prefix does not promote a command above web search when no site or tab matches', () => {
    assert.deepEqual(typeInBar('ex', [command('Export Everything')]), ['Search "ex"', 'Export Everything'])
    assert.deepEqual(typeInBar('cl', [command('Close Tab'), command('Clear Unpinned Tabs')]), ['Search "cl"', 'Close Tab', 'Clear Unpinned Tabs'])
  })

  test('a command typed in full stays top hit above history titles sharing its prefix', () => {
    const rows = typeInBar('settings', [
      visited('https://a.example/s1', 'Settings · Account', { visits: 50 }),
      visited('https://b.example/s2', 'Settings · Billing', { visits: 40 }),
      visited('https://c.example/s3', 'Settings · Security', { visits: 30 }),
      visited('https://d.example/s4', 'Settings · Team', { visits: 20 }),
      command('Settings')
    ])
    assert.deepEqual(rows.slice(0, 3), ['Settings', 'Search "settings"', 'Settings · Account'])
  })

  test('a visited site beats a first-word-only command match, while the command still wins when no site competes', () => {
    const withSite = typeInBar('clear', [command('Clear Unpinned Tabs'), visited('https://clearbit.example/', 'Clearbit', { visits: 10 })])
    assert.deepEqual(withSite, ['Clearbit', 'Search "clear"', 'Clear Unpinned Tabs'])

    const alone = typeInBar('clear', [command('Clear Unpinned Tabs')])
    assert.deepEqual(alone, ['Clear Unpinned Tabs', 'Search "clear"'])
  })

  test('Clear Browsing Data is found by what it clears, and leaves Enter after “clear” and “delete” as it was', () => {
    const commands = BINDINGS.filter((binding) => binding.palette).map(({ id, title, alias }): Candidate => ({ source: 'command', alias, result: { kind: 'command', id: `cmd:${id}`, title } }))
    for (const typed of ['history', 'cookies', 'cache', 'delete', 'browsing data']) assert.ok(typeInBar(typed, commands).includes('Clear Browsing Data…'), `found for "${typed}"`)
    assert.equal(typeInBar('clear history', commands)[0], 'Clear Browsing Data…')
    assert.equal(typeInBar('clear', commands)[0], 'Clear Unpinned Tabs')
    assert.equal(typeInBar('delete', commands)[0], 'Search "delete"')
  })

  test('a multi-word command stays the top hit continuously as you keep typing into its second word', () => {
    for (const typed of ['clear', 'clear u', 'clear un', 'clear unp', 'clear unpi']) {
      assert.equal(typeInBar(typed, [command('Clear Unpinned Tabs')])[0], 'Clear Unpinned Tabs', `top hit for "${typed}"`)
    }
    for (const typed of ['close', 'close s', 'close sp']) {
      assert.equal(typeInBar(typed, [command('Close Tab'), command('Close Split View')])[0], typed === 'close' ? 'Close Tab' : 'Close Split View', `top hit for "${typed}"`)
    }
  })

  test('a visited domain still becomes top hit even when a busier history title starts with what was typed', () => {
    const rows = typeInBar('git', [
      visited('https://notes.example/cheatsheet', 'Git commands cheatsheet', { visits: 500 }),
      visited('https://github.com/', 'GitHub', { visits: 5 }),
      command('Get Extensions (Chrome Web Store)')
    ])
    assert.deepEqual(rows, ['GitHub', 'Search "git"', 'Git commands cheatsheet', 'Get Extensions (Chrome Web Store)'])
  })

  test('a past search for a site root is never promoted as the top hit for that site', () => {
    const pastRoot: Candidate = {
      source: 'history',
      result: { kind: 'pastSearch', id: 'past:https://github.com/', title: 'https://github.com/', url: 'https://github.com/' },
      visitCount: 10,
      lastVisit: NOW - DAY
    }
    const rows = typeInBar('git', [
      visited('https://notes.example/cheatsheet', 'Git commands cheatsheet', { visits: 500 }),
      pastRoot,
      visited('https://github.com/yenebeb/yarc', 'yarc', { visits: 5 })
    ])
    assert.equal(rows[0], 'yarc')
  })
})

describe('what the bar shows once the search engine has answered', () => {
  const rowsFor = (typed: string, everything: Candidate[], suggestions: string[]) => {
    const searchRow: SearchResult = { kind: 'suggestion', id: `search:${typed}`, title: `Search "${typed}"`, url: typed }
    return commandBarRows(typed, arrange(typed, searchRow, everything, NOW), suggestions).map((row) => row.title)
  }

  test('its suggestions come after what matches here, and before what only has the typed letters in order', () => {
    const everything = [command('Settings'), visited('https://example.com/', 'Sttn weekly')]
    assert.deepEqual(rowsFor('sttn', everything, ['sttn radio', 'sttn news']), ['Search "sttn"', 'Sttn weekly', 'sttn radio', 'sttn news', 'Settings'])
  })

  test('for three letters, matches on letters in order show only when nothing else does', () => {
    const farFetched = [command('Previous Space'), command('Reopen Closed Tab')]
    assert.deepEqual(rowsFor('res', farFetched, []), ['Search "res"', 'Previous Space', 'Reopen Closed Tab'])
    assert.deepEqual(rowsFor('res', farFetched, ['restaurant']), ['Search "res"', 'restaurant'])
    assert.deepEqual(rowsFor('res', [...farFetched, command('Reset Zoom')], []), ['Search "res"', 'Reset Zoom'])
  })

  test('a suggestion that is already a row is left out, and five rows fill the bar', () => {
    const everything = [openTab('Our restaurant', 'https://eat.example/')]
    assert.deepEqual(rowsFor('restaurant', everything, ['Our Restaurant', 'restaurant one', 'restaurant two', 'restaurant three', 'restaurant four']), [
      'Search "restaurant"',
      'Our restaurant',
      'restaurant one',
      'restaurant two',
      'restaurant three'
    ])
  })

  test('with nothing typed, five tabs show and the first steps come below them', () => {
    const tabs = [1, 2, 3, 4, 5, 6].map((number): SearchResult => ({ kind: 'tab', id: `tab:${number}`, title: `Tab ${number}` }))
    const step: SearchResult = { kind: 'command', id: 'cmd:tour', title: 'Take the YARC Tour', section: 'Get started' }
    assert.deepEqual(commandBarRows('', [...tabs, step], ['asked for before the field was emptied']).map((row) => row.title), ['Tab 1', 'Tab 2', 'Tab 3', 'Tab 4', 'Tab 5', 'Take the YARC Tour'])
  })
})

describe('canvases in the bar', () => {
  test("typing a canvas's first letters puts it first, above the search for what was typed", () => {
    assert.deepEqual(typeInBar('kitch', [openTab('Kitchen shop with everything for a home cook', 'https://shop.example/kitchen'), canvasNamed('Kitchen ideas')]), [
      'Kitchen ideas',
      'Search "kitch"',
      'Kitchen shop with everything for a home cook'
    ])
  })

  test('a canvas is found by a word in its name too, but not as a top hit', () => {
    assert.deepEqual(typeInBar('ideas', [canvasNamed('Kitchen ideas')]), ['Search "ideas"', 'Kitchen ideas'])
  })

  test('a canvas whose name has nothing of what was typed is left out', () => {
    assert.deepEqual(typeInBar('zebra', [canvasNamed('Kitchen ideas')]), ['Search "zebra"'])
  })
})

describe('the order of the other rows', () => {
  test('a name that starts with what was typed beats one that only contains it, even a command', () => {
    const rows = typeInBar('his', [command('Show History'), visited('https://example.com/rome', 'History of Rome')])
    assert.deepEqual(rows, ['Search "his"', 'History of Rome', 'Show History'])
  })

  test('at the same strength of match, commands and open tabs come before history', () => {
    const rows = typeInBar('page', [visited('https://example.com/', 'Home page', { visits: 500 }), command('Reload Page')])
    assert.deepEqual(rows, ['Search "page"', 'Reload Page', 'Home page'])
  })

  test('a command whose whole name is nearly what was typed beats a long tab title that starts the same', () => {
    const rows = typeInBar('setti', [openTab('Settings · Permissions (Bar of the Future) - Settings', 'https://dev.azure.com/'), command('Settings')])
    assert.deepEqual(rows[0], 'Settings')
  })

  test('of two pages in history, the one visited more often comes first', () => {
    const rows = typeInBar('docs', [visited('https://a.example/docs', 'Docs: once', { visits: 1 }), visited('https://b.example/docs', 'Docs: daily', { visits: 40 })])
    assert.deepEqual(rows, ['Search "docs"', 'Docs: daily', 'Docs: once'])
  })

  test('a page visited yesterday beats one visited as often half a year ago', () => {
    const rows = typeInBar('docs', [
      visited('https://a.example/docs', 'Docs: last spring', { visits: 10, daysAgo: 180 }),
      visited('https://b.example/docs', 'Docs: yesterday', { visits: 10, daysAgo: 1 })
    ])
    assert.deepEqual(rows, ['Search "docs"', 'Docs: yesterday', 'Docs: last spring'])
  })

  test('archived tabs come after history', () => {
    const rows = typeInBar('report', [archived('Report Q3', 'https://example.com/q3'), visited('https://example.com/q4', 'Report Q4')])
    assert.deepEqual(rows, ['Search "report"', 'Report Q4', 'Report Q3'])
  })

  test('typed words find a page in any order', () => {
    assert.deepEqual(typeInBar('future bar', [visited('https://dev.azure.com/', 'Bar of the Future - Repos')]), [
      'Search "future bar"',
      'Bar of the Future - Repos'
    ])
  })

  test('letters typed in order still find a command, after everything that matches better', () => {
    const rows = typeInBar('stg', [command('Settings'), visited('https://example.com/stg', 'Staging')])
    assert.deepEqual(rows, ['Search "stg"', 'Staging', 'Settings'])
  })

  test('leaves out what does not match', () => {
    assert.deepEqual(typeInBar('setti', [command('Reload Page'), visited('https://example.com/', 'Home')]), ['Search "setti"'])
  })

  test('matches titles with accents whether typed with or without them', () => {
    const rows = typeInBar('medico', [
      visited('https://clinica.example/p/1', 'Médico general'),
      openTab('Consultorio médico', 'https://clinica.example/consultorio')
    ])
    assert.deepEqual(rows, ['Search "medico"', 'Médico general', 'Consultorio médico'])
    assert.deepEqual(typeInBar('arbol', [openTab('Árbol de decisiones', 'https://clinica.example/arbol')]), [
      'Árbol de decisiones',
      'Search "arbol"'
    ])
    assert.deepEqual(typeInBar('médico', [visited('https://clinica.example/p/2', 'Medico general')]), [
      'Search "médico"',
      'Medico general'
    ])
  })

  test('keeps symbols like ^, backticks, middle dots, and emoji intact when matching accented titles', () => {
    assert.deepEqual(typeInBar('x^2', [openTab('x^2 – álgebra', 'https://math.example/squares')]), ['x^2 – álgebra', 'Search "x^2"'])
    assert.deepEqual(typeInBar('`foldText`', [visited('https://github.com/org/repo/pull/1', 'Fix `foldText` · Pull Request')]), [
      'Search "`foldText`"',
      'Fix `foldText` · Pull Request'
    ])
    assert.deepEqual(typeInBar('😀', [visited('https://emoji.example/', '😁🨀')]), ['Search "😀"'])
  })
})

describe('searches made before', () => {
  const googled = (query: string, extra = '') => `https://www.google.com/search?q=${encodeURIComponent(query)}${extra}`

  test("reads what was searched from a search engine's results page", () => {
    assert.equal(searchedFor(googled('play on multiple sonos')), 'play on multiple sonos')
    assert.equal(searchedFor('https://duckduckgo.com/?q=lofi+beats'), 'lofi beats')
    assert.equal(searchedFor('https://www.bing.com/search?q=yarc'), 'yarc')
    assert.equal(searchedFor('https://www.google.com/maps?q=amsterdam'), undefined)
    assert.equal(searchedFor('https://github.com/search?q=yarc'), undefined)
  })

  test('shows a past search as what was searched, once, however many result pages it left in history', () => {
    const entries = [
      { url: googled('sonos mac'), title: 'sonos mac - Google Search', visitCount: 2, lastVisit: NOW - DAY },
      { url: googled('sonos mac', '&sca_esv=1&udm=2'), title: 'google.com/search?q=sonos mac', visitCount: 1, lastVisit: NOW }
    ]
    const searches = historyCandidates(entries, 'sonos')
    assert.deepEqual(
      searches.map((s) => ({ kind: s.result.kind, title: s.result.title, opens: s.result.url })),
      [{ kind: 'pastSearch', title: 'sonos mac', opens: 'sonos mac' }]
    )
  })

  test('leaves out the past search for exactly what was typed, because the second row already searches it', () => {
    const entries = [{ url: googled('linear'), title: 'linear - Google Search', visitCount: 1, lastVisit: NOW }]
    assert.deepEqual(historyCandidates(entries, 'linear'), [])
  })

  test('ranks a past search by what was searched, not by the search engine address', () => {
    const entries = [{ url: googled('sonos mac'), title: 'sonos mac - Google Search', visitCount: 1, lastVisit: NOW }]
    assert.deepEqual(typeInBar('goo', historyCandidates(entries, 'goo')), ['Search "goo"'])
  })
})

describe('what history the bar is given', () => {
  function historyOf(pages: { url: string; title: string; visits?: number }[]): History {
    const history = new History(undefined, NOW)
    for (const page of pages) for (let i = 0; i < (page.visits ?? 1); i++) history.visit(page.url, page.title, NOW - DAY)
    return history
  }
  const urlsFound = (history: History, typed: string) => history.search(typed).map((h) => h.url)

  test('finds every page that contains the typed words, not only the eight most visited', () => {
    const runs = Array.from({ length: 30 }, (_, n) => ({ url: `https://ci.example/run/${n}`, title: `Pipeline run ${n}` }))
    assert.equal(urlsFound(historyOf(runs), 'pipeline run').length, runs.length)
  })

  test('finds a page by words that are apart in its title', () => {
    const history = historyOf([{ url: 'https://dev.azure.com/org/_git', title: 'Bar of the Future - Repos' }])
    assert.deepEqual(urlsFound(history, 'future repos'), ['https://dev.azure.com/org/_git'])
  })

  test('finds a site whose address starts with what was typed, even among many busier pages that only contain it', () => {
    const busier = Array.from({ length: 600 }, (_, n) => ({ url: `https://login.example/online/${n}`, title: 'Sign in', visits: 3 }))
    const history = historyOf([...busier, { url: 'https://linear.app/', title: 'Linear' }])
    assert.ok(urlsFound(history, 'lin').includes('https://linear.app/'))
  })

  test('takes % and _ in what was typed literally', () => {
    const history = historyOf([
      { url: 'https://example.com/a_b', title: 'with an underscore' },
      { url: 'https://example.com/axb', title: 'without' }
    ])
    assert.deepEqual(urlsFound(history, 'a_b'), ['https://example.com/a_b'])
  })
})

describe('a command known by another word', () => {
  const bendThisSite: Candidate = { source: 'command', alias: 'Boost This Site', result: { kind: 'command', id: 'cmd:bendSite', title: 'Bend This Site' } }
  const titles = (query: string) => arrange(query, { kind: 'suggestion', id: 'search', title: query }, [bendThisSite, command('New Space')], NOW).map((result) => result.title)

  test('is found by that word, as if it were its title', () => {
    assert.deepEqual(titles('boost'), ['Bend This Site', 'boost'])
  })

  test('is still found by its own title, and not by a word in neither', () => {
    assert.deepEqual(titles('bend'), ['Bend This Site', 'bend'])
    assert.deepEqual(titles('tweak'), ['tweak'])
  })
})
