import { expect, test, type Page } from '@playwright/test'
import { app, captureNextMenu, capturedMenuLabels, chooseFromCapturedMenu, dispatch, openTab, restart, sidebar, space, state, useApp } from './app'

useApp()

const spaceNames = async () => (await state()).spaces.map((one) => one.name)
const iconNames = (ui: Page) => ui.locator('.space-dot').evaluateAll((icons) => icons.map((icon) => (icon as HTMLElement).title))
const spaceIcon = (ui: Page, name: string) => ui.locator(`.space-dot[title="${name}"]`)
const dropLines = (ui: Page) => ui.locator('.drop-before, .drop-after')

async function addSpaces(...names: string[]): Promise<void> {
  const { profileId } = await space()
  for (const name of names) await dispatch({ type: 'createSpace', name, emoji: '🌍', color: '#3fa7d6', profileId })
}

/** Chromium sends dragover only from the second move over the same element. */
async function holdOver(ui: Page, pointX: number, pointY: number): Promise<void> {
  await ui.mouse.move(pointX, pointY, { steps: 5 })
  await ui.mouse.move(pointX, pointY + 1)
}

async function holdIconOver(ui: Page, name: string, side: 'left' | 'right', over: string): Promise<void> {
  await spaceIcon(ui, name).hover()
  await ui.mouse.down()
  const target = (await spaceIcon(ui, over).boundingBox())!
  await holdOver(ui, target.x + target.width * (side === 'left' ? 0.2 : 0.8), target.y + target.height / 2)
}

test('dragging a space’s icon along the row moves the space for every window, its number key follows, Undo puts it back, and the order is kept after a restart', async () => {
  await addSpaces('Work', 'Travel')
  await dispatch({ type: 'command', id: 'newWindow' })
  const windows = () => app.windows().filter((page) => page.url().includes('index.html'))
  await expect.poll(() => windows().length).toBe(2)
  const [ui, otherWindow] = windows()

  await holdIconOver(ui, 'Personal', 'right', 'Travel')
  await expect(spaceIcon(ui, 'Travel')).toHaveClass(/drop-after/)
  await ui.mouse.up()

  await expect.poll(() => iconNames(ui)).toEqual(['Work', 'Travel', 'Personal'])
  await expect(dropLines(ui)).toHaveCount(0)
  await expect.poll(() => iconNames(otherWindow)).toEqual(['Work', 'Travel', 'Personal'])
  await dispatch({ type: 'command', id: 'space1' })
  expect((await space()).name).toBe('Work')

  await holdIconOver(ui, 'Personal', 'left', 'Travel')
  await ui.mouse.up()
  await expect.poll(spaceNames).toEqual(['Work', 'Personal', 'Travel'])
  await dispatch({ type: 'command', id: 'undoSidebar' })
  expect(await spaceNames()).toEqual(['Work', 'Travel', 'Personal'])

  await restart()
  const restarted = await sidebar()
  await expect.poll(() => iconNames(restarted)).toEqual(['Work', 'Travel', 'Personal'])
})

test('Escape puts a dragged space back, and over the tabs it is not taken for one', async () => {
  await openTab('/one')
  await addSpaces('Work', 'Travel')
  await dispatch({ type: 'command', id: 'space1' })
  const ui = await sidebar()
  await holdIconOver(ui, 'Personal', 'right', 'Work')
  await expect(spaceIcon(ui, 'Travel')).toHaveClass(/drop-before/)

  await ui.keyboard.press('Escape')

  await expect(dropLines(ui)).toHaveCount(0)
  await ui.mouse.up()
  await holdIconOver(ui, 'Personal', 'right', 'Work')
  const tabRow = (await ui.locator('.row', { hasText: 'Page one' }).boundingBox())!
  await holdOver(ui, tabRow.x + 40, tabRow.y + 5)
  await expect(dropLines(ui)).toHaveCount(0)
  await ui.mouse.up()
  expect(await spaceNames()).toEqual(['Personal', 'Work', 'Travel'])
  expect((await space()).today).toHaveLength(1)
})

test('Move Left and Move Right in a space’s menu move it one place, and are off at the ends', async () => {
  await addSpaces('Work', 'Travel')
  const ui = await sidebar()
  const openSpaceMenu = async (name: string) => {
    await captureNextMenu(`${name}Menu`)
    await spaceIcon(ui, name).click({ button: 'right' })
    expect(await capturedMenuLabels(`${name}Menu`)).toEqual(expect.arrayContaining(['Move Left', 'Move Right']))
  }
  const isOn = (menu: string, label: string) =>
    app.evaluate((_electron, [name, wanted]) => (globalThis as any)[name].items.find((item: Electron.MenuItem) => item.label === wanted).enabled, [menu, label] as const)

  await openSpaceMenu('Personal')
  expect(await isOn('PersonalMenu', 'Move Left')).toBe(false)
  await chooseFromCapturedMenu('PersonalMenu', 'Move Right')
  await expect.poll(() => iconNames(ui)).toEqual(['Work', 'Personal', 'Travel'])

  await openSpaceMenu('Travel')
  expect(await isOn('TravelMenu', 'Move Right')).toBe(false)
  await chooseFromCapturedMenu('TravelMenu', 'Move Left')
  await expect.poll(() => iconNames(ui)).toEqual(['Work', 'Travel', 'Personal'])
})

test('with more spaces than fit, the row shows the current one, and the wheel scrolls the row without switching spaces', async () => {
  await addSpaces(...Array.from({ length: 11 }, (_, index) => `Space ${index + 2}`))
  const ui = await sidebar()
  await expect(spaceIcon(ui, 'Space 12')).toBeInViewport({ ratio: 1 })
  await expect(spaceIcon(ui, 'Personal')).not.toBeInViewport()

  await dispatch({ type: 'command', id: 'space1' })
  await expect(spaceIcon(ui, 'Personal')).toBeInViewport({ ratio: 1 })
  await expect(spaceIcon(ui, 'Space 12')).not.toBeInViewport()
  await expect(ui.locator('.spaces'), 'nothing fades on the side where the row starts').toHaveCSS('--fade-left', '0px')
  await expect(ui.locator('.spaces')).toHaveCSS('--fade-right', '24px')

  await spaceIcon(ui, 'Personal').hover()
  await ui.mouse.wheel(0, 600)
  await expect(spaceIcon(ui, 'Space 12')).toBeInViewport({ ratio: 1 })
  await ui.mouse.wheel(-600, 0)
  await expect(spaceIcon(ui, 'Personal')).toBeInViewport({ ratio: 1 })
  expect((await space()).name).toBe('Personal')
})

test('a tab dropped on a space’s icon moves to that space', async () => {
  const tab = await openTab('/one')
  await addSpaces('Work')
  await dispatch({ type: 'command', id: 'space1' })
  const ui = await sidebar()

  await ui.locator('.row', { hasText: 'Page one' }).hover()
  await ui.mouse.down()
  const work = (await spaceIcon(ui, 'Work').boundingBox())!
  await holdOver(ui, work.x + work.width / 2, work.y + work.height / 2)
  await expect(spaceIcon(ui, 'Work')).toHaveClass(/drop-into/)
  await expect(dropLines(ui)).toHaveCount(0)
  await ui.mouse.up()

  await expect.poll(async () => (await state()).spaces.find((one) => one.name === 'Work')?.today.map((item) => item.id)).toEqual([tab])
  expect(await spaceNames()).toEqual(['Personal', 'Work'])
})
