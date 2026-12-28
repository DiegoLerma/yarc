import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assign, BINDINGS, bindingLabel, canRemap, commandForInput, effectiveKeymap, pageComesFirst, pressed, RESERVED, usedBy, validShortcuts, whyNot, type KeyInput } from '../../src/shared/keymap.ts'

const mac = true
const windows = false
const press = (code: string, mods: Partial<KeyInput> = {}): KeyInput => ({ type: 'keyDown', code, key: '', control: false, meta: false, alt: false, shift: false, ...mods })

test('a key press reads as an accelerator, modifiers in a fixed order', () => {
  assert.deepEqual(pressed(press('KeyK', { shift: true, meta: true })), { accel: 'Cmd+Shift+K', done: true })
  assert.deepEqual(pressed(press('Digit5', { control: true })), { accel: 'Ctrl+5', done: true })
  assert.deepEqual(pressed(press('ArrowLeft', { alt: true, control: true })), { accel: 'Ctrl+Alt+Left', done: true })
  assert.deepEqual(pressed(press('F6')), { accel: 'F6', done: true })
})

test('holding only modifiers is not a shortcut yet', () => {
  assert.deepEqual(pressed(press('MetaLeft', { meta: true, shift: true })), { accel: 'Cmd+Shift', done: false })
  assert.deepEqual(pressed(press('ShiftRight', { shift: true })), { accel: 'Shift', done: false })
})

test('with no changes, every command keeps its default keys', () => {
  assert.deepEqual(effectiveKeymap(mac).get('reload'), ['Cmd+R', 'F5'])
  assert.deepEqual(effectiveKeymap(windows).get('reload'), ['Ctrl+R', 'F5'])
})

test('no two commands have the same default key', () => {
  for (const platform of [mac, windows]) {
    for (const { id } of BINDINGS) for (const keys of effectiveKeymap(platform).get(id)!) assert.equal(usedBy(keys, id, platform), undefined, `${keys} of ${id}`)
  }
})

test('printing, full screen and the page’s source have the keys other browsers give them', () => {
  assert.equal(commandForInput(press('KeyP', { meta: true }), mac), 'print')
  assert.equal(commandForInput(press('KeyU', { meta: true, alt: true }), mac), 'viewSource')
  assert.equal(commandForInput(press('KeyF', { meta: true, control: true }), mac), 'fullScreen')
  assert.equal(commandForInput(press('KeyP', { control: true }), windows), 'print')
  assert.equal(commandForInput(press('KeyU', { control: true }), windows), 'viewSource')
  assert.equal(commandForInput(press('F11'), windows), 'fullScreen')
})

test('a page may use Ctrl+P and F9 itself, but not keys the user gave to Print', () => {
  assert.equal(pageComesFirst('print'), true)
  assert.equal(pageComesFirst('readPage'), true)
  assert.equal(pageComesFirst('print', { print: ['Ctrl+Alt+P'] }), false)
  assert.equal(pageComesFirst('reload'), false)
})

test('a changed shortcut replaces all of that command’s default keys', () => {
  const shortcuts = { reload: ['Cmd+K'] }
  assert.equal(commandForInput(press('KeyK', { meta: true }), mac, shortcuts), 'reload')
  assert.equal(commandForInput(press('KeyR', { meta: true }), mac, shortcuts), undefined)
  assert.equal(commandForInput(press('F5'), mac, shortcuts), undefined)
  assert.equal(bindingLabel('reload', mac, shortcuts), '⌘K')
})

test('a shortcut is per command, and applies on the platform it was recorded on', () => {
  const shortcuts = { reload: ['Ctrl+K'] }
  assert.equal(commandForInput(press('KeyK', { control: true }), windows, shortcuts), 'reload')
  assert.equal(bindingLabel('reload', windows, shortcuts), 'Ctrl+K')
  assert.equal(bindingLabel('newTab', windows, shortcuts), 'Ctrl+T')
})

test('a key given to another command is taken away from its default owner', () => {
  const shortcuts = { find: ['F5'] }
  assert.equal(commandForInput(press('F5'), windows, shortcuts), 'find')
  assert.deepEqual(effectiveKeymap(windows, shortcuts).get('reload'), ['Ctrl+R'])
})

test('a command can be left without keys, and resetting it brings back its defaults minus keys another command took', () => {
  const shortcuts = { find: ['F5'] }
  assert.deepEqual(effectiveKeymap(windows, { ...shortcuts, reload: [] }).get('reload'), [])
  assert.deepEqual(effectiveKeymap(windows, shortcuts).get('reload'), ['Ctrl+R'])
})

test('a conflict names the command that already has the keys', () => {
  assert.equal(usedBy('Cmd+T', 'reload', mac), 'newTab')
  assert.equal(usedBy('Cmd+T', 'newTab', mac), undefined)
  assert.equal(usedBy('Cmd+K', 'reload', mac), undefined)
})

test('a conflict is found whatever order the default writes its modifiers in', () => {
  assert.equal(usedBy('Cmd+Alt+Shift+C', 'reload', mac), 'copyUrlMarkdown')
  assert.equal(usedBy('Cmd+Alt+Shift+N', 'reload', mac), 'newFolder')
})

test('a conflict sees changed shortcuts, not just defaults', () => {
  assert.equal(usedBy('Cmd+K', 'find', mac, { reload: ['Cmd+K'] }), 'reload')
  assert.equal(usedBy('Cmd+R', 'find', mac, { reload: ['Cmd+K'] }), undefined)
})

test('replacing takes the keys from the other command', () => {
  assert.deepEqual(assign({}, 'find', 'Cmd+T', mac), { find: ['Cmd+T'] })
  assert.equal(bindingLabel('newTab', mac, assign({}, 'find', 'Cmd+T', mac)), '')
  assert.deepEqual(assign({ reload: ['Cmd+K'] }, 'find', 'Cmd+K', mac), { reload: [], find: ['Cmd+K'] })
})

test('numbered spaces and tabs and the tab switcher are fixed; others can change', () => {
  assert.equal(canRemap('space3'), false)
  assert.equal(canRemap('tab9'), false)
  assert.equal(canRemap('switcherNext'), false)
  assert.equal(canRemap('reload'), true)
  assert.equal(canRemap('newSpace'), true)
})

test('F6 and Shift+F6 walk through the window’s areas on every platform, and can be changed', () => {
  for (const platform of [mac, windows]) {
    assert.equal(commandForInput(press('F6'), platform), 'focusNextArea')
    assert.equal(commandForInput(press('F6', { shift: true }), platform), 'focusPreviousArea')
  }
  assert.equal(canRemap('focusNextArea'), true)
  assert.equal(canRemap('focusPreviousArea'), true)
})

test('keys the system keeps, and keys that would catch typing, are refused', () => {
  assert.match(whyNot('Cmd+Q', mac)!, /Quit/)
  assert.match(whyNot('Cmd+C', mac)!, /Copy/)
  assert.match(whyNot('Alt+F4', windows)!, /Close Window/)
  assert.ok(whyNot('Cmd+K', windows), 'the Windows key')
  assert.ok(whyNot('K', mac))
  assert.ok(whyNot('Shift+K', windows))
  assert.ok(whyNot('Alt+K', mac), 'Option+K types a character on a Mac')
  assert.equal(whyNot('Alt+K', windows), undefined)
  assert.equal(whyNot('Cmd+K', mac), undefined)
  assert.equal(whyNot('F6', mac), undefined)
})

test('saved shortcuts keep only known, changeable commands and valid keys', () => {
  assert.deepEqual(validShortcuts({ reload: ['Shift+Cmd+K', 'Cmd+Q', 'K', 'Cmd+<script>', 3], space1: ['Cmd+J'], nope: ['Cmd+J'], find: 'Cmd+J' }, mac), {
    reload: ['Cmd+Shift+K']
  })
  assert.deepEqual(validShortcuts({ reload: [] }, mac), { reload: [] })
  assert.equal(validShortcuts(['Cmd+K'], mac), undefined)
  assert.equal(validShortcuts(null, mac), undefined)
})

const control = { control: true }
const controlShift = { control: true, shift: true }
const command = { meta: true }

const PRESSES: [keyboard: string, code: string, key: string, held: Partial<KeyInput>, accel: string][] = [
  ['French', 'KeyW', 'z', control, 'Ctrl+Z'],
  ['French', 'KeyZ', 'w', control, 'Ctrl+W'],
  ['French', 'KeyQ', 'a', control, 'Ctrl+A'],
  ['French', 'KeyA', 'q', control, 'Ctrl+Q'],
  ['French', 'Semicolon', 'm', control, 'Ctrl+M'],
  ['French', 'KeyM', ',', control, 'Ctrl+Comma'],
  ['French', 'Comma', ';', control, 'Ctrl+Semicolon'],
  ['French', 'Digit2', 'é', control, 'Ctrl+2'],
  ['French', 'Digit6', '-', control, 'Ctrl+6'],
  ['German', 'KeyY', 'z', control, 'Ctrl+Z'],
  ['German', 'KeyZ', 'y', control, 'Ctrl+Y'],
  ['German', 'BracketRight', '+', control, 'Ctrl+Equal'],
  ['German', 'Slash', '-', control, 'Ctrl+Minus'],
  ['German', 'Slash', '_', controlShift, 'Ctrl+Shift+Minus'],
  ['German', 'Equal', 'Dead', controlShift, 'Ctrl+Shift+Equal'],
  ['Swedish', 'Minus', '+', control, 'Ctrl+Equal'],
  ['Dvorak', 'Comma', 'w', control, 'Ctrl+W'],
  ['Dvorak', 'KeyE', '.', control, 'Ctrl+Period'],
  ['Dvorak', 'BracketLeft', '/', control, 'Ctrl+Slash'],
  ['Colemak', 'KeyF', 't', control, 'Ctrl+T'],
  ['Russian', 'KeyW', 'ц', control, 'Ctrl+W'],
  ['Russian', 'Comma', 'б', control, 'Ctrl+Comma'],
  ['Greek', 'KeyT', 'τ', control, 'Ctrl+T'],
  ['Greek', 'KeyQ', ';', control, 'Ctrl+Q'],
  ['Hebrew', 'KeyW', "'", control, 'Ctrl+W'],
  ['Arabic', 'KeyD', ']', controlShift, 'Ctrl+Shift+D'],
  ['Mac', 'KeyN', '˜', { meta: true, alt: true }, 'Cmd+Alt+N'],
  ['US', 'KeyT', 'T', control, 'Ctrl+T'],
  ['US', 'Equal', '=', control, 'Ctrl+Equal'],
  ['US', 'Equal', '+', controlShift, 'Ctrl+Shift+Equal'],
  ['US', 'Minus', '_', controlShift, 'Ctrl+Shift+Minus'],
  ['US', 'BracketRight', '}', controlShift, 'Ctrl+Shift+BracketRight'],
  ['US', 'Comma', '<', controlShift, 'Ctrl+Shift+Comma'],
  ['US', 'Digit2', '@', controlShift, 'Ctrl+Shift+2'],
  ['US', 'NumpadAdd', '+', control, 'Ctrl+NumpadAdd']
]

for (const [keyboard, code, key, held, accel] of PRESSES)
  test(`on a ${keyboard} keyboard, the key that types ${key} counts as ${accel}`, () => assert.equal(pressed(press(code, { key, ...held })).accel, accel))

test('on a French keyboard the keys marked Z, W and comma undo, close the tab and open Settings', () => {
  assert.equal(commandForInput(press('KeyW', { key: 'z', ...control }), windows), undefined)
  assert.equal(commandForInput(press('KeyZ', { key: 'w', ...control }), windows), 'closeTab')
  assert.equal(commandForInput(press('KeyM', { key: ',', ...command }), mac), 'settings')
})

test('on a German keyboard Ctrl+Z undoes, and Ctrl with plus and minus zooms', () => {
  assert.equal(commandForInput(press('KeyY', { key: 'z', ...control }), windows), undefined)
  assert.equal(commandForInput(press('BracketRight', { key: '+', ...control }), windows), 'zoomIn')
  assert.equal(commandForInput(press('Slash', { key: '-', ...command }), mac), 'zoomOut')
})

test('Ctrl+Alt with a letter that moved is a shortcut; AltGr with a symbol is typing', () => {
  const shortcuts = { reload: ['Ctrl+Alt+Z'] }
  assert.equal(commandForInput(press('KeyY', { key: 'z', control: true, alt: true }), windows, shortcuts), 'reload')
  assert.equal(commandForInput(press('KeyQ', { key: '@', control: true, alt: true }), windows, { reload: ['Ctrl+Alt+Q'] }), undefined)
})

test('on a Russian, Greek or Hebrew keyboard Ctrl+Alt with a letter is a shortcut, and on a Polish one AltGr still types', () => {
  for (const letter of ['т', 'ν', 'מ']) assert.equal(commandForInput(press('KeyN', { key: letter, control: true, alt: true }), windows), 'littleArc', letter)
  for (const letter of ['ń', 'µ', '€']) assert.equal(commandForInput(press('KeyN', { key: letter, control: true, alt: true }), windows), undefined, letter)
})

test('Ctrl+H shows the history on Windows and Linux, and Ctrl+Y is left to the page to redo', () => {
  assert.equal(commandForInput(press('KeyH', { key: 'h', ...control }), windows), 'history')
  assert.equal(commandForInput(press('KeyY', { key: 'y', ...control }), windows), undefined)
  assert.equal(commandForInput(press('KeyY', { key: 'y', ...command }), mac), 'history')
})

test('someone who gave the history Ctrl+Y keeps it', () => {
  const shortcuts = validShortcuts({ history: ['Ctrl+Y'] }, windows)
  assert.equal(commandForInput(press('KeyY', { key: 'y', ...control }), windows, shortcuts), 'history')
})

test('no command takes a key the system keeps', () => {
  for (const platform of ['mac', 'other'] as const)
    for (const binding of BINDINGS) assert.deepEqual(binding[platform].filter((accel) => accel in RESERVED[platform]), [], binding.title)
})
