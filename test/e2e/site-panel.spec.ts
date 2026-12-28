import { expect, test } from '@playwright/test'
import { activeTabId, answerQuestion, app, base, dispatch, inActiveTab, mod, openCommandBar, openTab, otherSite, overlay, overlayKind, pageWithUrl, pressInActiveTab, pressInFocusedView, publicSite, question, restart, selfSignedSite, sidebar, space, state, toasts, useApp } from './app'

useApp()

const panel = async () => (await overlay()).getByRole('dialog', { name: /^About / })
const openPanel = async () => {
  await (await sidebar()).getByRole('button', { name: /^(About This Site|Not Secure)/ }).click()
  await expect(await panel()).toBeVisible()
  return panel()
}
const saysForgotten = async (site: string) => expect((await toasts()).locator('.toast', { hasText: `${site} is forgotten` })).toBeVisible()
const cookiesHere = () =>
  app.evaluate(async () => {
    const { profiles, space: current } = (globalThis as any).arcBrowser
    const cookies = await profiles.get(current.profileId).session.cookies.get({})
    return cookies.map((cookie: { name: string; domain: string }) => `${cookie.name} ${cookie.domain}`).sort() as string[]
  })

test('the lock opens a panel that names the site whole and says whether the connection is private', async () => {
  const lookalike = publicSite('www.paypal.com.secure-account-verification.customer-support.help-centre.shop.test')
  await openTab(`${lookalike}/sign-in`)

  const about = await openPanel()

  await expect(about.locator('b')).toHaveText(new URL(publicSite()).host)
  await expect(about.locator('.host-name')).toHaveText(new URL(lookalike).host)
  expect(await about.locator('.host-name').evaluate((name) => name.scrollWidth <= name.clientWidth)).toBe(true)
  await expect(about).toContainText('Not secure: others on the network can read and change what you see and type')
})

test('an encrypted site is said to be private', async () => {
  await restart({}, ['--ignore-certificate-errors'])
  await openTab(`${selfSignedSite}/pay`)

  await expect(await openPanel()).toContainText('The connection is private')
})

test('a site opened although its certificate is wrong is said to be not secure', async () => {
  await openTab(`${selfSignedSite}/nas`)
  await (await sidebar()).getByRole('button', { name: 'Open Anyway' }).click()
  await expect((await pageWithUrl('/nas')).locator('h1')).toHaveText('nas')

  await expect(await openPanel()).toContainText('Not secure: this site’s certificate isn’t right')
})

test('a page from this computer is said to come from there, without a warning', async () => {
  await openTab('/one')

  await expect(await openPanel()).toContainText('On this computer or your own network')
})

test('its keys and the command bar open the panel with the keyboard in it, and Escape gives the page its keys back', async () => {
  await openTab('/one')
  await pressInActiveTab('S', [mod, 'alt'])
  const about = await panel()
  await expect(about).toBeVisible()
  await expect.poll(() => about.evaluate((element) => element.contains(document.activeElement))).toBe(true)
  await (await overlay()).keyboard.press('Escape')
  await expect.poll(overlayKind).toBe('none')

  const bar = await openCommandBar()
  await bar.getByRole('combobox').fill('about this site')
  await bar.getByText('About This Site', { exact: true }).click()

  await expect(about).toBeVisible()
})

test('Forget asks first, then takes the site’s cookies and what the page saved, and leaves every other site alone', async () => {
  await openTab('/shop')
  await inActiveTab(`document.cookie = 'theirs=1; max-age=9999'; localStorage.setItem('login', 'theirs')`)
  await openTab(`${otherSite()}/shop`)
  await inActiveTab(`document.cookie = 'visit=1'; document.cookie = 'member=1; max-age=9999'; localStorage.setItem('login', 'yes')`)
  await expect.poll(cookiesHere).toEqual(['member localhost', 'theirs 127.0.0.1', 'visit localhost'])
  const about = await openPanel()
  await expect(about).toContainText('2 cookies')

  await about.getByRole('button', { name: 'Forget…' }).click()
  await expect(await question()).toContainText('Forget localhost?')
  await answerQuestion('Cancel')
  expect(await cookiesHere()).toHaveLength(3)

  await about.getByRole('button', { name: 'Forget…' }).click()
  await answerQuestion('Forget')

  await saysForgotten('localhost')
  expect(await cookiesHere()).toEqual(['theirs 127.0.0.1'])
  await expect.poll(() => inActiveTab(`localStorage.getItem('login') ?? 'gone'`)).toBe('gone')
  await openTab('/shop')
  expect(await inActiveTab(`localStorage.getItem('login')`)).toBe('theirs')

  await restart()
  await expect.poll(cookiesHere, 'a cookie kept for this visit only isn’t brought back').toEqual(['theirs 127.0.0.1'])
})

test('Forget takes the cookies of every name under the site, which is what a sign-in uses', async () => {
  await openTab(`${publicSite('pay.shop.test')}/basket`)
  await inActiveTab(`document.cookie = 'account=1; domain=shop.test'; document.cookie = 'basket=1'`)
  await openTab(`${publicSite('help.shop.test')}/faq`)
  await inActiveTab(`document.cookie = 'chat=1'`)
  const about = await openPanel()
  await expect(about).toContainText('3 cookies')

  await about.getByRole('button', { name: 'Forget…' }).click()
  await expect(await question()).toContainText('signed out of everything on shop.test')
  await answerQuestion('Forget')

  await expect.poll(cookiesHere).toEqual([])
})

test('Forget takes what a page saves while it is being closed, and opens a page again that asks before it is left', async () => {
  await openTab(`${otherSite()}/start`)
  await openTab(`${otherSite()}/writing`)
  const note = (await pageWithUrl('/writing')).getByLabel('Note')
  await note.pressSequentially('half a letter')
  await pressInActiveTab('A', [])
  await inActiveTab(`addEventListener('beforeunload', (event) => event.preventDefault()); addEventListener('pagehide', () => localStorage.setItem('login', 'saved on leaving')); void 0`)
  const about = await openPanel()

  await about.getByRole('button', { name: 'Forget…' }).click()
  await expect(await question()).toContainText('what you typed there is lost')
  await answerQuestion('Forget')

  await saysForgotten('localhost')
  await expect.poll(() => inActiveTab(`document.querySelector('textarea')?.value`)).toBe('')
  expect(await inActiveTab(`localStorage.getItem('login')`)).toBeNull()
})

test('a page closed while you were writing in it comes back as it was, but not once its site is forgotten in that profile', async () => {
  const home = await space()
  const closeWhileWriting = async (path: string) => {
    const id = await openTab(`${otherSite()}${path}`)
    const page = await pageWithUrl(path)
    await page.getByLabel('Search').fill('the right word')
    await page.getByLabel('Reply').pressSequentially('half a letter')
    await pressInActiveTab('A', [])
    await inActiveTab(`setInterval(() => localStorage.setItem('login', 'saved again')); addEventListener('pagehide', () => localStorage.setItem('login', 'saved on leaving')); void 0`)
    await dispatch({ type: 'close', id })
    await expect((await toasts()).locator('.toast', { hasText: 'Closed a page you were writing in' })).toBeVisible()
  }
  const written = () => inActiveTab(`document.querySelector('[aria-label="Reply"]')?.textContent`)
  await dispatch({ type: 'createSpace', name: 'Work', color: '#7c6cf2', profileId: 'new' })
  await closeWhileWriting('/writing-at-work')
  await dispatch({ type: 'switchSpace', id: home.id })
  await openTab(`${otherSite()}/shop`)
  await closeWhileWriting('/writing-at-home')
  const about = await openPanel()

  await about.getByRole('button', { name: 'Forget…' }).click()
  await expect(await question()).toContainText('what you typed there or in a tab you just closed is lost')
  await answerQuestion('Cancel')
  await dispatch({ type: 'reopenClosed' })
  await expect.poll(written).toBe('half a letter')
  await dispatch({ type: 'close', id: await activeTabId() })
  await openPanel()
  await about.getByRole('button', { name: 'Forget…' }).click()
  await answerQuestion('Forget')

  await saysForgotten('localhost')
  await dispatch({ type: 'reopenClosed' })
  await expect.poll(written).toBe('')
  expect(await inActiveTab(`document.querySelector('[aria-label="Search"]').value`)).toBe('')
  expect(await inActiveTab(`localStorage.getItem('login')`)).toBeNull()
  await dispatch({ type: 'reopenClosed' })
  await expect.poll(written).toBe('half a letter')
})

test('a page that came from a form opens again after Forget', async () => {
  await openTab(`${otherSite()}/form`)
  await inActiveTab(`document.body.insertAdjacentHTML('beforeend', '<form method="post" action="/ordered"></form>'); document.querySelector('form').submit()`)
  await expect((await pageWithUrl('/ordered')).locator('h1')).toHaveText('ordered')
  const about = await openPanel()

  await about.getByRole('button', { name: 'Forget…' }).click()
  await answerQuestion('Forget')

  await saysForgotten('localhost')
  await expect.poll(() => inActiveTab(`document.querySelector('h1')?.textContent`)).toBe('ordered')
})

test('Forget on www. takes what the name without it saved too, encrypted or not', async () => {
  const saved = () => inActiveTab(`localStorage.getItem('login')`)
  const plain = await openTab(`${publicSite()}/basket`)
  await inActiveTab(`localStorage.setItem('login', 'yes')`)
  await openTab(`${publicSite('www.shop.test')}/basket`)
  await inActiveTab(`localStorage.setItem('login', 'yes')`)
  const about = await openPanel()

  await about.getByRole('button', { name: 'Forget…' }).click()
  await answerQuestion('Forget')

  await saysForgotten('shop.test')
  await expect.poll(saved).toBeNull()
  await dispatch({ type: 'activate', id: plain })
  await expect.poll(saved).toBeNull()
})

test('another site’s page that shows the forgotten site inside it loads again, instead of keeping a hole', async () => {
  const forgotten = await openTab(`${otherSite()}/one`)
  const around = await openTab('/comments-of-another-site')
  await dispatch({ type: 'activate', id: forgotten })
  const about = await openPanel()

  await about.getByRole('button', { name: 'Forget…' }).click()
  await answerQuestion('Forget')

  await saysForgotten('localhost')
  const framesThere = () => app.evaluate((_electron, id) => (globalThis as any).arcBrowser.live.get(id).wc.mainFrame.frames.map((frame: any) => (frame.isDestroyed() ? 'gone' : frame.url)) as string[], around)
  await expect.poll(framesThere).toEqual([`${otherSite()}/writing`])
})

const inTab = <T>(id: string, code: string) => app.evaluate((_electron, [tabId, source]) => (globalThis as any).arcBrowser.live.get(tabId).wc.executeJavaScript(source) as Promise<T>, [id, code] as const)
const isSilent = (id: string) => app.evaluate((_electron, tabId) => (globalThis as any).arcBrowser.live.get(tabId).wc.isAudioMuted() as boolean, id)
const forgetFromAnotherTab = async () => {
  await openTab(`${otherSite()}/shop`)
  await (await openPanel()).getByRole('button', { name: 'Forget…' }).click()
  await answerQuestion('Forget')
  await saysForgotten('localhost')
}

test('a video you paused in another tab waits in silence after Forget, and plays once you look at its tab', async () => {
  const clip = await openTab(`${otherSite()}/clip`)
  const whatClipDid = () => inTab<string[]>(clip, 'happened')
  await expect.poll(whatClipDid).toEqual(['play'])
  await inTab(clip, `video.pause(); happened.push('paused by hand')`)

  await forgetFromAnotherTab()

  await expect.poll(whatClipDid).toEqual(['play', 'pause'])
  expect(await isSilent(clip)).toBe(true)
  expect((await state()).live[clip]).toMatchObject({ audible: false, muted: false })
  await dispatch({ type: 'activate', id: clip })
  await expect.poll(whatClipDid).toEqual(['play', 'pause', 'play'])
  expect(await isSilent(clip)).toBe(false)
})

test('a tab you muted is still muted when you look at it after Forget', async () => {
  const clip = await openTab(`${otherSite()}/clip`)
  await dispatch({ type: 'mute', id: clip })
  await forgetFromAnotherTab()

  await dispatch({ type: 'activate', id: clip })

  expect((await state()).live[clip].muted).toBe(true)
  expect(await isSilent(clip)).toBe(true)
})

test('the card of a sound that plays on in another tab goes when Forget ends the sound', async () => {
  const sound = await openTab(`${otherSite()}/sound`)
  await inTab(sound, `document.querySelector('audio').play()`)
  await openTab('/one')
  const card = (await sidebar()).locator('.media-card')
  await expect(card).toHaveCount(1)

  await forgetFromAnotherTab()

  await expect(card).toHaveCount(0)
})

test('what the site was allowed shows in the panel and can be changed there', async () => {
  await openTab('/one')
  const { profileId } = await space()
  const setting = () => app.evaluate((_electron, [id, origin]) => (globalThis as any).arcBrowser.profiles.decisions(id).answer(origin, 'media:video') as boolean | undefined, [profileId, base] as const)
  await dispatch({ type: 'sitePermission', profileId, origin: base, key: 'media:video', setting: 'allow' })
  await dispatch({ type: 'sitePermission', profileId, origin: 'https://other.example', key: 'geolocation', setting: 'allow' })

  const about = await openPanel()

  const camera = about.getByRole('combobox', { name: 'Camera on this site' })
  await expect(camera).toHaveValue('allow')
  await expect(about.getByRole('combobox')).toHaveCount(1)
  await camera.selectOption('Block')
  await expect.poll(setting).toBe(false)
  await camera.selectOption('Ask')
  await expect.poll(setting).toBeUndefined()
  await expect(camera).toHaveValue('reset')

  await about.getByRole('button', { name: 'All Site Permissions' }).click()
  await expect((await overlay()).getByRole('dialog', { name: 'Settings' })).toContainText('What you told sites')
})

test('the switch in the panel allows ads on the site, and the panel stays to say so', async () => {
  const id = await openTab('/one')
  const about = await openPanel()
  const blocks = about.getByRole('switch', { name: 'Block ads and trackers on this site' })
  await expect(blocks).toBeChecked()

  await blocks.click()

  await expect(about).toContainText('Allowed on this site')
  expect((await state()).live[id].shielded).toBe(false)
})

test('the panel zooms the page, and shows what it is at', async () => {
  await openTab('/one')
  const about = await openPanel()

  await about.getByRole('button', { name: /^Zoom In/ }).click()

  await expect(about.getByText('110%')).toBeVisible()
  await about.getByText('110%').click()
  await expect(about.getByText('100%')).toBeVisible()
})

test('the keys on the panel’s own buttons work while it is open', async () => {
  await openTab('/news')
  const about = await openPanel()

  await pressInFocusedView('=', [mod])
  await expect(about.getByText('110%')).toBeVisible()
  await pressInFocusedView('R', [mod])

  await expect((await pageWithUrl('/news')).locator('h1')).toHaveText('edition 2')
  await expect(about).toBeVisible()
})

test('what was blocked unfolds under its row, and the switch stays where it is', async () => {
  await expect.poll(() => app.evaluate(() => !!(globalThis as any).arcBrowser.adblock.engine)).toBe(true)
  await openTab('/one')
  await inActiveTab(`new Promise((ended) => { const ad = new Image(); ad.onerror = ended; ad.src = 'https://securepubads.g.doubleclick.net/tag/js/gpt.js' })`)
  const about = await openPanel()
  const blocks = about.getByRole('switch', { name: 'Block ads and trackers on this site' })
  const before = await blocks.boundingBox()

  await about.getByRole('button', { name: '1 blocked on this page' }).click()

  await expect(about.getByText('doubleclick.net')).toBeVisible()
  expect(await blocks.boundingBox()).toEqual(before)
})

test('a page still on its way isn’t said to come from anywhere yet', async () => {
  await dispatch({ type: 'open', url: `${publicSite()}/never-loads`, where: 'tab' })

  await expect(await openPanel()).toContainText('This page isn’t here yet')
})

test('the panel closes when you go to another tab', async () => {
  const first = await openTab('/one')
  await openTab(`${otherSite()}/two`)
  await openPanel()

  await dispatch({ type: 'activate', id: first })

  await expect.poll(overlayKind).toBe('none')
})

test('the panel closes when its page goes to another site', async () => {
  await openTab('/one')
  await openPanel()

  await inActiveTab(`void setTimeout(() => location.assign('${otherSite()}/two'))`)

  await expect.poll(overlayKind).toBe('none')
})
