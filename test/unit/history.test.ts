import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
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

function rawDiskBytes(dir: string): string {
  const file = join(dir, 'history.sqlite')
  const wal = `${file}-wal`
  return readFileSync(file).toString('latin1') + (existsSync(wal) ? readFileSync(wal).toString('latin1') : '')
}

function storedDatabaseText(dir: string): string {
  const file = join(dir, 'history.sqlite')
  const db = new DatabaseSync(file)
  try {
    const data = db.prepare('SELECT block FROM urls_fts_data').all() as { block: Uint8Array }[]
    const content = db.prepare('SELECT c0, c1 FROM urls_fts_content').all() as { c0: string; c1: string }[]
    return data.map((row) => Buffer.from(row.block).toString('latin1')).join('') + JSON.stringify(content) + rawDiskBytes(dir)
  } finally {
    db.close()
  }
}

describe('searching history', () => {
  test('finds pages by short, long, and mixed-length words', () => {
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
      // Mixed long and short words must still enforce the short word.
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

  test('finds pages with accents whether typed with or without them', () => {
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

  test('finds pages in Korean, Greek, and Cyrillic across short and multi-word queries', () => {
    const history = new History(undefined, NOW)
    try {
      history.visit('https://korea.example/news', '한국 뉴스 서울 날씨', NOW - HOUR)
      history.visit('https://korea.example/lang', '한국어 공부', NOW - 2 * HOUR)
      history.visit('https://greece.example/athens', 'Αθήνα οδηγός', NOW - 3 * HOUR)
      history.visit('https://russia.example/winter', 'Ёлка и Йога', NOW - 4 * HOUR)

      assert.deepEqual(
        history.search('한').map((entry) => entry.url),
        ['https://korea.example/news', 'https://korea.example/lang']
      )
      assert.deepEqual(
        history.search('한국').map((entry) => entry.url),
        ['https://korea.example/news', 'https://korea.example/lang']
      )
      assert.deepEqual(
        history.search('한국어').map((entry) => entry.url),
        ['https://korea.example/lang']
      )
      assert.deepEqual(
        history.search('서울 뉴스').map((entry) => entry.url),
        ['https://korea.example/news']
      )
      assert.deepEqual(
        history.search('Αθήνα').map((entry) => entry.url),
        ['https://greece.example/athens']
      )
      assert.deepEqual(
        history.search('αθήνα').map((entry) => entry.url),
        ['https://greece.example/athens']
      )
      assert.deepEqual(
        history.search('ёлка').map((entry) => entry.url),
        ['https://russia.example/winter']
      )
      assert.deepEqual(
        history.search('йога').map((entry) => entry.url),
        ['https://russia.example/winter']
      )
    } finally {
      history.close()
    }
  })

  test('treats quotes, symbols, punctuation, and wildcards literally', () => {
    const history = new History(undefined, NOW)
    try {
      history.visit('https://docs.example/cpp', 'Guide to "c++" -x flags (50% off) a_b', NOW - HOUR)
      history.visit('https://docs.example/other', 'Guide to axbc without discount', NOW - 2 * HOUR)
      history.visit('https://math.example/squares', 'x^2 – álgebra y `código`', NOW - 3 * HOUR)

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
      assert.deepEqual(
        history.search('x^2').map((entry) => entry.url),
        ['https://math.example/squares']
      )
      assert.deepEqual(
        history.search('`codigo`').map((entry) => entry.url),
        ['https://math.example/squares']
      )
      assert.deepEqual(history.search('\u0301'), [])
      for (const special of ['OR', 'AND', 'NOT', 'NEAR', '{title}:', '()', '"', '""', 'a:b', '\x01test', 'test\x00']) {
        assert.doesNotThrow(() => history.search(special), `query ${JSON.stringify(special)} must not throw`)
      }
    } finally {
      history.close()
    }
  })

  test('matches addresses starting with www. as well as bare domains', () => {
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

  test('updates searchable titles when a page changes title locally or from another computer', () => {
    const history = new History(undefined, NOW)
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

      history.applyRemote('laptop', [{ kind: 'visit', seq: 1, url: 'https://remote.example/doc', title: 'Remote Draft', time: NOW - HOUR }], 1)
      history.applyRemote('laptop', [{ kind: 'title', seq: 2, url: 'https://remote.example/doc', title: 'Remote Final', time: NOW }], 2)
      assert.deepEqual(history.search('Remote Draft'), [])
      assert.deepEqual(
        history.search('Remote Final').map((entry) => entry.url),
        ['https://remote.example/doc']
      )
    } finally {
      history.close()
    }
  })

  test('makes pages from a large browser import searchable, including previously untitled visits', () => {
    const history = new History(undefined, NOW)
    try {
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
    } finally {
      history.close()
    }
  })

  test('deleting a page removes it from search results and leaves no trace on disk even while open', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-delete-'))
    try {
      const history = new History(dir, NOW)
      try {
        history.visit('https://private.example/report', 'Diagnóstico VIH paciente Juan', NOW - HOUR)
        history.visit('https://public.example/guide', 'Página pública', NOW - 2 * HOUR)
        history.deleteUrl('https://private.example/report')
        assert.deepEqual(history.search('paciente'), [])
        assert.deepEqual(
          history.search('publica').map((entry) => entry.url),
          ['https://public.example/guide']
        )
        const liveBytes = rawDiskBytes(dir)
        assert.equal(liveBytes.includes('VIH'), false)
        assert.equal(liveBytes.includes('vih'), false)
        assert.equal(liveBytes.includes('Juan'), false)
        assert.equal(liveBytes.includes('jua'), false)
      } finally {
        history.close()
      }

      const stored = storedDatabaseText(dir)
      assert.equal(stored.includes('VIH'), false)
      assert.equal(stored.includes('vih'), false)
      assert.equal(stored.includes('Juan'), false)
      assert.equal(stored.includes('jua'), false)
      assert.equal(stored.includes('uan'), false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('clearing history removes all pages from search and leaves no trace on disk even while open', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-clear-'))
    try {
      const history = new History(dir, NOW)
      try {
        history.visit('https://private.example/report', 'Diagnóstico VIH paciente Juan', NOW - HOUR)
        history.clear()
        assert.deepEqual(history.search('paciente'), [])
        const liveBytes = rawDiskBytes(dir)
        assert.equal(liveBytes.includes('VIH'), false)
        assert.equal(liveBytes.includes('vih'), false)
        assert.equal(liveBytes.includes('Juan'), false)
        assert.equal(liveBytes.includes('jua'), false)
      } finally {
        history.close()
      }

      const stored = storedDatabaseText(dir)
      assert.equal(stored.includes('VIH'), false)
      assert.equal(stored.includes('vih'), false)
      assert.equal(stored.includes('Juan'), false)
      assert.equal(stored.includes('jua'), false)
      assert.equal(stored.includes('uan'), false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('a remote clear removes older pages without leaving traces on disk while keeping newer visits searchable', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-remote-clear-'))
    try {
      const history = new History(dir, NOW)
      try {
        history.import([
          ...Array.from({ length: 250 }, (_unused, index) => ({
            url: `https://old.example/item/${index}`,
            title: index === 0 ? 'Diagnóstico VIH confidencial' : `Old Item ${index}`,
            time: NOW - 5 * HOUR - index
          })),
          { url: 'https://kept.example/after', title: 'Médico reciente', time: NOW - HOUR }
        ])
        history.applyRemote('laptop', [{ kind: 'clear', seq: 1, time: NOW - 2 * HOUR }], 1)
        assert.deepEqual(history.search('confidencial'), [])
        assert.deepEqual(
          history.search('medico').map((entry) => entry.url),
          ['https://kept.example/after']
        )
        const liveBytes = rawDiskBytes(dir)
        assert.equal(liveBytes.includes('VIH'), false)
        assert.equal(liveBytes.includes('vih'), false)
        assert.equal(liveBytes.includes('confidencial'), false)
        for (let step = 0; step < 5; step++) t.mock.timers.tick(200)
        assert.deepEqual(
          history.search('medico').map((entry) => entry.url),
          ['https://kept.example/after']
        )
      } finally {
        history.close()
      }

      const stored = storedDatabaseText(dir)
      assert.equal(stored.includes('VIH'), false)
      assert.equal(stored.includes('vih'), false)
      assert.equal(stored.includes('confidencial'), false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('a remote delete removes the page title from disk even while the app stays open', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-remote-delete-'))
    try {
      const history = new History(dir, NOW)
      try {
        history.visit('https://private.example/note', 'Diagnóstico VIH confidencial', NOW - 2 * HOUR)
        history.applyRemote('laptop', [{ kind: 'delete', seq: 1, url: 'https://private.example/note', time: NOW - HOUR }], 1)
        assert.deepEqual(history.search('confidencial'), [])
        const liveBytes = rawDiskBytes(dir)
        assert.equal(liveBytes.includes('VIH'), false)
        assert.equal(liveBytes.includes('vih'), false)
        assert.equal(liveBytes.includes('confidencial'), false)
      } finally {
        history.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('stays searchable and deletable after the database file is compacted externally', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-compact-'))
    try {
      const history = new History(dir, NOW)
      try {
        history.visit('https://first.example/', 'First Page', NOW - 2 * HOUR)
        history.visit('https://second.example/', 'Second Page', NOW - HOUR)
        history.deleteUrl('https://first.example/')
      } finally {
        history.close()
      }

      const raw = new DatabaseSync(join(dir, 'history.sqlite'))
      raw.exec('VACUUM')
      raw.close()

      const reopened = new History(dir, NOW)
      try {
        assert.deepEqual(
          reopened.search('Second Page').map((entry) => entry.url),
          ['https://second.example/']
        )
        reopened.deleteUrl('https://second.example/')
        assert.deepEqual(reopened.search('Second Page'), [])
      } finally {
        reopened.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('upgrades history from an older YARC in the background without losing search before or after an early restart', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-upgrade-'))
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
        const title =
          index === 650
            ? 'Médico clínico especializado'
            : index === 651
              ? 'Привет Новости дня'
              : index === 652
                ? 'Ølhallen i Oslo'
                : index === 653
                  ? 'En Øl i baren'
                  : `Legacy Page ${index}`
        insertUrl.run(url, title, index === 650 || index === 653 ? 50 : 1 + (index % 5), NOW - HOUR - index)
        insertVisit.run(url, NOW - HOUR - index)
      }
      legacy.exec('COMMIT')
      legacy.close()

      // First open: searches work immediately before background indexing finishes, including non-ASCII legacy titles, and closing early is safe.
      const firstOpen = new History(dir, NOW)
      assert.deepEqual(
        firstOpen.search('Legacy Page 420').map((entry) => entry.url),
        ['https://legacy.example/page/420']
      )
      assert.deepEqual(
        firstOpen.search('Médico').map((entry) => entry.url),
        ['https://legacy.example/page/650']
      )
      firstOpen.visit('https://low.example/med', 'Medical reference', NOW - 10)
      assert.deepEqual(
        firstOpen.search('Mé').map((entry) => entry.url),
        ['https://legacy.example/page/650', 'https://low.example/med']
      )
      assert.deepEqual(
        firstOpen.search('clínico').map((entry) => entry.url),
        ['https://legacy.example/page/650']
      )
      assert.deepEqual(
        firstOpen.search('Привет').map((entry) => entry.url),
        ['https://legacy.example/page/651']
      )
      assert.deepEqual(
        firstOpen.search('Новости').map((entry) => entry.url),
        ['https://legacy.example/page/651']
      )
      assert.equal(firstOpen.search('Øl', 1)[0]?.url, 'https://legacy.example/page/652')
      t.mock.timers.tick(200)
      firstOpen.close()

      // Second open: finishes indexing in the background and finds accented titles without accents.
      const secondOpen = new History(dir, NOW)
      try {
        for (let step = 0; step < 10; step++) t.mock.timers.tick(200)
        assert.deepEqual(
          secondOpen.search('medico').map((entry) => entry.url),
          ['https://legacy.example/page/650']
        )
      } finally {
        secondOpen.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('keeps a heavily visited accented page at the top even among thousands of unaccented matches', () => {
    const history = new History(undefined, NOW)
    try {
      const visits = Array.from({ length: 1600 }, (_unused, index) => ({
        url: `https://notas.example/item/${index}`,
        title: `medico notas ${index}`,
        time: NOW - HOUR - index
      }))
      history.import(visits)
      for (let count = 0; count < 50; count++) history.visit('https://favorito.example/', 'Médico favorito', NOW - count)

      const found = history.search('medico', 100)
      assert.equal(found[0]?.url, 'https://favorito.example/')
      assert.equal(found[0]?.visitCount, 50)

      // Mixed long accented word + short word must also find accented titles above 1500 matches.
      history.visit('https://favorito.example/42', 'Médico expediente 42', NOW)
      assert.ok(history.search('medico 42', 100).some((entry) => entry.url === 'https://favorito.example/42'))
    } finally {
      history.close()
    }
  })

  test('pruning hundreds of year-old pages on startup removes them while keeping recent pages immediately searchable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-prune-'))
    const day = 864e5
    try {
      const initial = new History(dir, NOW)
      try {
        initial.import([
          ...Array.from({ length: 300 }, (_unused, index) => ({
            url: `https://expired.example/page/${index}`,
            title: `Expired Article ${index}`,
            time: NOW - 360 * day - index
          })),
          { url: 'https://fresh.example/clinic', title: 'Médico vigente', time: NOW - day }
        ])
      } finally {
        initial.close()
      }

      // Ten days later, all 300 old pages expire at once on launch; remaining pages stay ready without re-indexing.
      const reopened = new History(dir, NOW + 10 * day)
      try {
        assert.deepEqual(reopened.search('Expired Article'), [])
        assert.deepEqual(
          reopened.search('medico').map((entry) => entry.url),
          ['https://fresh.example/clinic']
        )
      } finally {
        reopened.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('keeps a heavily visited accented page at the top after its title changes only in case or accents', () => {
    const history = new History(undefined, NOW)
    try {
      history.import(
        Array.from({ length: 1600 }, (_unused, index) => ({
          url: `https://templates.example/resume/${index}`,
          title: `Resume template ${index}`,
          time: NOW - HOUR - index
        }))
      )
      for (let count = 0; count < 50; count++) history.visit('https://favorite.example/cv', 'Résumé Olé', NOW - count)
      history.setTitle('https://favorite.example/cv', 'RÉSUMÉ OLÉ')

      const found = history.search('resume', 100)
      assert.equal(found[0]?.url, 'https://favorite.example/cv')
    } finally {
      history.close()
    }
  })

  test('repairs accented pages renamed or added by an older YARC across broad and narrow searches', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-history-downgrade-'))
    try {
      const first = new History(dir, NOW)
      try {
        first.import(
          Array.from({ length: 1600 }, (_unused, index) => ({
            url: `https://notes.example/cardio/${index}`,
            title: `cardiologo notas ${index}`,
            time: NOW - 2 * HOUR - index
          }))
        )
        for (let count = 0; count < 50; count++) first.visit('https://clinic.example/doctor', 'Médico uno', NOW - HOUR - count)
      } finally {
        first.close()
      }

      // Simulate an older YARC renaming one accented title and inserting another without touching fold_title.
      const older = new DatabaseSync(join(dir, 'history.sqlite'))
      older.prepare('UPDATE urls SET title = ? WHERE url = ?').run('Cardiólogo uno', 'https://clinic.example/doctor')
      older.prepare('INSERT INTO urls (url, title, visit_count, last_visit) VALUES (?, ?, 50, ?)').run('https://clinic.example/kids', 'Pediatría clínica', NOW)
      older.prepare('INSERT INTO visits (url, time) VALUES (?, ?)').run('https://clinic.example/kids', NOW)
      older.close()

      const upgraded = new History(dir, NOW)
      try {
        assert.deepEqual(upgraded.search('medico'), [])
        assert.equal(upgraded.search('cardiologo', 100)[0]?.url, 'https://clinic.example/doctor')
        assert.equal(upgraded.search('pediatria', 100)[0]?.url, 'https://clinic.example/kids')
      } finally {
        upgraded.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
