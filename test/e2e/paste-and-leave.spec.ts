import { expect, test } from '@playwright/test'
import { activeTabId, answerQuestion, app, base, inActiveTab, mod, openCommandBar, openTab, overlay, overlayKind, paste, pressInActiveTab, pressInFocusedView, question, restart, searchEnginesSuggest, space, suggestionsAskedFrom, useApp } from './app'

useApp()

const field = async () => (await overlay()).locator('.command input')
const commandBarMode = () => app.evaluate(() => (globalThis as any).arcBrowser.window.overlayMode)
const searchesSuggestedFor = async () => (await suggestionsAskedFrom()).map((address) => new URL(address).searchParams.get('q'))
const openAddresses = async () => (await space()).today.map((tab) => tab.url)

test('addresses pasted together open as tabs in that order with the first in front, and nothing of them went out for suggestions', async () => {
  await searchEnginesSuggest('zebra crossing')
  const bar = await openCommandBar()
  await bar.clock.install()
  const input = bar.locator('.command input')
  const pages = ['/one', '/two', '/three'].map((path) => base + path)

  await paste(input, pages.join('\n'))

  await expect(bar.locator('.result.sel .t')).toHaveText('Open 3 Pages')
  await expect(bar.locator('.result').nth(1)).toContainText('Search Google')
  await bar.clock.runFor(1000)
  await input.fill('')
  await input.fill('zebra')
  await expect(bar.locator('.result', { hasText: 'zebra crossing' })).toBeVisible()
  expect(await searchesSuggestedFor()).toEqual(['zebra'])

  await paste(input, pages.join('\n'), { thenEnterAtOnce: true })
  await expect.poll(openAddresses).toEqual(pages)
  expect(await activeTabId()).toBe((await space()).today[0].id)
  await expect.poll(async () => (await space()).today.map((tab) => tab.title)).toEqual(['Page one', 'Page two', 'Page three'])
})

test('many addresses pasted together ask first', async () => {
  const pages = Array.from({ length: 16 }, (_unused, number) => `${base}/page-${number}`)

  await paste((await openCommandBar()).locator('.command input'), pages.join('\n'), { thenEnterAtOnce: true })

  await expect(await question()).toContainText('Open 16 pages?')
  expect(await openAddresses()).toEqual([])
  await answerQuestion('Open 16 Pages')
  await expect.poll(openAddresses).toEqual(pages)
})

test('a pasted message offers the link in it, and typing one keeps the search first', async () => {
  const message = `Here is the plan: ${base}/plan, see you there!`
  const bar = await openCommandBar()
  const input = bar.locator('.command input')

  await input.fill(message)
  await expect(bar.locator('.result.sel')).toContainText('Search Google')
  await expect(bar.locator('.result').nth(1)).toContainText('Open URL')

  await input.fill('')
  await paste(input, message)
  await expect(bar.locator('.result.sel .t')).toHaveText(`${base}/plan`)
  await input.press('Enter')
  await expect.poll(openAddresses).toEqual([`${base}/plan`])
})

test('a text of more than a thousand words can be pasted, and it is what Enter would search for', async () => {
  const bar = await openCommandBar()
  const input = bar.locator('.command input')
  await input.fill('zebra')
  await expect(bar.locator('.result.sel .t')).toHaveText('zebra')

  await paste(input, 'the ferry leaves at noon '.repeat(250))

  await expect(bar.locator('.result.sel .t')).toContainText('the ferry leaves at noon the ferry')
  await expect(bar.locator('.result')).toHaveCount(1)
})

test('words typed with a link among them still find an open tab', async () => {
  await openTab('/one')
  await openTab('/two')
  const bar = await openCommandBar()

  await bar.locator('.command input').fill(`one ${base.replace('http://', '')}/one`)

  await expect(bar.locator('.result', { hasText: 'Open URL' })).toBeVisible()
  await expect(bar.locator('.result', { hasText: 'Page one' })).toContainText('Switch to Tab')
})

test('a pasted message stays on this computer, also after a change to it, until something else is typed', async () => {
  await searchEnginesSuggest('zebra crossing')
  const bar = await openCommandBar()
  await bar.clock.install()
  const input = bar.locator('.command input')
  const pasteThenDeleteALetter = async (text: string, left: string) => {
    await paste(input, text)
    await input.press('End')
    await input.press('Backspace')
    await expect(bar.locator('.result.sel .t')).toHaveText(left)
    await bar.clock.runFor(1000)
    await input.fill('')
  }

  await pasteThenDeleteALetter('Dear Sam,\nthe code is 47112', 'Dear Sam, the code is 4711')
  const longest = 'The key is under the second flower pot. '.repeat(3).slice(0, 99)
  await pasteThenDeleteALetter(`${longest}ab`, `${longest}a`)
  await input.fill('zebra')

  await expect(bar.locator('.result', { hasText: 'zebra crossing' })).toBeVisible()
  expect(await searchesSuggestedFor()).toEqual(['zebra'])
})

test('⌘T closes the bar it opened and gives the page the keyboard, ⌘L does so for the address, and the other key goes from one to the other', async () => {
  await openTab('/one')
  await pressInActiveTab('T', [mod])
  await expect(await field()).toBeFocused()
  await (await field()).fill('half a thought')

  await pressInFocusedView('T', [mod, 'isAutoRepeat'])
  await pressInFocusedView('T', [mod])
  await expect.poll(overlayKind).toBe('none')
  await expect.poll(() => inActiveTab('document.hasFocus()')).toBe(true)

  await pressInActiveTab('L', [mod])
  await expect(await field()).toHaveValue(`${base}/one`)
  await pressInFocusedView('T', [mod])
  await expect(await field()).toHaveValue('')
  expect(await commandBarMode()).toMatchObject({ target: 'tab' })
  await pressInFocusedView('L', [mod])
  await expect(await field()).toHaveValue(`${base}/one`)
  await pressInFocusedView('L', [mod])
  await expect.poll(overlayKind).toBe('none')
})

test('Alt+Enter opens the changed address in a new tab and leaves the one it was changed on', async () => {
  await openTab('/one')
  await pressInActiveTab('L', [mod])
  const input = await field()
  await expect(input).toHaveValue(`${base}/one`)

  await input.fill(`${base}/two`)
  await input.press('Alt+Enter')

  await expect.poll(openAddresses).toEqual([`${base}/two`, `${base}/one`])
  expect(await activeTabId()).toBe((await space()).today[0].id)
})

test('a hint under the empty bar leaves once its key was used, for good, and with the last one the whole line goes', async () => {
  const hints = (await openCommandBar()).locator('.worth-knowing-key')
  await pressInFocusedView('D', [mod])
  await openTab('/one')
  await openCommandBar()
  await expect(hints, 'there was no tab to pin yet').toHaveText([/Hide the sidebar/, /Pin a tab/, /Switch space/])

  await pressInFocusedView('S', [mod])
  await expect(hints).toHaveText([/Pin a tab/, /Switch space/])

  await restart()
  const bar = await openCommandBar()
  await expect(bar.locator('.worth-knowing-key')).toHaveText([/Pin a tab/, /Switch space/])
  await pressInFocusedView('D', [mod])
  await pressInFocusedView(process.platform === 'darwin' ? '2' : '1', [process.platform === 'darwin' ? 'control' : 'alt'])
  await openCommandBar()
  await expect(bar.locator('.command input')).toBeFocused()
  await expect(bar.locator('.worth-knowing')).toHaveCount(0)
})
