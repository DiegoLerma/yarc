import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { TabHistories } from '../../src/main/core/tab-histories.ts'
import type { SleepingSnapshot } from '../../src/main/core/tab.ts'

const site = (name: string | number) => `https://site.example/${name}`
const visited = (urls: string[], index: number, profileId = 'home'): SleepingSnapshot => ({
  entries: urls.map((url) => ({ url, title: `Page ${url}`, pageState: 'what was typed' })),
  index,
  url: urls[index],
  profileId
})
const numbered = (count: number) => Array.from({ length: count }, (_unused, number) => site(number))
const openTab = (itemId: string, snapshot: () => SleepingSnapshot | undefined, profileId = 'home') => ({ itemId, profileId, captureSnapshot: snapshot }) as never

let folder: string
let file: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'yarc-tab-histories-'))
  file = join(folder, 'tab-histories.json')
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

const afterRestart = () => new TabHistories(file).kept
const urlsBehind = (id: string) => afterRestart().get(id)?.entries.map((entry) => entry.url)

describe('where Back and Forward lead after a restart', () => {
  test('a tab is kept with the addresses and titles of its pages, and no more of them', () => {
    const histories = new TabHistories(file)
    histories.tabChanged(openTab('mail', () => visited([site('list'), site('letter'), site('answer')], 1)))
    histories.flush()

    assert.deepEqual(afterRestart().get('mail'), {
      entries: [site('list'), site('letter'), site('answer')].map((url) => ({ url, title: `Page ${url}` })),
      index: 1,
      url: site('letter'),
      profileId: 'home'
    })
    assert.doesNotMatch(readFileSync(file, 'utf8'), /typed/)
  })

  test('ten pages back and five forward are kept', () => {
    const histories = new TabHistories(file)
    histories.keep('long', visited(numbered(50), 30))
    histories.flush()

    assert.deepEqual(urlsBehind('long'), numbered(50).slice(20, 36))
    assert.equal(afterRestart().get('long')?.index, 10)
  })

  test('only web pages are kept, and none with an address as long as a document', () => {
    const histories = new TabHistories(file)
    const document = `https://site.example/#${'x'.repeat(5000)}`
    histories.keep('mixed', visited(['data:text/html,secret', site('one'), document, 'file:///C:/letter.html', site('two'), 'about:blank'], 4))
    histories.keep('on-a-document', visited([site('one'), document], 1))
    histories.flush()

    assert.deepEqual(urlsBehind('mixed'), [site('one'), site('two')])
    assert.equal(afterRestart().get('mixed')?.index, 1)
    assert.equal(afterRestart().has('on-a-document'), false)
  })

  test('a name and password in a link are not kept, and the tab still has its Back', () => {
    const histories = new TabHistories(file)
    const page = visited([site('list'), site('letter')], 1)
    const entries = page.entries.map((entry) => ({ ...entry, url: entry.url.replace('//', '//bob:secret@') }))
    histories.keep('staging', { ...page, entries })
    histories.flush()

    assert.deepEqual(urlsBehind('staging'), [site('list'), site('letter')])
    assert.doesNotMatch(readFileSync(file, 'utf8'), /secret/)
  })

  test('a tab that shows a problem, or was put to sleep, keeps what was known of it', () => {
    const histories = new TabHistories(file)
    histories.keep('asleep', visited(numbered(3), 2))
    histories.tabChanged(openTab('asleep', () => undefined))
    histories.flush()

    assert.deepEqual(urlsBehind('asleep'), numbered(3))
  })

  test('a closed tab is forgotten', () => {
    const histories = new TabHistories(file)
    histories.keep('closed', visited(numbered(2), 1))
    histories.keep('open', visited(numbered(2), 1))
    histories.forget('closed')
    histories.flush()

    assert.deepEqual([...afterRestart().keys()], ['open'])
  })

  test('forgetting a profile takes its tabs out of the file without waiting for the next save', async () => {
    const histories = new TabHistories(file)
    histories.keep('at-home', visited(numbered(2), 1))
    histories.keep('asleep-at-work', visited(numbered(2), 1, 'work'))
    histories.tabChanged(openTab('open-at-work', () => visited(numbered(2), 1, 'work'), 'work'))
    histories.forgetProfile('work')

    while (!existsSync(file)) await nextTurn()
    assert.deepEqual([...afterRestart().keys()], ['at-home'])
  })

  test('a file that is missing, cut off or holds something else means a start without it', () => {
    const indexAsText = '[["mail",{"entries":[{"url":"x"},{"url":"x"}],"index":"1","url":"x"}]]'
    for (const contents of [undefined, '', '[["mail",{"entr', '{}', '7', 'null', '[null]', '[["mail"]]', '[["mail",{"entries":[],"index":3,"url":"x"}]]', indexAsText]) {
      if (contents !== undefined) writeFileSync(file, contents)
      assert.equal(afterRestart().size, 0, contents)
    }
  })

  test('what a save that was cut off left behind is gone after the next start', () => {
    writeFileSync(`${file}.4242.7.tmp`, '[["mail"')
    writeFileSync(join(folder, 'state.json'), '{}')
    afterRestart()
    assert.deepEqual(readdirSync(folder), ['state.json'])
  })

  test('only the user of this computer can read the file', { skip: process.platform === 'win32' && 'Windows has no file modes' }, () => {
    const histories = new TabHistories(file)
    histories.flush()
    assert.equal(statSync(file).mode & 0o777, 0o600)
  })
})
