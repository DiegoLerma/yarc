import type { DownloadItem, WebContents } from 'electron'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { isDangerous } from '../../src/main/core/dangerous-files.ts'
import { DownloadBurst, savingProblem, siteThatSaves, TimeLeft } from '../../src/main/core/downloads.ts'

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
    assert.deepEqual([last(10 * MB), last(60 * MB), last(80 * 60 * MB), last(3 * 3600 * MB)], ['under a minute left', '1 min left', '80 min left', '3 hours left'])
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
    assert.deepEqual([1, 2, 3, 4].map(() => burst.allow('p1', 'https://evil.example')), [true, true, true, false])
  })

  test('other sites and later downloads are not affected', () => {
    let now = 0
    const burst = new DownloadBurst(() => now)
    for (let i = 0; i < 3; i++) burst.allow('p1', 'https://evil.example')
    assert.equal(burst.allow('p1', 'https://good.example'), true)
    assert.equal(burst.allow('p2', 'https://evil.example'), true)
    now = 10_001
    assert.equal(burst.allow('p1', 'https://evil.example'), true)
  })

  test('a site’s frames count together, whatever name in front of its own or port they have', () => {
    const burst = new DownloadBurst(() => 0)
    assert.deepEqual(['a.evil.example', 'b.evil.example', 'evil.example:8443', 'evil.example'].map((host) => burst.allow('p1', `https://${host}`)), [true, true, true, false])
  })
})

describe('the site that saves a file', () => {
  interface Frame {
    url: string
    origin: string
    parent: Frame | null
  }
  const shop: Frame = { url: 'https://shop.example/cart', origin: 'https://shop.example', parent: null }
  const sandbox = (url: string, parent = shop): Frame => ({ url, origin: 'null', parent })
  const savedBy = (origin: string, frames: Frame[] = [], page = shop) => {
    const [mainFrame, ...others] = [page, ...frames].map((frame) => ({ ...frame, isDestroyed: () => false }))
    const file = { getInitiatorOrigin: () => origin, getURL: () => 'https://files.example/photo.jpg' } as DownloadItem
    return siteThatSaves(file, { getURL: () => page.url, mainFrame: { ...mainFrame, framesInSubtree: [mainFrame, ...others] } } as unknown as WebContents)
  }

  test('a frame of another site saves in its own name, not in that of the page around it', () => {
    assert.equal(savedBy('https://ads.example', [{ url: 'https://ads.example/banner', origin: 'https://ads.example', parent: shop }]), 'https://ads.example')
  })

  test('a sandboxed frame saves in the name of the site it is from, or of the page that wrote what is in it', () => {
    assert.equal(savedBy('null', [sandbox('https://ads.example/banner')]), 'https://ads.example')
    assert.equal(savedBy('null', [sandbox('about:srcdoc', sandbox('https://ads.example/banner'))]), 'https://ads.example')
    assert.equal(savedBy('null', [sandbox('about:srcdoc')]), 'https://shop.example')
    assert.equal(savedBy('null', [sandbox('blob:https://shop.example/1f0c')]), 'https://shop.example')
    assert.equal(savedBy('null', [], sandbox('https://notes.example/shared', null!)), 'https://notes.example')
  })

  test('a frame can’t take the name of the page around it by going to an address that names no site', () => {
    for (const address of ['data:text/html,hello', 'blob:null/1f0c']) {
      assert.equal(savedBy('null', [sandbox(address)]), '')
      assert.equal(savedBy('null', [sandbox('about:srcdoc', sandbox(address))]), '')
      assert.equal(savedBy('null', [sandbox('about:srcdoc'), sandbox(address)]), '')
    }
  })

  test('a frame that is still empty saves nothing', () => {
    assert.equal(savedBy('null', [sandbox(''), sandbox('https://ads.example/banner')]), 'https://ads.example')
  })

  test('nobody is named when sandboxed frames of two sites are there, or none is any more', () => {
    assert.equal(savedBy('null', [sandbox('https://ads.example/banner'), sandbox('about:srcdoc')]), '')
    assert.equal(savedBy('null'), '')
  })

  test('a file you asked for yourself is the page’s, and that of its own site when there is no page', () => {
    assert.equal(savedBy(''), 'https://shop.example')
    assert.equal(savedBy('', [], { ...shop, url: '' }), 'https://files.example')
  })
})
