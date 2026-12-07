import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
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

async function waitForIndex(history: History, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!history.searchIndexReady) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for history search index backfill')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('searching history', () => {
  test('finds pages by 1-character, 2-character, 3+-character, and mixed-length queries', () => {
    const history = new History(undefined, NOW)
    try {
      history.visit('https://alpha.example/article/42', 'Article 42 about sailing', NOW - HOUR)
      history.visit('https://alpha.example/article/99', 'Article 99 about sailing', NOW - 2 * HOUR)
      history.visit('https://beta.example/guide', 'Guide to bicycles', NOW - 3 * HOUR)

      assert.ok(history.search('a').some((entry) => entry.url === 'https://alpha.example/article/42'))
      assert.deepEqual(
        history.search('gu').map((entry) => entry.url),
        ['https://beta.example/guide']
      )
      assert.deepEqual(
        history.search('bicycles').map((entry) => entry.url),
        ['https://beta.example/guide']
      )
      // Mixed >=3-char and 2-char words must still enforce the short word, not return every "article".
      assert.deepEqual(
        history.search('article 42').map((entry) => entry.url),
        ['https://alpha.example/article/42']
      )
      assert.deepEqual(history.search('article zz'), [])
      assert.deepEqual(history.search('   '), [])
    } finally {
      history.close()
    }
  })

  test('matches diacritics and Unicode case across titles and addresses', () => {
    const history = new History(undefined, NOW)
    try {
      history.visit('https://clinica.example/consulta', 'Médico general y árbol', NOW - HOUR)
      history.visit('https://paris.example/classe', 'ÉCOLE élémentaire café', NOW - 2 * HOUR)

      assert.deepEqual(
        history.search('medico').map((entry) => entry.url),
        ['https://clinica.example/consulta']
      )
      assert.deepEqual(
        history.search('arbol').map((entry) => entry.url),
        ['https://clinica.example/consulta']
      )
      assert.equal(history.search('m')[0]?.url, 'https://clinica.example/consulta')
      assert.deepEqual(
        history.search('ecole').map((entry) => entry.url),
        ['https://paris.example/classe']
      )
      assert.deepEqual(
        history.search('ÉCOLE').map((entry) => entry.url),
        ['https://paris.example/classe']
      )
      assert.deepEqual(
        history.search('cafe').map((entry) => entry.url),
        ['https://paris.example/classe']
      )
    } finally {
      history.close()
    }
  })

  test('treats FTS5 syntax, quotes, punctuation, wildcards, and control characters literally', () => {
    const history = new History(undefined, NOW)
    try {
      history.visit('https://docs.example/cpp', 'Guide to "c++" -x flags (50% off) a_b', NOW - HOUR)
      history.visit('https://docs.example/other', 'Guide to axbc without discount', NOW - 2 * HOUR)

      assert.deepEqual(
        history.search('c++ -x').map((entry) => entry.url),
        ['https://docs.example/cpp']
      )
      assert.deepEqual(
        history.search('"c++"').map((entry) => entry.url),
        ['https://docs.example/cpp']
      )
      assert.deepEqual(
        history.search('50%').map((entry) => entry.url),
        ['https://docs.example/cpp']
      )
      assert.deepEqual(
        history.search('a_b').map((entry) => entry.url),
        ['https://docs.example/cpp']
      )
      for (const special of ['OR', 'AND', 'NOT', 'NEAR', '{title}:', '()', '"', '""', 'a:b', '\x01test', 'test\x00']) {
        assert.doesNotThrow(() => history.search(special), `query ${JSON.stringify(special)} must not throw`)
      }
    } finally {
      history.close()
    }
  })

  test('keeps www. prefix matches alongside bare-domain prefix matches', () => {
    const history = new History(undefined, NOW)
    try {
      history.visit('https://www.example.com/home', 'Home', NOW - HOUR)
      assert.deepEqual(
        history.search('www.example').map((entry) => entry.url),
        ['https://www.example.com/home']
      )
      assert.deepEqual(
        history.search('example.com').map((entry) => entry.url),
        ['https://www.example.com/home']
      )
    } finally {
      history.close()
    }
  })

  test('keeps the search index in sync across title updates, deletes, bulk imports, remote sync, VACUUM, and clear', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-sync-idx-'))
    try {
      const history = new History(dir, NOW)
      try {
        history.visit('https://alpha.example/page', 'Old Alpha Title', NOW - 5 * HOUR)
        history.visit('https://alpha.example/page', '', NOW - 4 * HOUR)
        assert.equal(history.search('Old Alpha')[0]?.visitCount, 2)

        history.setTitle('https://alpha.example/page', 'Renamed Alpha Title')
        assert.deepEqual(history.search('Old Alpha'), [])
        assert.deepEqual(
          history.search('Renamed Alpha').map((entry) => entry.url),
          ['https://alpha.example/page']
        )

        // Bulk import (>500 rows) updates an existing empty title and adds new entries.
        history.visit('https://empty.example/target', '', NOW - 10 * HOUR)
        const imported = [
          { url: 'https://empty.example/target', title: 'Recovered Bulk Title', time: NOW - 9 * HOUR },
          ...Array.from({ length: 520 }, (_unused, index) => ({
            url: `https://bulk.example/item/${index}`,
            title: `Bulk Entry ${index}`,
            time: NOW - 8 * HOUR - index
          }))
        ]
        assert.equal(history.import(imported), 521)
        assert.deepEqual(
          history.search('Recovered Bulk Title').map((entry) => entry.url),
          ['https://empty.example/target']
        )
        assert.deepEqual(
          history.search('Bulk Entry 519').map((entry) => entry.url),
          ['https://bulk.example/item/519']
        )

        history.applyRemote('laptop', [{ kind: 'visit', seq: 1, url: 'https://remote.example/doc', title: 'Remote Draft', time: NOW - HOUR }], 1)
        assert.deepEqual(
          history.search('Remote Draft').map((entry) => entry.url),
          ['https://remote.example/doc']
        )
        history.applyRemote('laptop', [{ kind: 'title', seq: 2, url: 'https://remote.example/doc', title: 'Remote Final', time: NOW }], 2)
        assert.deepEqual(history.search('Remote Draft'), [])
        assert.deepEqual(
          history.search('Remote Final').map((entry) => entry.url),
          ['https://remote.example/doc']
        )

        history.deleteUrl('https://alpha.example/page')
        assert.deepEqual(history.search('Renamed Alpha'), [])
      } finally {
        history.close()
      }

      // Run VACUUM externally to confirm rowid shifts never break FTS5 lookups or deletes.
      const raw = new DatabaseSync(join(dir, 'history.sqlite'))
      raw.exec('VACUUM')
      raw.close()

      const reopened = new History(dir, NOW)
      try {
        assert.equal(reopened.searchIndexReady, true)
        assert.deepEqual(
          reopened.search('Remote Final').map((entry) => entry.url),
          ['https://remote.example/doc']
        )
        reopened.deleteUrl('https://remote.example/doc')
        assert.deepEqual(reopened.search('Remote Final'), [])

        reopened.clear()
        assert.deepEqual(reopened.search('Bulk Entry'), [])
        assert.deepEqual(reopened.search('Recovered Bulk'), [])
      } finally {
        reopened.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('backfills a legacy database in the background, falls back until ready, and resumes cleanly after an early close', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-backfill-'))
    try {
      const legacy = new DatabaseSync(join(dir, 'history.sqlite'))
      legacy.exec(`
        CREATE TABLE urls (url TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', visit_count INTEGER NOT NULL DEFAULT 0, last_visit INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE visits (id INTEGER PRIMARY KEY, url TEXT NOT NULL, time INTEGER NOT NULL, synced INTEGER NOT NULL DEFAULT 0, device TEXT NOT NULL DEFAULT '');
        CREATE UNIQUE INDEX visits_url_time ON visits(url, time);
        PRAGMA user_version = 1;
      `)
      const insertUrl = legacy.prepare('INSERT INTO urls VALUES (?, ?, ?, ?)')
      const insertVisit = legacy.prepare('INSERT INTO visits (url, time) VALUES (?, ?)')
      legacy.exec('BEGIN')
      for (let index = 0; index < 700; index++) {
        const url = `https://legacy.example/page/${index}`
        const title = index === 650 ? 'Médico clínico especializado' : `Legacy Page ${index}`
        insertUrl.run(url, title, 1 + (index % 5), NOW - HOUR - index)
        insertVisit.run(url, NOW - HOUR - index)
      }
      legacy.exec('COMMIT')
      legacy.close()

      // First open: must not block constructor; fallback search still works immediately; early close cancels timer cleanly.
      const firstOpen = new History(dir, NOW)
      assert.equal(firstOpen.searchIndexReady, false)
      assert.deepEqual(
        firstOpen.search('Legacy Page 420').map((entry) => entry.url),
        ['https://legacy.example/page/420']
      )
      firstOpen.close()

      // Second open: resumes backfill to completion, persists user_version = 2, and enables diacritic FTS5 search.
      const secondOpen = new History(dir, NOW)
      try {
        await waitForIndex(secondOpen)
        assert.deepEqual(
          secondOpen.search('medico').map((entry) => entry.url),
          ['https://legacy.example/page/650']
        )
      } finally {
        secondOpen.close()
      }

      const inspect = new DatabaseSync(join(dir, 'history.sqlite'))
      const version = (inspect.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
      const ftsCount = (inspect.prepare('SELECT COUNT(*) AS count FROM urls_fts').get() as { count: number }).count
      const mapCount = (inspect.prepare('SELECT COUNT(*) AS count FROM urls_fts_id').get() as { count: number }).count
      inspect.close()
      assert.equal(version, 2)
      assert.equal(ftsCount, 700)
      assert.equal(mapCount, 700)

      // Third open: already migrated, ready synchronously on open.
      const thirdOpen = new History(dir, NOW)
      try {
        assert.equal(thirdOpen.searchIndexReady, true)
      } finally {
        thirdOpen.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('still finds accented titles when more than the FTS probe limit rows match', () => {
    const history = new History(undefined, NOW)
    try {
      const visits = Array.from({ length: 1600 }, (_unused, index) => ({
        url: `https://hospital.example/case/${index}`,
        title: `Médico clínica ${index}`,
        time: NOW - HOUR - index
      }))
      history.import(visits)
      const found = history.search('medico', 50)
      assert.ok(found.length >= 50)
      assert.ok(found.every((entry) => entry.title.startsWith('Médico clínica ')))
    } finally {
      history.close()
    }
  })
})
