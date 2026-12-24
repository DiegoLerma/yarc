import { expect, test, type Locator } from '@playwright/test'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { app, base, closeOverlay, dispatch, openTab, overlay, pageWithUrl, restart, space, state, useApp, userData } from './app'

useApp()

async function historyRows(): Promise<Locator> {
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'history' } })
  return (await overlay()).getByRole('tabpanel', { name: 'History' }).getByRole('link')
}

const hasLoaded = (id: string) => expect.poll(async () => (await state()).live[id]?.loading).toBe(false)

test('a page opened again keeps its name in History, in the same tab and in a pinned tab that was closed', async () => {
  const id = await openTab('/one')

  await dispatch({ type: 'open', url: `${base}/one`, where: 'current' })
  await hasLoaded(id)

  await expect(await historyRows()).toHaveText([/Page one.*2 visits/])
  await closeOverlay()

  await dispatch({ type: 'togglePin', id })
  await dispatch({ type: 'close', id })
  await dispatch({ type: 'activate', id })
  await hasLoaded(id)

  await expect(await historyRows()).toHaveText([/Page one.*3 visits/])
})

test('a page seen only in Peek is in History under its own name', async () => {
  await app.evaluate((_electron, [profileId, url]) => (globalThis as any).arcBrowser.openPeek(profileId, url), [(await space()).profileId, `${base}/peeked`] as const)
  await expect((await pageWithUrl('/peeked')).locator('h1')).toHaveText('peeked')

  await expect(await historyRows()).toHaveText([/Page peeked/])
})

test('a page that had lost its name in History gets it back when its tab from before a restart is opened', async () => {
  await openTab('/one')
  const { profileId } = await space()
  await app.close()
  const asAnOlderYarcLeftIt = new DatabaseSync(join(userData, 'Profiles', profileId, 'history.sqlite'))
  asAnOlderYarcLeftIt.prepare('UPDATE urls SET title = ?').run(`${base}/one`.replace('http://', ''))
  asAnOlderYarcLeftIt.close()

  await restart()
  await hasLoaded((await space()).activeItemId!)

  await expect(await historyRows()).toHaveText([/Page one/])
})
