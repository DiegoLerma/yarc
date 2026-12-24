// The command bar (⌘T): which rows it shows for what was typed, and in which order, like Arc.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { History } from '../../src/main/core/history.ts'
import type { LearnedPick } from '../../src/main/core/picks.ts'
import { arrange, historyCandidates, rememberedAs, searchedFor, type Candidate } from '../../src/main/features/search-rank.ts'
import { BINDINGS } from '../../src/shared/keymap.ts'
import { commandBarRows } from '../../src/shared/command-bar-rows.ts'
import type { SearchResult } from '../../src/shared/types.ts'

const NOW = Date.parse('2026-11-20T12:00:00Z')
const DAY = 864e5

const command = (title: string): Candidate => ({ source: 'command', result: { kind: 'command', id: `cmd:${title}`, title } })

const openTab = (title: string, url: string, visitCount = 1): Candidate => ({
  source: 'tab',
  result: { kind: 'tab', id: `tab:${url}`, title, url },
  loaded: true,
  visitCount
})

function visited(url: string, title: string, { visits = 1, daysAgo = 1 } = {}): Candidate {
  return { source: 'history', result: { kind: 'history', id: `hist:${url}`, title, url }, visitCount: visits, lastVisit: NOW - daysAgo * DAY, addresses: [url] }
}

const canvasNamed = (title: string): Candidate => ({
  source: 'canvas',
  result: { kind: 'canvas', id: `canvas:${title}`, title, target: title }
})

const archived = (title: string, url: string): Candidate => ({ source: 'archive', result: { kind: 'archive', id: `arch:${url}`, title, url } })

/** The rows the bar shows for `typed`, by title; the search for what was typed reads `Search "…"`. */
function typeInBar(typed: string, everything: Candidate[], picks?: LearnedPick[]): string[] {
  const searchRow: SearchResult = { kind: 'suggestion', id: `search:${typed}`, title: typed, url: typed, subtitle: 'Search Google' }
  return arrange(typed, searchRow, everything, NOW, picks).map((row) => (row.id === searchRow.id ? `Search "${typed}"` : row.title))
}

function typeAddress(typed: string, everything: Candidate[], picks?: LearnedPick[]): string[] {
  const address: SearchResult = { kind: 'url', id: `url:https://${typed}`, title: `Open ${typed}`, url: `https://${typed}` }
  return arrange(typed, address, everything, NOW, picks).map((row) => row.title)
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
      lastVisit: NOW - DAY,
      addresses: ['https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2F']
    }
    const rows = typeInBar('git', [
      visited('https://notes.example/cheatsheet', 'Git commands cheatsheet', { visits: 500 }),
      pastRoot,
      visited('https://github.com/yenebeb/yarc', 'yarc', { visits: 5 })
    ])
    assert.equal(rows[0], 'yarc')
  })
})

describe('where Enter goes', () => {
  test('a page seen once last week doesn’t take Enter from the search, one seen once today or four times this year does', () => {
    const planning = (use: { visits?: number; daysAgo: number }) => typeInBar('plan', [visited('https://planning.example/poker', 'Poker', use)])[0]
    assert.equal(planning({ visits: 1, daysAgo: 7 }), 'Search "plan"')
    assert.equal(planning({ visits: 1, daysAgo: 0 }), 'Poker')
    assert.equal(planning({ visits: 4, daysAgo: 200 }), 'Poker')
  })

  test('typing on after a site’s dot and slash completes to the page of it that is used most', () => {
    const github = [visited('https://github.com/', 'GitHub', { visits: 30 }), visited('https://github.com/acme/app', 'acme/app', { visits: 20 }), visited('https://github.com/acme/old', 'acme/old', { visits: 5 })]
    assert.equal(typeInBar('github.', github)[0], 'GitHub')
    assert.deepEqual(typeAddress('github.com/ac', github), ['acme/app', 'Open github.com/ac', 'acme/old'])
    assert.equal(typeAddress('localhost', [visited('http://localhost:3000/', 'My app', { visits: 9 })])[0], 'My app')
  })

  test('an address that was visited itself stays what Enter opens, with or without its last slash', () => {
    for (const app of ['https://github.com/acme/app', 'https://github.com/acme/app/']) {
      const pages = [visited('https://github.com/acme/app/pulls', 'Pull requests', { visits: 90 }), visited(app, 'acme/app', { visits: 2 })]
      assert.equal(typeAddress('github.com/acme/app', pages)[0], 'Open github.com/acme/app')
      assert.equal(typeAddress('github.com', pages)[0], 'Open github.com')
    }
  })

  test('an address that was visited stays what Enter opens, and a site’s name completes to the site, also when it is visited more often with something after a question mark', () => {
    const entry = (url: string, title: string, visitCount: number) => ({ url, title, visitCount, lastVisit: NOW })
    const entries = [entry('https://shop.example/orders?page=1', 'Orders', 9), entry('https://shop.example/orders', 'Orders', 2), entry('https://shop.example/?from=mail', 'Shop', 3), entry('https://shop.example/', 'Shop', 1)]
    const pages = historyCandidates(entries, 'shop')
    assert.deepEqual(typeAddress('shop.example/orders', pages), ['Open shop.example/orders', 'Orders'])
    assert.equal(typeInBar('shop', pages)[0], 'Shop')
  })

  test('a whole address or one with a path only gives way to a page visited often, not to one seen once today', () => {
    const longer: [typed: string, url: string][] = [['repo.example/acme/app', 'https://repo.example/acme/app/pull/408'], ['repo.example/acme/app/pull/40', 'https://repo.example/acme/app/pull/408'], ['192.168.1.1', 'http://192.168.1.10/'], ['localhost', 'http://localhost:3000/']]
    for (const [typed, url] of longer) {
      for (const page of [(visits: number) => visited(url, 'Longer', { visits, daysAgo: 0 }), (visits: number) => openTab('Longer', url, visits)]) {
        assert.deepEqual([typeAddress(typed, [page(1)])[0], typeAddress(typed, [page(4)])[0]], [`Open ${typed}`, 'Longer'])
      }
    }
    assert.equal(typeAddress('github.co', [visited('https://github.com/', 'GitHub'), visited('https://github.com/acme/app', 'acme/app', { visits: 20 })])[0], 'acme/app')
  })

  test('the tab that shows exactly the typed address is what Enter goes to, not one with a longer address that is used more', () => {
    const tabs = [openTab('Pull request 408', 'https://repo.example/acme/app/pull/408', 90), { ...openTab('Pull request 40', 'https://repo.example/acme/app/pull/40'), loaded: false } as Candidate]
    assert.equal(typeAddress('repo.example/acme/app/pull/40', tabs)[0], 'Pull request 40')
    assert.equal(typeAddress('repo.example/acme/app/pull/4', tabs)[0], 'Pull request 408')
  })

  test('a typed site goes to a tab that is open on it when the site always leads to a longer address', () => {
    const chat = openTab('Acme chat', 'https://chat.example/client/T1/C2')
    assert.equal(typeAddress('chat.example', [chat])[0], 'Acme chat')
    assert.equal(typeAddress('chat.example', [chat, visited('https://chat.example/', 'Chat')])[0], 'Open chat.example')
    assert.equal(typeAddress('chat.example/client', [chat])[0], 'Open chat.example/client')
  })

  test('an address visited itself stays what Enter opens, however many busier pages are below it', () => {
    const typedForVisited = { 'https://repo.example/Acme': 'repo.example/Acme', 'https://www.repo.example/acme/': 'repo.example/acme', 'http://repo.example/acme': 'repo.example/acme/' }
    for (const [address, typed] of Object.entries(typedForVisited)) {
      const history = new History(undefined, NOW)
      history.visit(address, 'Acme', NOW)
      for (let visit = 0; visit < 1200; visit++) history.visit(`https://repo.example/${typed.split('/')[1]}/app/${visit % 300}`, 'App', NOW)
      assert.equal(typeAddress(typed, historyCandidates(history.search(typed), typed))[0], `Open ${typed}`)
    }
  })

  test('an address visited itself stays what Enter opens when a tab shows the same page with something after the question mark', () => {
    const [plain, readme] = ['', '?tab=readme'].map((search) => ({ url: `https://repo.example/acme${search}`, title: 'Acme', visitCount: 9, lastVisit: NOW }))
    const pages = historyCandidates([readme, plain], 'repo.example/acme', new Set([readme.url]))
    assert.equal(typeAddress('repo.example/acme', [openTab('Acme', readme.url, 9), ...pages])[0], 'Open repo.example/acme')
  })
})

describe('rows picked before', () => {
  const roadmaps = [visited('https://docs.example/roadmap', 'Roadmap of the team', { visits: 50 }), visited('https://board.example/7', 'Launch roadmap')]
  const board = (forSameText: boolean): LearnedPick => ({ target: 'https://board.example/7', forSameText })

  test('the row picked for a text comes first for it, above the search, and for the text typed longer or shorter', () => {
    assert.deepEqual(typeInBar('roadmap', roadmaps), ['Search "roadmap"', 'Roadmap of the team', 'Launch roadmap'])
    assert.deepEqual(typeInBar('roadmap', roadmaps, [board(true)]), ['Launch roadmap', 'Search "roadmap"', 'Roadmap of the team'])
    assert.equal(typeInBar('road', roadmaps, [board(false)])[0], 'Launch roadmap')
  })

  test('a picked page is known by its address, whether it is open in a tab, closed or archived', () => {
    for (const row of [openTab('Launch roadmap', 'https://board.example/7'), archived('Launch roadmap', 'https://board.example/7')]) {
      assert.equal(typeInBar('roadmap', [roadmaps[0], row], [board(true)])[0], 'Launch roadmap')
    }
  })

  test('a picked tab still comes first when it shows another page than then, and its page does once it is closed', () => {
    const inbox = openTab('Inbox', 'https://mail.example/inbox').result
    const history = new History(undefined, NOW)
    history.picks.learn('mail', rememberedAs(inbox)!, NOW)
    const visitedInbox = visited('https://mail.example/inbox', 'Inbox', { visits: 30 })
    const tabNow: Candidate = { source: 'tab', loaded: true, visitCount: 1, result: { ...inbox, title: 'Lunch on Friday?', url: 'https://mail.example/7' } }
    const first = (everything: Candidate[]) => typeInBar('mail', everything, history.picks.matching('mail'))[0]
    assert.equal(first([visitedInbox, tabNow]), 'Lunch on Friday?')
    assert.equal(first([visitedInbox]), 'Inbox')
  })

  test('a picked tab that went to another site isn’t first any more, and is again once it is back', () => {
    const picks: LearnedPick[] = [
      { target: 'tab:work', forSameText: true },
      { target: 'https://git.example/', forSameText: true }
    ]
    const workTab = (title: string, url: string): Candidate => ({ source: 'tab', result: { kind: 'tab', id: 'tab:work', title, url }, loaded: true, visitCount: 1 })
    const site = visited('https://git.example/', 'Git', { visits: 30 })
    const article = workTab('Writing digital notes', 'https://articles.example/git-notes?ref=git')
    assert.equal(typeInBar('git', [article, site], picks)[0], 'Git')
    assert.equal(typeInBar('git', [article], picks)[0], 'Search "git"')
    assert.equal(typeInBar('git', [workTab('Issues', 'https://git.example/issues'), site], picks)[0], 'Issues')
  })

  test('what is picked for a letter or a word doesn’t take the search for more words that start with it', () => {
    const rice = 'https://food.example/rice'
    const pages = [visited('https://nytimes.example/', 'The New York Times', { visits: 30 }), visited(rice, 'How to cook rice', { daysAgo: 20 })]
    const history = new History(undefined, NOW)
    history.picks.learn('n', ['https://nytimes.example/'], NOW)
    history.picks.learn('how to cook', [rice], NOW)
    const first = (typed: string) => typeInBar(typed, pages, history.picks.matching(typed))[0]
    assert.deepEqual(['new york', 'new\u3000york times', 'how to cook rice'].map(first), ['Search "new york"', 'Search "new\u3000york times"', 'Search "how to cook rice"'])
    assert.deepEqual(['new', 'how', 'how to', 'how  to cook'].map(first), ['The New York Times', 'How to cook rice', 'How to cook rice', 'How to cook rice'])
  })

  test('a command comes first only for exactly the text it was picked for', () => {
    const everything = [command('Reload Page'), ...roadmaps]
    assert.equal(typeInBar('page', everything, [{ target: 'cmd:Reload Page', forSameText: true }])[0], 'Reload Page')
    assert.equal(typeInBar('pag', everything, [{ target: 'cmd:Reload Page', forSameText: false }])[0], 'Search "pag"')
  })

  test('the search picked over a page comes first for exactly that text', () => {
    const news = [visited('https://news.example/', 'News', { visits: 40 })]
    assert.equal(typeInBar('news', news, [{ target: 'as typed', forSameText: true }])[0], 'Search "news"')
    assert.equal(typeInBar('new', news, [{ target: 'as typed', forSameText: false }])[0], 'News')
  })

  test('a whole address opens as typed, whatever was picked for its first letters', () => {
    const pages = [visited('https://github.com/acme/app', 'acme/app', { visits: 20 })]
    assert.equal(typeAddress('github.com', pages, [{ target: 'https://github.com/acme/app', forSameText: false }])[0], 'Open github.com')
  })

  test('the address as typed, picked over the page it was completed to, comes first for exactly that text', () => {
    const pages = [visited('https://github.com/acme/app', 'acme/app', { visits: 20 })]
    assert.equal(typeAddress('github.com/acme', pages, [{ target: 'as typed', forSameText: true }])[0], 'Open github.com/acme')
    assert.equal(typeAddress('github.com/acm', pages, [{ target: 'as typed', forSameText: false }])[0], 'acme/app')
  })

  test('a picked page that no longer has what is typed isn’t offered', () => {
    assert.deepEqual(typeInBar('roadster', roadmaps, [board(false)]), ['Search "roadster"'])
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

  test('the row Enter goes to is the same before and after they come', () => {
    const everything = [command('Settings'), visited('https://example.com/', 'Example'), openTab('Restaurant list', 'https://eat.example/')]
    const firstRow = (typed: string, suggestions: string[], picks?: LearnedPick[]) => {
      const searchRow: SearchResult = { kind: 'suggestion', id: `search:${typed}`, title: typed, url: typed }
      return commandBarRows(typed, arrange(typed, searchRow, everything, NOW, picks), suggestions)[0].title
    }
    const pickedSettings: LearnedPick[] = [{ target: 'cmd:Settings', forSameText: true }]
    const firstRows: [typed: string, first: string, picks?: LearnedPick[]][] = [['stg', 'stg'], ['stg', 'Settings', pickedSettings], ['exam', 'Example'], ['rest', 'Restaurant list'], ['zebra', 'zebra']]
    for (const [typed, first, picks] of firstRows) {
      assert.deepEqual([firstRow(typed, [], picks), firstRow(typed, [`${typed} one`, `${typed} two`], picks)], [first, first])
    }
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

  test('the page opened every week comes before pages seen once, wherever their names have what was typed', () => {
    const rows = typeInBar('roadmap', [
      visited('https://a.example/1', 'Roadmap: how to write one', { daysAgo: 20 }),
      visited('https://b.example/2', 'Roadmap examples', { daysAgo: 40 }),
      visited('https://docs.example/7', 'Team roadmap', { visits: 30, daysAgo: 5 })
    ])
    assert.deepEqual(rows, ['Search "roadmap"', 'Team roadmap', 'Roadmap: how to write one', 'Roadmap examples'])
  })

  test('a command with the typed letters only inside a word gives way to the search engine’s suggestions', () => {
    const searchRow: SearchResult = { kind: 'suggestion', id: 'search:ing', title: 'ing', url: 'ing' }
    const rows = commandBarRows('ing', arrange('ing', searchRow, [command('Settings'), visited('https://example.com/', 'Morning news')], NOW), ['ing bank'])
    assert.deepEqual(rows.map((row) => row.title), ['ing', 'Morning news', 'ing bank'])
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

describe('one page, one row', () => {
  const orders = (search: string, visits: number) => ({ url: `https://shop.example/orders${search}`, title: 'Orders', visitCount: visits, lastVisit: NOW - 9 * DAY })
  const addresses = (candidates: Candidate[]) => candidates.map((candidate) => candidate.result.url)

  test('a page under addresses that differ after the question mark is one row, as used as all of them together', () => {
    const [row, ...others] = historyCandidates([orders('', 3), orders('?page=2', 2), orders('?utm_source=mail', 1)], 'orders')
    assert.deepEqual([row.result.url, row.source === 'history' && row.visitCount, others], ['https://shop.example/orders', 6, []])
  })

  test('typing what comes after the question mark finds the page under that address', () => {
    const history = new History(undefined, NOW)
    for (const page of ['1', '1', '2']) history.visit(`https://shop.example/orders?page=${page}`, 'Orders', NOW - DAY)
    assert.deepEqual(addresses(historyCandidates(history.search('orders'), 'orders')), ['https://shop.example/orders?page=1'])
    assert.deepEqual(addresses(historyCandidates(history.search('page=2'), 'page=2')), ['https://shop.example/orders?page=2'])
  })

  test('pages that share an address before the question mark but not a name each keep their row', () => {
    const videos = ['Cats', 'Dogs'].map((title) => ({ url: `https://video.example/watch?v=${title}`, title, visitCount: 1, lastVisit: NOW }))
    assert.equal(historyCandidates(videos, 'video').length, 2)
  })

  test('pages without a name each keep their row', () => {
    const files = ['1', '2'].map((id) => ({ url: `https://files.example/get?id=${id}`, title: '', visitCount: 1, lastVisit: NOW }))
    assert.deepEqual(addresses(historyCandidates(files, 'files')), files.map((file) => file.url))
  })

  test('a page that is open in a tab isn’t there again under another address', () => {
    assert.deepEqual(addresses(historyCandidates([orders('', 3), orders('?page=2', 2)], 'orders', new Set(['https://shop.example/orders?page=2']))), [])
    assert.deepEqual(addresses(historyCandidates([orders('', 3)], 'shop.example/orders', new Set(['https://shop.example/orders']))), [])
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

  test('finds a picked page among many busier ones, also when its address doesn’t start with what was typed', () => {
    const busier = Array.from({ length: 600 }, (_, index) => ({ url: `https://wiki.example/${index}`, title: `Our roadmap ${index}`, visits: 3 }))
    const history = historyOf([...busier, { url: 'https://board.example/7', title: 'Launch roadmap' }])
    const besidesBusier = (typed: string) => urlsFound(history, typed).filter((url) => !busier.some((page) => page.url === url))
    assert.deepEqual(besidesBusier('roadmap'), [])
    history.picks.learn('Road', ['https://board.example/7'], NOW)
    for (const typed of ['roadmap', 'road', 'ro']) assert.deepEqual(besidesBusier(typed), ['https://board.example/7'], `found for "${typed}"`)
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
