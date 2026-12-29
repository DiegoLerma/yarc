import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { HORIZON } from '../../src/shared/sea'
import { answerQuestion, answerSaveDialogWith, app, base, captureNextMenu, capturedMenuLabels, dispatch, moveAddressTo, openTab, overlay, pageWithUrl, question, restart, scratchFolder, sidebar, space, state, toasts, useApp } from './app'

useApp()

const cssVariable = (page: Page, name: string) => page.evaluate((variable) => getComputedStyle(document.documentElement).getPropertyValue(variable), name)

/** The space as saved, without the space editor's preview. */
const saved = (id: string): Promise<{ color: string; color2?: string }> =>
  app.evaluate((_electron, spaceId) => (globalThis as any).arcBrowser.state.spaces.find((candidate: { id: string }) => candidate.id === spaceId), id)

async function importBookmarksFile(html: string): Promise<void> {
  const file = join(scratchFolder(), 'bookmarks.html')
  writeFileSync(file, html)
  await dispatch({ type: 'import', source: 'bookmarks', path: file })
}

const exportedSpace = (name: string, color: string, path: string) =>
  `<DT><H3 YARC_SPACE="" YARC_COLOR="${color}">${name}</H3><DL><p><DT><A HREF="${base}/${path}">${path}</A></DL><p>`

async function saveSpaceEditor(editor: Page): Promise<void> {
  await editor.getByRole('button', { name: 'Save' }).click()
  await expect(editor.locator('.space-editor')).toBeHidden()
}

async function openSpaceEditor(): Promise<Page> {
  await dispatch({ type: 'overlay', mode: { kind: 'space-editor', spaceId: (await space()).id } })
  const editor = await overlay()
  await expect(editor.locator('.space-editor')).toBeVisible()
  return editor
}

test("a new install starts with the Personal space and the sidebar, and clicking the space's icon opens its menu", async () => {
  const ui = await sidebar()

  await expect(ui.locator('.sidebar')).toBeVisible()
  await expect(ui.locator('.space-name')).toContainText('Personal')

  await captureNextMenu('spaceMenu')
  await ui.locator('.space-dot.active').click()

  expect(await capturedMenuLabels('spaceMenu')).toContain('Edit Space…')
})

test('quickly clicking back to the previous space switches back instead of opening its menu', async () => {
  const personal = await space()
  await dispatch({ type: 'createSpace', name: 'Work', color: '#3fa7d6', profileId: personal.profileId })
  const ui = await sidebar()
  await expect(ui.locator('.space-dot.active')).toHaveAttribute('title', 'Work')
  await captureNextMenu('spaceMenu')

  const activeNames = await ui.locator('.sidebar').evaluate(async (sidebar) => {
    const clickSpace = (name: string) => {
      const button = sidebar.querySelector(`.space-dot[title="${name}"]`)!
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
      return window.arc.getState().then((snapshot) => snapshot.spaces.find((space) => space.id === snapshot.activeSpaceId)?.name)
    }
    return Promise.all([clickSpace('Personal'), clickSpace('Work')])
  })

  expect(activeNames).toEqual(['Personal', 'Work'])
  expect(await app.evaluate(() => Boolean((globalThis as any).spaceMenu))).toBe(false)
})

test('double-clicking another space switches to it without opening its menu', async () => {
  const personal = await space()
  await dispatch({ type: 'createSpace', name: 'Work', color: '#3fa7d6', profileId: personal.profileId })
  const ui = await sidebar()
  await expect(ui.locator('.space-dot.active')).toHaveAttribute('title', 'Work')
  await captureNextMenu('spaceMenu')

  await ui.locator('.space-dot[title="Personal"]').dblclick()

  await expect(ui.locator('.space-dot.active')).toHaveAttribute('title', 'Personal')
  expect(await app.evaluate(() => Boolean((globalThis as any).spaceMenu))).toBe(false)
})

test('pressing Enter on another space icon switches to it', async () => {
  const personal = await space()
  await dispatch({ type: 'createSpace', name: 'Work', color: '#3fa7d6', profileId: personal.profileId })
  const ui = await sidebar()
  await expect(ui.locator('.space-dot.active')).toHaveAttribute('title', 'Work')

  await ui.locator('.space-dot[title="Personal"]').press('Enter')

  await expect(ui.locator('.space-dot.active')).toHaveAttribute('title', 'Personal')
})

/** Holds everything that starts to move from now on at its first moment, so a test can look at it halfway. */
async function holdMotion(page: Page): Promise<void> {
  const inspector = await page.context().newCDPSession(page)
  await inspector.send('Animation.enable')
  await inspector.send('Animation.setPlaybackRate', { playbackRate: 0 })
}

/** The window's gradient with every color as sRGB: Chromium writes the same color in another color space while it moves. */
const windowColor = (page: Page) =>
  page.evaluate(() => {
    const paint = document.createElement('canvas').getContext('2d')!
    const asSrgb = (color: string) => {
      paint.fillStyle = `color(from ${color} srgb r g b / alpha)`
      return String(paint.fillStyle).replace(/-?\d[\d.e-]*/g, (channel) => String(Math.round(Number(channel) * 1000) / 1000))
    }
    return getComputedStyle(document.body).backgroundImage.replace(/\w+\([^()]+\)/g, asSrgb)
  })

const letMotionGetTo = (page: Page, progress: number) =>
  page.evaluate((part) => {
    for (const animation of document.getAnimations()) {
      const { duration, iterations } = animation.effect!.getTiming()
      const followsScrolling = animation.timeline !== document.timeline
      if (iterations === 1 && !followsScrolling) animation.currentTime = part * Number(duration)
    }
  }, progress)

test("another space's tabs come in from the side it is on while the window's color moves over and the favorites stand still, and with Reduce Motion it is there at once", async () => {
  await dispatch({ type: 'addFavorite', id: await openTab('/mail') })
  const personal = await space()
  await dispatch({ type: 'updateSpace', id: personal.id, color: '#c2410c' })
  const ui = await sidebar()
  const list = ui.locator('.sidebar > .scroll')
  const leftOf = async (part: Locator) => (await part.boundingBox())!.x
  await expect.poll(() => cssVariable(ui, '--space')).toBe('#c2410c')
  const personalColor = await windowColor(ui)
  const [listInPlace, favorites] = [await leftOf(list), await leftOf(ui.locator('.favorites'))]
  await holdMotion(ui)
  await dispatch({ type: 'createSpace', name: 'Work', color: '#1d4ed8', profileId: personal.profileId })
  const work = (await space()).id
  await expect.poll(() => cssVariable(ui, '--space')).toBe('#1d4ed8')
  await letMotionGetTo(ui, 1)
  const workColor = await windowColor(ui)

  await dispatch({ type: 'switchSpace', id: personal.id })
  await expect.poll(() => cssVariable(ui, '--space')).toBe('#c2410c')

  expect(await leftOf(list)).toBeLessThan(listInPlace)
  expect(await windowColor(ui)).toBe(workColor)
  await letMotionGetTo(ui, 0.5)
  expect([personalColor, workColor]).not.toContain(await windowColor(ui))
  expect(await leftOf(ui.locator('.favorites'))).toBe(favorites)
  await letMotionGetTo(ui, 1)
  expect(await leftOf(list)).toBe(listInPlace)
  expect(await windowColor(ui)).toBe(personalColor)

  await dispatch({ type: 'switchSpace', id: work })
  await expect.poll(() => cssVariable(ui, '--space')).toBe('#1d4ed8')
  expect(await leftOf(list)).toBeGreaterThan(listInPlace)

  await letMotionGetTo(ui, 1)
  await dispatch({ type: 'settings', patch: { reduceMotion: true } })
  await dispatch({ type: 'switchSpace', id: personal.id })
  await expect.poll(() => cssVariable(ui, '--space')).toBe('#c2410c')
  expect(await leftOf(list)).toBe(listInPlace)
  expect(await windowColor(ui)).toBe(personalColor)
})

test("a space's tabs and its colors are there at the same moment, so a slow computer never draws one without the other", async () => {
  // With the toolbar, which measures itself, React often catches up before the window is drawn.
  await moveAddressTo('sidebar')
  await dispatch({ type: 'settings', patch: { theme: 'light' } })
  await dispatch({ type: 'updateSpace', id: (await space()).id, background: '', appearance: 'dark' })
  const ui = await sidebar()
  await expect(ui.locator('html')).toHaveAttribute('data-appearance', 'dark')
  await ui.evaluate(() => {
    const lookWithTheTabs = new Promise((tabsCame) => {
      new MutationObserver(() => {
        const { style, dataset } = document.documentElement
        if (document.querySelector('.space-name')?.textContent === 'Mexico') tabsCame([style.getPropertyValue('--space'), dataset.appearance, dataset.scene])
      }).observe(document.body, { childList: true, characterData: true, subtree: true })
    })
    Object.assign(globalThis, { lookWithTheTabs: () => lookWithTheTabs })
  })

  await dispatch({ type: 'createSpace', name: 'Mexico', color: '#1d4ed8', background: 'gallery', gallery: 'luz' })

  expect(await ui.evaluate(() => (globalThis as any).lookWithTheTabs())).toEqual(['#1d4ed8', 'light', 'luz'])
})

test('two fingers on the sidebar pull its tabs along: a short swipe lets them back, and a long one goes one space, however hard it was', async () => {
  const { profileId } = await space()
  for (const name of ['Work', 'Travel']) await dispatch({ type: 'createSpace', name, color: '#3fa7d6', profileId })
  for (const delta of [-1, -1] as const) await dispatch({ type: 'switchSpaceRelative', delta })
  const ui = await sidebar()
  const list = ui.locator('.sidebar > .scroll')
  const leftOfList = async () => (await list.boundingBox())!.x
  await expect(ui.locator('.space-name')).toContainText('Personal')
  await holdMotion(ui)
  await letMotionGetTo(ui, 1)
  const inPlace = await leftOfList()
  const swipeToTheNextSpace = (events: number) =>
    app.evaluate((_electron, count) => {
      const contents = (globalThis as any).arcBrowser.window.win.webContents
      for (let sent = 0; sent < count; sent++) contents.sendInputEvent({ type: 'mouseWheel', x: 100, y: 300, deltaX: -20, deltaY: 0, hasPreciseScrollingDeltas: true, canScroll: true })
    }, events)

  await swipeToTheNextSpace(3)
  await expect.poll(leftOfList).toBeLessThan(inPlace)
  await expect.poll(() => list.evaluate((element) => element.getAnimations().some(({ timeline }) => timeline === document.timeline)), { message: 'the fingers are gone' }).toBe(true)
  await letMotionGetTo(ui, 1)
  expect(await leftOfList()).toBe(inPlace)
  await expect(ui.locator('.space-name')).toContainText('Personal')

  await swipeToTheNextSpace(30)
  await expect(ui.locator('.space-name')).toContainText('Work')
  await expect.poll(leftOfList, { message: 'its tabs come in from the other side' }).toBeGreaterThan(inPlace)
  await letMotionGetTo(ui, 1)
  expect((await space()).name).toBe('Work')
})

test("a space's landscape stays until the next one has faded in over it, and many quick switches leave only the last one", async () => {
  const { id: sea, profileId } = await space()
  await dispatch({ type: 'updateSpace', id: sea, background: 'sea' })
  await openTab('/reading')
  await dispatch({ type: 'createSpace', name: 'Port', color: '#0f766e', background: 'harbour', profileId })
  await openTab('/boats')
  const ui = await sidebar()
  await expect(ui.locator('.harbour')).toBeVisible()
  await expect(ui.locator('.sea')).toHaveCount(0)
  await holdMotion(ui)

  await dispatch({ type: 'switchSpace', id: sea })

  await expect(ui.locator('.scene', { has: ui.locator('.sea') })).toHaveCSS('opacity', '0')
  await expect(ui.locator('.scene', { has: ui.locator('.harbour') })).toHaveCSS('opacity', '1')
  await letMotionGetTo(ui, 1)
  await expect(ui.locator('.harbour')).toHaveCount(0)
  await expect(ui.locator('.scene', { has: ui.locator('.sea') })).toHaveCSS('opacity', '1')

  for (const delta of [1, -1, 1, -1, 1, -1, 1, -1, 1] as const) await dispatch({ type: 'switchSpaceRelative', delta })
  await expect(ui.locator('.space-name')).toContainText('Port')
  await expect(ui.locator('.scene:not(.loading)', { has: ui.locator('.harbour') })).toHaveCount(1)
  await letMotionGetTo(ui, 1)
  await expect(ui.locator('.scene')).toHaveCount(1)
  await expect(ui.locator('.harbour')).toBeVisible()
})

test("a bookmarks file with only a restyled first space gives the new install's space that look, and says so", async () => {
  await importBookmarksFile(`<DL><p><DT><H3 YARC_SPACE="" YARC_EMOJI="📚" YARC_COLOR="#e8590c">📚 Personal</H3><DL><p></DL><p></DL><p>`)

  expect((await state()).spaces.find((one) => one.name === 'Personal')).toMatchObject({ emoji: '📚', color: '#e8590c' })
  await expect((await toasts()).locator('.toast'), 'the change is saved and reported, not “Nothing new”').toHaveText('Restored the look of 1 space')
})

test("the space editor saves a custom color from its own picker, and a second color that ends the sidebar's gradient until it's removed", async () => {
  const { id } = await space()
  await dispatch({ type: 'updateSpace', id, background: '' })
  let editor = await openSpaceEditor()
  const colors = editor.getByRole('radiogroup', { name: 'Color', exact: true })
  const picker = colors.locator('.color-picker')
  await colors.getByRole('button', { name: 'Custom color' }).click()
  await expect(picker).toBeVisible()

  await picker.getByRole('textbox', { name: 'Hex color' }).fill('#336699')
  await expect(colors.locator('.hex')).toHaveText('#336699')
  await picker.getByRole('slider', { name: 'Hue' }).fill('0')
  await expect(colors.locator('.hex')).toHaveText('#993333')
  await editor.locator('.space-editor header').click()
  await expect(picker).toBeHidden()
  await expect(colors.getByRole('button', { name: 'Custom color' })).toHaveAttribute('aria-current', 'true')
  await saveSpaceEditor(editor)

  await expect.poll(async () => (await saved(id)).color).toBe('#993333')

  editor = await openSpaceEditor()
  await editor.getByRole('button', { name: 'Second Color', exact: true }).click()
  await editor.getByRole('radiogroup', { name: 'Second color' }).getByRole('radio', { name: 'Green' }).click()
  await saveSpaceEditor(editor)

  await expect.poll(async () => (await saved(id)).color2).toBe('#3dbb8a')
  const ui = await sidebar()
  await expect.poll(() => cssVariable(ui, '--space-2')).toBe('#3dbb8a')

  editor = await openSpaceEditor()
  await editor.getByRole('button', { name: 'Remove', exact: true }).click()
  await saveSpaceEditor(editor)

  await expect.poll(async () => (await saved(id)).color2).toBeUndefined()
  await expect.poll(() => cssVariable(ui, '--space-2')).toBe('#993333')
})

test("a color picked in the space editor shows in the sidebar before it is saved, and closing the editor with Cancel or a click beside it puts the old color back", async () => {
  const { id, color } = await space()
  await dispatch({ type: 'updateSpace', id, background: '' })
  const ui = await sidebar()
  for (const close of [
    (editor: Page) => editor.locator('.actions').getByRole('button', { name: 'Cancel' }).click(),
    (editor: Page) => editor.locator('.scrim').click({ position: { x: 5, y: 5 } })
  ]) {
    const editor = await openSpaceEditor()
    await editor.getByRole('radio', { name: 'Rose' }).click()
    await expect.poll(() => cssVariable(ui, '--space')).toBe('#e0607e')
    expect((await saved(id)).color).toBe(color)

    await close(editor)

    await expect(editor.locator('.space-editor')).toBeHidden()
    await expect.poll(() => cssVariable(ui, '--space')).toBe(color)
    expect((await saved(id)).color).toBe(color)
  }
})

test('the welcome imports the ticked browsers, each into a space of its own', async () => {
  // A new install's untouched space would be taken over by the first space imported.
  await openTab('/before-import')
  const folder = scratchFolder()
  const chrome = join(folder, 'chrome', 'Default')
  mkdirSync(chrome, { recursive: true })
  writeFileSync(join(chrome, 'Bookmarks'), JSON.stringify({ roots: { bookmark_bar: { children: [{ type: 'url', name: 'Kept', url: `${base}/bookmarked` }] } } }))
  const arc = join(folder, 'arc')
  mkdirSync(arc)
  writeFileSync(join(arc, 'StorableSidebar.json'), readFileSync('docs/fixtures/StorableSidebar.sample.json'))
  const found = [
    { id: 'arc:Default', browser: 'Arc', name: 'Personal', detail: '1 space', ticked: true, source: 'arc', path: arc, profile: 'Default' },
    { id: 'arc:Profile 1', browser: 'Arc', name: 'Work', detail: '1 space', ticked: true, source: 'arc', path: arc, profile: 'Profile 1' },
    { id: 'chromium:x', browser: 'Chrome', name: '', detail: 'Bookmarks and history', ticked: false, source: 'chromium', path: chrome, profile: 'Default' }
  ]
  // Arc is only looked for on macOS and Windows: say what the search found, and that it has ended.
  await app.evaluate((_electron, choices) => Object.assign((globalThis as any).arcBrowser.imports, { found: choices, scan: Promise.resolve() }), found)
  const before = (await state()).spaces.length
  await dispatch({ type: 'overlay', mode: { kind: 'onboarding', screen: 'import' } })
  const welcome = await overlay()
  const start = welcome.locator('.import-card footer .btn.primary')
  await expect(start).toHaveText('Bring 2 Aboard')
  await welcome.locator('.import-card-list label', { hasText: 'Chrome' }).click()
  await welcome.locator('.import-card-list label', { hasText: 'Arc · Personal' }).click()
  await expect(start).toHaveText('Bring 2 Aboard')

  await start.click()

  await expect(welcome.locator('.all-aboard h1')).toHaveText('All aboard.')
  const snapshot = await state()
  const added = snapshot.spaces.slice(before)
  expect(added.map((addedSpace) => addedSpace.name)).toEqual(['Work', 'Chrome'])
  expect(new Set(snapshot.spaces.map((existing) => existing.profileId)).size).toBe(snapshot.spaces.length)
  expect(added[1].pinned).toMatchObject([{ kind: 'folder', name: 'Bookmarks', children: [{ url: `${base}/bookmarked`, title: 'Kept' }] }])
})

test('a new space with a profile of its own becomes the current space, and shares no storage or cookies with the first', async () => {
  await openTab('/storage')
  const firstPage = await pageWithUrl('/storage')
  await firstPage.evaluate(() => localStorage.setItem('who', 'space-a'))
  const first = await space()

  await dispatch({ type: 'createSpace', name: 'Work', emoji: '💼', color: '#3fa7d6', profileId: 'new' })

  const snapshot = await state()
  expect(snapshot.spaces).toHaveLength(2)
  expect(snapshot.activeSpaceId).not.toBe(first.id)
  expect((await space()).profileId).not.toBe(first.profileId)

  await openTab('/storage-b')

  const secondPage = await pageWithUrl('/storage-b')
  expect(await secondPage.evaluate(() => localStorage.getItem('who'))).toBeNull()
  // Same origin, different profile: cookies are separate too. The cookie store has it once the promise resolves.
  await secondPage.evaluate(() => (window as any).cookieStore.set('k', 'b'))
  expect(await firstPage.evaluate(() => document.cookie)).not.toContain('k=b')
})

test('bookmarks files YARC exported bring back their spaces: two with the same name as two, and of two named like one already here, one joins it', async () => {
  await importBookmarksFile(`<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
    <DT><H3 YARC_SPACE="" YARC_EMOJI="📚" YARC_COLOR="#e8590c">📚 Reading</H3>
    <DL><p>
        <DT><A HREF="${base}/long-read">Long read</A>
    </DL><p>
</DL><p>`)

  expect((await state()).spaces.find((one) => one.name === 'Reading')).toMatchObject({ emoji: '📚', color: '#e8590c', pinned: [{ savedUrl: `${base}/long-read` }] })

  await importBookmarksFile(`<DL><p>${exportedSpace('Twins', '#3fa7d6', 'twin-one')}${exportedSpace('Twins', '#e0607e', 'twin-two')}</DL><p>`)

  expect((await state()).spaces.filter((one) => one.name === 'Twins').map((one) => one.color)).toEqual(['#3fa7d6', '#e0607e'])

  await importBookmarksFile(`<DL><p>${exportedSpace('Personal', '#3fa7d6', 'personal-one')}${exportedSpace('Personal', '#e0607e', 'personal-two')}</DL><p>`)

  expect((await state()).spaces.filter((one) => one.name === 'Personal')).toHaveLength(2)
})

test('another browser’s bookmarks file lands as one folder, however often it is imported', async () => {
  const html = `<DL><p><DT><H3>Toolbar</H3><DL><p><DT><A HREF="${base}/from-firefox">Firefox</A></DL><p></DL><p>`
  const pinnedFolders = async () => (await space()).pinned.filter((node) => node.kind === 'folder' && node.name === 'Bookmarks from bookmarks')

  await importBookmarksFile(html)
  await importBookmarksFile(html)

  expect(await pinnedFolders()).toHaveLength(1)
  expect(JSON.stringify(await pinnedFolders())).toContain(`${base}/from-firefox`)
})

test('Export Everything writes bookmarks with open tabs, history, extensions and a note into one folder', async () => {
  await openTab('/leaving')
  const folder = join(scratchFolder(), 'leaving-export')
  await answerSaveDialogWith(folder)

  await dispatch({ type: 'exportEverything' })

  expect(readFileSync(join(folder, 'Read me.txt'), 'utf8')).toContain('Everything YARC keeps')
  expect(readFileSync(join(folder, 'Bookmarks.html'), 'utf8')).toMatch(new RegExp(`YARC_TODAY="">Open tabs</H3>[\\s\\S]*${base}/leaving`))
  expect(readFileSync(join(folder, 'History.csv'), 'utf8')).toContain(`"${base}/leaving"`)
  expect(readFileSync(join(folder, 'Extensions.html'), 'utf8')).toContain('<TITLE>Extensions</TITLE>')
})

type Shade = 'white' | 'dark'
// From each fill's oklch lightness: dark text from 0.58 up, white below. Settings' hover darkens its fill 12%.
const READABLE_ON: { color: string; light: Record<'page' | 'settings' | 'settingsHover', Shade>; dark: Record<'page' | 'settings' | 'settingsHover', Shade> }[] = [
  { color: '#eeeeee', light: { page: 'dark', settings: 'dark', settingsHover: 'dark' }, dark: { page: 'dark', settings: 'dark', settingsHover: 'dark' } },
  { color: '#dcdddc', light: { page: 'dark', settings: 'dark', settingsHover: 'dark' }, dark: { page: 'dark', settings: 'dark', settingsHover: 'dark' } },
  { color: '#a0a0a0', light: { page: 'dark', settings: 'dark', settingsHover: 'white' }, dark: { page: 'dark', settings: 'white', settingsHover: 'white' } },
  { color: '#787778', light: { page: 'white', settings: 'white', settingsHover: 'white' }, dark: { page: 'dark', settings: 'white', settingsHover: 'white' } },
  { color: '#1f2f80', light: { page: 'white', settings: 'white', settingsHover: 'white' }, dark: { page: 'white', settings: 'white', settingsHover: 'white' } }
]

const shadeOf = (color: string) => {
  const [first, second, third] = color.match(/[\d.]+/g)!.map(Number)
  const lightness = color.startsWith('oklch') ? first : (first + second + third) / 765
  return lightness > 0.95 ? 'white' : lightness < 0.3 ? 'dark' : `grey ${color}`
}

async function paintSpace(color: string, appearance: 'light' | 'dark', ...pages: Page[]): Promise<void> {
  await dispatch({ type: 'updateSpace', id: (await space()).id, color, appearance, background: '' })
  for (const page of pages)
    await expect
      .poll(() => page.evaluate(() => [getComputedStyle(document.documentElement).getPropertyValue('--space'), document.documentElement.dataset.appearance]))
      .toEqual([color, appearance])
}

async function filledButtonIn(page: Page, holder: string) {
  await page.evaluate((selector) => {
    document.getElementById('test-button')?.remove()
    const button = document.querySelector(selector)!.appendChild(document.createElement('button'))
    button.id = 'test-button'
    button.className = 'btn primary'
    button.textContent = 'Continue'
  }, holder)
  const button = page.locator('#test-button')
  return async (hovered: boolean) => {
    if (hovered) await button.hover()
    else await page.mouse.move(0, 0)
    return shadeOf(await button.evaluate((element) => getComputedStyle(element).color))
  }
}

async function openSettings(): Promise<Page> {
  await dispatch({ type: 'overlay', mode: { kind: 'settings' } })
  const settings = await overlay()
  await expect(settings.locator('.panel.sheet.settings')).toBeVisible()
  return settings
}

for (const appearance of ['light', 'dark'] as const)
  test(`filled buttons in the sidebar and in Settings, and switches that are on, stay readable on any space color, also on hover, in ${appearance} appearance`, async () => {
    const ui = await sidebar()
    const settings = await openSettings()
    for (const { color, ...expected } of READABLE_ON) {
      await paintSpace(color, appearance, ui, settings)

      const textInSidebar = await filledButtonIn(ui, 'body')
      const textInSettings = await filledButtonIn(settings, '.panel.sheet.settings')

      expect(await textInSidebar(false), `${color}, in the sidebar`).toBe(expected[appearance].page)
      expect(await textInSettings(false), color).toBe(expected[appearance].settings)
      expect(await textInSettings(true), `${color}, hovered`).toBe(expected[appearance].settingsHover)

      const knob = await settings.evaluate(() => {
        const toggle = document.querySelector('.panel.sheet.settings')!.appendChild(document.createElement('input'))
        toggle.type = 'checkbox'
        toggle.className = 'switch'
        toggle.checked = true
        return getComputedStyle(toggle, '::before').backgroundColor
      })

      expect(shadeOf(knob), `${color}, a switch`).toBe(expected[appearance].page)
    }
  })

const themeShown = (page: Page) => page.evaluate(() => [document.documentElement.dataset.appearance, document.documentElement.dataset.scene])

test('a panel, a question and a toast follow the dark browser theme in daylight and a light Colour override', async () => {
  await dispatch({ type: 'settings', patch: { theme: 'dark' } })
  const { id } = await space()
  await dispatch({ type: 'updateSpace', id, background: 'harbour' })
  const settings = await openSettings()
  await settings.emulateMedia({ colorScheme: 'light' })
  await expect.poll(() => themeShown(settings)).toEqual(['dark', 'harbour'])

  await dispatch({ type: 'createSpace', name: 'Work', color: '#3fa7d6', profileId: (await space()).profileId })
  await dispatch({ type: 'updateSpace', id: (await space()).id, background: 'harbour' })
  // Not waited for: it ends with the answer.
  await app.evaluate((_electron, spaceId) => void (globalThis as any).arcBrowser.dispatch({ type: 'deleteSpace', id: spaceId, ask: true }), id)
  await expect(await question()).toBeVisible()
  expect(await themeShown(await pageWithUrl('question.html'))).toEqual(['dark', 'harbour'])
  await answerQuestion('Cancel')

  await app.evaluate(() => (globalThis as any).arcBrowser.toast('Saved'))
  await expect((await toasts()).locator('.toast', { hasText: 'Saved' })).toBeVisible()
  await expect.poll(async () => themeShown(await toasts())).toEqual(['dark', 'harbour'])

  await openSettings()
  await settings.emulateMedia({ colorScheme: 'dark' })
  await dispatch({ type: 'updateSpace', id: (await space()).id, background: '', appearance: 'light' })
  await expect.poll(() => themeShown(settings)).toEqual(['light', ''])
})

async function expectReadable(page: Page, samples: { where: string; background: string[]; text: string }[]) {
  const contrasts = await page.evaluate((samples) => {
    const paint = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!
    const luminance = (...layers: string[]) => {
      for (const layer of layers) {
        paint.fillStyle = layer
        paint.fillRect(0, 0, 1, 1)
      }
      const [red, green, blue] = [...paint.getImageData(0, 0, 1, 1).data].map((channel) => (channel / 255 <= 0.04045 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4))
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue
    }
    return samples.map(({ where, background, text }) => {
      const [darker, lighter] = [luminance(...background), luminance(...background, text)].sort((one, other) => one - other)
      return { where, ratio: (lighter + 0.05) / (darker + 0.05) }
    })
  }, samples)
  expect(contrasts.filter(({ ratio }) => ratio < 4.5)).toEqual([])
}

test('the quietest text on a panel has 4.5:1 contrast over every scene, by day and by night', async () => {
  const settings = await openSettings()
  const samples = await settings.evaluate(() => {
    const root = document.documentElement
    const swatch = document.body.appendChild(document.createElement('i'))
    const resolved = (token: string) => {
      swatch.style.color = `var(${token})`
      return getComputedStyle(swatch).color
    }
    const scenes = ['', 'sea', 'harbour', 'seto', 'nordland', 'amalfi', 'vik', 'luz', 'photo']
    return ['light', 'dark'].flatMap((appearance) =>
      scenes.flatMap((scene) => {
        root.dataset.appearance = appearance
        root.dataset.scene = scene
        return ['--panel', '--panel-frame-top', '--panel-frame-bottom'].map((token) => ({
          where: `${appearance} ${scene} ${token}`, background: [resolved(token)], text: resolved('--text-3')
        }))
      })
    )
  })
  await expectReadable(settings, samples)
})

const hideWindowWithoutBlur = () =>
  app.evaluate(() => {
    const win = (globalThis as any).arcBrowser.window.win
    // Keep the hidden renderer responsive so we can see YARC pause the waves itself.
    win.webContents.setBackgroundThrottling(false)
    win.removeAllListeners('blur').hide()
  })

test("a space's Sea background is drawn behind the sidebar until it's turned off, then the start surface shows the sea; its waves move while the window is in front, and stop once it is hidden", async () => {
  const ui = await sidebar()
  const { id } = await space()
  await expect(ui.locator('.start-surface')).toBeVisible()
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.focus())
  await dispatch({ type: 'updateSpace', id, background: 'sea' })
  await expect(ui.locator('body')).toHaveClass(/\bsea-space\b/)
  await expect(ui.locator('.sea[data-moving]')).toHaveCount(1)
  await expect.poll(() => ui.locator('.scenes[data-background=sea] .sea').boundingBox()).toEqual(await ui.locator('body').boundingBox())

  await dispatch({ type: 'updateSpace', id, background: '' })

  await expect(ui.locator('body')).not.toHaveClass(/\bsea-space\b/)
  await expect(ui.locator('.start-surface .sea')).toHaveCSS('background-image', /rgb\(205, 196, 251\)/)
  await expect(ui.locator('.sea[data-moving]')).toHaveCount(1)

  await hideWindowWithoutBlur()
  await expect(ui.locator('.sea[data-moving]')).toHaveCount(0)
})

test('secondary text on the frost stays readable even over black in Light and white in Dark', async () => {
  await dispatch({ type: 'updateSpace', id: (await space()).id, background: 'harbour' })
  const ui = await sidebar()
  await expect(ui.locator('.harbour-sidebar')).toBeVisible()
  for (const theme of ['light', 'dark'] as const) {
    await dispatch({ type: 'settings', patch: { theme } })
    await expect(ui.locator('html')).toHaveAttribute('data-appearance', theme)
    for (const hovered of ['.space-name', '.urlbar']) {
      await ui.locator(hovered).hover()
      const samples = await ui.evaluate(({ theme, hovered }) => {
        const underneath = theme === 'light' ? 'black' : 'white'
        return ['.space-name', '.newtab', '.divider', '.urlbar'].map((selector) => {
          const item = document.querySelector(selector)!
          const frost = getComputedStyle(item.closest('.sidebar, .toolbar')!).backgroundColor
          const { color, backgroundColor } = getComputedStyle(item)
          return { where: `${theme} ${selector} hovering ${hovered}`, background: [underneath, frost, backgroundColor], text: color }
        })
      }, { theme, hovered })
      await expectReadable(ui, samples)
    }
  }
})

test('landscapes run under the frost until a solid frame is chosen in Settings', async () => {
  const ui = await sidebar()
  const { id } = await space()
  await dispatch({ type: 'updateSpace', id, background: 'gallery', gallery: 'luz' })
  const picture = ui.locator('.gallery-image')
  await expect.poll(() => picture.boundingBox()).toEqual(await ui.locator('body').boundingBox())
  const frost = await ui.locator('.sidebar').evaluate((element) => getComputedStyle(element).backgroundColor)
  expect(frost).toMatch(/^rgba\(.+, 0\.[1-9]/)
  if (process.platform !== 'darwin') await expect(ui.locator('.toolbar')).toHaveCSS('background-color', frost)

  const settings = await openSettings()
  const solid = settings.getByRole('switch', { name: 'Solid frame for landscapes' })
  await expect(solid).not.toBeChecked()
  await solid.click()
  await expect.poll(() => picture.boundingBox()).toEqual((await state()).layout.content)
  await expect(ui.locator('.sidebar')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await restart()
  const after = await sidebar()
  await expect.poll(() => after.locator('.gallery-image').boundingBox()).toEqual((await state()).layout.content)
  const saved = (await openSettings()).getByRole('switch', { name: 'Solid frame for landscapes' })
  await expect(saved).toBeChecked()
  await saved.click()
  await expect(after.locator('.sidebar')).toHaveCSS('background-color', frost)
  await expect.poll(() => after.locator('.gallery-image').boundingBox()).toEqual(await after.locator('body').boundingBox())
})

test('the optional solid frame fits the landscape beside the sidebar and follows the browser theme', async () => {
  const ui = await sidebar()
  const { id } = await space()
  await dispatch({ type: 'settings', patch: { theme: 'dark', solidLandscapeFrame: true } })
  await dispatch({ type: 'updateSpace', id, background: 'harbour', appearance: 'light' })
  await expect(ui.locator('.harbour-sun')).toBeVisible()
  await expect(ui.locator('html')).toHaveAttribute('data-appearance', 'dark')
  const harbour = ui.locator('.harbour')
  await expect.poll(() => harbour.boundingBox()).toEqual((await state()).layout.content)
  await dispatch({ type: 'toggleSidebar' })
  await expect(ui.locator('.sidebar')).toHaveCount(0)
  await expect.poll(() => harbour.boundingBox()).toEqual((await state()).layout.content)
  await dispatch({ type: 'toggleSidebar' })
  await expect(ui.locator('.sidebar')).toBeVisible()
  await expect.poll(() => harbour.boundingBox()).toEqual((await state()).layout.content)
  const frame = await ui.locator('body').evaluate((body) => getComputedStyle(body).backgroundImage)
  expect(frame).toContain('radial-gradient')
  const tab = await openTab('/reading')
  await expect(ui.locator('.harbour-details')).toHaveCount(0)
  await expect(ui.locator('body')).toHaveCSS('background-image', frame)
  await dispatch({ type: 'close', id: tab })
  await dispatch({ type: 'updateSpace', id, background: 'sea' })
  await expect(ui.locator('.scenes[data-background=sea] .sea')).toBeVisible()
  await expect(ui.locator('body')).toHaveCSS('background-image', frame)
  await dispatch({ type: 'settings', patch: { theme: 'light' } })
  await expect(ui.locator('html')).toHaveAttribute('data-appearance', 'light')
  await expect(ui.locator('body')).not.toHaveCSS('background-image', frame)
  await dispatch({ type: 'settings', patch: { theme: 'system' } })
  for (const colorScheme of ['dark', 'light'] as const) {
    await ui.emulateMedia({ colorScheme })
    await expect(ui.locator('html')).toHaveAttribute('data-appearance', colorScheme)
  }
})

test('Harbour stays selected after a restart and Captain is still there at night and after closing a page', async () => {
  const editor = await openSpaceEditor()
  await editor.getByRole('radio', { name: 'Harbour' }).click()
  await expect(editor.getByRole('switch', { name: 'Follow the sun where I am' })).toBeVisible()
  await saveSpaceEditor(editor)
  const first = await sidebar()
  await expect(first.locator('.harbour-captain[data-pose=watch]')).toBeVisible()
  await expect(first.locator('.harbour-boat[data-underway=true]').first()).toBeVisible()
  await expect(first.locator('.sea')).toHaveCount(0)
  await restart({ YARC_SEA_HOUR: '1' })
  const ui = await sidebar()
  const captain = ui.locator('.harbour-captain[data-pose=rest]')
  await expect(captain).toBeVisible()
  await expect(ui.locator('.harbour-lantern')).toHaveCount(0)
  await expect(ui.locator('.harbour-scene img[src$="/home.svg"]')).toBeVisible()
  await expect(ui.locator('.harbour-scene img[src$="/neighbours.svg"]')).toHaveCount(0)
  await expect.poll(() => captain.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  await expect(ui.locator('.harbour-moon')).toBeVisible()
  await expect(ui.locator('.harbour-polaris')).toBeVisible()
  await expect(ui.locator('.harbour-boat[data-underway=false]')).toHaveCount(3)
  await expect.poll(() => ui.locator('.harbour-scene img').first().evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  const tab = await openTab('/reading')
  await expect(ui.locator('.harbour-captain, .harbour-boat, .harbour-details')).toHaveCount(0)
  await dispatch({ type: 'close', id: tab })
  await expect(ui.locator('.harbour-moon')).toBeVisible()
  await expect(ui.locator('.harbour-boat')).toHaveCount(3)
})

/** Compare the frame or the picture inside it with the bottom of the sidebar. */
const colorsByTheSidebar = (sample: 'frame' | 'picture' = 'frame'): Promise<number[][]> =>
  app.evaluate(async (_electron, sample) => {
    const { window, state, cur } = (globalThis as any).arcBrowser
    const { x, y, width, height } = cur.layout.content
    const bottom = window.size().height - 6
    const colorAt = async (left: number, top = bottom) => {
      const bitmap: Buffer = (await window.ui.capturePage({ x: Math.round(left), y: top, width: 4, height: 4 })).toBitmap()
      // Average the patch so a grain of the texture can't stand in for the frame.
      const channels = [0, 0, 0]
      for (let i = 0; i < bitmap.length; i += 4) {
        for (let channel = 0; channel < 3; channel++) channels[channel] += bitmap[i + channel]
      }
      return channels.map((sum) => sum / (bitmap.length / 4))
    }
    // Sample across the join. The gradient can change colour over the width of the page.
    const edge = state.settings.sidebarRight ? x + width : x
    const inward = state.settings.sidebarRight ? -20 : 20
    const page = sample === 'picture' ? await colorAt(x + width / 2, y + height - 20) : await colorAt(edge + inward)
    return [page, await colorAt(edge - inward)]
  }, sample)

/** In the channel that differs most. */
const stepBetween = ([one, other]: number[][]) => Math.max(...one.map((channel, index) => Math.abs(channel - other[index])))
const stepUnderThePage = async () => stepBetween(await colorsByTheSidebar())

test('over a landscape, the frame around an open page has the colors of the sidebar beside it, on either side, and the start page shows the picture clear', async () => {
  await dispatch({ type: 'settings', patch: { theme: 'light' } })
  await dispatch({ type: 'updateSpace', id: (await space()).id, background: 'harbour' })
  await openTab('/reading')

  await expect.poll(stepUnderThePage).toBeLessThan(12)
  await dispatch({ type: 'settings', patch: { sidebarRight: true } })
  await expect.poll(stepUnderThePage).toBeLessThan(12)
  await dispatch({ type: 'showStart' })
  await expect((await sidebar()).locator('.start-surface')).toBeVisible()
  await expect.poll(stepUnderThePage).toBeGreaterThan(40)
  await dispatch({ type: 'settings', patch: { solidLandscapeFrame: true } })
  await expect.poll(stepUnderThePage).toBeLessThan(12)
  await expect.poll(async () => stepBetween(await colorsByTheSidebar('picture'))).toBeGreaterThan(40)
})

test('going from the harbour at night to a light space, the frame around the page fades there with the sidebar and does not flash', async () => {
  await restart({ YARC_SEA_HOUR: '23' })
  await dispatch({ type: 'settings', patch: { theme: 'dark' } })
  const harbour = (await space()).id
  await dispatch({ type: 'updateSpace', id: harbour, background: 'harbour' })
  await openTab('/night')
  await dispatch({ type: 'createSpace', name: 'Work', color: '#fde68a', appearance: 'light' })
  const work = (await space()).id
  await openTab('/day')
  const ui = await sidebar()
  const landscape = ui.locator('.scene', { has: ui.locator('.harbour') })
  await expect(landscape).toHaveCount(0)
  await dispatch({ type: 'switchSpace', id: harbour })
  await expect(landscape).toHaveCSS('opacity', '1')
  await expect(ui.locator(':root')).toHaveAttribute('data-appearance', 'dark')
  await ui.locator('body').evaluate((body) => Promise.all(body.getAnimations().map((fade) => fade.finished)))
  await holdMotion(ui)
  const brightest = async () => Math.max(...(await colorsByTheSidebar()).flat())
  const grain = () => ui.evaluate(() => getComputedStyle(document.body, '::before').opacity)
  await expect.poll(brightest).toBeLessThan(60)
  const [night] = await colorsByTheSidebar()
  const nightGrain = await grain()

  await dispatch({ type: 'switchSpace', id: work })

  await expect(ui.locator(':root')).toHaveAttribute('data-appearance', 'light')
  expect(await grain()).toBe(nightGrain)
  const [frame] = await colorsByTheSidebar()
  expect(stepBetween([frame, night])).toBeLessThan(12)
  await letMotionGetTo(ui, 0.5)
  await expect.poll(brightest).toBeGreaterThan(60)
  await expect.poll(stepUnderThePage).toBeLessThan(12)
})

test('Harbour stops moving on battery and with Reduce Motion', async () => {
  await dispatch({ type: 'updateSpace', id: (await space()).id, background: 'harbour' })
  const ui = await sidebar()
  const moving = ui.locator('.harbour-details[data-moving]')
  const captain = ui.locator('.harbour-captain')
  await ui.emulateMedia({ reducedMotion: 'no-preference' })
  await app.evaluate(({ powerMonitor }) => {
    ;(globalThis as any).arcBrowser.window.win.focus()
    powerMonitor.emit('on-ac')
  })
  await expect(moving).toHaveCount(1)
  await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('on-battery') })
  await expect(moving).toHaveCount(0)
  await expect(captain).toHaveAttribute('src', /watch\.svg$/)
  await expect(ui.locator('.harbour-sun')).toBeVisible()
  await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('on-ac') })
  await expect(moving).toHaveCount(1)
  await ui.emulateMedia({ reducedMotion: 'reduce' })
  await expect(moving).toHaveCount(0)
  await ui.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(moving).toHaveCount(1)
  await dispatch({ type: 'settings', patch: { reduceMotion: true } })
  await expect(moving).toHaveCount(0)
  await dispatch({ type: 'settings', patch: { reduceMotion: false } })
  await expect(moving).toHaveCount(1)
  await expect(captain).toHaveAttribute('src', /watch-breeze\.svg$/)
})

test('the sun and its reflection stay in place when a tab opens and closes, with the sidebar on either side', async () => {
  const ui = await sidebar()
  const { id } = await space()
  await dispatch({ type: 'updateSpace', id, background: 'sea', color: '#336699' })
  const sea = ui.locator('.sea[data-light="sun"]')
  await expect(sea.locator('.sea-wave linearGradient')).toHaveCount(4)
  await expect.poll(() => sea.locator('.sea-glow img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  const centre = (selector: string) => sea.locator(selector).evaluate((element) => {
    const box = element.getBoundingClientRect()
    return box.x + box.width / 2
  })
  for (const sidebarRight of [false, true]) {
    await dispatch({ type: 'settings', patch: { sidebarRight, sidebarWidth: 260 } })
    await expect(sea.locator('.sea-sky')).toHaveCSS('left', sidebarRight ? '0px' : '260px')
    await expect(sea.locator('.sea-reflection')).toHaveCSS('left', sidebarRight ? '0px' : '260px')
    const sun = await centre('.sea-sun')
    expect(await centre('.sea-glow')).toBeCloseTo(sun, 0)
    const tab = await openTab('/reading')
    await expect(ui.locator('.start-surface')).toBeHidden()
    expect(await centre('.sea-sun')).toBeCloseTo(sun, 0)
    expect(await centre('.sea-glow')).toBeCloseTo(sun, 0)
    await dispatch({ type: 'close', id: tab })
    await expect(ui.locator('.start-surface')).toBeVisible()
    expect(await centre('.sea-sun')).toBeCloseTo(sun, 0)
    expect(await centre('.sea-glow')).toBeCloseTo(sun, 0)
  }

  const wave = sea.locator('.sea-wave stop').first()
  const water = await wave.evaluate((stop) => getComputedStyle(stop).stopColor)
  const sky = await sea.evaluate((box) => getComputedStyle(box).backgroundImage)
  await dispatch({ type: 'updateSpace', id, color: '#337755', color2: '#ffbb88' })
  await expect(wave).not.toHaveCSS('stop-color', water)
  await expect(sea.locator('.sea-wave stop').nth(1)).toHaveCSS('stop-color', 'rgb(51, 119, 85)')
  await expect(sea).not.toHaveCSS('background-image', sky)
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.focus())
  await expect(sea.locator('.sea-wave').first()).toHaveCSS('animation-play-state', 'running')
  await dispatch({ type: 'settings', patch: { reduceMotion: true } })
  await expect(sea.locator('.sea-wave').first()).toHaveCSS('animation-play-state', 'paused')
})

test('both Dippers fit in a narrow night sky with the sidebar on either side', async () => {
  await restart({ YARC_SEA_HOUR: '23' })
  const ui = await sidebar()
  await dispatch({ type: 'updateSpace', id: (await space()).id, background: 'sea' })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(520, 360))
  const sky = ui.locator('.sea-sky')
  for (const sidebarRight of [false, true]) {
    await dispatch({ type: 'settings', patch: { sidebarRight, sidebarWidth: 260 } })
    await expect(sky).toHaveCSS('left', sidebarRight ? '0px' : '260px')
    await expect.poll(() => sky.evaluate((box) => box.clientWidth)).toBeLessThanOrEqual(260)
    const starsInView = await sky.evaluate((box) => {
      const bounds = box.getBoundingClientRect()
      return Array.from(box.querySelectorAll('.big-dipper, .little-dipper, .sea-north-star')).filter((point) => {
        const star = point.getBoundingClientRect()
        return star.left >= bounds.left && star.right <= bounds.right && star.top >= bounds.top && star.bottom <= bounds.bottom
      }).length
    })
    expect(starsInView).toBe(14)
  }
})

test('a light theme stays light above a night sea and Edit Space can still switch to local sun times', async () => {
  await dispatch({ type: 'settings', patch: { theme: 'light' } })
  await dispatch({ type: 'updateSpace', id: (await space()).id, background: 'sea' })
  await restart({ YARC_SEA_HOUR: '23' })
  const ui = await sidebar()
  const percentFromTop = (disc: string) => ui.locator(disc).evaluate((element) => parseFloat((element as HTMLElement).style.top))

  await expect(ui.locator('html')).toHaveAttribute('data-appearance', 'light')
  await expect(ui.locator('.sea-north-star')).toBeVisible()
  await expect(ui.locator('.sea[data-light="moon"] .sea-glow img')).toBeVisible()
  await expect(ui.locator('.sea-sun')).toBeHidden()
  expect(await percentFromTop('.sea-moon')).toBeLessThan(HORIZON)
  expect(await percentFromTop('.sea-sun')).toBeGreaterThan(HORIZON)

  const editor = await openSpaceEditor()
  await expect(editor.locator('.sun-row')).toContainText('07:00')
  await editor.getByRole('switch', { name: 'Follow the sun where I am' }).check()
  await saveSpaceEditor(editor)

  await expect.poll(async () => (await state()).settings.seaFollowsSun).toBe(true)
})

test('a Colour space keeps the indigo waves on its start page at night', async () => {
  await restart({ YARC_SEA_HOUR: '23' })
  await dispatch({ type: 'updateSpace', id: (await space()).id, background: '' })
  const sea = (await sidebar()).locator('.start-surface .sea')
  await expect(sea.locator('.sea-wave path').first()).toHaveCSS('fill', 'rgb(38, 44, 150)')
})

test('Gallery previews a coast, discards it on Cancel and remembers a fixed coast after a restart', async () => {
  await dispatch({ type: 'settings', patch: { theme: 'light' } })
  await dispatch({ type: 'updateSpace', id: (await space()).id, background: 'sea' })
  const ui = await sidebar()
  const editor = await openSpaceEditor()
  await editor.getByRole('radio', { name: 'Gallery' }).click()
  await editor.getByRole('button', { name: 'Italy' }).click()
  await expect(ui.locator('.gallery-image')).toHaveAttribute('src', /amalfi\.webp$/)
  await editor.getByRole('button', { name: 'Cancel' }).last().click()
  await expect(ui.locator('.gallery-image')).toHaveCount(0)
  await expect(ui.locator('.sea')).toBeVisible()

  await openSpaceEditor()
  await editor.getByRole('radio', { name: 'Gallery' }).click()
  await editor.getByRole('button', { name: 'Mexico' }).click()
  await expect(editor.getByRole('switch', { name: 'Follow the sun where I am' })).toHaveCount(0)
  await saveSpaceEditor(editor)
  await expect.poll(async () => (await space()).gallery).toBe('luz')
  await restart()
  const after = await sidebar()
  await expect(after.locator('html')).toHaveAttribute('data-appearance', 'light')
  await expect(after.locator('.gallery-image')).toHaveAttribute('src', /luz\.webp$/)
  await expect.poll(() => after.locator('.gallery-image').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await expect(after.locator('.sea, .harbour')).toHaveCount(0)
})

test('a new Gallery space keeps the same daily picture through tab and space changes', async () => {
  await dispatch({ type: 'updateSpace', id: (await space()).id, background: 'sea' })
  const original = (await space()).id
  const ui = await sidebar()
  const editor = await overlay()
  await app.context().clock.setFixedTime(new Date(2026, 5, 5, 12))
  // Each view keeps the date it read on mount until the next minute.
  await Promise.all([ui.reload(), editor.reload()])
  await dispatch({ type: 'overlay', mode: { kind: 'space-editor' } })
  await editor.getByRole('radio', { name: 'Gallery' }).click()
  await editor.getByRole('switch', { name: 'Shuffle daily' }).check()
  await editor.getByRole('button', { name: 'Create Space' }).click()
  await expect(editor.locator('.space-editor')).toBeHidden()
  await expect.poll(async () => (await space()).gallery).toBe('daily')
  const created = (await space()).id
  const picture = ui.locator('.gallery-image')
  await expect(picture).toHaveCount(1)
  const coast = (await picture.getAttribute('src'))!
  const tab = await openTab('/reading')
  await expect(ui.getByRole('treeitem', { name: 'Page reading' })).toBeVisible()
  await expect(ui.locator('.scene')).toHaveCount(1)
  await dispatch({ type: 'close', id: tab })
  await dispatch({ type: 'switchSpace', id: original })
  await expect(ui.locator('.sea')).toBeVisible()
  await dispatch({ type: 'switchSpace', id: created })
  await expect(picture).toHaveAttribute('src', coast)
  await openSpaceEditor()
  await expect(editor.getByRole('switch', { name: 'Shuffle daily' })).toBeChecked()
  await expect(editor.locator('.gallery-coasts [aria-pressed=true]')).toHaveCount(0)
  const today = editor.locator('.gallery-coasts [aria-current=true]')
  await expect(today.locator('img')).toHaveAttribute('src', coast.replace('.webp', '-small.webp'))
  await today.click()
  await expect(editor.getByRole('switch', { name: 'Shuffle daily' })).not.toBeChecked()
  await expect(picture).toHaveAttribute('src', coast)
  await editor.getByRole('switch', { name: 'Shuffle daily' }).check()
  await editor.getByRole('button', { name: 'Japan' }).click()
  await expect(editor.getByRole('switch', { name: 'Shuffle daily' })).not.toBeChecked()
  await saveSpaceEditor(editor)
  await expect(picture).toHaveAttribute('src', /seto\.webp$/)
})

test('a personal Gallery picture survives a restart without its source file and an unreadable image leaves it alone', async () => {
  const editor = await openSpaceEditor()
  await editor.getByRole('radio', { name: 'Gallery' }).click()
  const chooser = editor.waitForEvent('filechooser')
  await editor.getByRole('button', { name: 'Use My Image…' }).click()
  await (await chooser).setFiles({ name: 'personal.png', mimeType: 'image/png', buffer: readFileSync(join(process.cwd(), 'build', 'icon.png')) })
  const ui = await sidebar()
  await expect(editor.getByRole('button', { name: 'Replace Image…' })).toBeVisible()
  await expect(ui.locator('.gallery-image')).toHaveAttribute('src', /^blob:/)
  await saveSpaceEditor(editor)
  await expect.poll(async () => typeof (await space()).gallery).toBe('object')
  const saved = (await space()).gallery
  expect(saved).toEqual({ local: expect.stringMatching(/^[a-f0-9-]{36}$/), dark: expect.any(Boolean) })
  await restart()
  const reopened = await sidebar()
  await expect(reopened.locator('.gallery-image')).toHaveAttribute('src', /^blob:/)
  await expect.poll(() => reopened.locator('.gallery-image').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  const again = await openSpaceEditor()
  await again.locator('input[type=file]').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('bad') })
  await expect(again.getByRole('alert')).toBeVisible()
  await saveSpaceEditor(again)
  expect((await space()).gallery).toEqual(saved)
})

test('a missing local picture falls back to a bundled coast and can be replaced', async () => {
  const local = '11111111-1111-4111-8111-111111111111'
  await dispatch({ type: 'updateSpace', id: (await space()).id, background: 'gallery', gallery: { local, dark: true } })
  const image = (await sidebar()).locator('.gallery-image')
  await expect(image).toHaveAttribute('src', /luz\.webp$/)
  const editor = await openSpaceEditor()
  await expect(editor.getByRole('alert')).toBeVisible()
  await editor.getByRole('button', { name: 'Iceland' }).click()
  await expect(editor.getByRole('alert')).toHaveCount(0)
  await saveSpaceEditor(editor)
  await expect(image).toHaveAttribute('src', /vik\.webp$/)
  await expect.poll(async () => (await space()).gallery).toBe('vik')
})

test("renaming a Gallery space on another computer does not save Japan over the owner's photo", async () => {
  const id = (await space()).id
  await dispatch({ type: 'updateSpace', id, background: 'gallery' })
  const ui = await sidebar()
  await expect(ui.locator('.gallery-image')).toHaveAttribute('src', /seto\.webp$/)
  const editor = await openSpaceEditor()
  await editor.getByLabel('Name', { exact: true }).fill('Renamed')
  await saveSpaceEditor(editor)
  expect((await space()).gallery).toBeUndefined()
  expect((await space()).name).toBe('Renamed')

  await openSpaceEditor()
  await editor.getByRole('button', { name: 'Japan' }).click()
  await saveSpaceEditor(editor)
  expect((await space()).gallery).toBe('seto')
})

const photoFiles = (ui: Page) => ui.evaluate(async () => {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('gallery')
  const names: string[] = []
  for await (const name of dir.keys()) names.push(name)
  return names.sort()
})

test('only saving a replacement or removing the last space using a picture deletes its file', async () => {
  const ui = await sidebar()
  const first = await space()
  const savePicture = async () => {
    const editor = await openSpaceEditor()
    await editor.getByRole('radio', { name: 'Gallery' }).click()
    await editor.locator('input[type=file]').setInputFiles(join(process.cwd(), 'build', 'icon.png'))
    await expect(ui.locator('.gallery-image')).toHaveAttribute('src', /^blob:/)
    await saveSpaceEditor(editor)
    await expect.poll(async () => typeof (await space()).gallery).toBe('object')
    const choice = (await space()).gallery
    if (!choice || typeof choice !== 'object') throw new Error('Picture was not saved')
    await expect.poll(() => photoFiles(ui)).toEqual([choice.local])
    return choice
  }
  const photo = await savePicture()
  const editor = await openSpaceEditor()
  await editor.getByRole('button', { name: 'Iceland' }).click()
  await expect(ui.locator('.gallery-image')).toHaveAttribute('src', /vik\.webp$/)
  await editor.locator('button[title="Cancel"]').click()
  await expect(ui.locator('.gallery-image')).toHaveAttribute('src', /^blob:/)
  expect(await photoFiles(ui)).toEqual([photo.local])
  const replacement = await savePicture()
  expect(replacement.local).not.toBe(photo.local)
  await dispatch({ type: 'createSpace', name: 'Shared', color: first.color, profileId: first.profileId, background: 'gallery', gallery: replacement })
  await expect.poll(async () => (await space()).id).not.toBe(first.id)
  const other = (await space()).id
  await dispatch({ type: 'updateSpace', id: first.id, background: 'gallery', gallery: 'vik' })
  expect(await photoFiles(ui)).toEqual([replacement.local])
  await dispatch({ type: 'deleteSpace', id: other })
  await expect.poll(() => photoFiles(ui)).toEqual([])
  await savePicture()
  await openSpaceEditor()
  await editor.getByRole('button', { name: 'Norway' }).click()
  await saveSpaceEditor(editor)
  await expect.poll(() => photoFiles(ui)).toEqual([])
})

test('startup keeps recent writes and protects photos when the profile might be recovering', async () => {
  const ui = await sidebar()
  const write = () => ui.evaluate(async () => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('gallery', { create: true })
    const name = crypto.randomUUID()
    const file = await directory.getFileHandle(name, { create: true })
    const writer = await file.createWritable()
    await writer.write('unreferenced')
    await writer.close()
    return name
  })
  const orphan = await write()
  await app.context().clock.setFixedTime(new Date(Date.now() + 2 * 86_400_000))
  await ui.reload()
  await expect(ui.locator('.sidebar')).toBeVisible()
  expect(await photoFiles(ui)).toEqual([orphan])

  const editor = await openSpaceEditor()
  await editor.getByRole('radio', { name: 'Gallery' }).click()
  await editor.locator('input[type=file]').setInputFiles(join(process.cwd(), 'build', 'icon.png'))
  await expect(ui.locator('img.gallery-image')).toHaveAttribute('src', /^blob:/)
  await saveSpaceEditor(editor)
  const saved = (await space()).gallery
  if (!saved || typeof saved !== 'object') throw new Error('Picture was not saved')
  await ui.reload()
  await expect(ui.locator('img.gallery-image')).toHaveAttribute('src', /^blob:/)
  await expect.poll(() => photoFiles(ui)).toEqual([saved.local])
  const recent = await write()
  await app.context().clock.setFixedTime(new Date())
  await ui.reload()
  await expect(ui.locator('img.gallery-image')).toHaveAttribute('src', /^blob:/)
  expect(await photoFiles(ui)).toEqual([saved.local, recent].sort())
})
