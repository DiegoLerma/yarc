import assert from 'node:assert/strict'
import { mkdtempSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { describe, test } from 'node:test'
import { siteForFiles, type FileUse } from '../../src/main/core/file-access.ts'
import { PermissionQueue } from '../../src/main/core/permission-queue.ts'
import { SiteDecisions } from '../../src/main/core/site-permissions.ts'
import { promptText } from '../../src/shared/permissions.ts'

const DRAW = 'https://draw.example'
const WRITE = 'https://write.example'
const drawTab = 1

const reading = (filePath: string): FileUse => ({ filePath, isDirectory: false, fileAccessType: 'readable' })
const saving = (filePath: string): FileUse => ({ filePath, isDirectory: false, fileAccessType: 'writable' })
const lookingInto = (filePath: string): FileUse => ({ filePath, isDirectory: true, fileAccessType: 'readable' })
const savingIn = (filePath: string): FileUse => ({ filePath, isDirectory: true, fileAccessType: 'writable' })

function setup() {
  const folder = mkdtempSync(join(tmpdir(), 'yarc-files-'))
  const saved: unknown[] = []
  const decisions = new SiteDecisions(undefined, (data) => saved.push(data))
  const queue = new PermissionQueue(() => decisions)
  const may = (file: FileUse, origin = DRAW): boolean => {
    let allowed = false
    queue.request({ profileId: 'work', wcId: drawTab, origin, permission: 'fileSystem', file, pageMustTryAgain: true }, (answer) => (allowed = answer))
    return allowed
  }
  const fileWith = (words: string): string => {
    const path = join(folder, `${words || 'empty'}.txt`)
    writeFileSync(path, words)
    return path
  }
  const emptyNamesake = (path: string): string => {
    const namesake = join(mkdtempSync(join(folder, 'elsewhere-')), basename(path))
    writeFileSync(namesake, '')
    return namesake
  }
  const asked = () => queue.next([drawTab])?.file?.filePath
  const answer = (given: 'allow' | 'deny' | 'dismiss') => queue.answer(queue.next([drawTab])!.id, given)
  // YARC's script in the page asks about the chosen file; the page can ask about others at that moment.
  const chooseInSaveDialog = (chosen: string, askedAbout = [chosen], pageThatTells = drawTab): boolean => {
    const dialog = decisions.files.saveDialogClosed(DRAW, drawTab, basename(chosen))
    for (const path of askedAbout) decisions.files.noticeAskedAbout(DRAW, saving(path))
    const found = decisions.files.allowChosen(dialog, pageThatTells, decisions.files.decided(DRAW, saving(chosen)) === true)
    queue.settle()
    return found
  }
  return { folder, fileWith, emptyNamesake, may, asked, answer, saved, decisions, queue, chooseInSaveDialog }
}

describe('files a site was given', () => {
  test('are read without a question', () => {
    const { fileWith, may, asked } = setup()
    assert.equal(may(reading(fileWith('a circle'))), true)
    assert.equal(asked(), undefined)
  })

  test('are only changed after Allow, each asked about once and never by another site', () => {
    const { fileWith, may, asked, answer } = setup()
    const [circle, square] = [fileWith('a circle'), fileWith('a square')]
    assert.equal(may(saving(circle)), false)
    assert.equal(asked(), circle)
    answer('allow')
    assert.equal(may(saving(circle)), true)
    assert.equal(asked(), undefined)
    assert.equal(may(saving(square)), false)
    assert.equal(asked(), square)
    assert.equal(may(saving(circle), WRITE), false)
  })

  test('are asked about again under another spelling of their name', () => {
    const { folder, fileWith, may, asked, answer } = setup()
    const circle = fileWith('a circle')
    may(saving(circle))
    answer('allow')
    const otherSpelling = `${folder}/./${basename(circle)}`
    assert.equal(may(saving(otherSpelling)), false)
    assert.equal(asked(), otherSpelling)
  })

  test('are asked about again once the site’s last tab has closed, but not after Not Now, and nothing is written down', () => {
    const { fileWith, may, asked, answer, saved, decisions } = setup()
    const siteIsLeft = () => decisions.files.allowedBySite.delete(DRAW)
    const circle = fileWith('a circle')
    may(saving(circle))
    answer('allow')
    siteIsLeft()
    assert.equal(may(saving(circle)), false)
    assert.equal(asked(), circle)
    answer('deny')
    siteIsLeft()
    assert.equal(may(saving(circle)), false)
    assert.equal(asked(), undefined)
    assert.deepEqual(saved, [])
    assert.deepEqual(decisions.list(), [])
  })

  test('stay as they are after Not Now, without the question coming back', () => {
    const { fileWith, may, asked, answer } = setup()
    const circle = fileWith('a circle')
    may(saving(circle))
    answer('deny')
    assert.equal(may(saving(circle)), false)
    assert.equal(asked(), undefined)
  })

  test('are asked about again when nobody could answer', () => {
    const { fileWith, may, asked, answer } = setup()
    const circle = fileWith('a circle')
    may(saving(circle))
    answer('dismiss')
    assert.equal(asked(), undefined)
    may(saving(circle))
    assert.equal(asked(), circle)
  })

  test('a site that heard three Not Nows asks nothing more', () => {
    const { fileWith, may, asked, answer } = setup()
    for (const words of ['one', 'two', 'three']) {
      may(saving(fileWith(words)))
      answer('deny')
    }
    assert.equal(may(saving(fileWith('four'))), false)
    assert.equal(asked(), undefined)
  })
})

describe('a file with nothing in it', () => {
  test('is asked about like any other', () => {
    const { fileWith, may, asked } = setup()
    const file = fileWith('')
    assert.equal(may(saving(file)), false)
    assert.equal(asked(), file)
  })

  const waysToWait: Record<string, (may: (file: FileUse) => boolean, file: string) => unknown> = {
    'reads its size all the time': (may, file) => may(reading(file)),
    'tries to save it all the time': (may, file) => may(saving(file)),
    'never touched it before': () => undefined
  }
  for (const [waits, wait] of Object.entries(waysToWait))
    test(`for a moment, while another program saves it, gives nothing to a page that ${waits}`, () => {
      const { fileWith, may, asked } = setup()
      const file = fileWith('settings')
      wait(may, file)
      truncateSync(file)
      assert.equal(may(saving(file)), false)
      writeFileSync(file, 'new settings')
      assert.equal(may(saving(file)), false)
      assert.equal(asked(), file)
    })

  test('is asked about again after Not Now, because the save dialog empties a file that is chosen again, but at most three times', () => {
    const { fileWith, may, asked, answer } = setup()
    const file = fileWith('a letter')
    may(saving(file))
    answer('deny')
    truncateSync(file)
    for (const _again of ['second', 'third']) {
      assert.equal(may(saving(file)), false)
      assert.equal(asked(), file)
      answer('deny')
    }
    assert.equal(may(saving(file)), false)
    assert.equal(asked(), undefined)
  })
})

describe('a file chosen in the save dialog', () => {
  test('is saved to without a question, by that site alone and only that file', () => {
    const { fileWith, may, chooseInSaveDialog } = setup()
    const chosen = fileWith('')
    assert.equal(chooseInSaveDialog(chosen), true)
    assert.equal(may(saving(chosen)), true)
    assert.equal(may(saving(chosen), WRITE), false)
    assert.equal(may(saving(fileWith('a circle'))), false)
  })

  test('is saved to after three Not Nows, too: choosing it is a new answer', () => {
    const { fileWith, may, answer, chooseInSaveDialog } = setup()
    const letters = ['one', 'two', 'three'].map(fileWith)
    for (const letter of letters) {
      may(saving(letter))
      answer('deny')
    }
    truncateSync(letters[0])
    assert.equal(chooseInSaveDialog(letters[0]), true)
    assert.equal(may(saving(letters[0])), true)
    assert.equal(may(saving(letters[1])), false)
  })

  test('takes a question about it off the screen', () => {
    const { fileWith, may, asked, chooseInSaveDialog } = setup()
    const chosen = fileWith('')
    may(saving(chosen))
    assert.equal(asked(), chosen)
    chooseInSaveDialog(chosen)
    assert.equal(asked(), undefined)
  })

  test('is found while the page is busy with files of other names, and those are not saved to without a question', () => {
    const { folder, fileWith, may, asked, chooseInSaveDialog } = setup()
    const [chosen, other] = [fileWith(''), join(folder, 'emptied by another program.txt')]
    writeFileSync(other, '')
    assert.equal(chooseInSaveDialog(chosen, [other, chosen, other]), true)
    assert.equal(may(saving(chosen)), true)
    assert.equal(may(saving(other)), false)
    assert.equal(asked(), other)
  })

  test('is found while the page is busy with another one of that name it may save to, and choosing that one again gives it no other', () => {
    const { fileWith, emptyNamesake, may, chooseInSaveDialog } = setup()
    const film = fileWith('')
    const [chosen, other] = [emptyNamesake(film), emptyNamesake(film)]
    assert.equal(chooseInSaveDialog(film), true)
    assert.equal(chooseInSaveDialog(chosen, [film, chosen, film]), true)
    assert.equal(may(saving(chosen)), true)
    chooseInSaveDialog(film, [other, film, other])
    assert.equal(may(saving(other)), false)
  })

  test('is asked about like any other when the page asks about a second file of that name at that moment, and found when it chooses again', () => {
    const { fileWith, emptyNamesake, may, asked, chooseInSaveDialog } = setup()
    const chosen = fileWith('')
    const other = emptyNamesake(chosen)
    assert.equal(chooseInSaveDialog(chosen, [other, chosen, other]), false)
    for (const path of [chosen, other]) assert.equal(may(saving(path)), false)
    assert.equal(asked(), chosen)
    assert.equal(chooseInSaveDialog(chosen, [chosen, chosen]), true)
    assert.equal(may(saving(chosen)), true)
    assert.equal(may(saving(other)), false)
  })

  test('is never one with something in it, one another page tells of, or none at all', () => {
    const { fileWith, may, chooseInSaveDialog } = setup()
    const [empty, settings] = [fileWith(''), fileWith('settings')]
    assert.equal(chooseInSaveDialog(settings), false)
    assert.equal(chooseInSaveDialog(empty, [empty], drawTab + 1), false)
    assert.equal(chooseInSaveDialog(empty, []), false)
    for (const path of [settings, empty]) assert.equal(may(saving(path)), false)
  })

  test('is looked for among files the site wants to save, not those it reads or its folders, and only while its page is there', () => {
    const { folder, fileWith, decisions } = setup()
    const { files } = decisions
    const chosen = fileWith('')
    const dialog = files.saveDialogClosed(DRAW, drawTab, basename(chosen))
    for (const use of [reading(chosen), savingIn(folder), lookingInto(folder), saving(fileWith('a circle'))]) assert.equal(files.noticeAskedAbout(DRAW, use), false)
    assert.equal(files.noticeAskedAbout(WRITE, saving(chosen)), false)
    assert.equal(files.noticeAskedAbout(DRAW, saving(chosen)), true)
    decisions.pageLeft(drawTab)
    assert.equal(files.noticeAskedAbout(DRAW, saving(chosen)), false)
    assert.equal(files.allowChosen(dialog, drawTab, false), false)
  })
})

describe('a folder', () => {
  test('is asked about before a site looks into it, and again before it changes what is in it', () => {
    const { folder, may, asked, answer } = setup()
    assert.equal(may(lookingInto(folder)), false)
    assert.equal(asked(), folder)
    answer('allow')
    assert.equal(may(lookingInto(folder)), true)
    assert.equal(may(savingIn(folder)), false)
    assert.equal(asked(), folder)
    answer('allow')
    assert.equal(may(savingIn(folder)), true)
  })

  test('around a file is never changed or asked about, also when the site may save to that file', () => {
    const { folder, fileWith, may, asked, answer } = setup()
    may(saving(fileWith('a circle')))
    answer('allow')
    assert.equal(may(savingIn(folder)), false)
    assert.equal(asked(), undefined)
  })

  test('with the name of a file the site may save to is as closed as any other', () => {
    const { fileWith, may, answer } = setup()
    const path = fileWith('a circle')
    may(saving(path))
    answer('allow')
    assert.equal(may(savingIn(path)), false)
    assert.equal(may(lookingInto(path)), false)
  })
})

test('a page that a site wrote itself counts as the site, and one from the disk as the disk', () => {
  assert.equal(siteForFiles('blob:https://draw.example/0b1c'), DRAW)
  assert.equal(siteForFiles('https://draw.example/new'), DRAW)
  for (const page of ['file:///C:/tools/editor.html', 'blob:file:///0b1c', 'file://']) assert.equal(siteForFiles(page), 'file://')
  assert.equal(siteForFiles('blob:null/0b1c'), '')
})

test('a page waiting for the same question hears its answer, and one asking another question doesn’t', () => {
  const { folder, queue, may, asked, answer } = setup()
  may(lookingInto(folder))
  answer('allow')
  const heard: string[] = []
  const request = (file: FileUse) => ({ profileId: 'work', wcId: drawTab, origin: DRAW, permission: 'fileSystem', file })
  queue.request(request(savingIn(folder)), (allowed) => heard.push(`saving: ${allowed}`))
  assert.equal(asked(), folder)
  assert.equal(queue.joinWaiting(request(lookingInto(folder)), () => heard.push('never')), false)
  assert.equal(queue.joinWaiting(request(savingIn(folder)), () => heard.push('the folder')), true)
  assert.deepEqual(heard, [])
  answer('deny')
  assert.deepEqual(heard, ['saving: false', 'the folder'])
})

test('the question names the file, and says when it is a folder', () => {
  const file = { name: 'castle.svg', isDirectory: false, fileAccessType: 'writable' as const }
  assert.equal(promptText('fileSystem', undefined, file).wants, 'save changes to “castle.svg”')
  assert.equal(promptText('fileSystem', undefined, { ...file, name: 'Pictures', isDirectory: true }).wants, 'save changes in “Pictures”')
  assert.equal(promptText('fileSystem', undefined, { name: 'Pictures', isDirectory: true, fileAccessType: 'readable' }).wants, 'see the files in “Pictures”')
})
