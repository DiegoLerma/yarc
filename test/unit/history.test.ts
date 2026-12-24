import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, test } from 'node:test'
import { History } from '../../src/main/core/history.ts'

const NOW = Date.parse('2026-11-20T12:00:00Z')
const HOUR = 36e5

const visit = (url: string, hoursAgo: number, title = '') => ({ url, title, time: NOW - hoursAgo * HOUR })
const countOf = (history: History, url: string) => history.search(url.replace(/^https?:\/\//, '')).find((h) => h.url === url)?.visitCount

describe('importing history', () => {
  test('importing the same history again adds nothing', () => {
    const history = new History(undefined, NOW)
    const visits = [visit('https://a.example/', 3), visit('https://a.example/', 2), visit('https://b.example/', 1)]
    assert.equal(history.import(visits), 3)
    assert.equal(history.import(visits), 0)
    assert.equal(history.recent().length, 3)
    assert.equal(countOf(history, 'https://a.example/'), 2)
  })

  test('a later import adds only the visits that are new', () => {
    const history = new History(undefined, NOW)
    history.import([visit('https://a.example/', 3), visit('https://a.example/', 2)])
    assert.equal(history.import([visit('https://a.example/', 2), visit('https://a.example/', 1)]), 1)
    assert.equal(countOf(history, 'https://a.example/'), 3)
  })

  test('history from an older YARC loses the duplicates earlier imports left', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-'))
    try {
      const old = new DatabaseSync(join(dir, 'history.sqlite'))
      old.exec(`
        CREATE TABLE urls (url TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', visit_count INTEGER NOT NULL DEFAULT 0, last_visit INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE visits (id INTEGER PRIMARY KEY, url TEXT NOT NULL, time INTEGER NOT NULL);
      `)
      const a = 'https://a.example/'
      const b = 'https://b.example/'
      // a: 2 real visits imported twice, plus 3 older ones already pruned from visits.
      old.prepare('INSERT INTO urls VALUES (?, ?, ?, ?)').run(a, 'A', 7, NOW - HOUR)
      old.prepare('INSERT INTO urls VALUES (?, ?, ?, ?)').run(b, 'B', 1, NOW - HOUR)
      for (const [url, hoursAgo] of [[a, 2], [a, 1], [a, 2], [a, 1], [b, 0.5]] as const) {
        old.prepare('INSERT INTO visits (url, time) VALUES (?, ?)').run(url, NOW - hoursAgo * HOUR)
      }
      old.close()

      const history = new History(dir, NOW)
      try {
        assert.deepEqual(
          history.recent().map((v) => v.url),
          [b, a, a]
        )
        assert.equal(countOf(history, a), 5)
        assert.equal(countOf(history, b), 1)
        assert.equal(history.import([visit(a, 1)]), 0)
      } finally {
        history.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('clearing the last part of history', () => {
  const lastHour = NOW - HOUR
  const browsed = () => {
    const history = new History(undefined, NOW)
    history.import([visit('https://often.example/', 5, 'Often'), visit('https://often.example/', 0.5, 'Often'), visit('https://new.example/', 0.2, 'New'), visit('https://old.example/', 2, 'Old')])
    return history
  }

  test('older visits stay, also those to a page that was open again since', () => {
    const history = browsed()
    history.clearSince(lastHour)
    assert.deepEqual(
      history.recent().map(({ url, time, visitCount, lastVisit }) => ({ url, time, visitCount, lastVisit })),
      [
        { url: 'https://old.example/', time: NOW - 2 * HOUR, visitCount: 1, lastVisit: NOW - 2 * HOUR },
        { url: 'https://often.example/', time: NOW - 5 * HOUR, visitCount: 1, lastVisit: NOW - 5 * HOUR }
      ]
    )
  })

  test('the command bar no longer finds a page whose every visit is gone', () => {
    const history = browsed()
    assert.equal(countOf(history, 'https://new.example/'), 1)
    history.clearSince(lastHour)
    assert.equal(countOf(history, 'https://new.example/'), undefined)
    assert.equal(countOf(history, 'https://often.example/'), 1)
  })

  test('a page counts once, however often it was open', () => {
    const history = browsed()
    assert.equal(history.pagesSince(lastHour), 2)
    assert.equal(history.pagesSince(0), 3)
  })
})

describe('what was picked in the command bar', () => {
  const historyWithPicks = (...picks: [typed: string, url: string, hoursAgo?: number][]) => {
    const history = new History(undefined, NOW)
    for (const [typed, url, hoursAgo = 0] of picks) {
      history.import([visit(url, 200), visit(url, hoursAgo)])
      history.picks.learn(typed, [url], NOW - hoursAgo * HOUR)
    }
    return history
  }
  const offered = (history: History, typed: string) => history.picks.matching(typed).map((pick) => `${pick.target}${pick.forSameText ? ' (same text)' : ''}`)
  const PAGE_A = 'https://a.example/'
  const PAGE_B = 'https://b.example/'

  test('counts for the text it was picked for in any case, and less for that text typed shorter or longer', () => {
    const history = historyWithPicks(['Road', PAGE_A], ['roadmap', PAGE_B])
    assert.deepEqual(offered(history, ' road '), [`${PAGE_A} (same text)`, PAGE_B])
    assert.deepEqual(offered(history, 'roadma').sort(), [PAGE_A, PAGE_B])
    assert.deepEqual(offered(history, 'rob'), [])
  })

  test('a text with a space gets only what was picked for it, or for a longer text', () => {
    const history = historyWithPicks(['new', PAGE_A], ['new york times', PAGE_B])
    assert.deepEqual(offered(history, 'new york'), [PAGE_B])
    assert.deepEqual(offered(history, 'new york times today'), [])
  })

  test('a single letter brings back only what was picked for that letter', () => {
    const history = historyWithPicks(['road', PAGE_A], ['r', PAGE_B])
    assert.deepEqual(offered(history, 'r'), [`${PAGE_B} (same text)`])
  })

  test('a first pick is put right by picking another once, a habit by picking another twice in a row', () => {
    const first = historyWithPicks(['road', PAGE_A], ['road', PAGE_B])
    assert.equal(offered(first, 'road')[0], `${PAGE_B} (same text)`)

    const habit = historyWithPicks(['road', PAGE_A], ['road', PAGE_A], ['road', PAGE_A], ['road', PAGE_A], ['road', PAGE_B])
    assert.equal(offered(habit, 'road')[0], `${PAGE_A} (same text)`)
    habit.picks.learn('road', [PAGE_B], NOW)
    assert.equal(offered(habit, 'road')[0], `${PAGE_B} (same text)`)
  })

  test('what was put right for a text stays right, however often a longer text brought the other', () => {
    const history = historyWithPicks(['roadmap', PAGE_A], ['roadmap', PAGE_A], ['roadmap', PAGE_A], ['road', PAGE_A], ['road', PAGE_B])
    assert.equal(offered(history, 'road')[0], `${PAGE_B} (same text)`)
  })

  test('goes when its page leaves the history, and when the time it was picked in is cleared', () => {
    const removed = historyWithPicks(['road', PAGE_A], ['road', PAGE_B])
    removed.deleteUrl(PAGE_B)
    assert.deepEqual(offered(removed, 'road'), [`${PAGE_A} (same text)`])

    const cleared = historyWithPicks(['road', PAGE_A, 5], ['road', PAGE_B, 0.5])
    cleared.clearSince(NOW - HOUR)
    assert.deepEqual(offered(cleared, 'road'), [`${PAGE_A} (same text)`])
    cleared.clear()
    assert.deepEqual(offered(cleared, 'road'), [])
  })

  test('goes with its page also where it was kept for the tab the page was in, but not what was picked for that tab on another page', () => {
    const history = historyWithPicks()
    const pickInTab = (typed: string, url: string, time: number) => {
      history.visit(url, '', time)
      history.picks.learn(typed, ['tab:1', url], time)
    }
    pickInTab('private words', PAGE_A, NOW)
    pickInTab('road', PAGE_B, NOW)
    history.deleteUrl(PAGE_A)
    assert.deepEqual([offered(history, 'private words'), offered(history, 'road').length], [[], 2])
    history.link('folder')
    history.applyRemote('laptop', [{ kind: 'delete', seq: 1, url: PAGE_B, time: NOW }], 1)
    assert.deepEqual(offered(history, 'road'), [])
  })

  test('goes at the next start when an older YARC deleted its page, and stays for a tab whose page isn’t in the history', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-'))
    const before = new History(dir, NOW)
    before.import([visit(PAGE_A, 1)])
    before.picks.learn('road', [PAGE_A], NOW)
    before.picks.learn('mail', ['tab:1', PAGE_B], NOW)
    before.close()
    const older = new DatabaseSync(join(dir, 'history.sqlite'))
    older.exec('DELETE FROM visits; DELETE FROM urls')
    older.close()
    const history = new History(dir, NOW)
    assert.deepEqual([offered(history, 'road'), offered(history, 'mail')], [[], ['tab:1 (same text)']])
    history.close()
  })

  test('doesn’t make clearing a long history slower, in this YARC or an older one: its file still empties all pages in one step', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-'))
    new History(dir, NOW).close()
    const file = new DatabaseSync(join(dir, 'history.sqlite'))
    const steps = file.prepare('EXPLAIN DELETE FROM urls').all().map((step) => step.opcode)
    file.close()
    assert.ok(steps.includes('Clear') && !steps.includes('Delete'), `steps: ${steps.join(' ')}`)
  })

  test('goes after three months without being picked, and never leaves with the history sync sends', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-'))
    try {
      const before = new History(dir, NOW)
      before.import([visit(PAGE_A, 1), visit(PAGE_B, 1)])
      before.picks.learn('road', [PAGE_A], NOW - 91 * 24 * HOUR)
      before.picks.learn('road', [PAGE_B], NOW - 89 * 24 * HOUR)
      before.close()
      const history = new History(dir, NOW)
      try {
        assert.deepEqual(offered(history, 'road'), [`${PAGE_B} (same text)`])
        history.link('folder')
        const { records } = history.outbox(100)
        assert.deepEqual(records.map((record) => 'url' in record && record.url), [PAGE_A, PAGE_B])
        assert.ok(!JSON.stringify(records).includes('road'))
      } finally {
        history.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('a damaged history file', () => {
  const setAsideFiles = (dir: string) => readdirSync(dir).filter((name) => name.includes('.corrupt-'))

  test('one that is no database any more is kept as a backup, and a new history starts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-'))
    writeFileSync(join(dir, 'history.sqlite'), 'not a database '.repeat(1000))
    const history = new History(dir, NOW)
    history.visit('https://a.example/', 'A', NOW)
    assert.equal(history.recent().length, 1)
    history.close()
    const [backup] = setAsideFiles(dir)
    assert.match(backup, /^history\.sqlite\.corrupt-\d+$/)
    assert.match(readFileSync(join(dir, backup), 'utf8'), /^not a database/)
  })

  test('one cut short is set aside too, and the new one opens again at the next launch', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-'))
    const before = new History(dir, NOW)
    before.import(Array.from({ length: 1000 }, (_unused, index) => visit(`https://${index}.example/`, 1)))
    before.close()
    truncateSync(join(dir, 'history.sqlite'), 20_000)
    const started = new History(dir, NOW)
    started.visit('https://a.example/', 'A', NOW)
    started.close()
    const reopened = new History(dir, NOW)
    assert.equal(reopened.recent().length, 1)
    reopened.close()
    assert.equal(setAsideFiles(dir).length, 1)
  })

  test('a file another program has locked is not damaged: it stays where it is', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-'))
    new History(dir, NOW).close()
    const other = new DatabaseSync(join(dir, 'history.sqlite'))
    other.exec('BEGIN EXCLUSIVE')
    assert.throws(() => new History(dir, NOW), /database is locked/)
    other.close()
    assert.deepEqual(setAsideFiles(dir), [])
    new History(dir, NOW).close()
  })
})

describe('visits from other computers', () => {
  const remoteVisit = (seq: number, url: string) => ({ kind: 'visit' as const, seq, url, title: '', time: NOW + seq })

  test('a visit keeps the device it came from, and one made here has none', () => {
    const history = new History(undefined, NOW)
    history.visit('https://here.example/', 'Here', NOW)
    history.applyRemote('laptop', [remoteVisit(1, 'https://laptop.example/')], 1)
    assert.deepEqual(
      history.recent().map((visit) => [visit.url, visit.device]),
      [
        ['https://laptop.example/', 'laptop'],
        ['https://here.example/', '']
      ]
    )
  })

  test('history can be narrowed to one device, or to this computer', () => {
    const history = new History(undefined, NOW)
    history.visit('https://here.example/', 'Here', NOW)
    history.applyRemote('laptop', [remoteVisit(1, 'https://laptop.example/a'), remoteVisit(2, 'https://laptop.example/b')], 2)
    history.applyRemote('desktop', [remoteVisit(1, 'https://desktop.example/')], 1)
    const urls = (device?: string, query = '') => history.recent(200, 0, query, device).map((visit) => visit.url)
    assert.deepEqual(urls('laptop'), ['https://laptop.example/b', 'https://laptop.example/a'])
    assert.deepEqual(urls('laptop', 'example/a'), ['https://laptop.example/a'])
    assert.deepEqual(urls(''), ['https://here.example/'])
    assert.equal(urls().length, 4)
    assert.deepEqual(urls('nobody'), [])
  })

  test('the devices are the ones with visits still here', () => {
    const history = new History(undefined, NOW)
    history.visit('https://here.example/', 'Here', NOW)
    assert.deepEqual(history.devices(), [])
    history.applyRemote('laptop', [remoteVisit(1, 'https://laptop.example/')], 1)
    history.applyRemote('desktop', [remoteVisit(1, 'https://desktop.example/')], 1)
    assert.deepEqual(history.devices().sort(), ['desktop', 'laptop'])
    history.deleteUrl('https://desktop.example/')
    assert.deepEqual(history.devices(), ['laptop'])
  })

  test('history from an older YARC gets the column, with every visit this computer’s', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-'))
    try {
      const old = new DatabaseSync(join(dir, 'history.sqlite'))
      old.exec(`
        CREATE TABLE urls (url TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', visit_count INTEGER NOT NULL DEFAULT 0, last_visit INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE visits (id INTEGER PRIMARY KEY, url TEXT NOT NULL, time INTEGER NOT NULL, synced INTEGER NOT NULL DEFAULT 0);
        INSERT INTO urls VALUES ('https://a.example/', 'A', 1, ${NOW});
        INSERT INTO visits (url, time, synced) VALUES ('https://a.example/', ${NOW}, 1);
      `)
      old.close()
      const history = new History(dir, NOW)
      try {
        assert.deepEqual(history.recent().map((visit) => visit.device), [''])
      } finally {
        history.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
