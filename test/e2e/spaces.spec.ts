import { expect, test, type Page } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { HORIZON } from '../../src/shared/sea'
import { answerSaveDialogWith, app, base, captureNextMenu, capturedMenuLabels, dispatch, openTab, overlay, pageWithUrl, restart, scratchFolder, sidebar, space, state, toasts, useApp } from './app'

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

test("a bookmarks file with only a restyled first space gives the new install's space that look, and says so", async () => {
  await importBookmarksFile(`<DL><p><DT><H3 YARC_SPACE="" YARC_EMOJI="📚" YARC_COLOR="#e8590c">📚 Personal</H3><DL><p></DL><p></DL><p>`)

  expect((await state()).spaces.find((one) => one.name === 'Personal')).toMatchObject({ emoji: '📚', color: '#e8590c' })
  await expect((await toasts()).locator('.toast'), 'the change is saved and reported, not “Nothing new”').toHaveText('Restored the look of 1 space')
})

test("the space editor saves a custom color from its own picker, and a second color that ends the sidebar's gradient until it's removed", async () => {
  const { id } = await space()
  await dispatch({ type: 'updateSpace', id, background: '' })
  let editor = await openSpaceEditor()
  const colors = editor.getByRole('group', { name: 'Color', exact: true })
  const picker = colors.locator('.color-picker')
  await colors.getByRole('button', { name: 'Custom color' }).click()
  await expect(picker).toBeVisible()

  await picker.getByRole('textbox', { name: 'Hex color' }).fill('#336699')
  await expect(colors.locator('.hex')).toHaveText('#336699')
  await picker.getByRole('slider', { name: 'Hue' }).fill('0')
  await expect(colors.locator('.hex')).toHaveText('#993333')
  await editor.locator('.space-editor header').click()
  await expect(picker).toBeHidden()
  await expect(colors.getByRole('button', { name: 'Custom color' })).toHaveClass(/\bon\b/)
  await saveSpaceEditor(editor)

  await expect.poll(async () => (await saved(id)).color).toBe('#993333')

  editor = await openSpaceEditor()
  await editor.getByRole('button', { name: 'Second color', exact: true }).click()
  await editor.getByRole('button', { name: 'Second color #3dbb8a' }).click()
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
    await editor.getByRole('button', { name: 'Color #e0607e', exact: true }).click()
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

async function openSettings(appearance: 'light' | 'dark'): Promise<Page> {
  await dispatch({ type: 'overlay', mode: { kind: 'settings' } })
  const settings = await overlay()
  // Panels follow the system's appearance, not the space's.
  await settings.emulateMedia({ colorScheme: appearance })
  await expect(settings.locator('.panel.sheet.settings')).toBeVisible()
  return settings
}

for (const appearance of ['light', 'dark'] as const)
  test(`filled buttons in the sidebar and in Settings, and switches that are on, stay readable on any space color, also on hover, in ${appearance} appearance`, async () => {
    const ui = await sidebar()
    const settings = await openSettings(appearance)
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

test("a space's Sea background is drawn behind the sidebar until it's turned off, then the start surface shows the sea; its waves move while the window is in front, and stop once it is hidden", async () => {
  const ui = await sidebar()
  const { id } = await space()
  await expect(ui.locator('.start-surface')).toBeVisible()
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.focus())
  await dispatch({ type: 'updateSpace', id, background: 'sea' })
  await expect(ui.locator('body')).toHaveClass(/\bsea-space\b/)
  await expect(ui.locator('.sea[data-moving]')).toHaveCount(1)

  await dispatch({ type: 'updateSpace', id, background: '' })

  await expect(ui.locator('body')).not.toHaveClass(/\bsea-space\b/)
  await expect(ui.locator('.start-surface .sea')).toHaveCount(1)
  await expect(ui.locator('.sea[data-moving]')).toHaveCount(1)

  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.hide())
  await expect(ui.locator('.sea[data-moving]')).toHaveCount(0)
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

test('Sea keeps the reflection under the sun with the sidebar on either side and respects the space colours', async () => {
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
    await dispatch({ type: 'settings', patch: { sidebarRight } })
    await expect.poll(() => ui.locator('.sidebar-right').count()).toBe(sidebarRight ? 1 : 0)
    await expect.poll(async () => Math.abs(await centre('.sea-glow') - await centre('.sea-sun'))).toBeLessThan(1)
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
  await openTab('/reading')
  await expect.poll(() => sea.locator('.sea-sky').evaluate((box) => box.clientWidth === window.innerWidth)).toBe(true)
})

test('both Dippers fit in a narrow night sky with the sidebar on either side', async () => {
  await restart({ YARC_SEA_HOUR: '23' })
  const ui = await sidebar()
  await dispatch({ type: 'updateSpace', id: (await space()).id, background: 'sea' })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(520, 360))
  const sky = ui.locator('.sea-sky')
  for (const sidebarRight of [false, true]) {
    await dispatch({ type: 'settings', patch: { sidebarRight, sidebarWidth: 260 } })
    await expect(ui.locator('.sidebar-right')).toHaveCount(sidebarRight ? 1 : 0)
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

test('late at night a Sea space is dark, with the moon and the North Star up and the sun under the waves; Edit Space switches the sun to the real times', async () => {
  await restart({ YARC_SEA_HOUR: '23' })
  const ui = await sidebar()
  const percentFromTop = (disc: string) => ui.locator(disc).evaluate((element) => parseFloat((element as HTMLElement).style.top))

  await expect(ui.locator('html')).toHaveAttribute('data-appearance', 'dark')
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
