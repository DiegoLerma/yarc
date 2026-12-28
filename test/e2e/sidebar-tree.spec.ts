import { expect, test, type Locator, type Page } from '@playwright/test'
import { SPACE_COLORS } from '../../src/shared/colors'
import { findFolder } from '../../src/shared/tree'
import type { ID } from '../../src/shared/types'
import { app, base, captureNextMenu, capturedMenuLabels, chooseFromCapturedMenu, dispatch, openTab, sidebar, space, useApp } from './app'

useApp()

async function openTabsPastTheEdge(): Promise<{ first: ID; last: ID }> {
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setBounds({ width: 800, height: 520 }))
  const last = await openTab('/tab-last')
  for (let count = 1; count <= 10; count++) await dispatch({ type: 'open', url: `${base}/tab-${count}`, where: 'background' })
  const first = await openTab('/tab-first')
  await dispatch({ type: 'move', id: first, to: { section: 'today', index: 0 } })
  return { first, last }
}

async function newFolder(name: string, tabs: ID[] = []): Promise<ID> {
  await dispatch({ type: 'newFolder', name })
  const { id } = (await space()).pinned[0]
  for (const [index, tab] of tabs.entries()) await dispatch({ type: 'move', id: tab, to: { section: 'pinned', folderId: id, index } })
  return id
}

async function doubleClick(text: string): Promise<void> {
  const box = (await (await sidebar()).getByText(text, { exact: true }).boundingBox())!
  await app.evaluate(
    (_electron, at) => {
      for (const clickCount of [1, 2]) for (const type of ['mouseDown', 'mouseUp']) (globalThis as any).arcBrowser.window.ui.sendInputEvent({ type, ...at, button: 'left', clickCount })
    },
    { x: Math.round(box.x + 8), y: Math.round(box.y + box.height / 2) }
  )
}

/** What moves is done with it, and a movement from here on is still where it starts when the test looks. */
const holdMovement = (ui: Page) =>
  ui.evaluate(() => {
    for (const row of document.querySelectorAll('.scroll .row')) for (const animation of row.getAnimations()) animation.finish()
    for (const duration of ['--duration-slide', '--duration-fade']) document.documentElement.style.setProperty(duration, '1000s')
  })

const distanceFromPlace = (row: Locator) => row.evaluate((element) => parseFloat(getComputedStyle(element).translate.split(' ')[1] ?? '0'))

test('a closed tab is gone at once while the rows under it slide up, and a new one fades in while they make room', async () => {
  for (const path of ['/lowest', '/middle', '/top']) await openTab(path)
  const ui = await sidebar()
  const rows = ui.getByRole('tree', { name: 'Today' }).getByRole('treeitem')
  const [top, lowest] = ['top', 'lowest'].map((name) => rows.filter({ hasText: name }))
  const rowAndGap = await rows.evaluateAll(([first, second]: HTMLElement[]) => second.offsetTop - first.offsetTop)
  await holdMovement(ui)

  await dispatch({ type: 'close', id: (await space()).today[1].id })

  await expect(rows).toHaveText([/top/, /lowest/])
  expect(await distanceFromPlace(top)).toBe(0)
  expect(await distanceFromPlace(lowest)).toBeCloseTo(rowAndGap, 0)

  await dispatch({ type: 'open', url: `${base}/newest`, where: 'tab' })

  await expect(rows).toHaveCount(3)
  expect(await rows.first().evaluate((element) => Number(getComputedStyle(element).opacity))).toBeLessThan(0.1)
  expect(await distanceFromPlace(top)).toBeCloseTo(-rowAndGap, 0)
  expect(await distanceFromPlace(lowest), 'it goes on from where it was').toBeCloseTo(0, 0)
})

test('with Reduce Motion the rows under a closed tab are in their new places at once', async () => {
  await dispatch({ type: 'settings', patch: { reduceMotion: true } })
  for (const path of ['/lowest', '/middle', '/top']) await openTab(path)
  const ui = await sidebar()
  await holdMovement(ui)

  await dispatch({ type: 'close', id: (await space()).today[1].id })

  const rows = ui.getByRole('tree', { name: 'Today' }).getByRole('treeitem')
  await expect(rows).toHaveText([/top/, /lowest/])
  expect(await distanceFromPlace(rows.last())).toBe(0)
})

test('choosing the last tab while its row still slides brings its real place into view', async () => {
  const { last } = await openTabsPastTheEdge()
  const ui = await sidebar()
  const lastRow = ui.locator('.row', { hasText: 'Page tab-last' })
  await holdMovement(ui)
  await dispatch({ type: 'close', id: (await space()).today.at(-2)!.id })
  const slide = await lastRow.evaluateHandle((row) => row.animate({ translate: ['0 -42px', '0 0'] }, 1_000_000))

  await dispatch({ type: 'activate', id: last })
  await expect.poll(() => ui.locator('.scroll').evaluate((list) => list.scrollHeight - list.clientHeight - list.scrollTop)).toBeLessThan(1)
  await slide.evaluate((animation) => animation.finish())

  await expect(lastRow).toBeInViewport({ ratio: 1 })
})

test('clicking a close button again and again, without moving the pointer, closes one tab after another', async () => {
  for (const path of ['/fifth', '/fourth', '/third', '/second', '/first']) await openTab(path)
  const ui = await sidebar()
  const rows = ui.getByRole('tree', { name: 'Today' }).getByRole('treeitem')
  await rows.nth(1).hover()
  const button = (await rows.nth(1).locator('.close').boundingBox())!
  await ui.mouse.move(button.x + button.width / 2, button.y + 2)
  await holdMovement(ui)

  for (const left of [4, 3, 2]) {
    await ui.mouse.down()
    await ui.mouse.up()
    await expect(rows).toHaveCount(left)
  }

  await expect(rows).toHaveText([/first/, /fifth/])
  await expect(rows.first()).toHaveAttribute('aria-selected', 'true')
})

test('switching to a tab past the edge of the sidebar brings its row into view, and only the side with more tabs fades out', async () => {
  const { first, last } = await openTabsPastTheEdge()
  const ui = await sidebar()
  const fades = () => ui.locator('.scroll').evaluate((list) => ['--fade-above', '--fade-below'].map((side) => parseFloat(getComputedStyle(list).getPropertyValue(side)) > 0))
  await expect.poll(fades).toEqual([false, true])

  await dispatch({ type: 'activate', id: last })
  await expect(ui.locator('.row.active', { hasText: 'Page tab-last' })).toBeInViewport({ ratio: 1 })
  await expect.poll(fades).toEqual([true, false])

  await dispatch({ type: 'activate', id: first })
  await expect(ui.locator('.row.active', { hasText: 'Page tab-first' })).toBeInViewport({ ratio: 1 })
})

test('clicking a row that is partly past the edge of the sidebar leaves the list where it is', async () => {
  await dispatch({ type: 'settings', patch: { reduceMotion: true } })
  await openTabsPastTheEdge()
  const ui = await sidebar()
  const list = ui.locator('.scroll')
  const cutOff = list.locator('.row:not(.newtab)').nth(5)
  const scrolled = await cutOff.evaluate((row) => {
    const scroller = row.closest('.scroll')!
    scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + 20
    return scroller.scrollTop
  })

  await cutOff.click({ position: { x: 60, y: 30 } })

  await expect(cutOff).toHaveClass(/active/)
  await ui.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  expect(await list.evaluate((element) => element.scrollTop)).toBe(scrolled)
})

test('a closed folder keeps showing the tab in front and one that plays sound, also from a folder inside it, until you leave the tab and the sound stops', async () => {
  const [inFront, quiet, playing] = [await openTab('/in-front'), await openTab('/quiet'), await openTab('/playing')]
  const elsewhere = await openTab('/elsewhere')
  const inner = await newFolder('Inner', [inFront, quiet, playing])
  const outer = await newFolder('Outer')
  await dispatch({ type: 'move', id: inner, to: { section: 'pinned', folderId: outer, index: 0 } })
  const underFolder = (await sidebar()).locator('.children .title')
  await dispatch({ type: 'toggleFolder', id: outer })
  await expect(underFolder).toHaveCount(0)

  await dispatch({ type: 'activate', id: inFront })
  await expect(underFolder).toHaveText(['Page in-front'])

  // A test machine may have no sound device, and Chromium then never calls a tab audible.
  const makeSound = (on: boolean) =>
    app.evaluate(
      (_electron, [id, audible]) => {
        const browser = (globalThis as any).arcBrowser
        browser.live.get(id).wc.isCurrentlyAudible = () => audible
        browser.changed()
      },
      [playing, on] as const
    )
  await makeSound(true)
  await expect(underFolder).toHaveText(['Page in-front', 'Page playing'])

  await dispatch({ type: 'activate', id: elsewhere })
  await expect(underFolder).toHaveText(['Page playing'])
  await makeSound(false)
  await expect(underFolder).toHaveCount(0)
})

test('an empty open folder says so and takes a tab dropped on those words, and double-clicking it only starts a rename', async () => {
  await openTab('/dropped')
  const folder = await newFolder('Trips')
  const ui = await sidebar()
  const note = ui.getByText('Empty. Drag tabs here.')
  await expect(note).toBeVisible()

  await ui.locator('.row', { hasText: 'Page dropped' }).evaluate((row) => {
    const dataTransfer = new DataTransfer()
    const words = document.querySelector('.folder-note')!
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }))
    for (const type of ['dragover', 'drop']) words.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }))
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer }))
  })
  await expect.poll(async () => findFolder(await space(), folder)?.children.map((child) => 'url' in child && child.url)).toEqual([`${base}/dropped`])
  await expect(note).toHaveCount(0)

  await doubleClick('Trips')
  await expect(ui.locator('.folder input.rename')).toBeFocused()
  expect(findFolder(await space(), folder)?.open, 'the second click of the double-click did not open it again').toBe(false)
})

test('a tab in a split is renamed in its half of the row, from its menu or with a double-click, and a favorite’s menu offers no rename', async () => {
  const left = await openTab('/left')
  const right = await openTab('/right')
  const favorite = await openTab('/favorite')
  await dispatch({ type: 'addFavorite', id: favorite })
  await dispatch({ type: 'activate', id: left })
  await dispatch({ type: 'placeInSplit', id: right, target: left, side: 'right' })
  const ui = await sidebar()
  const halves = ui.locator('.split-row .half')

  await captureNextMenu('halfMenu')
  await halves.last().click({ button: 'right' })
  expect(await capturedMenuLabels('halfMenu')).toContain('Rename…')
  await chooseFromCapturedMenu('halfMenu', 'Rename…')
  await halves.last().locator('input.rename').fill('Notes')
  await halves.last().locator('input.rename').press('Enter')
  await expect(halves.locator('.title')).toHaveText(['Page left', 'Notes'])

  await dispatch({ type: 'activate', id: left })
  await expect(halves.first()).toHaveClass(/focused/)
  await doubleClick('Page left')
  await halves.first().locator('input.rename').fill('Draft')
  await halves.first().locator('input.rename').press('Enter')
  await expect(halves.locator('.title')).toHaveText(['Draft', 'Notes'])

  await captureNextMenu('favoriteMenu')
  await ui.locator('.favorite').click({ button: 'right' })
  expect(await capturedMenuLabels('favoriteMenu')).not.toContain('Rename…')
})

test('a rename asked for a tab that is no longer in the sidebar does not start by itself once the tab is back', async () => {
  await openTab('/later')
  const here = (await space()).id
  const ui = await sidebar()
  const row = ui.locator('.row', { hasText: 'Page later' })
  await captureNextMenu('tabMenu')
  await row.click({ button: 'right' })
  await capturedMenuLabels('tabMenu')
  await dispatch({ type: 'createSpace', name: 'Work', color: SPACE_COLORS[1] })
  await expect(row).toHaveCount(0)

  await chooseFromCapturedMenu('tabMenu', 'Rename…')
  await dispatch({ type: 'switchSpace', id: here })

  await expect(row.locator('.title')).toHaveText('Page later')
  await expect(ui.locator('input.rename')).toHaveCount(0)
})

test('a new canvas asks for its name in the sidebar', async () => {
  const ui = await sidebar()
  await expect(ui.getByText('New Tab')).toBeVisible()
  await ui.evaluate(() => {
    const askedForName = new Promise<string>((resolve) => {
      new MutationObserver(() => {
        const field = document.querySelector<HTMLInputElement>('.row.canvas input.rename')
        if (field) resolve(field.value)
      }).observe(document.body, { childList: true, subtree: true })
    })
    Object.assign(globalThis, { askedForName: () => askedForName })
  })

  await dispatch({ type: 'command', id: 'newCanvas' })

  expect(await ui.evaluate(() => (globalThis as any).askedForName())).toBe('New Canvas')
})

test('hovering a tab, a split half or a favorite gives its whole title and its address', async () => {
  const left = await openTab('/left')
  const right = await openTab('/right')
  const favorite = await openTab('/favorite')
  await dispatch({ type: 'addFavorite', id: favorite })
  const named = await openTab('/named')
  await dispatch({ type: 'rename', id: named, title: 'Everything to pack for two weeks of walking along the coast' })
  await dispatch({ type: 'activate', id: left })
  await dispatch({ type: 'placeInSplit', id: right, target: left, side: 'right' })
  const ui = await sidebar()

  await expect(ui.getByTitle(`Everything to pack for two weeks of walking along the coast\n${base}/named`)).toBeVisible()
  await expect(ui.getByTitle(`Page left\n${base}/left`)).toBeVisible()
  await expect(ui.locator('.favorite')).toHaveAttribute('title', `Page favorite\n${base}/favorite`)
})

test('a folder’s icon stands out from the sidebar in every space color, in light and dark', async () => {
  await newFolder('Trips')
  const icon = (await sidebar()).locator('.folder > .icon')
  const leastContrast = () =>
    icon.evaluate((element) => {
      const canvas = new OffscreenCanvas(1, 1).getContext('2d')!
      const luminance = (color: string) => {
        canvas.fillStyle = color
        canvas.fillRect(0, 0, 1, 1)
        const [red, green, blue] = [...canvas.getImageData(0, 0, 1, 1).data].map((value) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4))
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue
      }
      const probe = document.body.appendChild(document.createElement('div'))
      const contrastWith = (background: string) => {
        probe.style.color = background
        const [darker, lighter] = [luminance(getComputedStyle(element).color), luminance(getComputedStyle(probe).color)].sort((one, other) => one - other)
        return (lighter + 0.05) / (darker + 0.05)
      }
      const least = Math.min(...['var(--bg)', 'var(--bg-2)'].map(contrastWith))
      probe.remove()
      return least
    })

  for (const appearance of ['light', 'dark'] as const)
    for (const color of appearance === 'dark' ? [...SPACE_COLORS, '#000000', '#1f2f80', '#ffffff'] : SPACE_COLORS) {
      await dispatch({ type: 'updateSpace', id: (await space()).id, color, appearance, background: '' })
      await expect
        .poll(() => icon.evaluate(() => [document.documentElement.style.getPropertyValue('--space'), document.documentElement.dataset.appearance]))
        .toEqual([color, appearance])
      expect(await leastContrast(), `${color} in ${appearance}`).toBeGreaterThanOrEqual(3)
    }
})
