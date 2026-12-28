import { expect, test } from '@playwright/test'
import { activeTabId, app, inActiveTab, openTab, pageWithUrl, sidebar, state, useApp } from './app'

useApp()

const say = (song: { title: string; artist?: string; artwork?: string }) =>
  `navigator.mediaSession.metadata = new MediaMetadata(${JSON.stringify({ title: song.title, artist: song.artist, artwork: song.artwork ? [{ src: song.artwork, sizes: '96x96' }] : [] })}); 0`

/** A tab whose sound plays on, left for another one. */
async function leaveSound(said?: Parameters<typeof say>[0]): Promise<string> {
  const id = await openTab('/sound')
  await inActiveTab("document.querySelector('audio').play()")
  await expect.poll(async () => (await state()).live[id].playing).toBe(true)
  if (said) await inActiveTab(say(said))
  await openTab('/one')
  return id
}

const card = async () => (await sidebar()).locator('.media-card')
const inTab = (id: string, code: string) => app.evaluate((_electron, [tabId, source]) => (globalThis as any).arcBrowser.live.get(tabId).wc.executeJavaScript(source), [id, code] as const)

test('a media card shows the song, who plays it and its picture, as the site tells the system', async () => {
  const id = await leaveSound({ title: 'Low Water', artist: 'Nora Vell', artwork: '/artwork.png' })

  const song = (await sidebar()).getByRole('group', { name: 'Low Water' })
  await expect(song.locator('.media-card-words')).toHaveText('Low WaterNora Vell')
  await expect(song.locator('.media-card-cover')).toHaveAttribute('src', /^data:image\/png;base64,/)
  await song.getByRole('button', { name: 'Back to Tab: Low Water Nora Vell' }).click()

  await expect.poll(activeTabId).toBe(id)
})

test('a media card has the page’s title and icon when the site names no song', async () => {
  await leaveSound()

  await expect((await card()).locator('.media-card-words')).toHaveText('Sound')
  await expect((await card()).locator('.media-card-cover')).toHaveCount(0)
})

test('a media card goes on to the next song, also when nothing else about the page changes', async () => {
  const id = await leaveSound({ title: 'Low Water', artist: 'Nora Vell', artwork: '/artwork.png' })
  const words = (await card()).locator('.media-card-words')
  await expect(words).toHaveText('Low WaterNora Vell')

  await inTab(id, say({ title: 'Harbour Lights' }))

  await expect(words).toHaveText('Harbour Lights')
  await expect((await card()).locator('.media-card-cover')).toHaveCount(0)
})

test('a media card keeps its picture when the next song has the same one', async () => {
  const id = await leaveSound({ title: 'Low Water', artwork: '/artwork.png' })
  const cover = (await card()).locator('.media-card-cover')
  await expect(cover).toBeVisible()
  await app.evaluate((_electron, tabId) => {
    ;(globalThis as any).arcBrowser.live.get(tabId).session.fetch = () => new Promise(() => {})
  }, id)

  await inTab(id, say({ title: 'Harbour Lights', artwork: '/artwork.png' }))

  await expect((await card()).locator('.media-card-words')).toHaveText('Harbour Lights')
  await expect(cover).toBeVisible()
})

test('the picture of a video’s song is asked for once the video has a card, not while it floats', async () => {
  const id = await openTab('/clip')
  await expect.poll(async () => (await state()).live[id].playing).toBe(true)
  await inActiveTab(say({ title: 'Low Water', artwork: '/artwork.png' }))
  await app.evaluate((_electron, tabId) => {
    ;(globalThis as any).picturesAsked = 0
    ;(globalThis as any).arcBrowser.live.get(tabId).session.fetch = async (address: string) => {
      if (address.endsWith('/artwork.png')) (globalThis as any).picturesAsked++
      return new Response()
    }
  }, id)
  const picturesAsked = () => app.evaluate(() => (globalThis as any).picturesAsked as number)
  await openTab('/one')
  await expect.poll(async () => (await state()).media.floating).toBe(id)
  expect(await picturesAsked()).toBe(0)

  await (await pageWithUrl('float.html')).getByRole('button', { name: 'Keep Playing in the Sidebar' }).click()

  await expect((await card()).locator('.media-card-words')).toHaveText('Low Water')
  await expect.poll(picturesAsked).toBe(1)
})

test('a media card doesn’t wait for a picture that is slow to come', async () => {
  await leaveSound({ title: 'Low Water', artwork: '/never-loads' })

  await expect((await card()).locator('.media-card-words')).toHaveText('Low Water')
  await expect((await card()).locator('.fav-img, .letter')).toBeVisible()
})

test('a song’s name is only ever text in the card, cut to a length', async () => {
  await leaveSound({ title: `<img src=x>${'long '.repeat(100)}` })

  const name = await (await card()).locator('.media-card-words').innerText()
  expect(name).toMatch(/^<img src=x>long long/)
  expect(name.length).toBeLessThanOrEqual(200)
})

test('a paused song keeps its card, whose buttons play it again, mute it and close the card', async () => {
  const id = await leaveSound({ title: 'Low Water' })
  const song = await card()

  await song.getByRole('button', { name: 'Pause', exact: true }).click()
  await song.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(async () => (await state()).live[id].playing).toBe(true)
  await song.getByRole('button', { name: 'Mute Tab' }).click()
  await expect.poll(async () => (await state()).live[id].muted).toBe(true)
  await song.getByRole('button', { name: 'Close (pauses it)' }).click()

  await expect(song).toHaveCount(0)
  await expect.poll(async () => (await state()).live[id].playing).toBe(false)
})
