import { expect, test } from '@playwright/test'
import { dispatch, openTab, overlay, space, state, useApp } from './app'

useApp()

test('the arrow keys, Home and End choose the theme in Settings, and Tab steps over the whole choice at once', async () => {
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'general' } })
  const settings = await overlay()
  const theme = (name: string) => settings.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name })
  const chosenTheme = async () => (await state()).settings.theme

  await theme('System').press('ArrowRight')
  await expect(theme('Light')).toBeFocused()
  await expect(theme('Light')).toBeChecked()
  expect(await chosenTheme()).toBe('light')

  await theme('Light').press('End')
  await expect(theme('Dark')).toBeChecked()
  await theme('Dark').press('ArrowDown')
  await expect(theme('System')).toBeChecked()
  await theme('System').press('ArrowUp')
  await expect(theme('Dark')).toBeChecked()
  expect(await chosenTheme()).toBe('dark')

  const frame = settings.getByRole('switch', { name: 'Solid frame for landscapes' })
  await settings.keyboard.press('Tab')
  await expect(frame).toBeFocused()
  await settings.keyboard.press('Tab')
  await expect(settings.getByRole('radio', { name: 'Classic' })).toBeFocused()
  await settings.keyboard.press('Shift+Tab')
  await expect(frame).toBeFocused()
  await settings.keyboard.press('Shift+Tab')
  await expect(theme('Dark')).toBeFocused()
  await theme('Dark').press('Home')
  await expect(theme('System')).toBeChecked()
})

test('Edit Space says which icon and color are chosen, and the arrow keys go through the icons by one or by a row', async () => {
  const { id } = await space()
  await dispatch({ type: 'updateSpace', id, background: '', emoji: '🏠', color: '#7c6cf2' })
  await dispatch({ type: 'overlay', mode: { kind: 'space-editor', spaceId: id } })
  const editor = await overlay()
  const icons = editor.getByRole('radiogroup', { name: 'Icon' })
  const colors = editor.getByRole('radiogroup', { name: 'Color', exact: true })
  const chosenIcon = icons.getByRole('radio', { checked: true })
  await expect(chosenIcon).toHaveText('🏠')
  await expect(colors.getByRole('radio', { checked: true })).toHaveAccessibleName('Violet')

  await editor.getByRole('textbox', { name: 'Name' }).press('Tab')
  await expect(chosenIcon).toBeFocused()
  const place = () => chosenIcon.evaluate((icon: HTMLElement) => ({ column: icon.offsetLeft, row: icon.offsetTop }))
  const before = await place()
  await editor.keyboard.press('ArrowDown')
  await expect(chosenIcon).not.toHaveText('🏠')
  await expect(chosenIcon).toBeFocused()
  const below = await place()
  expect(below.column).toBe(before.column)
  expect(below.row).toBeGreaterThan(before.row)
  await editor.keyboard.press('ArrowUp')
  await editor.keyboard.press('ArrowRight')
  await expect(chosenIcon).toHaveText('💼')
  await editor.keyboard.press('Tab')
  await expect(editor.getByRole('textbox', { name: 'Custom emoji' })).toBeFocused()

  await colors.getByRole('radio', { name: 'Violet' }).press('ArrowRight')
  await expect(colors.getByRole('radio', { name: 'Rose' })).toBeChecked()
  await editor.getByRole('button', { name: 'Save' }).click()

  await expect.poll(space).toMatchObject({ emoji: '💼', color: '#e0607e' })
})

test('going through the choices of a new live folder with the arrow keys does not end in the field a choice brings', async () => {
  await dispatch({ type: 'overlay', mode: { kind: 'live-folder' } })
  const editor = await overlay()
  const pullRequests = editor.getByRole('radiogroup', { name: 'Pull requests' })

  await pullRequests.getByRole('radio', { name: 'Review requested' }).press('ArrowRight')
  await expect(editor.getByRole('textbox', { name: 'Repository' })).toBeVisible()
  await expect(pullRequests.getByRole('radio', { name: 'A repository' })).toBeFocused()
  await editor.keyboard.press('ArrowRight')

  await expect(pullRequests.getByRole('radio', { name: 'Any search' })).toBeChecked()
  await expect(editor.getByRole('textbox', { name: 'GitHub search' })).toBeVisible()
})

test('a list in the Bend editor shows one arrow', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: Chromium draws the list there')
  await openTab('/bent')
  await dispatch({ type: 'command', id: 'bendSite' })
  const font = (await overlay()).getByRole('combobox', { name: 'Font' })
  await expect(font).toBeVisible()

  expect(await font.evaluate((list) => getComputedStyle(list, '::picker-icon').display)).toBe('none')
})
