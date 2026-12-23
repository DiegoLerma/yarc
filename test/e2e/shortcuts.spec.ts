import { expect, test } from '@playwright/test'
import { app, base, inActiveTab, mod, openTab, overlay, pressInActiveTab, space, useApp } from './app'

useApp()

// sendInputEvent only knows the US keyboard, so the keys of another one go to the page's before-input-event directly.
const pressOnFrenchKeyboard = (code: string, key: string) =>
  app.evaluate((_electron, input) => void (globalThis as any).arcBrowser.activeTab().wc.emit('before-input-event', { preventDefault() {} }, input), {
    type: 'keyDown',
    code,
    key,
    control: mod === 'control',
    meta: mod === 'meta',
    alt: false,
    shift: false
  })

test('on a French keyboard, Ctrl/Cmd with the key marked Z leaves the tab open, and with the key marked W closes it', async () => {
  await openTab('/letter')
  await pressOnFrenchKeyboard('KeyW', 'z')
  await openTab('/finished')
  await pressOnFrenchKeyboard('KeyZ', 'w')

  await expect.poll(async () => (await space()).today.map((tab) => tab.url)).toEqual([`${base}/letter`])
})

test('Ctrl+Y brings back what Ctrl+Z took out of a text field, and Ctrl+H opens the history', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: on a Mac the history is ⌘Y and redo is ⇧⌘Z')
  await openTab('/writing')
  await inActiveTab(`document.body.innerHTML = '<textarea></textarea>'; document.querySelector('textarea').focus(); document.execCommand('insertText', false, 'a letter')`)
  const written = () => inActiveTab<string>(`document.querySelector('textarea').value`)

  await pressInActiveTab('Z', ['control'])
  await expect.poll(written).toBe('')
  await pressInActiveTab('Y', ['control'])
  await expect.poll(written).toBe('a letter')

  await pressInActiveTab('H', ['control'])
  await expect((await overlay()).getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true')
})
