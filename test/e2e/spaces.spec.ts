import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, base, captureNextMenu, dispatch, pageWithUrl, space, state, useApp, userData } from './app'

useApp()

test('starts with a default space and the sidebar', async () => {
  const ui = await pageWithUrl('index.html')
  await expect(ui.locator('.sidebar')).toBeVisible()
  await expect(ui.locator('.space-name')).toContainText('Personal')
})

test('a bookmarks file with only a restyled first space gives the new install\'s space that look', async () => {
  const file = join(userData, 'personal-look.html')
  writeFileSync(file, `<DL><p><DT><H3 YARC_SPACE="" YARC_EMOJI="📚" YARC_COLOR="#e8590c">📚 Personal</H3><DL><p></DL><p></DL><p>`)
  await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    const toast = browser.toast.bind(browser)
    browser.toast = (text: string) => {
      ;(globalThis as any).lastToast = text
      toast(text)
    }
  })
  await dispatch({ type: 'import', source: 'bookmarks', path: file })
  await expect.poll(async () => (await state()).spaces.find((one) => one.name === 'Personal')).toMatchObject({ emoji: '📚', color: '#e8590c' })
  expect(await app.evaluate(() => (globalThis as any).lastToast), 'the change is saved and reported, not “Nothing new”').toBe('Restored the look of 1 space')
})

test("clicking the current space's icon opens its menu", async () => {
  const ui = await pageWithUrl('index.html')
  await captureNextMenu('poppedMenu')
  await ui.locator('.space-dot.active').click()
  await expect.poll(() => app.evaluate(() => (globalThis as any).poppedMenu?.items.map((item: Electron.MenuItem) => item.label))).toContain('Edit Space…')
})

test("the space editor's own color picker sets a custom color, and a second color ends the sidebar's gradient", async () => {
  const original = await space()
  await dispatch({ type: 'updateSpace', id: original.id, background: '' })
  await dispatch({ type: 'overlay', mode: { kind: 'space-editor', spaceId: original.id } })
  const overlay = await pageWithUrl('overlay.html')
  const first = overlay.locator('.color-row').first()
  const picker = overlay.locator('.color-picker').first()
  await first.locator('.custom-sw').click()
  await expect(picker).toBeVisible()
  await picker.locator('.cp-hex').fill('#336699')
  await expect(first.locator('.hex')).toHaveText('#336699')
  await picker.locator('.cp-hue').fill('0')
  await expect(first.locator('.hex')).toHaveText('#993333')
  await overlay.locator('.space-editor header').click()
  await expect(picker).toBeHidden()
  await expect(first.locator('.custom-sw')).toHaveClass(/\bon\b/)

  await overlay.locator('.add-color').click()
  const second = overlay.locator('.color-row').nth(1)
  await second.locator('.sw[title="#3dbb8a"]').click()
  await overlay.getByRole('button', { name: 'Save' }).click()
  await expect.poll(async () => [(await space()).color, (await space()).color2]).toEqual(['#993333', '#3dbb8a'])
  const ui = await pageWithUrl('index.html')
  await expect.poll(() => ui.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--space-2'))).toBe('#3dbb8a')

  await dispatch({ type: 'updateSpace', id: original.id, color: original.color, color2: '', background: original.background ?? '' })
  await expect.poll(() => ui.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--space-2'))).toBe(original.color)
})

test("the space editor previews a color in the sidebar until it's saved, and puts the old one back when cancelled", async () => {
  const original = await space()
  const ui = await pageWithUrl('index.html')
  const sidebarColor = () => ui.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--space'))
  const savedColor = () => app.evaluate((_electron, id) => (globalThis as any).arcBrowser.state.spaces.find((candidate: { id: string }) => candidate.id === id).color, original.id)
  const overlay = await pageWithUrl('overlay.html')
  for (const close of [() => overlay.locator('.actions').getByRole('button', { name: 'Cancel' }).click(), () => overlay.locator('.scrim').click({ position: { x: 5, y: 5 } })]) {
    await dispatch({ type: 'overlay', mode: { kind: 'space-editor', spaceId: original.id } })
    const swatch = overlay.locator(`.color-row .sw:not(.custom-sw):not([title="${original.color}"])`).first()
    const picked = (await swatch.getAttribute('title'))!
    await swatch.click()
    await expect.poll(sidebarColor).toBe(picked)
    expect(await savedColor()).toBe(original.color)
    await close()
    await expect.poll(sidebarColor).toBe(original.color)
  }
  expect(await savedColor()).toBe(original.color)
})

test('the welcome imports the ticked browsers, each into a space of its own', async () => {
  await dispatch({ type: 'open', url: `${base}/before-import`, where: 'tab' })
  const profile = join(userData, 'fake-chrome', 'Default')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'Bookmarks'), JSON.stringify({ roots: { bookmark_bar: { children: [{ type: 'url', name: 'Kept', url: `${base}/bookmarked` }] } } }))
  const arc = join(userData, 'fake-arc')
  mkdirSync(arc)
  writeFileSync(join(arc, 'StorableSidebar.json'), readFileSync('docs/fixtures/StorableSidebar.sample.json'))
  const found = [
    { id: 'arc:Default', browser: 'Arc', name: 'Personal', detail: '1 space', ticked: true, source: 'arc', path: arc, profile: 'Default' },
    { id: 'arc:Profile 1', browser: 'Arc', name: 'Work', detail: '1 space', ticked: true, source: 'arc', path: arc, profile: 'Profile 1' },
    { id: 'chromium:x', browser: 'Chrome', name: '', detail: 'Bookmarks and history', ticked: false, source: 'chromium', path: profile, profile: 'Default' }
  ]
  const before = (await state()).spaces.length
  await app.evaluate((_electron, found) => Object.assign((globalThis as any).arcBrowser.imports, { found, scan: Promise.resolve() }), found)
  await dispatch({ type: 'overlay', mode: { kind: 'onboarding', screen: 'import' } })
  const overlay = await pageWithUrl('overlay.html')
  const start = overlay.locator('.import-card footer .btn.primary')
  await expect(start).toHaveText('Bring 2 Aboard')
  await overlay.locator('.import-card-list label', { hasText: 'Chrome' }).click()
  await overlay.locator('.import-card-list label', { hasText: 'Arc · Personal' }).click()
  await expect(start).toHaveText('Bring 2 Aboard')
  await start.click()
  await expect(overlay.locator('.all-aboard h1')).toHaveText('All aboard.')
  const snapshot = await state()
  const added = snapshot.spaces.slice(before)
  expect(added.map((addedSpace) => addedSpace.name)).toEqual(['Work', 'Chrome'])
  expect(new Set(snapshot.spaces.map((existing) => existing.profileId)).size).toBe(snapshot.spaces.length)
  expect(added[1].pinned).toMatchObject([{ kind: 'folder', name: 'Bookmarks', children: [{ url: `${base}/bookmarked`, title: 'Kept' }] }])
  await dispatch({ type: 'finishOnboarding', tour: false })
  for (const addedSpace of added) await dispatch({ type: 'deleteSpace', id: addedSpace.id })
})

test('spaces with their own profile do not share storage', async () => {
  await dispatch({ type: 'open', url: `${base}/storage`, where: 'tab' })
  const firstPage = await pageWithUrl('/storage')
  await firstPage.evaluate(() => localStorage.setItem('who', 'space-a'))
  const first = await space()
  const spaces = (await state()).spaces.length
  await dispatch({ type: 'createSpace', name: 'Work', emoji: '💼', color: '#3fa7d6', profileId: 'new' })
  const snapshot = await state()
  expect(snapshot.spaces).toHaveLength(spaces + 1)
  expect(snapshot.activeSpaceId).not.toBe(first.id)
  expect((await space()).profileId).not.toBe(first.profileId)
  const firstSpace = first.id
  await dispatch({ type: 'open', url: `${base}/storage-b`, where: 'tab' })
  const secondPage = await pageWithUrl('/storage-b')
  expect(await secondPage.evaluate(() => localStorage.getItem('who'))).toBeNull()
  // Same origin, different profile: cookies are separate too.
  await secondPage.evaluate(() => (document.cookie = 'k=b'))
  expect(await firstPage.evaluate(() => document.cookie)).not.toContain('k=b')
  await dispatch({ type: 'switchSpace', id: firstSpace })
  expect((await state()).activeSpaceId).toBe(firstSpace)
})

test('a bookmarks file brings back the spaces YARC exported, and another browser’s file lands as one folder, once', async () => {
  const file = join(userData, 'bookmarks.html')
  writeFileSync(
    file,
    `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
    <DT><H3 YARC_SPACE="" YARC_EMOJI="📚" YARC_COLOR="#e8590c">📚 Reading</H3>
    <DL><p>
        <DT><A HREF="${base}/long-read">Long read</A>
    </DL><p>
</DL><p>`
  )
  await dispatch({ type: 'import', source: 'bookmarks', path: file })
  await expect.poll(async () => (await state()).spaces.find((one) => one.name === 'Reading')).toMatchObject({ emoji: '📚', color: '#e8590c', pinned: [{ savedUrl: `${base}/long-read` }] })

  writeFileSync(file, `<DL><p><DT><H3>Toolbar</H3><DL><p><DT><A HREF="${base}/from-firefox">Firefox</A></DL><p></DL><p>`)
  const pinnedFolders = async () => (await space()).pinned.filter((node) => node.kind === 'folder' && node.name === 'Bookmarks from bookmarks')
  await dispatch({ type: 'import', source: 'bookmarks', path: file })
  await dispatch({ type: 'import', source: 'bookmarks', path: file })
  await expect.poll(async () => (await pinnedFolders()).length).toBe(1)
  expect(JSON.stringify(await pinnedFolders())).toContain(`${base}/from-firefox`)
})

test('Export Everything writes bookmarks with open tabs, history, extensions and a note into one folder', async () => {
  await dispatch({ type: 'open', url: `${base}/leaving`, where: 'tab' })
  await pageWithUrl('/leaving')
  const folder = join(userData, 'leaving-export')
  await app.evaluate(({ dialog }, path) => {
    const globals = globalThis as any
    globals.realShowSaveDialog = dialog.showSaveDialog
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: path })) as typeof dialog.showSaveDialog
  }, folder)
  try {
    await dispatch({ type: 'exportEverything' })
    await expect.poll(() => existsSync(join(folder, 'Read me.txt'))).toBe(true)
    expect(readFileSync(join(folder, 'Bookmarks.html'), 'utf8')).toMatch(new RegExp(`YARC_TODAY="">Open tabs</H3>[\\s\\S]*${base}/leaving`))
    expect(readFileSync(join(folder, 'History.csv'), 'utf8')).toContain(`"${base}/leaving"`)
    expect(readFileSync(join(folder, 'Extensions.html'), 'utf8')).toContain('<TITLE>Extensions</TITLE>')
  } finally {
    await app.evaluate(({ dialog }) => {
      dialog.showSaveDialog = (globalThis as any).realShowSaveDialog
    })
    await dispatch({ type: 'close', id: (await space()).activeItemId! })
  }
})

test('two exported spaces with the same name come back as two spaces', async () => {
  const file = join(userData, 'two-spaces.html')
  const exported = (color: string, url: string) =>
    `<DT><H3 YARC_SPACE="" YARC_COLOR="${color}">Twins</H3><DL><p><DT><A HREF="${base}/${url}">${url}</A></DL><p>`
  writeFileSync(file, `<DL><p>${exported('#3fa7d6', 'twin-one')}${exported('#e0607e', 'twin-two')}</DL><p>`)
  await dispatch({ type: 'import', source: 'bookmarks', path: file })
  await expect.poll(async () => (await state()).spaces.filter((one) => one.name === 'Twins').map((one) => one.color)).toEqual(['#3fa7d6', '#e0607e'])

  const personalBefore = (await state()).spaces.filter((one) => one.name === 'Personal').length
  writeFileSync(file, `<DL><p>${exported('#3fa7d6', 'personal-one').replace('Twins', 'Personal')}${exported('#e0607e', 'personal-two').replace('Twins', 'Personal')}</DL><p>`)
  await dispatch({ type: 'import', source: 'bookmarks', path: file })
  await expect.poll(async () => (await state()).spaces.filter((one) => one.name === 'Personal').length, 'one merges into the existing space, the other is its own').toBe(personalBefore + 1)
})

test('a filled button keeps readable text on a pale space color, in light and dark, at rest and on hover, and in Settings', async () => {
  const original = await space()
  const ui = await pageWithUrl('index.html')
  await dispatch({ type: 'overlay', mode: { kind: 'settings' } })
  const overlay = await pageWithUrl('overlay.html')
  await expect(overlay.locator('.panel.sheet.settings')).toBeVisible()
  const placeButton = (page: typeof ui, holder: string) =>
    page.evaluate((selector) => {
      document.getElementById('test-button')?.remove()
      const button = document.querySelector(selector)!.appendChild(document.createElement('button'))
      button.id = 'test-button'
      button.className = 'btn primary'
      button.textContent = 'Continue'
    }, holder)
  const lightOrDark = (color: string) => {
    const [first, second, third] = color.match(/[\d.]+/g)!.map(Number)
    const lightness = color.startsWith('oklch') ? first : (first + second + third) / 765
    return lightness > 0.95 ? 'white' : lightness < 0.3 ? 'dark' : `grey ${color}`
  }
  const textOn = async (page: typeof ui, hovered: boolean) => {
    const button = page.locator('#test-button')
    if (hovered) await button.hover()
    else await page.mouse.move(0, 0)
    return lightOrDark(await button.evaluate((element) => getComputedStyle(element).color))
  }
  const checkedSwitchKnob = async () =>
    lightOrDark(
      await overlay.evaluate(() => {
        const toggle = document.querySelector('.panel.sheet.settings')!.appendChild(document.createElement('input'))
        toggle.type = 'checkbox'
        toggle.className = 'switch'
        toggle.checked = true
        const knob = getComputedStyle(toggle, '::before').backgroundColor
        toggle.remove()
        return knob
      })
    )
  // From each fill's oklch lightness: dark text from 0.58 up, white below. Settings' hover darkens its fill 12%.
  const cases = [
    { color: '#eeeeee', light: { page: 'dark', settings: 'dark', settingsHover: 'dark' }, dark: { page: 'dark', settings: 'dark', settingsHover: 'dark' } },
    { color: '#dcdddc', light: { page: 'dark', settings: 'dark', settingsHover: 'dark' }, dark: { page: 'dark', settings: 'dark', settingsHover: 'dark' } },
    { color: '#a0a0a0', light: { page: 'dark', settings: 'dark', settingsHover: 'white' }, dark: { page: 'dark', settings: 'white', settingsHover: 'white' } },
    { color: '#787778', light: { page: 'white', settings: 'white', settingsHover: 'white' }, dark: { page: 'dark', settings: 'white', settingsHover: 'white' } },
    { color: '#1f2f80', light: { page: 'white', settings: 'white', settingsHover: 'white' }, dark: { page: 'white', settings: 'white', settingsHover: 'white' } }
  ] as const
  try {
    for (const appearance of ['light', 'dark'] as const) {
      // Panels follow the system's appearance, not the space's.
      await overlay.emulateMedia({ colorScheme: appearance })
      for (const { color, ...expected } of cases) {
        await dispatch({ type: 'updateSpace', id: original.id, color, appearance, background: '' })
        for (const page of [ui, overlay])
          await expect
            .poll(() => page.evaluate(() => [getComputedStyle(document.documentElement).getPropertyValue('--space'), document.documentElement.dataset.appearance]))
            .toEqual([color, appearance])
        await placeButton(ui, 'body')
        await placeButton(overlay, '.panel.sheet.settings')
        const label = `${color} in ${appearance} appearance`
        expect(await textOn(ui, false), label).toBe(expected[appearance].page)
        expect(await textOn(overlay, false), `${label}, in Settings`).toBe(expected[appearance].settings)
        expect(await textOn(overlay, true), `${label}, in Settings, hovered`).toBe(expected[appearance].settingsHover)
        expect(await checkedSwitchKnob(), `${label}, a switch that is on`).toBe(expected[appearance].page)
      }
    }
  } finally {
    await overlay.emulateMedia({ colorScheme: null })
    await dispatch({ type: 'overlay', mode: { kind: 'none' } })
    await dispatch({ type: 'updateSpace', id: original.id, color: original.color, appearance: original.appearance ?? '', background: original.background ?? '' })
  }
})

// Last: it shows and hides the window, and a window shown and hidden again gets no animation frames, which Playwright's click waits for.
test('a space on the Sea draws it behind the sidebar, and its waves move only while the window with the start surface is in front', async () => {
  const ui = await pageWithUrl('index.html')
  const current = await space()
  const tabsBefore = current.today.map((tab) => tab.id)
  const window = (call: 'showAndFocus' | 'hide') =>
    app.evaluate((_electron, call) => {
      const win = (globalThis as any).arcBrowser.window.win
      if (call === 'hide') return win.hide()
      win.show()
      win.focus()
    }, call)
  try {
    await dispatch({ type: 'updateSpace', id: current.id, background: 'sea' })
    await expect(ui.locator('body')).toHaveClass(/\bsea-space\b/)
    for (const id of tabsBefore) await dispatch({ type: 'close', id })
    await expect(ui.locator('.start-surface')).toBeVisible()
    await window('showAndFocus')
    await expect(ui.locator('.sea[data-moving]')).toHaveCount(1)
    await window('hide')
    await expect(ui.locator('.sea[data-moving]')).toHaveCount(0)
    await dispatch({ type: 'updateSpace', id: current.id, background: '' })
    await expect(ui.locator('body')).not.toHaveClass(/\bsea-space\b/)
    await expect(ui.locator('.start-surface .sea')).toHaveCount(1)
  } finally {
    await window('hide')
    await dispatch({ type: 'updateSpace', id: current.id, background: current.background ?? '' })
  }
})
