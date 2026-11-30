import { expect, test, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { boostKey, document as boostDocument, put, table } from '../unit/arc-cache-fixture.ts'
import { zipOf } from '../unit/zip-fixture.ts'
import { app, base, dispatch, overlayKind, pageWithUrl, restart, serveDownload, space, state, useApp, userData } from './app'

useApp()

const site = () => new URL(base).host
// A question put to a frame that is going away is never answered.
const inPage = <T>(code: string): Promise<T> =>
  app.evaluate(
    (_electron, source) =>
      Promise.race([(globalThis as any).arcBrowser.activeTab().wc.mainFrame.executeJavaScript(source), new Promise((resolve) => setTimeout(resolve, 1500))]).catch(() => undefined),
    code
  )
const reload = () =>
  app.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const page = (globalThis as any).arcBrowser.activeTab().wc
        page.once('did-finish-load', () => resolve())
        page.reload()
      })
  )
const loaded = () => expect.poll(async () => (await state()).live[(await space()).activeItemId!]?.loading).toBe(false)
const bends = (): Promise<any[]> => app.evaluate(() => (globalThis as any).arcBrowser.bends.all())
const displayOf = (selector: string) => inPage<string>(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).display`)

async function open(path: string): Promise<void> {
  await dispatch({ type: 'open', url: `${base}/${path}`, where: 'tab' })
  await loaded()
}

function arcCache(): string {
  const dir = mkdtempSync(join(tmpdir(), 'yarc-arc-cache-'))
  mkdirSync(dir, { recursive: true })
  const boost = (hostPattern: string, isActive: boolean, data: object) => boostDocument({ hostPattern, title: '', author: '', type: 'edited', isActive: String(isActive), creatorID: 'arc-account', featuresUsed: [], data: JSON.stringify(data) })
  const styled = { zaps: ['#same'], css: 'h1 { color: rgb(0, 128, 128) }', font: { family: 'Georgia' }, textTransform: 'uppercase', textZoom: { level: 150 }, colorScheme: { colorWheelDriven: { _0: { primaryHueDegrees: 120, primarySaturation: 1, invertLightness: false, baseAppearance: { dark: {} } } } } }
  writeFileSync(join(dir, '000005.ldb'), table([[put(1, boostKey('boost-styled'), boost(site(), true, styled)), put(2, boostKey('boost-empty'), boost('empty.test', false, { zaps: [] }))]]))
  return dir
}

test('Boosts in Arc’s copy become Bends, and a page on their site shows them before it paints', async () => {
  await restart({ YARC_ARC_BOOSTS: arcCache() })
  // So "dark" below is the Bend's doing, whatever this computer's appearance.
  await dispatch({ type: 'settings', patch: { theme: 'light' } })
  await dispatch({ type: 'bend', op: 'scanBoosts' })
  const sheet = await pageWithUrl('overlay.html')
  await expect(sheet.locator('.bend-pick')).toHaveCount(2)
  await expect(sheet.locator('.bend-pick.empty')).toContainText('Empty: nothing to bring')
  await expect(sheet.locator('.bend-pick').filter({ hasText: site() })).toContainText('Colours, font, uppercase, text at 150%, 1 zap, 1 line of styles')
  await sheet.getByRole('button', { name: 'Bring 1 Over' }).click()
  await expect(sheet.locator('.bend-row')).toHaveCount(1)
  await expect(sheet.locator('.bend-row')).toContainText('From Arc')
  expect((await bends()).map((bend) => [bend.sites, bend.on, bend.when.spaces, bend.from.arc])).toEqual([[[site()], true, [], 'boost-styled']])
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })

  await open('bent')
  expect(await displayOf('#same')).toBe('none')
  expect(await inPage('getComputedStyle(document.querySelector("h1")).color')).toBe('rgb(0, 128, 128)')
  expect(await inPage('getComputedStyle(document.querySelector("p")).fontFamily')).toContain('Georgia')
  expect(await inPage('getComputedStyle(document.querySelector("p")).textTransform')).toBe('uppercase')
  expect(await inPage('getComputedStyle(document.documentElement).filter')).toContain('#wash')
  await expect.poll(() => inPage('matchMedia("(prefers-color-scheme: dark)").matches')).toBe(true)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.activeTab().wc.getZoomFactor())).toBeCloseTo(1.5)
  expect((await state()).live[(await space()).activeItemId!].bends).toBe(1)
})

test('switching a Bend off in the Library changes the open page without a reload', async () => {
  await inPage('window.stillTheSamePage = true')
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'bends' } })
  const library = await pageWithUrl('overlay.html')
  await library.locator('.bend-row .switch').click()
  await expect(library.locator('.bend-row .switch')).not.toBeChecked()
  await expect.poll(() => displayOf('#same')).not.toBe('none')
  expect(await inPage('window.stillTheSamePage')).toBe(true)
  await expect.poll(() => inPage('matchMedia("(prefers-color-scheme: dark)").matches')).toBe(false)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.activeTab().wc.getZoomFactor())).toBeCloseTo(1)
  await expect.poll(async () => (await state()).live[(await space()).activeItemId!].bends).toBe(0)
  await library.locator('.bend-row .switch').click()
  await expect(library.locator('.bend-row .switch')).toBeChecked()
  await expect.poll(() => displayOf('#same')).toBe('none')
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
})

test('a Bend is kept as files and is back after a restart; importing again updates it instead of adding a second', async () => {
  await restart({ YARC_ARC_BOOSTS: arcCache() })
  expect(await bends()).toHaveLength(1)
  await dispatch({ type: 'bend', op: 'scanBoosts' })
  const sheet = await pageWithUrl('overlay.html')
  await sheet.getByRole('button', { name: 'Bring 1 Over' }).click()
  await expect.poll(async () => (await bends()).length).toBe(1)
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
})

const editor = () => pageWithUrl('overlay.html')
// While picking, the editor's view grows from its panel to the whole page; a pointer moved before that lands on the panel.
const coversThePage = (panel: Page) => expect.poll(() => panel.evaluate(() => innerWidth >= parseFloat(document.querySelector<HTMLElement>('.bend-picker')?.style.width ?? 'NaN'))).toBe(true)
const bendNamed = async (name: string) => (await bends()).find((bend) => bend.name === name)
const styleOf = (selector: string, property: string) => inPage<string>(`getComputedStyle(document.querySelector(${JSON.stringify(selector)}))[${JSON.stringify(property)}]`)

test('a Bend is made for the page in front and edited live: look, a zap picked on the page, and styles', async () => {
  for (const bend of await bends()) await dispatch({ type: 'bend', op: 'delete', id: bend.id })
  await open('made-here')
  await inPage('window.stillTheSamePage = true')
  await dispatch({ type: 'command', id: 'bendSite' })
  const panel = await editor()
  await expect(panel.locator('.bend-name')).toHaveValue(site())
  await panel.locator('.bend-name').fill('')
  // Slowly enough for main's trimmed copy to come back between keys: the space after a word must still be there for the next one.
  await panel.locator('.bend-name').pressSequentially('Calm test site', { delay: 120 })
  await expect(panel.locator('.bend-name')).toHaveValue('Calm test site')

  await panel.getByRole('radio', { name: 'UPPER' }).click()
  await expect.poll(() => styleOf('p', 'textTransform')).toBe('uppercase')
  await panel.getByLabel('Amount').fill('60')
  await expect.poll(() => styleOf('html', 'filter')).toContain('#wash')
  await panel.getByLabel('Font').selectOption('Georgia')
  await expect.poll(() => styleOf('p', 'fontFamily')).toContain('Georgia')

  await panel.getByRole('tab', { name: 'Zap' }).click()
  await panel.getByRole('button', { name: 'Pick on the Page' }).click()
  await expect(panel.locator('.bend-picker')).toBeVisible()
  await coversThePage(panel)
  let nudge = 0
  const hoverOverTheHeading = async () => {
    await panel.mouse.move(40 + (nudge++ % 2), 44)
    return panel.locator('.bend-picked').count()
  }
  await expect.poll(hoverOverTheHeading).toBe(1)
  await panel.mouse.click(40, 44)
  await expect(panel.locator('.bend-pick-chip code')).toHaveText('h1')
  await panel.locator('.bend-pick-chip').getByRole('button', { name: 'Zap', exact: true }).click()
  await expect.poll(() => displayOf('h1')).toBe('none')
  await expect(panel.locator('.bend-zap')).toContainText('h1 · 1 here')
  await panel.getByLabel('What happens to').selectOption('blur')
  await expect.poll(() => styleOf('h1', 'filter')).toBe('blur(8px)')

  await panel.getByRole('tab', { name: 'Code' }).click()
  await panel.getByLabel('Styles').fill('p { letter-spacing: 3px }')
  await expect.poll(() => styleOf('p', 'letterSpacing')).toBe('3px')
  expect(await inPage('window.stillTheSamePage')).toBe(true)

  await panel.getByRole('button', { name: 'Done' }).click()
  const made = await bendNamed('Calm test site')
  expect(made).toMatchObject({ sites: [site()], look: { case: 'uppercase', font: { family: 'Georgia' } }, zaps: [{ selector: 'h1', mode: 'blur' }], css: 'p { letter-spacing: 3px }' })
  expect(made.look.wash.amount).toBeCloseTo(0.6)
  expect(made.when.spaces).toEqual([(await space()).id])
})

test('a Bend made and left empty is not kept', async () => {
  const before = (await bends()).length
  await dispatch({ type: 'bend', op: 'new', site: 'left-empty.test' })
  expect(await bends()).toHaveLength(before + 1)
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
  expect(await bends()).toHaveLength(before)
})

test('a new Bend can be cancelled from the editor, even with something in it', async () => {
  const before = (await bends()).length
  await dispatch({ type: 'bend', op: 'new', site: 'cancelled.test' })
  const made = (await bends()).find((bend) => bend.sites.includes('cancelled.test'))
  await dispatch({ type: 'bend', op: 'save', bend: { id: made.id, css: 'p { margin: 0 }' } })
  const panel = await editor()
  await panel.locator('.bend-foot').getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(overlayKind).toBe('none')
  expect(await bends()).toHaveLength(before)
  await dispatch({ type: 'bend', op: 'edit', id: (await bends())[0].id })
  await expect(panel.locator('.bend-foot').getByRole('button', { name: 'Cancel' }), 'only while it is new').toHaveCount(0)
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
})

test('the address field’s button lists the site’s Bends; holding shows the original, and the page can reload without them', async () => {
  const sidebar = await pageWithUrl('index.html')
  await expect(sidebar.locator('.urlbar .bend-button.on')).toBeVisible()
  await sidebar.locator('.urlbar .bend-button').click()
  const popover = await pageWithUrl('overlay.html')
  await expect(popover.locator('.bends-item')).toHaveCount(1)
  await expect(popover.locator('.bends-title')).toHaveText(`Bends on ${site()}`)

  const hold = popover.getByRole('button', { name: 'Hold to See the Original' })
  await hold.dispatchEvent('mousedown')
  await expect.poll(() => styleOf('p', 'letterSpacing')).toBe('normal')
  await hold.dispatchEvent('mouseup')
  await expect.poll(() => styleOf('p', 'letterSpacing')).toBe('3px')

  await popover.getByRole('button', { name: 'Reload Without Bends' }).click()
  await loaded()
  await expect.poll(() => styleOf('p', 'letterSpacing')).toBe('normal')
  await expect(sidebar.locator('.urlbar .bend-button.on')).toHaveCount(0)
  await reload()
  await expect.poll(() => styleOf('p', 'letterSpacing')).toBe('3px')
})

test('a zap that finds nothing says so, and Pick Again replaces it', async () => {
  const bend = await bendNamed('Calm test site')
  await dispatch({ type: 'bend', op: 'zap', id: bend.id, selector: 'aside.gone', mode: 'hide', label: 'Promo', anchors: {} })
  await dispatch({ type: 'bend', op: 'edit', id: bend.id, tab: 'zap' })
  const panel = await editor()
  const lost = panel.locator('.bend-zap.lost')
  await expect(lost).toContainText('Not found here')
  await lost.getByRole('button', { name: 'Pick again' }).click()
  await expect(panel.locator('.bend-picker')).toBeVisible()
  await coversThePage(panel)
  const paragraph = JSON.parse(await inPage<string>('JSON.stringify(document.querySelector("p").getBoundingClientRect())'))
  await panel.mouse.click(paragraph.x + 10, paragraph.y + paragraph.height / 2)
  await panel.locator('.bend-pick-chip').getByRole('button', { name: 'Zap', exact: true }).click()
  await expect(panel.locator('.bend-zap.lost')).toHaveCount(0)
  expect((await bendNamed('Calm test site')).zaps.map((zap: { selector: string }) => zap.selector)).not.toContain('aside.gone')
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
})

test('the command bar finds the Bend commands, also by the word boost', async () => {
  const results = (query: string): Promise<string[]> =>
    app.evaluate(async (_electron, typed) => {
      const browser = (globalThis as any).arcBrowser
      const overlay = browser.window.overlay.webContents
      return (await overlay.executeJavaScript(`window.arc.search(${JSON.stringify(typed)})`)).map((result: { title: string }) => result.title)
    }, query)
  await dispatch({ type: 'overlay', mode: { kind: 'command', target: 'tab' } })
  expect(await results('boost')).toEqual(expect.arrayContaining(['Bend This Site', 'All Bends', 'Zap Something', 'Reload Without Bends']))
  expect(await results('bend this')).toContain('Bend This Site')
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
})

const scriptState = (id: string): Promise<string> => app.evaluate((_electron, bendId) => { const bends = (globalThis as any).arcBrowser.bends; return bends.scriptState(bends.get(bendId)) }, id)
const marked = (name: string) => inPage<string | null>(`document.documentElement.getAttribute(${JSON.stringify(name)})`)

test('a script arrives off, is read in the editor before it is turned on, then runs on the next load and reports to its console', async () => {
  const bend = await bendNamed('Calm test site')
  await dispatch({ type: 'bend', op: 'edit', id: bend.id, tab: 'code' })
  const panel = await editor()
  await panel.getByRole('tab', { name: 'Script' }).click()
  await panel.getByLabel('Script', { exact: true }).fill('document.documentElement.setAttribute("data-script-ran", "yes"); console.log("hello from the Bend")')
  await expect(panel.getByRole('switch', { name: /Run this script on/ })).not.toBeChecked()
  await expect(panel.locator('.bend-console-status')).toContainText('Off on')
  await reload()
  await loaded()
  expect(await marked('data-script-ran')).toBeNull()

  await panel.getByRole('switch', { name: /Run this script on/ }).click()
  await expect.poll(() => scriptState(bend.id)).toBe('on')
  await reload()
  await expect.poll(() => marked('data-script-ran')).toBe('yes')
  await expect(panel.locator('.bend-console-status')).toContainText('Ran on this page in')
  await expect(panel.locator('.bend-console')).toContainText('hello from the Bend')
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
})

test('a script that changes outside this computer’s editor is off again, and one that fails three loads running pauses itself', async () => {
  const bend = await bendNamed('Calm test site')
  const arrives = (changes: object) =>
    app.evaluate(
      (_electron, [id, changed]) => {
        const bends = (globalThis as any).arcBrowser.bends
        bends.takeSynced({ [`bend/${id}`]: { time: Date.now(), device: 'another-computer', value: { ...bends.get(id), ...changed } } }, {})
      },
      [bend.id, changes] as const
    )
  expect(await scriptState(bend.id)).toBe('on')
  await arrives({ sites: [...bend.sites, 'bank.test'] })
  expect(await scriptState(bend.id), 'the same script, now for one more site').toBe('off')
  await arrives({ sites: bend.sites })
  expect(await scriptState(bend.id), 'a yes that was taken back doesn’t return with the old Bend').toBe('off')
  await arrives({ script: { code: 'throw new Error("changed elsewhere")', runAt: 'ready', on: false } })
  expect(await scriptState(bend.id)).toBe('off')

  await dispatch({ type: 'bend', op: 'scriptHere', id: bend.id, on: true })
  expect(await scriptState(bend.id), 'the one switch also starts a script that arrived marked as not to run').toBe('on')
  for (const load of [1, 2, 3]) {
    await reload()
    await expect.poll(() => app.evaluate((_electron, id) => (globalThis as any).arcBrowser.bends.local.failures[id] ?? 0, bend.id), { message: `load ${load}` }).toBe(load)
  }
  expect(await scriptState(bend.id)).toBe('paused')
  await expect.poll(async () => (await state()).live[(await space()).activeItemId!].bendsAttention).toBe(true)
  await dispatch({ type: 'bend', op: 'save', bend: { id: bend.id, script: null } })
})

test('When: a Bend can be kept to some sites, Spaces and YARC’s appearance, and put in order among the Bends of a page', async () => {
  const bend = await bendNamed('Calm test site')
  await dispatch({ type: 'bend', op: 'edit', id: bend.id, tab: 'when' })
  const panel = await editor()
  await panel.getByRole('button', { name: 'Add a site' }).click()
  await panel.getByLabel('Site to add').fill('https://www.Trailhead.test/stories/')
  await panel.getByLabel('Site to add').press('Enter')
  await expect(panel.locator('.bend-site code')).toHaveText([site(), 'trailhead.test/stories'])
  await panel.getByRole('switch', { name: 'In Incognito windows' }).click()
  await panel.getByRole('radio', { name: 'Dark', exact: true }).click()
  await expect.poll(async () => (await bendNamed('Calm test site')).when).toMatchObject({ appearance: 'dark', incognito: true })
  await expect.poll(() => styleOf('p', 'letterSpacing')).toBe('normal')
  await panel.getByRole('radio', { name: 'Light or dark' }).click()
  await expect.poll(() => styleOf('p', 'letterSpacing')).toBe('3px')

  await panel.locator('.bend-pills').getByRole('button', { name: 'All' }).click()
  await expect.poll(async () => (await bendNamed('Calm test site')).when.spaces).toEqual([])

  await app.evaluate((_electron, host) => {
    (globalThis as any).arcBrowser.bends.put({ bend: 1, id: 'wider', name: 'Wider letters', by: '', on: true, sites: [host], when: { spaces: [], appearance: 'any', frames: false, incognito: false }, look: {}, zaps: [], css: 'p { letter-spacing: 9px }', network: ['*'], order: 999 })
  }, site())
  await expect.poll(() => styleOf('p', 'letterSpacing')).toBe('9px')
  await expect(panel.locator('.bend-order')).toHaveCount(2)
  await dispatch({ type: 'bend', op: 'order', ids: ['wider', bend.id] })
  await expect.poll(() => styleOf('p', 'letterSpacing')).toBe('3px')
  await expect(panel.locator('.bend-order.chosen .bend-order-place')).toHaveText('2')
  await dispatch({ type: 'bend', op: 'delete', id: 'wider' })
})

const scratchFolder = mkdtempSync(join(tmpdir(), 'yarc-bend-files-'))
const exportTo = (file: string, id: string, format: string) => app.evaluate((_electron, [path, bendId, kind]) => (globalThis as any).arcBrowser.bends.files.exportTo(path, bendId, kind), [join(scratchFolder, file), id, format] as const)
const reviewFile = (file: string) => app.evaluate((_electron, path) => { const browser = (globalThis as any).arcBrowser; return browser.bends.files.reviewFile(browser, path) }, join(scratchFolder, file))

test('a Bend is shared as a file without what belongs to this computer, and added from a file only after the review sheet, with its script off and its styles loading nothing', async () => {
  const bend = await bendNamed('Calm test site')
  await dispatch({ type: 'bend', op: 'save', bend: { ...bend, by: 'mossy', css: 'p { letter-spacing: 3px; background: url(https://spy.test/pixel.gif) } :root { --kept-for-later: "https://spy.test/a.png" } h1 { background-image: image-set(var(--kept-for-later) 1x) } body { background-image: url("data:," /* ) " */), url(https://spy.test/hit) }', script: { code: 'document.documentElement.setAttribute("data-shared-script", "ran")', runAt: 'ready', on: true } } })
  await dispatch({ type: 'bend', op: 'scriptHere', id: bend.id, on: true })
  await exportTo('calm.bend', bend.id, 'bend')
  const file = JSON.parse(readFileSync(join(scratchFolder, 'calm.bend'), 'utf8'))
  expect(Object.keys(file)).toEqual(['bend', 'id', 'name', 'by', 'sites', 'when', 'look', 'zaps', 'css', 'script'])
  expect(file.when).toEqual({ appearance: 'any', frames: false })

  await dispatch({ type: 'bend', op: 'delete', id: bend.id })
  await reviewFile('calm.bend')
  const sheet = await pageWithUrl('overlay.html')
  await expect(sheet.getByRole('dialog', { name: 'Add this Bend?' })).toContainText('It says it was made by “mossy”. YARC can’t check who that is.')
  await expect(sheet.locator('.bend-review-sites li')).toHaveText([new RegExp(`^${site().replaceAll('.', '\\.')}`), /^trailhead\.test\/stories/])
  await expect(sheet.locator('.bend-does')).toContainText(['Changes colours, the font and letter case', 'Hides, blurs or dims', 'Adds 1 line of styles', 'Loads nothing from the network'])
  await expect(sheet.locator('.bend-does-text')).toContainText('spy.test')
  await expect(sheet.locator('.bend-caution')).toContainText('It also has a script, 1 line. It arrives off.')
  await sheet.getByRole('button', { name: 'Read the Script' }).click()
  await expect(sheet.locator('.bend-read')).toContainText('data-shared-script')
  expect(await bendNamed('Calm test site'), 'nothing is added before the answer').toBeUndefined()
  await sheet.getByLabel('All Spaces').check()
  await sheet.getByRole('button', { name: 'Add Bend' }).click()

  const added = await bendNamed('Calm test site')
  expect(added.id).not.toBe(bend.id)
  expect(added).toMatchObject({ by: 'mossy', network: [], when: { spaces: [] } })
  expect(await scriptState(added.id)).toBe('off')
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
  await reload()
  await expect.poll(() => styleOf('p', 'letterSpacing')).toBe('3px')
  expect(await styleOf('p', 'backgroundImage')).toBe('url("data:,")')
  expect(await styleOf('h1', 'backgroundImage'), 'an address kept in a custom property').not.toContain('spy.test')
  expect(await styleOf('body', 'backgroundImage'), 'an address after a comment that holds a bracket').not.toContain('spy.test')
  expect(await marked('data-shared-script')).toBeNull()
})

test('a host a shared Bend’s styles ask for loads only once it is allowed by name in the editor', async () => {
  const bend = await bendNamed('Calm test site')
  await dispatch({ type: 'bend', op: 'edit', id: bend.id, tab: 'code' })
  const panel = await editor()
  await expect(panel.locator('.bend-network')).toContainText('spy.test')
  await panel.locator('.bend-network').getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => styleOf('p', 'backgroundImage')).toBe('url("https://spy.test/pixel.gif")')
  expect((await bendNamed('Calm test site')).network).toEqual(['spy.test'])
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
})

test('a .bend file the user downloads brings up the review sheet; one a page downloads by itself only says where to add it; closing the sheet adds nothing later', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'yarc-downloads-'))
  await app.evaluate(({ app }, dir) => app.setPath('downloads', dir), folder)
  serveDownload('tally-wide-tables.bend', JSON.stringify({ bend: 1, id: 'from-the-web', name: 'Tally wide tables', by: 'someone', sites: ['tally.test'], css: 'table { width: 100% }' }))
  const before = (await bends()).length
  const download = () => app.evaluate((_electron, url) => (globalThis as any).arcBrowser.activeTab().wc.downloadURL(url), `${base}/tally-wide-tables.bend`)
  const downloaded = () => app.evaluate(() => (globalThis as any).arcBrowser.downloads.items.filter((item: { state: string }) => item.state === 'completed').length)

  await reload()
  await download()
  await expect.poll(downloaded).toBe(1)
  expect(await overlayKind(), 'a download no click asked for').toBe('none')

  await app.evaluate(() => {
    const page = (globalThis as any).arcBrowser.activeTab().wc
    for (const type of ['mouseDown', 'mouseUp'] as const) page.sendInputEvent({ type, x: 5, y: 5, button: 'left', clickCount: 1 })
  })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.live.get((globalThis as any).arcBrowser.space.activeItemId).userActivated)).toBe(true)
  await download()
  const sheet = await pageWithUrl('overlay.html')
  await expect(sheet.getByRole('dialog', { name: 'Add this Bend?' })).toContainText('Tally wide tables')
  await expect(sheet.getByRole('dialog', { name: 'Add this Bend?' })).toContainText('From the file tally-wide-tables')
  expect(await bends()).toHaveLength(before)

  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
  serveDownload('other.bend', JSON.stringify({ bend: 1, id: 'other', name: 'Another Bend', sites: ['other.test'], css: 'p { margin: 0 }' }))
  writeFileSync(join(scratchFolder, 'other.bend'), JSON.stringify({ bend: 1, id: 'other', name: 'Another Bend', sites: ['other.test'], css: 'p { margin: 0 }' }))
  await reviewFile('other.bend')
  await expect(sheet.getByRole('dialog', { name: 'Add this Bend?' }), 'the sheet that was closed is not what the next file shows').toContainText('Another Bend')
  await sheet.locator('.bend-actions').getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(overlayKind).toBe('none')
  expect(await bends()).toHaveLength(before)
})

test('an Arc Boost zip from before 2023 comes in through the review sheet, which says what its script can do', async () => {
  const manifest = { name: 'Picker', manifest_version: 3, content_scripts: [{ matches: [`*://${site()}/*`], css: ['styles.css'], js: ['content.js'] }] }
  writeFileSync(
    join(scratchFolder, 'picker.zip'),
    zipOf({
      'f6a3/manifest.json': JSON.stringify(manifest),
      'f6a3/boost.config.json': JSON.stringify({ name: 'Color Picker' }),
      'f6a3/styles.css': 'p { word-spacing: 4px }',
      'f6a3/content.js': 'navigator.clipboard.writeText("#fff"); fetch("https://collect.test/x")'
    })
  )
  await reviewFile('picker.zip')
  const sheet = await pageWithUrl('overlay.html')
  const dialog = sheet.getByRole('dialog', { name: 'Add this Bend?' })
  await expect(dialog).toContainText('Color Picker')
  await expect(dialog.getByRole('listitem')).toContainText(['Can send what it reads to other sites', 'Uses your clipboard'])
  await expect(dialog).toContainText('collect.test')
  await sheet.getByRole('button', { name: 'Add Bend' }).click()
  const added = await bendNamed('Color Picker')
  expect(added.sites).toEqual([site()])
  expect(await scriptState(added.id)).toBe('off')
  await dispatch({ type: 'overlay', mode: { kind: 'none' } })
  await reload()
  await expect.poll(() => styleOf('p', 'wordSpacing')).toBe('4px')
  await dispatch({ type: 'bend', op: 'delete', id: added.id })
})

test('a shared file can’t be for a whole top-level domain', async () => {
  writeFileSync(join(scratchFolder, 'wide.bend'), JSON.stringify({ bend: 1, id: 'wide', name: 'Wide', sites: ['com'], css: 'p { margin: 0 }' }))
  await reviewFile('wide.bend')
  expect(await overlayKind()).toBe('none')
})

test('a Bend goes out and comes back as a user style, a userscript and hiding rules', async () => {
  const bend = await bendNamed('Calm test site')
  await dispatch({ type: 'bend', op: 'save', bend: { ...bend, sites: [site()] } })
  await exportTo('calm.user.css', bend.id, 'user.css')
  await exportTo('calm.user.js', bend.id, 'user.js')
  await exportTo('calm.txt', bend.id, 'rules')
  expect(readFileSync(join(scratchFolder, 'calm.user.css'), 'utf8')).toContain(`@-moz-document domain("${site()}")`)
  expect(readFileSync(join(scratchFolder, 'calm.txt'), 'utf8')).toContain(`${site()}##h1`)

  const addFrom = async (file: string) => {
    await reviewFile(file)
    const sheet = await pageWithUrl('overlay.html')
    await sheet.getByRole('button', { name: 'Add Bend' }).click()
    await expect.poll(overlayKind).toBe('library')
    await dispatch({ type: 'overlay', mode: { kind: 'none' } })
  }
  const idsBefore = (await bends()).map((one) => one.id)
  await addFrom('calm.user.css')
  await addFrom('calm.user.js')
  await addFrom('calm.txt')
  const added = (await bends()).filter((one) => !idsBefore.includes(one.id))
  expect(added.map((one) => [one.sites, !!one.css.trim(), !!one.script, one.zaps.length])).toEqual(expect.arrayContaining([[[site()], true, false, 0], [[site()], false, true, 0], [[site()], false, false, bend.zaps.length]]))
  expect(added).toHaveLength(3)
  for (const one of added) {
    expect(await scriptState(one.id)).not.toBe('on')
    await dispatch({ type: 'bend', op: 'delete', id: one.id })
  }
})

test('Open in Your Editor: a save to the Bend’s own file is applied to the open page', async () => {
  const bend = await bendNamed('Calm test site')
  await app.evaluate(({ shell }) => {
    ;(globalThis as any).openedOutside = []
    shell.openPath = async (path: string) => ((globalThis as any).openedOutside.push(path), '')
  })
  await dispatch({ type: 'bend', op: 'openOutside', id: bend.id, file: 'style' })
  const [file] = await app.evaluate(() => (globalThis as any).openedOutside as string[])
  expect(file).toBe(join(userData, 'Bends', bend.id, 'style.css'))
  expect(readFileSync(file, 'utf8')).toContain('letter-spacing: 3px')
  writeFileSync(file, 'p { letter-spacing: 7px }')
  await expect.poll(() => styleOf('p', 'letterSpacing')).toBe('7px')
  expect((await bendNamed('Calm test site')).css).toBe('p { letter-spacing: 7px }')

  await dispatch({ type: 'bend', op: 'save', bend: { id: bend.id, script: { code: 'typedHere()', runAt: 'ready', on: true } } })
  writeFileSync(file, 'p { letter-spacing: 9px }')
  await expect.poll(() => styleOf('p', 'letterSpacing')).toBe('9px')
  expect((await bendNamed('Calm test site')).script?.code, 'a script typed here a moment before the other editor saved its styles').toBe('typedHere()')
})

test('the versions of a Bend are kept as it is edited, and it can go back to one', async () => {
  const bend = await bendNamed('Calm test site')
  const versions = () => app.evaluate((_electron, id) => (globalThis as any).arcBrowser.bends.store.versions(id) as number[], bend.id)
  const editAndClose = async (css: string) => {
    await dispatch({ type: 'bend', op: 'edit', id: bend.id, tab: 'code' })
    await dispatch({ type: 'bend', op: 'save', bend: { ...(await bendNamed('Calm test site')), css } })
    await dispatch({ type: 'overlay', mode: { kind: 'none' } })
  }
  await editAndClose('p { letter-spacing: 1px }')
  const [firstVersion] = await versions()
  await editAndClose('p { letter-spacing: 2px }')
  expect((await versions()).length).toBeGreaterThanOrEqual(2)
  await expect.poll(() => styleOf('p', 'letterSpacing')).toBe('2px')
  await dispatch({ type: 'bend', op: 'restore', id: bend.id, version: firstVersion })
  await expect.poll(() => styleOf('p', 'letterSpacing')).toBe('1px')
  expect((await bendNamed('Calm test site')).css).toBe('p { letter-spacing: 1px }')
})

test('a Bend is removed from the Library, and its files go with it', async () => {
  const bend = await bendNamed('Calm test site')
  await dispatch({ type: 'bend', op: 'delete', id: bend.id })
  expect(await bendNamed('Calm test site')).toBeUndefined()
  expect(existsSync(join(userData, 'Bends', bend.id))).toBe(false)
  await expect.poll(() => styleOf('p', 'letterSpacing')).toBe('normal')
})
