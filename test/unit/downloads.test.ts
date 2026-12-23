import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { DownloadBurst, isDangerous, savingProblem, TimeLeft } from '../../src/main/core/downloads.ts'

describe('which downloads ask before they open', () => {
  test('programs and scripts ask, whatever the case of the extension', () => {
    for (const name of ['setup.exe', 'Invoice.pdf.HTA', 'run.command', 'install.pkg', 'tool.sh', 'shortcut.lnk']) assert.equal(isDangerous(name), true, name)
  })

  test('documents, images and archives open straight away', () => {
    for (const name of ['report.pdf', 'photo.jpg', 'notes.txt', 'archive.zip', 'no-extension']) assert.equal(isDangerous(name), false, name)
  })
})

describe('how long a download still takes', () => {
  const MB = 2 ** 20
  /** What it says after each half second at these speeds, for a file with `missing` bytes to go. */
  const wordsWhile = (speeds: number[], missing: number) => {
    let now = 0
    const timeLeft = new TimeLeft(() => now)
    return speeds.map((speed) => {
      now += 500
      return timeLeft.inWords(missing, speed)
    })
  }
  const steady = (speed: number, halfSeconds = 12) => Array<number>(halfSeconds).fill(speed)

  test('nothing is said for the first five seconds, nor for the first five after a pause', () => {
    const words = wordsWhile([...steady(MB), 0, ...steady(MB)], 120 * MB)
    const saidAt = words.flatMap((said, index) => (said ? [index] : []))
    assert.deepEqual(saidAt, [10, 11, 23, 24])
    assert.equal(words[10], '2 min left')
  })

  test('it is said in minutes, in hours from an hour and a half, and never as none', () => {
    const last = (missing: number) => wordsWhile(steady(MB), missing).at(-1)
    assert.deepEqual([last(10 * MB), last(60 * MB), last(80 * 60 * MB), last(3 * 3600 * MB)], ['less than a minute left', '1 min left', '80 min left', '3 hours left'])
  })

  test('one slow moment doesn’t change it', () => {
    assert.equal(wordsWhile([...steady(MB), MB / 10], 600 * MB).at(-1), '11 min left')
    assert.equal(wordsWhile([...steady(MB), MB / 10, ...steady(MB, 20)], 600 * MB).at(-1), '10 min left')
  })

  test('nothing is said of a file whose size isn’t known', () => {
    assert.deepEqual(new Set(wordsWhile(steady(MB), -5 * MB)), new Set([undefined]))
  })
})

describe('why a download could not be saved', () => {
  const folder = () => mkdtempSync(join(tmpdir(), 'yarc-downloads-'))

  test('a folder with room for it is no problem, and nothing is left in it', () => {
    const downloads = folder()
    assert.equal(savingProblem(join(downloads, 'report.pdf'), 1000), undefined)
    assert.deepEqual(readdirSync(downloads), [])
  })

  test('a file larger than what is free on the disk', () => {
    assert.equal(savingProblem(join(folder(), 'film.mp4'), Number.MAX_SAFE_INTEGER), 'there isn’t enough space for it')
  })

  test('a folder that can’t be written to', () => {
    const notAFolder = join(folder(), 'a file')
    writeFileSync(notAFolder, '')
    assert.equal(savingProblem(join(notAFolder, 'report.pdf'), 1000), 'YARC can’t save files in that folder')
  })
})

describe('a site starting many downloads at once', () => {
  test('three downloads go through, the fourth within ten seconds is refused', () => {
    let now = 0
    const burst = new DownloadBurst(() => now)
    assert.deepEqual([1, 2, 3, 4].map(() => burst.allow('p1|evil.example')), [true, true, true, false])
  })

  test('other sites and later downloads are not affected', () => {
    let now = 0
    const burst = new DownloadBurst(() => now)
    for (let i = 0; i < 3; i++) burst.allow('p1|evil.example')
    assert.equal(burst.allow('p1|good.example'), true)
    now = 10_001
    assert.equal(burst.allow('p1|evil.example'), true)
  })
})
