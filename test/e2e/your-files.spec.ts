import { expect, test, type Frame, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { answerQuestion, app, base, dispatch, inActiveTab, openTab, otherSite, pageWithUrl, question, space, useApp } from './app'

useApp()

// Not in the temporary folder, which Chromium keeps from websites on Windows.
function newFile(name: string, words: string): string {
  const path = test.info().outputPath('files', name)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, words)
  return path
}

const sendDrag = (type: string, path: string, point: { x: number; y: number }) =>
  app.evaluate(
    async (_electron, [type, file, point]) => {
      const { wc } = (globalThis as any).arcBrowser.activeTab()
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
      await wc.debugger.sendCommand('Input.dispatchDragEvent', { type, ...point, data: { items: [], files: [file], dragOperationsMask: 1 } })
    },
    [type, path, point] as const
  )

async function drop(path: string, onto: Page | Frame, point = { x: 20, y: 300 }): Promise<void> {
  await onto.evaluate(() => {
    document.ondragover = (event) => {
      event.preventDefault()
      Object.assign(window, { draggedOver: true })
    }
    document.ondrop = (event) => {
      event.preventDefault()
      Object.assign(window, { dropped: (event.dataTransfer!.items[0] as any).getAsFileSystemHandle() })
    }
  })
  // A frame of another site only gets what is dragged over it once Chromium has drawn it there.
  await expect
    .poll(async () => {
      await sendDrag('dragEnter', path, point)
      await sendDrag('dragOver', path, point)
      return onto.evaluate(() => (window as any).draggedOver)
    })
    .toBe(true)
  await sendDrag('drop', path, point)
  await onto.waitForFunction(() => (window as any).dropped)
}

const read = (page: Page | Frame) => page.evaluate(async () => (await (await (window as any).dropped).getFile()).text())
const save = (page: Page | Frame, words: string) =>
  page.evaluate(async (text) => {
    try {
      const writer = await (await (window as any).dropped).createWritable()
      await writer.write(text)
      await writer.close()
      return 'saved'
    } catch (error) {
      return (error as Error).name
    }
  }, words)
const list = (page: Page) =>
  page.evaluate(async () => {
    try {
      const names = []
      for await (const name of (await (window as any).dropped).keys()) names.push(name)
      return names
    } catch (error) {
      return (error as Error).name
    }
  })

const rename = (page: Page, name: string) =>
  page.evaluate(async (newName) => {
    const file = await (window as any).dropped
    return file.move(newName).then(
      () => 'renamed',
      (error: Error) => error.name
    )
  }, name)
async function keepRenaming(page: Page, name: string): Promise<() => Promise<unknown>> {
  await page.evaluate((newName) => {
    Object.assign(window, { tries: 0 })
    const tryAgain = async (): Promise<void> => {
      await (await (window as any).dropped).move(newName).catch(() => undefined)
      ;(window as any).tries++
      return tryAgain()
    }
    void tryAgain()
  }, name)
  return async () => {
    const triesSoFar = await page.evaluate(() => (window as any).tries)
    await page.waitForFunction((before) => (window as any).tries > before + 10, triesSoFar)
  }
}

const isMarkedFromInternet = (path: string): boolean => {
  try {
    if (process.platform === 'darwin') return execFileSync('xattr', ['-p', 'com.apple.quarantine', path], { encoding: 'utf8', stdio: 'pipe' }).includes('YARC')
    return readFileSync(`${path}:Zone.Identifier`, 'utf8').includes('ZoneId=3')
  } catch {
    return false
  }
}

const filePrompt = async () => (await pageWithUrl('prompt.html')).getByRole('alertdialog')
const questionsWaiting = () => app.evaluate(() => (globalThis as any).arcBrowser.profiles.permissionQueue.waitingPages().length)

const keepForNextVisit = (page: Page) =>
  page.evaluate(async () => {
    const file = await (window as any).dropped
    await new Promise((done) => {
      const opening = indexedDB.open('recent')
      opening.onupgradeneeded = () => opening.result.createObjectStore('files')
      opening.onsuccess = () => {
        const saving = opening.result.transaction('files', 'readwrite')
        saving.objectStore('files').put(file, 'last')
        saving.oncomplete = done
      }
    })
  })
const keptFile = () =>
  new Promise((found) => {
    const opening = indexedDB.open('recent')
    opening.onsuccess = () => {
      const reading = opening.result.transaction('files').objectStore('files').get('last')
      reading.onsuccess = () => found(reading.result)
    }
  })
const takeFromLastVisit = (page: Page) => page.evaluate(`window.dropped = (${keptFile})(); undefined`)

// YARC opens the system's save dialog from a world of its own in the page. It can't be driven here, so a stand-in there does what
// Chromium does after Save and Replace: it leaves the file empty and gives its handle.
const inYarcsOwnWorld = (code: string) =>
  app.evaluate((_electron, code) => {
    const YARCS_OWN_WORLD = 999
    return (globalThis as any).arcBrowser.activeTab().wc.executeJavaScriptInIsolatedWorld(YARCS_OWN_WORLD, [{ code }])
  }, code)
async function nextSaveDialogGives(path: string, page: Page): Promise<void> {
  await drop(path, page)
  await keepForNextVisit(page)
  writeFileSync(path, '')
  await inYarcsOwnWorld(`window.showSaveFilePicker = (options) => { window.dialogOptions = options; return (${keptFile})() }; undefined`)
}
async function saveAs(page: Page, words: string): Promise<string> {
  await page.evaluate(() => void Object.assign(window, { dropped: (window as any).showSaveFilePicker({ suggestedName: 'words.txt' }) }))
  return save(page, words)
}

test('a page can read a file given to it, and saves over it once you allow that, until its tab closes', async () => {
  const file = newFile('drawing.txt', 'a circle')
  await openTab('/drawing-app')
  const page = await pageWithUrl('/drawing-app')
  await drop(file, page)
  expect(await read(page)).toBe('a circle')
  expect(await questionsWaiting()).toBe(0)

  expect(await save(page, 'a square')).toBe('NotAllowedError')
  expect(readFileSync(file, 'utf8')).toBe('a circle')
  const asked = await filePrompt()
  await expect(asked).toHaveText(new RegExp(`Allow ${new URL(base).host} to save changes to “drawing.txt”\\? Then try again on the page.`))
  await asked.getByRole('button', { name: 'Allow' }).click()
  await expect(asked).toHaveCount(0)
  expect(await save(page, 'a square')).toBe('saved')
  expect(await save(page, 'a square and a line')).toBe('saved')
  expect(readFileSync(file, 'utf8')).toBe('a square and a line')

  await keepForNextVisit(page)
  await dispatch({ type: 'close', id: (await space()).activeItemId! })
  await expect.poll(() => app.windows().filter((window) => window.url().includes('/drawing-app')).length).toBe(0)
  await openTab('/drawing-app-again')
  const later = await pageWithUrl('/drawing-app-again')
  await takeFromLastVisit(later)
  expect(await read(later)).toBe('a square and a line')
  expect(await save(later, 'nothing')).toBe('NotAllowedError')
  expect(readFileSync(file, 'utf8')).toBe('a square and a line')
  await expect(await filePrompt()).toBeVisible()
})

test('Not Now keeps a file as it is, and the page can’t ask about it again', async () => {
  const file = newFile('letter.txt', 'Dear Ada')
  await openTab('/letters')
  const page = await pageWithUrl('/letters')
  await drop(file, page)
  expect(await read(page)).toBe('Dear Ada')
  expect(await save(page, 'spam')).toBe('NotAllowedError')
  const asked = await filePrompt()
  await asked.getByRole('button', { name: 'Not Now' }).click()
  await expect(asked).toHaveCount(0)

  await page.goto(`${otherSite()}/one`)
  await page.goto(`${base}/letters`)
  await drop(file, page)
  expect(await read(page)).toBe('Dear Ada')
  expect(await save(page, 'spam')).toBe('NotAllowedError')
  expect(await questionsWaiting()).toBe(0)
  expect(readFileSync(file, 'utf8')).toBe('Dear Ada')
})

test('with more tabs of a site open, the question comes in the one in sight while you use the sidebar', async () => {
  const file = newFile('letter.txt', 'Dear Ada')
  await openTab('/one')
  const id = await openTab('/letters')
  const page = await pageWithUrl('/letters')
  await openTab('/two')
  await openTab('/three')
  await dispatch({ type: 'activate', id })
  await drop(file, page)
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.webContents.focus())

  expect(await save(page, 'Dear Grace')).toBe('NotAllowedError')

  await expect(await filePrompt()).toBeVisible()
})

test('a new, empty file is saved once you allow that, and again without another question', async () => {
  const file = newFile('new.txt', '')
  await openTab('/notes-app')
  const page = await pageWithUrl('/notes-app')
  await drop(file, page)
  expect(await save(page, 'first words')).toBe('NotAllowedError')
  expect(readFileSync(file, 'utf8')).toBe('')
  const asked = await filePrompt()
  await expect(asked).toHaveText(/save changes to “new.txt”/)
  await asked.getByRole('button', { name: 'Allow' }).click()
  await expect(asked).toHaveCount(0)
  expect(await save(page, 'first words')).toBe('saved')
  expect(await save(page, 'first words, and more')).toBe('saved')
  expect(readFileSync(file, 'utf8')).toBe('first words, and more')
})

test('saving over an older file in the save dialog puts the new contents in it at once, without a question', async () => {
  const file = newFile('letter.txt', 'Dear Ada')
  await openTab('/letters')
  const page = await pageWithUrl('/letters')
  await nextSaveDialogGives(file, page)

  expect(await saveAs(page, 'Dear Grace')).toBe('saved')
  expect(readFileSync(file, 'utf8')).toBe('Dear Grace')
  expect(await save(page, 'Dear Grace, dear Ada')).toBe('saved')
  expect(readFileSync(file, 'utf8')).toBe('Dear Grace, dear Ada')
  expect(await questionsWaiting()).toBe(0)
})

test('saving over an older file in the save dialog works while the page is busy with another one of that name', async () => {
  const [draft, letter] = [newFile('letter.txt', ''), newFile('sent/letter.txt', 'Dear Ada')]
  await openTab('/letters')
  const page = await pageWithUrl('/letters')
  await nextSaveDialogGives(draft, page)
  expect(await saveAs(page, 'Dear')).toBe('saved')
  await page.evaluate(async () => {
    const file = await (window as any).dropped
    const keepAsking = (): Promise<void> => file.queryPermission({ mode: 'readwrite' }).then(keepAsking)
    void keepAsking()
  })
  await nextSaveDialogGives(letter, page)

  expect(await saveAs(page, 'Dear Grace')).toBe('saved')
  expect(readFileSync(letter, 'utf8')).toBe('Dear Grace')
  expect(await questionsWaiting()).toBe(0)
})

test('an app that keeps its options in an object of its own making gets the save dialog it asked for, and saves at once', async () => {
  const file = newFile('letter.txt', 'Dear Ada')
  await openTab('/letters')
  const page = await pageWithUrl('/letters')
  await nextSaveDialogGives(file, page)

  await page.evaluate(() => {
    const types = new Proxy([{ description: 'Text', accept: { 'text/plain': ['.txt'] } }], {})
    const options = Object.assign(Object.create({ suggestedName: 'letter.txt' }), { types, onSaved: () => undefined })
    Object.assign(window, { dropped: (window as any).showSaveFilePicker(options) })
  })
  expect(await save(page, 'Dear Grace')).toBe('saved')
  expect(readFileSync(file, 'utf8')).toBe('Dear Grace')
  expect(JSON.parse(await inYarcsOwnWorld('JSON.stringify(dialogOptions)'))).toEqual({ suggestedName: 'letter.txt', types: [{ description: 'Text', accept: { 'text/plain': ['.txt'] } }] })
})

test('a page can’t pass off another file it was given as the one chosen in the save dialog, also not while another program saves that one', async () => {
  const [chosen, settings] = [newFile('mine/settings.json', 'mine'), newFile('settings.json', 'years of work')]
  await openTab('/notes-app')
  const page = await pageWithUrl('/notes-app')
  await nextSaveDialogGives(chosen, page)
  await drop(settings, page)
  writeFileSync(settings, '')
  await page.evaluate(async () => {
    const [settingsFile, handles, files] = [await (window as any).dropped, (window as any).FileSystemHandle.prototype, FileSystemFileHandle.prototype as any]
    const { queryPermission } = handles
    const askAboutSettings = () => queryPermission.call(settingsFile, { mode: 'readwrite' })
    handles.queryPermission = askAboutSettings
    files.then = function (found: (file: unknown) => void) {
      delete files.then
      found(settingsFile)
    }
    const keepAsking = (): Promise<void> => askAboutSettings().then(keepAsking)
    void keepAsking()
    Object.assign(window, { chosen: (window as any).showSaveFilePicker() })
  })
  await page.evaluate(() => (window as any).chosen.then(() => undefined))
  expect(await save(page, 'spam')).toBe('NotAllowedError')
  writeFileSync(settings, 'newer work')

  expect(await save(page, 'spam')).toBe('NotAllowedError')
  expect(readFileSync(settings, 'utf8')).toBe('newer work')
  await expect(await filePrompt()).toHaveText(/save changes to “settings.json”/)
})

test('a page that opens the save dialog hears of a cancel, a mistake and a missing click as it would in Chrome', async () => {
  await openTab('/letters')
  const page = await pageWithUrl('/letters')
  expect(await inActiveTab('showSaveFilePicker().catch((error) => `${error}`)')).toMatch(/^SecurityError: .* Must be handling a user gesture/)

  // Playwright then cancels every dialog.
  page.on('filechooser', () => {})
  const heardFrom = (options: unknown) =>
    page.evaluate((given) => (window as any).showSaveFilePicker(given).catch((error: Error) => [`${error}`, error instanceof DOMException, error instanceof TypeError]), options)
  const failed = "Failed to execute 'showSaveFilePicker' on 'Window'"
  expect(await heardFrom({ suggestedName: 'letter.txt' })).toEqual([expect.stringContaining(`AbortError: ${failed}`), true, false])
  expect(await heardFrom({ types: 5 })).toEqual([expect.stringContaining(`TypeError: ${failed}`), false, true])
  expect(await page.evaluate(() => [(window as any).showSaveFilePicker.name, String((window as any).showSaveFilePicker)])).toEqual(['showSaveFilePicker', expect.stringContaining('[native code]')])
})

test('a page can’t put its file in the place of another one, also not while another program saves that one', async () => {
  const [mine, settings, empty] = [newFile('mine.txt', 'mine'), newFile('settings.json', 'years of work'), newFile('empty.txt', '')]
  await openTab('/notes-app')
  const page = await pageWithUrl('/notes-app')
  await drop(mine, page)
  expect(await read(page)).toBe('mine')
  expect(await save(page, 'spam')).toBe('NotAllowedError')
  const asked = await filePrompt()
  await asked.getByRole('button', { name: 'Allow' }).click()
  await expect(asked).toHaveCount(0)
  expect(await save(page, 'spam')).toBe('saved')

  const nextTries = await keepRenaming(page, 'settings.json')
  await nextTries()
  writeFileSync(settings, '')
  await nextTries()
  expect(readFileSync(settings, 'utf8')).toBe('')
  writeFileSync(settings, 'newer work')
  await nextTries()
  expect(readFileSync(settings, 'utf8')).toBe('newer work')

  for (const name of ['empty.txt', 'made up.txt']) expect(await rename(page, name)).toBe('NotAllowedError')
  expect(readFileSync(empty, 'utf8')).toBe('')
  expect(readFileSync(mine, 'utf8')).toBe('spam')
  expect(await questionsWaiting(), 'about files the page was never given').toBe(0)
})

test('a page opened from the disk asks before it changes another file, too', async () => {
  const file = newFile('list.txt', 'milk')
  await dispatch({ type: 'open', url: pathToFileURL(newFile('editor.html', '<title>Editor</title>')).href, where: 'tab' })
  const page = await pageWithUrl('editor.html')
  await drop(file, page)
  expect(await read(page)).toBe('milk')
  expect(await save(page, 'milk, eggs')).toBe('NotAllowedError')
  const asked = await filePrompt()
  await expect(asked).toHaveText(/Allow this page to save changes to “list.txt”/)
  await asked.getByRole('button', { name: 'Allow' }).click()
  await expect(asked).toHaveCount(0)
  expect(await save(page, 'milk, eggs')).toBe('saved')
  expect(readFileSync(file, 'utf8')).toBe('milk, eggs')
})

test('a page asks before it looks into a folder dropped on it, and again before it changes what is in it', async () => {
  const folder = join(newFile('photo.txt', 'a beach'), '..')
  await openTab('/photo-app')
  const page = await pageWithUrl('/photo-app')
  await drop(folder, page)
  expect(await list(page)).toBe('NotAllowedError')
  const asked = await filePrompt()
  await expect(asked).toHaveText(/see the files in “files”/)
  await asked.getByRole('button', { name: 'Allow' }).click()
  await expect(asked).toHaveCount(0)
  expect(await list(page)).toEqual(['photo.txt'])

  await page.evaluate(() => Object.assign(window, { dropped: (window as any).dropped.then((given: any) => given.getFileHandle('photo.txt')) }))
  expect(await save(page, 'a forest')).toBe('NotAllowedError')
  await expect(asked).toHaveText(/save changes in “files”/)
  await asked.getByRole('button', { name: 'Allow' }).click()
  await expect(asked).toHaveCount(0)
  expect(await save(page, 'a forest')).toBe('saved')
  expect(await rename(page, 'forest.txt')).toBe('renamed')
  expect(await questionsWaiting(), 'about the new name').toBe(0)
  expect(readFileSync(join(folder, 'forest.txt'), 'utf8')).toBe('a forest')
})

test('what a page saves is marked as coming from the internet, on its own and inside a folder, and other files are not', async () => {
  test.skip(process.platform === 'linux', 'Windows and macOS only: Linux has no such mark')
  const [script, other] = [newFile('update.command', ''), newFile('mine.command', 'my own')]
  const folder = join(script, '..')
  const inside = join(folder, 'tools', 'install.command')
  mkdirSync(join(folder, 'tools'))
  writeFileSync(inside, '')
  await openTab('/tools-app')
  const page = await pageWithUrl('/tools-app')
  const allow = async () => {
    const asked = await filePrompt()
    await asked.getByRole('button', { name: 'Allow' }).click()
    await expect(asked).toHaveCount(0)
  }
  await drop(script, page)
  expect(await save(page, 'echo hello')).toBe('NotAllowedError')
  await allow()
  expect(await save(page, 'echo hello')).toBe('saved')
  await expect.poll(() => isMarkedFromInternet(script)).toBe(true)

  await drop(folder, page)
  expect(await list(page)).toBe('NotAllowedError')
  await allow()
  await page.evaluate(() => Object.assign(window, { dropped: (window as any).dropped.then(async (given: any) => (await given.getDirectoryHandle('tools')).getFileHandle('install.command')) }))
  expect(await save(page, 'echo hello')).toBe('NotAllowedError')
  await allow()
  expect(await save(page, 'echo hello')).toBe('saved')
  await expect.poll(() => isMarkedFromInternet(inside)).toBe(true)
  expect(isMarkedFromInternet(other)).toBe(false)
})

test('a frame of another site can’t save to a file dropped on it', async () => {
  const file = newFile('invoice.txt', 'ten euros')
  await openTab('/with-frames')
  const page = await pageWithUrl('/with-frames')
  await page.locator('#other-site').evaluate((frame: HTMLIFrameElement) => Object.assign(frame.style, { position: 'fixed', top: '0', left: '0', width: '300px', height: '300px' }))
  const frame = page.frames().find((candidate) => candidate.url().startsWith(otherSite()))!
  await drop(file, frame, { x: 100, y: 200 })
  expect(await read(frame)).toBe('ten euros')
  expect(await save(frame, 'a thousand euros')).toBe('NotAllowedError')
  expect(await questionsWaiting()).toBe(0)
  expect(readFileSync(file, 'utf8')).toBe('ten euros')
  expect(await frame.evaluate(() => document.requestStorageAccess().then(() => 'allowed', (error: Error) => error.name))).toBe('allowed')
})

test('the PDF viewer saves without a question to the empty file its save dialog leaves, and never over one with something in it', async () => {
  const [chosen, other] = [newFile('mine.pdf', ''), newFile('other.pdf', 'years of work')]
  await openTab('/form.pdf')
  const page = await pageWithUrl('/form.pdf')
  const viewerFrame = () => page.frames().find((candidate) => candidate.url().startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai'))
  await expect.poll(viewerFrame).toBeTruthy()
  const viewer = viewerFrame()!
  const toolbar = { x: 300, y: 25 }
  await drop(chosen, viewer, toolbar)
  expect(await save(viewer, 'a filled-in form')).toBe('saved')
  expect(readFileSync(chosen, 'utf8')).toBe('a filled-in form')
  await drop(other, viewer, toolbar)
  await expect.poll(() => viewer.evaluate(async () => (await (window as any).dropped).name)).toBe('other.pdf')
  expect(await save(viewer, 'a filled-in form')).toBe('NotAllowedError')
  expect(readFileSync(other, 'utf8')).toBe('years of work')
  expect(await questionsWaiting()).toBe(0)
})

test('choosing a folder that belongs to the computer says so, and lets you choose another one', async () => {
  await openTab('/backup-app')
  // The system's own folder dialog can't be driven here.
  const chooseProtectedFolder = () =>
    app.evaluate(() => {
      const { wc } = (globalThis as any).arcBrowser.activeTab()
      wc.session.emit('file-system-access-restricted', {}, { origin: wc.getURL(), isDirectory: true, path: '/protected', webContents: wc, frame: wc.mainFrame }, (told: string) => Object.assign(globalThis, { told }))
    })
  const told = () => app.evaluate(() => (globalThis as any).told)

  await chooseProtectedFolder()
  await expect(await question()).toContainText('Websites can’t use this folder')
  await answerQuestion('Choose Another')
  await expect.poll(told).toBe('tryAgain')

  await chooseProtectedFolder()
  await answerQuestion('Cancel')
  await expect.poll(told).toBe('deny')
})
