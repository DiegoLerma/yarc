import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, test } from 'node:test'
import { History } from '../../src/main/core/history.ts'
import { foldedOrNull } from '../../src/shared/text.ts'

const DAY = 864e5

describe('searching history', () => {
  test('finds pages by short, long, and multi-word queries and puts prefix matches first', () => {
    const history = new History(undefined)
    try {
      history.visit('https://docs.example/rust', 'Rust Reference', 1000)
      history.visit('https://news.example/article', 'About Rust and Go', 2000)
      history.visit('https://news.example/article', 'About Rust and Go', 3000)
      history.visit('https://go.dev/doc', 'Go Documentation', 4000)

      assert.deepEqual(
        history.search('rust').map((entry) => entry.url),
        ['https://docs.example/rust', 'https://news.example/article']
      )
      assert.deepEqual(
        history.search('go').map((entry) => entry.url),
        ['https://go.dev/doc', 'https://news.example/article']
      )
      assert.deepEqual(
        history.search('rust go').map((entry) => entry.url),
        ['https://news.example/article']
      )
      assert.deepEqual(history.search('   '), [])
    } finally {
      history.close()
    }
  })

  test('finds pages with accents whether typed with or without them', () => {
    const history = new History(undefined)
    try {
      history.visit('https://clinica.example/médico', 'Médico general', 1000)
      history.visit('https://clinica.example/arbol', 'Árbol de decisiones', 2000)
      history.visit('https://clinica.example/cafe', 'Cafe latte', 3000)

      assert.deepEqual(
        history.search('medico').map((entry) => entry.title),
        ['Médico general']
      )
      assert.deepEqual(
        history.search('MÉDICO').map((entry) => entry.title),
        ['Médico general']
      )
      assert.deepEqual(
        history.search('arbol').map((entry) => entry.title),
        ['Árbol de decisiones']
      )
      assert.deepEqual(
        history.search('café').map((entry) => entry.title),
        ['Cafe latte']
      )
    } finally {
      history.close()
    }
  })

  test('typing on narrows down what was found, and finds what was visited or removed in between', () => {
    const history = new History(undefined)
    try {
      const found = (typed: string) => history.search(typed).map((entry) => entry.title).sort()
      history.visit('https://clinica.example/1', 'Médico general', 1000)
      history.visit('https://clinica.example/2', 'Medicos de guardia', 2000)
      assert.deepEqual(found('medico'), ['Medicos de guardia', 'Médico general'])
      assert.deepEqual(found('Médico g'), ['Medicos de guardia', 'Médico general'])
      assert.deepEqual(found('medico gen'), ['Médico general'])
      assert.deepEqual(found('medico gen clinica.example/1'), ['Médico general'])

      history.visit('https://clinica.example/3', 'Médico genetista', 3000)
      assert.deepEqual(found('medico gene'), ['Médico general', 'Médico genetista'])
      history.deleteUrl('https://clinica.example/1')
      assert.deepEqual(found('medico gener'), [])
      assert.deepEqual(found('medico'), ['Medicos de guardia', 'Médico genetista'])
    } finally {
      history.close()
    }
  })

  test('finds pages in Korean, Greek, and Cyrillic across short and multi-word queries', () => {
    const history = new History(undefined)
    try {
      history.visit('https://ko.example/1', '서울 날씨 가이드', 1000)
      history.visit('https://el.example/1', 'Αθήνα Οδηγός', 2000)
      history.visit('https://el.example/2', 'ΚΟΣΜΟΣ', 2500)
      history.visit('https://ru.example/1', 'Москва Новости', 3000)

      assert.deepEqual(
        history.search('서울 가이드').map((entry) => entry.url),
        ['https://ko.example/1']
      )
      assert.deepEqual(
        history.search('αθήνα').map((entry) => entry.url),
        ['https://el.example/1']
      )
      assert.deepEqual(
        history.search('ΚΟΣ').map((entry) => entry.url),
        ['https://el.example/2']
      )
      assert.deepEqual(
        history.search('москва').map((entry) => entry.url),
        ['https://ru.example/1']
      )
    } finally {
      history.close()
    }
  })

  test('treats quotes, symbols, punctuation, wildcards, and emoji literally', () => {
    const history = new History(undefined)
    try {
      history.visit('https://math.example/100_percent', '100% pass_rate \\ "ok" x^2', 1000)
      history.visit('https://math.example/other', '1000 passXrate', 2000)
      history.visit('https://emoji.example/1', 'Launch 🚀 notes', 3000)

      assert.deepEqual(
        history.search('100%').map((entry) => entry.url),
        ['https://math.example/100_percent']
      )
      assert.deepEqual(
        history.search('pass_rate').map((entry) => entry.url),
        ['https://math.example/100_percent']
      )
      assert.deepEqual(
        history.search('"ok" \\ x^2').map((entry) => entry.url),
        ['https://math.example/100_percent']
      )
      assert.deepEqual(
        history.search('🚀').map((entry) => entry.url),
        ['https://emoji.example/1']
      )
    } finally {
      history.close()
    }
  })

  test('matches addresses starting with www. as well as bare domains', () => {
    const history = new History(undefined)
    try {
      history.visit('https://www.github.com/yenebeb/yarc', 'YARC', 1000)
      history.visit('http://www.oldsite.test/home', 'Old Site', 2000)
      history.visit('https://docs.example/github', 'Mentions github', 3000)
      history.visit('https://docs.example/github', 'Mentions github', 4000)

      assert.deepEqual(
        history.search('github.com').map((entry) => entry.url),
        ['https://www.github.com/yenebeb/yarc']
      )
      assert.deepEqual(
        history.search('oldsite').map((entry) => entry.url),
        ['http://www.oldsite.test/home']
      )
      assert.equal(history.search('github')[0]?.url, 'https://www.github.com/yenebeb/yarc')
    } finally {
      history.close()
    }
  })

  test('updates searchable titles when a page changes title locally or from another computer', () => {
    const history = new History(undefined)
    try {
      history.visit('https://example.test/page', 'Old Title', 1000)
      history.setTitle('https://example.test/page', 'Clínica General')
      assert.equal(history.search('clinica')[0]?.title, 'Clínica General')
      assert.equal(history.search('old title').length, 0)

      history.setTitle('https://example.test/page', 'Clinica General')
      assert.equal(history.search('clínica')[0]?.title, 'Clinica General')

      history.setTitle('https://example.test/page', 'Other')
      assert.equal(history.search('clinica').length, 0)
      assert.equal(history.search('other')[0]?.title, 'Other')

      history.applyRemote('phone', [{ seq: 1, kind: 'title', url: 'https://example.test/page', title: 'Diagnóstico', time: 2000 }], 1)
      assert.equal(history.search('diagnostico')[0]?.title, 'Diagnóstico')
      assert.equal(history.search('other').length, 0)
    } finally {
      history.close()
    }
  })

  test('makes pages from a large browser import searchable, including previously untitled visits', () => {
    const history = new History(undefined)
    try {
      history.visit('https://import.test/0', '', 500)
      const batch = Array.from({ length: 600 }, (_unused, index) => ({
        url: `https://import.test/${index}`,
        title: index === 0 ? 'Página principal' : `Imported article ${index}`,
        time: 1000 + index
      }))
      assert.equal(history.import(batch), 600)
      assert.equal(history.search('pagina principal')[0]?.url, 'https://import.test/0')
      assert.equal(history.search('article 599')[0]?.url, 'https://import.test/599')
    } finally {
      history.close()
    }
  })

  test('History finds a page by words in any order, in its name or its address, with or without their accents', () => {
    const history = new History(undefined)
    try {
      history.visit('https://energy.example/grants', 'Heat pump running costs', 1000)
      history.visit('https://clinica.example/2', 'Médico general', 2000)
      history.visit('https://energy.example/100%25', '100% of the heat', 3000)
      const found = (typed: string) => history.recent(200, 0, typed).map((visit) => visit.title)

      assert.deepEqual(found('running pump'), ['Heat pump running costs'])
      assert.deepEqual(found(' PUMP  grants '), ['Heat pump running costs'])
      assert.deepEqual(found('running medico'), [])
      assert.deepEqual(found('general medico clinica'), ['Médico general'])
      assert.deepEqual(found('heat energy'), ['100% of the heat', 'Heat pump running costs'])
      assert.deepEqual(found('0% heat'), ['100% of the heat'])
      assert.equal(found('  ').length, 3)
      const longText = 'heat '.repeat(5000)
      assert.equal(found(longText).length, 2)
      assert.equal(history.search(longText).length, 2)
    } finally {
      history.close()
    }
  })

  test('History finds the latest visits first, for a word on thousands of pages and for one on a few', () => {
    const history = new History(undefined)
    try {
      const pages = Array.from({ length: 3000 }, (_unused, index) => ({ url: `https://notes.test/${index}`, title: index % 1000 ? `Note ${index}` : `Note on boats ${index}` }))
      history.import(pages.map((page, index) => ({ ...page, time: 1000 + index })))
      history.visit('https://notes.test/1000', '', 9000)
      const found = (typed: string, limit: number, offset = 0) => history.recent(limit, offset, typed).map((visit) => visit.url.slice('https://notes.test/'.length))

      assert.deepEqual(found('note', 3), ['1000', '2999', '2998'])
      assert.deepEqual(found('test note', 2, 2), ['2998', '2997'])
      assert.deepEqual(found('boats note', 200), ['1000', '2000', '1000', '0'])
      assert.deepEqual(found('boats note', 2, 1), ['2000', '1000'])
      assert.deepEqual(history.recent(200, 0, 'boats', 'another computer'), [])
      assert.equal(history.recent(200, 0, 'boats', '').length, 4)
    } finally {
      history.close()
    }
  })

  test('deleting, clearing, remote clearing, and startup pruning remove pages from search', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-hist-search-'))
    try {
      const now = 500 * DAY
      const history = new History(dir, now)
      history.visit('https://keep.test/recent', 'Recent Page', now - DAY)
      history.visit('https://drop.test/one', 'Delete Me', now - DAY)
      history.visit('https://old.test/expired', 'Expired Page', now - 400 * DAY)

      history.deleteUrl('https://drop.test/one')
      assert.deepEqual(history.search('delete me'), [])
      assert.equal(history.search('recent').length, 1)

      history.applyRemote('other', [{ seq: 1, kind: 'clear', time: now - 2 * DAY }], 1)
      assert.equal(history.search('recent').length, 1)
      assert.equal(history.search('expired').length, 0)

      history.clear()
      assert.deepEqual(history.search('recent'), [])

      history.visit('https://old.test/stale', 'Stale Page', now - 400 * DAY)
      history.visit('https://fresh.test/now', 'Fresh Page', now)
      history.close()

      const reopened = new History(dir, now)
      try {
        assert.deepEqual(reopened.search('stale'), [])
        assert.equal(reopened.search('fresh')[0]?.url, 'https://fresh.test/now')
      } finally {
        reopened.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('upgrades an existing history database so accented pages are immediately searchable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yarc-hist-upgrade-'))
    try {
      const dbPath = join(dir, 'history.sqlite')
      const legacy = new DatabaseSync(dbPath)
      legacy.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE urls (url TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', visit_count INTEGER NOT NULL DEFAULT 0, last_visit INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE visits (id INTEGER PRIMARY KEY, url TEXT NOT NULL, time INTEGER NOT NULL);
        INSERT INTO urls (url, title, visit_count, last_visit) VALUES
          ('https://clinica.example/1', 'Médico general', 5, 5000),
          ('https://plain.example/2', 'Plain article', 2, 4000);
        INSERT INTO visits (url, time) VALUES
          ('https://clinica.example/1', 5000),
          ('https://plain.example/2', 4000);
        PRAGMA user_version = 1;
      `)
      legacy.close()

      const history = new History(dir, 10_000)
      try {
        assert.deepEqual(
          history.search('medico').map((entry) => entry.title),
          ['Médico general']
        )
        assert.deepEqual(
          history.search('plain').map((entry) => entry.title),
          ['Plain article']
        )
      } finally {
        history.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('keeps a heavily visited accented prefix match at the top even among more than 100 matches', () => {
    const history = new History(undefined)
    try {
      for (let index = 0; index < 150; index++) {
        history.visit(`https://site.test/item/${index}`, `Notes about medico ${index}`, 1000 + index)
      }
      for (let visit = 0; visit < 5; visit++) {
        history.visit('https://clinica.example/top', 'Médico principal', 5000 + visit)
      }

      const results = history.search('medico', 100)
      assert.equal(results[0]?.url, 'https://clinica.example/top')
      assert.ok(results.length >= 100)
    } finally {
      history.close()
    }
  })

  test('skips storing a folded copy when folding changes no non-ASCII characters', () => {
    assert.equal(foldedOrNull('Article 42'), null)
    assert.equal(foldedOrNull('서울 날씨 가이드'), null)
    assert.equal(foldedOrNull('SEOUL 서울 🚀'), null)
    assert.equal(foldedOrNull('москва новости'), null)
    assert.equal(foldedOrNull('Москва Новости'), 'москва новости')
    assert.equal(foldedOrNull('Médico general'), 'medico general')
    assert.equal(foldedOrNull('Αθήνα'), 'αθήνα')
    assert.equal(foldedOrNull('ΚΟΣΜΟΣ'), 'κοσμοσ')
    assert.equal(foldedOrNull('κόσμος'), 'κόσμοσ')
  })
})
