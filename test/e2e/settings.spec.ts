import { expect, test, type Page } from '@playwright/test'
import type { Action } from '../../src/shared/actions'
import { isOffered, SETTINGS, SETTINGS_SECTIONS, type SettingId } from '../../src/shared/settings-list'
import { app, dispatch, openCommandBar, overlay, overlayKind, state, useApp } from './app'

useApp()

const pressEscape = () =>
  app.evaluate(() => {
    const wc = (globalThis as any).arcBrowser.window.overlay.webContents
    for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Escape' })
  })

const resizeWindow = (width: number, height: number) =>
  app.evaluate((_electron, size) => (globalThis as any).arcBrowser.window.win.setContentSize(size.width, size.height), { width, height })

async function openSettings(): Promise<Page> {
  await dispatch({ type: 'overlay', mode: { kind: 'settings' } })
  const settings = await overlay()
  await expect(settings.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  return settings
}

const searchField = (settings: Page) => settings.getByRole('combobox', { name: 'Search settings' })
const sectionTitle = (settings: Page) => settings.locator('.set-head').getByRole('heading')
const railItem = (settings: Page, name: string) => settings.getByRole('tab', { name })

test('typing in Settings lists what matches, and Enter opens the chosen setting on its own row', async () => {
  await dispatch({ type: 'settings', patch: { reduceMotion: true } })
  const settings = await openSettings()
  await expect(searchField(settings)).toBeFocused()

  await settings.keyboard.type('little window')

  const found = settings.getByRole('option')
  await expect(sectionTitle(settings)).toHaveText(`${await found.count()} settings`)
  await expect(found.first()).toHaveAttribute('aria-selected', 'true')
  await expect(found.first().locator('mark')).toHaveText(['Little', 'Window'])
  await expect(railItem(settings, 'General')).toContainText(/\d/)
  await expect(railItem(settings, 'Extensions')).not.toContainText(/\d/)

  const profileOfLittleWindows = settings.getByRole('option', { name: 'Little Window profile' })
  while ((await profileOfLittleWindows.getAttribute('aria-selected')) === 'false') await settings.keyboard.press('ArrowDown')
  await settings.keyboard.press('Enter')

  await expect(sectionTitle(settings)).toHaveText('General')
  await expect(searchField(settings)).toHaveValue('')
  const row = settings.locator('.set-row', { hasText: 'Little Window profile' })
  await expect(row).toHaveClass(/found/)
  await expect(row).toBeInViewport({ ratio: 1 })
  await expect(row).toBeFocused()
  await expect(row).not.toHaveClass(/found/)

  await settings.keyboard.press('ControlOrMeta+f')
  await expect(searchField(settings)).toBeFocused()
  await settings.keyboard.type('camera')
  await settings.keyboard.press('Enter')
  await expect(sectionTitle(settings)).toHaveText('Site Permissions')
  await expect(railItem(settings, 'Site Permissions')).toBeFocused()
})

test('Esc clears the search in Settings first, and closes Settings once there is none', async () => {
  const settings = await openSettings()
  await searchField(settings).fill('no such thing')
  await expect(settings.getByText('No setting matches “no such thing”')).toBeVisible()

  await pressEscape()
  await expect(searchField(settings)).toHaveValue('')
  await expect(sectionTitle(settings)).toHaveText('General')
  expect(await overlayKind()).toBe('settings')

  await pressEscape()
  await expect.poll(overlayKind).toBe('none')
})

test('Settings that is already open goes to the section it is asked for, however often', async () => {
  const trafficControl: Action = { type: 'overlay', mode: { kind: 'settings', section: 'traffic' } }
  const settings = await openSettings()

  await dispatch(trafficControl)
  await expect(sectionTitle(settings)).toHaveText('Traffic Control')
  await railItem(settings, 'Profiles').click()
  await expect(sectionTitle(settings)).toHaveText('Profiles')

  await dispatch(trafficControl)
  await expect(sectionTitle(settings)).toHaveText('Traffic Control')
})

test('in a small window every Settings section can be reached, and none scrolls sideways', async () => {
  await dispatch({ type: 'settings', patch: { agentControl: true } })
  const settings = await openSettings()

  for (const [width, height] of [[520, 360], [780, 480]]) {
    await resizeWindow(width, height)
    await expect.poll(() => settings.evaluate(() => innerWidth)).toBe(width)
    for (const { label } of SETTINGS_SECTIONS) {
      await railItem(settings, label).click()
      await expect(sectionTitle(settings)).toHaveText(label)
      const sideways = await settings.locator('.set-body').evaluate((pane) => pane.scrollWidth - pane.clientWidth)
      expect(sideways, `${label} is wider than its pane in a ${width} px window by`).toBe(0)
    }
  }
})

test('every row in Settings that can be found is there, and every row in General can be found', async () => {
  await dispatch({ type: 'settings', patch: { appIcon: 'dynamic', aiHintsOff: ['example.com'] } })
  const settings = await openSettings()
  const current = await state()

  for (const { id, label } of SETTINGS_SECTIONS) {
    await railItem(settings, label).click()
    await expect(sectionTitle(settings)).toHaveText(label)
    const listed = (Object.keys(SETTINGS) as SettingId[]).filter((setting) => SETTINGS[setting].section === id && isOffered(setting, current))
    const shown = await settings.locator('[data-setting]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-setting')))
    expect(shown, label).toEqual(listed)
    if (id === 'general') await expect(settings.locator('.set-row')).toHaveCount(listed.length)
  }
})

test('a Settings section can be opened from the command bar by its name', async () => {
  const bar = await openCommandBar()
  await bar.locator('.command input').fill('site permissions')

  await bar.locator('.result', { hasText: 'Settings: Site Permissions' }).click()

  await expect(sectionTitle(bar)).toHaveText('Site Permissions')
})

test('a panel shows as soon as it is there, without waiting for a timer', async () => {
  await dispatch({ type: 'overlay', mode: { kind: 'find' } })
  const panels = await overlay()
  await panels.clock.install()
  await panels.reload()
  await panels.clock.pauseAt(Date.now() + 60_000)

  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'general' } })

  await expect(panels.getByRole('radiogroup', { name: 'Theme' })).toBeVisible()
})
