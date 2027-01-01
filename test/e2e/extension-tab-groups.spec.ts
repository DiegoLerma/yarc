import { expect, test } from '@playwright/test'
import {
  app,
  base,
  captureNextMenu,
  capturedMenuLabels,
  chooseFromCapturedMenu,
  dispatch,
  extensionDir,
  openTab,
  restart,
  selectInNewWindow,
  sidebar,
  space,
  state,
  toasts,
  useApp
} from './app'

useApp()

async function profileInFront(): Promise<string> {
  const { profileId } = await space()
  await app.evaluate((_electron, id) => void (globalThis as any).arcBrowser.profiles.get(id), profileId)
  return profileId
}

async function wcIdFor(itemId: string): Promise<number> {
  return app.evaluate((_electron, id) => (globalThis as any).arcBrowser.live.get(id)?.wc.id ?? -1, itemId)
}

async function loadExtensionWithLog(
  files: Record<string, unknown>,
  prefix: string,
  profileId?: string
): Promise<{ id: string; message: string }> {
  const targetProfile = profileId ?? (await profileInFront())
  return app.evaluate(
    async (_electron, { profile, dir, wanted }) => {
      const profileSession = (globalThis as any).arcBrowser.profiles.get(profile).session
      const heard = new Promise<string>((resolve) => {
        const listener = (_event: unknown, details: { message: string }) => {
          if (!details.message.startsWith(wanted)) return
          profileSession.serviceWorkers.off('console-message', listener)
          resolve(details.message)
        }
        profileSession.serviceWorkers.on('console-message', listener)
      })
      const { id } = await profileSession.extensions.loadExtension(dir)
      return { id: id as string, message: (await heard).slice(wanted.length) }
    },
    { profile: targetProfile, dir: extensionDir(files), wanted: prefix }
  )
}

async function runInExtension<T = unknown>(permissions: string[], body: string, profileId?: string): Promise<T> {
  const workerScript = `;(async () => { ${body} })().then((result) => console.log('RESULT ' + JSON.stringify(result)), (error) => console.log('RESULT ' + JSON.stringify({ error: error?.message ?? String(error) })))`
  const manifest = {
    manifest_version: 3,
    name: 'tab-groups-e2e',
    version: '1.0',
    permissions,
    background: { service_worker: 'bg.js' }
  }
  const { message } = await loadExtensionWithLog({ 'manifest.json': manifest, 'bg.js': workerScript }, 'RESULT ', profileId)
  return JSON.parse(message) as T
}

test('exposes synchronous tabGroups constants, gates permissions, masks groupId without permission, and rejects unsupported targets', async () => {
  const todayA = await openTab('/tg-a')
  const todayB = await openTab('/tg-b')
  const pinnedItem = await openTab('/tg-pinned')
  await dispatch({ type: 'togglePin', id: pinnedItem })
  const favoriteItem = await openTab('/tg-fav')
  await dispatch({ type: 'addFavorite', id: favoriteItem })
  await dispatch({ type: 'activate', id: todayA })

  const littleInfo = await app.evaluate(async (_electron, url) => {
    const browser = (globalThis as any).arcBrowser
    const little = browser.openLittle(url)
    return { windowId: little.win.id as number, tabId: little.liveTab.wc.id as number }
  }, `${base}/tg-little`)

  const profile1 = await profileInFront()
  await dispatch({ type: 'createSpace', name: 'OtherProfile', color: '#3fa7d6', profileId: 'new', profileName: 'Second' })
  const otherProfileWinId = await app.evaluate(() => (globalThis as any).arcBrowser.window.win.id as number)
  const secondSpaceId = (await space()).id
  // Switch back to the first space in window 1, and open a second window showing the second profile's space.
  const firstSpaceId = (await state()).spaces.find((entry) => entry.profileId === profile1)!.id
  await dispatch({ type: 'switchSpace', id: firstSpaceId })
  const otherProfileWindowId = await app.evaluate((_electron, targetSpaceId) => {
    const browser = (globalThis as any).arcBrowser
    browser.openNewWindow()
    const secondWin = browser.wins[1]
    browser.inWin(secondWin, () => browser.spaces.switchSpace(targetSpaceId))
    return secondWin.main.win.id as number
  }, secondSpaceId)
  expect(otherProfileWindowId).not.toBe(otherProfileWinId)

  const todayAWc = await wcIdFor(todayA)
  const todayBWc = await wcIdFor(todayB)
  const pinnedWc = await wcIdFor(pinnedItem)
  const favWc = await wcIdFor(favoriteItem)

  // Synchronous Color and TAB_GROUP_ID_NONE at top-level SW load (Claude in Chrome pattern).
  const permitted = await runInExtension<{
    syncBlue: string
    syncNone: number
    hasOnMoved: boolean
    groupId: number
    moveError: string
    pinnedError: string
    favError: string
    littleTabError: string
    littleWinError: string
    otherProfileWinError: string
  }>(
    ['tabGroups', 'tabs'],
    `const syncBlue = chrome.tabGroups.Color.BLUE
    const syncNone = chrome.tabGroups.TAB_GROUP_ID_NONE
    const hasOnMoved = typeof chrome.tabGroups.onMoved.addListener === 'function'
    const groupId = await chrome.tabs.group({ tabIds: [${todayAWc}, ${todayBWc}] })
    const errOf = (promise) => promise.then(() => 'unexpected', (err) => err.message)
    return {
      syncBlue,
      syncNone,
      hasOnMoved,
      groupId,
      moveError: await errOf(chrome.tabGroups.move(groupId, { index: 0 })),
      pinnedError: await errOf(chrome.tabs.group({ tabIds: [${pinnedWc}] })),
      favError: await errOf(chrome.tabs.group({ tabIds: [${favWc}] })),
      littleTabError: await errOf(chrome.tabs.group({ tabIds: [${littleInfo.tabId}] })),
      littleWinError: await errOf(chrome.tabs.group({ tabIds: [${todayAWc}], createProperties: { windowId: ${littleInfo.windowId} } })),
      otherProfileWinError: await errOf(chrome.tabs.group({ tabIds: [${todayAWc}], createProperties: { windowId: ${otherProfileWindowId} } }))
    }`,
    profile1
  )

  expect(permitted.syncBlue).toBe('blue')
  expect(permitted.syncNone).toBe(-1)
  expect(permitted.hasOnMoved).toBe(true)
  expect(permitted.groupId).toBeGreaterThan(0)
  expect(permitted.moveError).toContain('not supported')
  expect(permitted.pinnedError).toBe('Grouping is not supported by tabs in this window.')
  expect(permitted.favError).toBe('Grouping is not supported by tabs in this window.')
  expect(permitted.littleTabError).toBe('Grouping is not supported by tabs in this window.')
  expect(permitted.littleWinError).toBe('Grouping is not supported by tabs in this window.')
  expect(permitted.otherProfileWinError).toBe('Grouping is not supported by tabs in this window.')

  // Without tabGroups permission: chrome.tabGroups is undefined, chrome.tabs.group/ungroup exist as functions and reject, and groupId is masked to -1.
  const unpermitted = await runInExtension<{
    hasTabGroups: boolean
    groupType: string
    ungroupType: string
    groupErr: string
    ungroupErr: string
    queriedByRealGroup: number
    tabGroupId: number
  }>(
    ['tabs'],
    `const errOf = (promise) => promise.then(() => 'unexpected', (err) => err.message)
    const queriedByRealGroup = (await chrome.tabs.query({ groupId: ${permitted.groupId} })).length
    const tab = await chrome.tabs.get(${todayAWc})
    return {
      hasTabGroups: typeof chrome.tabGroups !== 'undefined',
      groupType: typeof chrome.tabs.group,
      ungroupType: typeof chrome.tabs.ungroup,
      groupErr: await errOf(chrome.tabs.group({ tabIds: [${todayAWc}] })),
      ungroupErr: await errOf(chrome.tabs.ungroup([${todayAWc}])),
      queriedByRealGroup,
      tabGroupId: tab.groupId
    }`,
    profile1
  )

  expect(unpermitted).toEqual({
    hasTabGroups: false,
    groupType: 'function',
    ungroupType: 'function',
    groupErr: 'The extension needs the "tabGroups" permission.',
    ungroupErr: 'The extension needs the "tabGroups" permission.',
    queriedByRealGroup: 0,
    tabGroupId: -1
  })
})

test('Today group renders collapsible header, inherits opener group, supports Ungroup/Close Group + Undo restoring title and colour, and enforces Today drag rules', async () => {
  const outsideTop = await openTab('/outside-top')
  const tabA = await openTab('/group-a')
  const tabB = await openTab('/group-b')
  const outsideBottom = await openTab('/outside-bottom')

  const wcA = await wcIdFor(tabA)
  const wcB = await wcIdFor(tabB)

  const created = await runInExtension<{
    groupId: number
    updated: { id: number; title: string; color: string; collapsed: boolean; shared: boolean }
    members: number[]
  }>(
    ['tabGroups', 'tabs'],
    `const groupId = await chrome.tabs.group({ tabIds: [${wcA}, ${wcB}] })
    const updated = await chrome.tabGroups.update(groupId, { title: 'Claude', color: 'orange', collapsed: false })
    const members = (await chrome.tabs.query({ groupId })).map((tab) => tab.id).sort((first, second) => first - second)
    return { groupId, updated, members }`
  )

  expect(created.updated).toMatchObject({ id: created.groupId, title: 'Claude', color: 'orange', collapsed: false, shared: false })
  expect(created.members).toEqual([wcA, wcB].sort((first, second) => first - second))

  const ui = await sidebar()
  const groupHeader = ui.locator('.row.tab-group', { hasText: 'Claude' })
  await expect(groupHeader).toBeVisible()
  await expect(groupHeader).toHaveAttribute('data-group-color', 'orange')
  await expect(groupHeader).toHaveAttribute('aria-expanded', 'true')

  // Collapse via header click: active tab stays outside so both members hide and count badge shows 2.
  await dispatch({ type: 'activate', id: outsideTop })
  await groupHeader.click()
  await expect(groupHeader).toHaveAttribute('aria-expanded', 'false')
  await expect(groupHeader.locator('.tab-group-count')).toHaveText('2')
  await expect(ui.locator('.tab-group-children .row')).toHaveCount(0)

  // Expand again via header click.
  await groupHeader.click()
  await expect(groupHeader).toHaveAttribute('aria-expanded', 'true')
  await expect(ui.locator('.tab-group-children .row')).toHaveCount(2)

  // Opener inheritance: duplicating a grouped Today tab and chrome.tabs.create({ openerTabId }) inherit the group.
  await dispatch({ type: 'duplicate', id: tabA })
  await expect.poll(async () => (await space()).today.filter((item) => item.groupId).length).toBe(3)
  const dupItem = (await space()).today.find((item) => item.groupId && item.id !== tabA && item.id !== tabB)!
  await dispatch({ type: 'close', id: dupItem.id })
  await expect.poll(async () => (await space()).today.filter((item) => item.groupId).length).toBe(2)

  const openedViaApi = await runInExtension<{ groupId: number; tabId: number }>(
    ['tabGroups', 'tabs'],
    `const createdTab = await chrome.tabs.create({ url: ${JSON.stringify(`${base}/opener-child`)}, openerTabId: ${wcA}, active: false })
    return { groupId: createdTab.groupId, tabId: createdTab.id }`
  )
  expect(openedViaApi.groupId).toBe(created.groupId)
  const apiChildItem = (await space()).today.find((item) => item.url.endsWith('/opener-child'))!
  await dispatch({ type: 'close', id: apiChildItem.id })
  await expect.poll(async () => (await space()).today.filter((item) => item.groupId).length).toBe(2)

  // Adding a tab situated ABOVE an existing group appends it to the group without jumping the group to index 0.
  const topTab = await openTab('/added-from-top')
  const wcTop = await wcIdFor(topTab)
  await runInExtension(
    ['tabGroups', 'tabs'],
    `await chrome.tabs.group({ groupId: ${created.groupId}, tabIds: [${wcTop}] }); return true`
  )
  const orderAfterAdd = (await space()).today.map((item) => item.url.replace(base, ''))
  expect(orderAfterAdd[0]).toBe('/outside-bottom')
  expect((await space()).today.find((item) => item.id === topTab)?.groupId).toBeTruthy()
  await dispatch({ type: 'close', id: topTab })
  await expect.poll(async () => (await space()).today.filter((item) => item.groupId).length).toBe(2)

  // Real pointer drag onto the left gutter of .tab-group-children keeps an ungrouped tab right below the group, not at the very bottom.
  const groupContainer = ui.locator('.tab-group-children')
  const containerBox = (await groupContainer.boundingBox())!
  const ungroupedRow = ui.locator('.row', { hasText: 'Page outside-bottom' })
  await ungroupedRow.dragTo(groupContainer, { targetPosition: { x: 4, y: Math.round(containerBox.height / 2) } })
  const afterGutterDrop = await space()
  expect(afterGutterDrop.today.find((item) => item.id === outsideBottom)?.groupId).toBeUndefined()
  const gutterGroupEnd = Math.max(
    afterGutterDrop.today.findIndex((item) => item.id === tabA),
    afterGutterDrop.today.findIndex((item) => item.id === tabB)
  )
  expect(afterGutterDrop.today.findIndex((item) => item.id === outsideBottom)).toBe(gutterGroupEnd + 1)
  // Restore outsideBottom back to index 0 via Undo before testing the remaining drag rules.
  await dispatch({ type: 'undo' })

  // Drag rules (Behaviour #4):
  const currentSpace = await space()
  const groupUuid = currentSpace.groups![0].id
  // Order in space.today: outsideBottom (0), group-b (1), group-a (2), outsideTop (3)
  const indexOf = async (id: string) => (await space()).today.findIndex((item) => item.id === id)
  // 1) Reorder inside own group keeps groupId.
  const bIdxBefore = await indexOf(tabB)
  const aIdxBefore = await indexOf(tabA)
  await dispatch({ type: 'move', id: tabB, to: { section: 'today', index: aIdxBefore + 1, groupId: groupUuid } })
  expect((await space()).today.find((item) => item.id === tabB)?.groupId).toBe(groupUuid)
  expect(await indexOf(tabB)).toBeGreaterThan(await indexOf(tabA))
  expect(bIdxBefore).toBeLessThan(aIdxBefore)

  // 2) Dropping an ungrouped tab between the group's rows lands just below the group and stays ungrouped.
  const insideGroupIndex = (await indexOf(tabA)) + 1
  await dispatch({ type: 'move', id: outsideBottom, to: { section: 'today', index: insideGroupIndex, groupId: groupUuid } })
  const afterUngroupedDrop = await space()
  expect(afterUngroupedDrop.today.find((item) => item.id === outsideBottom)?.groupId).toBeUndefined()
  const groupLastIdx = Math.max(await indexOf(tabA), await indexOf(tabB))
  expect(await indexOf(outsideBottom)).toBe(groupLastIdx + 1)

  // 3) Dropping a grouped tab outside its group's rows removes it from the group and does not snap back.
  await dispatch({ type: 'move', id: tabB, to: { section: 'today', index: 0 } })
  const afterDragOut = await space()
  expect(afterDragOut.today[0].id).toBe(tabB)
  expect(afterDragOut.today[0].groupId).toBeUndefined()

  // Put tabB back via Undo so we test menu -> Close Group -> Undo and Ungroup -> Undo with both tabs.
  await dispatch({ type: 'undo' })
  await expect.poll(async () => (await space()).today.filter((item) => item.groupId === groupUuid).length).toBe(2)

  // Context menu has Collapse Group, Ungroup, Close Group.
  await captureNextMenu('groupMenu')
  await groupHeader.click({ button: 'right' })
  const labels = await capturedMenuLabels('groupMenu')
  expect(labels).toEqual(['Collapse Group', 'Ungroup', '', 'Close Group'])

  // Close Group -> group disappears, Undo toast appears, Undo restores title, colour, and member tabs!
  await chooseFromCapturedMenu('groupMenu', 'Close Group')
  await expect(ui.locator('.row.tab-group')).toHaveCount(0)
  expect((await space()).groups).toBeUndefined()
  const closedToast = (await toasts()).locator('.toast', { hasText: 'Group closed' })
  await expect(closedToast).toHaveCount(1)
  await closedToast.getByRole('button', { name: 'Undo' }).click()

  await expect(ui.locator('.row.tab-group', { hasText: 'Claude' })).toHaveAttribute('data-group-color', 'orange')
  const restored = await space()
  expect(restored.groups).toEqual([{ id: groupUuid, title: 'Claude', color: 'orange', collapsed: false }])
  expect(restored.today.filter((item) => item.groupId === groupUuid).map((item) => item.id).sort()).toEqual([tabA, tabB].sort())

  // Ungroup -> tabs stay in Today without group, Undo restores the group!
  await dispatch({ type: 'ungroupTabGroup', id: groupUuid })
  await expect(ui.locator('.row.tab-group')).toHaveCount(0)
  expect((await space()).today.some((item) => item.id === tabA)).toBe(true)
  expect((await space()).today.some((item) => item.id === tabB)).toBe(true)

  await dispatch({ type: 'undo' })
  await expect(ui.locator('.row.tab-group', { hasText: 'Claude' })).toHaveAttribute('data-group-color', 'orange')
  expect((await space()).groups).toEqual([{ id: groupUuid, title: 'Claude', color: 'orange', collapsed: false }])

  // Pinning a grouped tab clears its groupId.
  await dispatch({ type: 'togglePin', id: tabA })
  const afterPin = await space()
  const pinnedNode = afterPin.pinned.find((node) => node.kind === 'tab' && node.id === tabA)
  expect(pinnedNode && 'groupId' in pinnedNode ? pinnedNode.groupId : undefined).toBeUndefined()
  expect(outsideTop).toBeTruthy()
})

test('grouping a tab from another space in the same profile moves it into the group’s space and updates active selection', async () => {
  const space1 = await space()
  const tabInSpace1 = await openTab('/sp1')
  await dispatch({ type: 'createSpace', name: 'Space Two', color: '#3fa7d6', profileId: space1.profileId })
  const space2Id = (await space()).id
  const stayInSpace2 = await openTab('/sp2-stay')
  const activeInSpace2 = await openTab('/sp2-active')

  const wc1 = await wcIdFor(tabInSpace1)
  const wcStay2 = await wcIdFor(stayInSpace2)
  const wcActive2 = await wcIdFor(activeInSpace2)

  // While Space Two is in front with activeInSpace2 active, group activeInSpace2 into Space One.
  const result = await runInExtension<{ groupId: number; activeTabIds: number[] }>(
    ['tabGroups', 'tabs'],
    `const groupId = await chrome.tabs.group({ tabIds: [${wc1}, ${wcActive2}] })
    await chrome.tabGroups.update(groupId, { title: 'Moved', color: 'blue' })
    const activeTabIds = (await chrome.tabs.query({ active: true })).map((tab) => tab.id)
    return { groupId, activeTabIds }`,
    space1.profileId
  )
  expect(result.groupId).toBeGreaterThan(0)

  const after = await state()
  const sp1After = after.spaces.find((entry) => entry.id === space1.id)!
  const sp2After = after.spaces.find((entry) => entry.id === space2Id)!
  expect(sp1After.today.map((item) => item.id)).toContain(activeInSpace2)
  expect(sp2After.today.map((item) => item.id)).not.toContain(activeInSpace2)
  expect(sp2After.activeItemId).toBe(stayInSpace2)
  // Both YARC and chrome.tabs.query({ active: true }) agree on the replacement tab.
  expect(result.activeTabIds).toEqual([wcStay2])
  // Live WebContents stayed alive because both spaces share the same profile.
  expect(await wcIdFor(activeInSpace2)).toBe(wcActive2)

  // Two-window check: moving a tab shown in Window 2 into another space must NOT steal the front Window 1's live tab.
  const win2Tab = await openTab('/sp2-win2')
  const win1FrontTab = await openTab('/sp2-win1-front')
  await selectInNewWindow(win2Tab)
  // Focus Window 1 showing win1FrontTab while Window 2 shows win2Tab.
  await app.evaluate((_electron, frontId) => {
    const browser = (globalThis as any).arcBrowser
    browser.wins[0].main.win.focus()
    browser.inWin(browser.wins[0], () => browser.activate(frontId))
  }, win1FrontTab)
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) => {
        const browser = (globalThis as any).arcBrowser
        return BrowserWindow.getFocusedWindow() === browser.wins[0].main.win && browser.cur === browser.wins[0]
      })
    )
    .toBe(true)
  const wcWin2 = await wcIdFor(win2Tab)
  await runInExtension(
    ['tabGroups', 'tabs'],
    `await chrome.tabs.group({ groupId: ${result.groupId}, tabIds: [${wcWin2}] }); return true`,
    space1.profileId
  )
  const frontPane = await app.evaluate((_electron, frontId) => {
    const browser = (globalThis as any).arcBrowser
    const win0 = browser.wins[0]
    const live = browser.live.get(frontId)
    return {
      shown: win0.main.isShown(live.view) as boolean,
      elsewhere: Boolean(win0.layout.views.find((pane: { id: string; elsewhere?: boolean }) => pane.id === frontId)?.elsewhere)
    }
  }, win1FrontTab)
  expect(frontPane).toEqual({ shown: true, elsewhere: false })
})

test('sleep/wake, restart, multi-window representative windowId, and mixed Split View work cleanly', async () => {
  const groupedItem = await openTab('/persist-grouped')
  const ungroupedItem = await openTab('/persist-ungrouped')
  const wcGrouped = await wcIdFor(groupedItem)

  const initial = await runInExtension<{ groupId: number; windowId: number }>(
    ['tabGroups', 'tabs'],
    `const groupId = await chrome.tabs.group({ tabIds: [${wcGrouped}] })
    const group = await chrome.tabGroups.update(groupId, { title: 'Research', color: 'purple' })
    return { groupId, windowId: group.windowId }`
  )
  expect(initial.groupId).toBeGreaterThan(0)
  expect(initial.windowId).toBeGreaterThan(0)

  // Mixed Split View: split groupedItem with ungroupedItem in one window.
  await dispatch({ type: 'activate', id: groupedItem })
  await dispatch({ type: 'splitWith', id: ungroupedItem })

  const ui = await sidebar()
  // Separate rows (no combined .split-row), both marked .in-split, group membership preserved.
  await expect(ui.locator('.row.split-row')).toHaveCount(0)
  await expect(ui.locator('.row.in-split')).toHaveCount(2)
  const mixedSpace = await space()
  expect(mixedSpace.today.find((item) => item.id === groupedItem)?.groupId).toBeTruthy()
  expect(mixedSpace.today.find((item) => item.id === ungroupedItem)?.groupId).toBeUndefined()

  // Collapsing the group keeps the grouped pane visible while the mixed split is active.
  await ui.locator('.row.tab-group', { hasText: 'Research' }).click()
  await expect(ui.locator('.row.tab-group', { hasText: 'Research' })).toHaveAttribute('aria-expanded', 'false')
  await expect(ui.locator('.tab-group-children .row.in-split')).toHaveCount(1)
  // Expand back and unsplit before sleep test.
  await ui.locator('.row.tab-group', { hasText: 'Research' }).click()
  await dispatch({ type: 'unsplit', id: ungroupedItem })

  // Sleep -> group stays in tabGroups.get even while all members are asleep; wake gets new WebContents.id with same groupId.
  await dispatch({ type: 'activate', id: ungroupedItem })
  const slept = await app.evaluate((_electron, id) => (globalThis as any).arcBrowser.sleepLive(id) as boolean, groupedItem)
  expect(slept).toBe(true)

  const whileAsleep = await runInExtension<{ title: string; liveMembers: number }>(
    ['tabGroups', 'tabs'],
    `const group = await chrome.tabGroups.get(${initial.groupId})
    const liveMembers = (await chrome.tabs.query({ groupId: ${initial.groupId} })).length
    return { title: group.title, liveMembers }`
  )
  expect(whileAsleep).toEqual({ title: 'Research', liveMembers: 0 })

  await dispatch({ type: 'activate', id: groupedItem })
  const wcAfterWake = await wcIdFor(groupedItem)
  expect(wcAfterWake).toBeGreaterThan(0)
  expect(wcAfterWake).not.toBe(wcGrouped)

  const afterWake = await runInExtension<{ tabGroupId: number; liveMembers: number[] }>(
    ['tabGroups', 'tabs'],
    `const tab = await chrome.tabs.get(${wcAfterWake})
    const liveMembers = (await chrome.tabs.query({ groupId: ${initial.groupId} })).map((entry) => entry.id)
    return { tabGroupId: tab.groupId, liveMembers }`
  )
  expect(afterWake).toEqual({ tabGroupId: initial.groupId, liveMembers: [wcAfterWake] })

  // Multi-window: second window shows the same group; focusing it keeps windowId stable; closing first window reassigns windowId.
  await selectInNewWindow(ungroupedItem)
  const secondWindowId = await app.evaluate(() => (globalThis as any).arcBrowser.wins[1].main.win.id as number)
  const afterSecondWindow = await runInExtension<{ windowId: number }>(
    ['tabGroups'],
    `return { windowId: (await chrome.tabGroups.get(${initial.groupId})).windowId }`
  )
  expect(afterSecondWindow.windowId).toBe(initial.windowId)

  await app.evaluate(() => {
    ;(globalThis as any).arcBrowser.wins[0].main.win.close()
  })
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.wins.length)).toBe(1)

  const afterCloseFirst = await runInExtension<{ windowId: number }>(
    ['tabGroups'],
    `return { windowId: (await chrome.tabGroups.get(${initial.groupId})).windowId }`
  )
  expect(afterCloseFirst.windowId).toBe(secondWindowId)

  // Restart: same derived groupId persists across restart, and waking tab reports it immediately.
  await restart()
  await expect.poll(async () => (await space()).groups?.[0]?.title).toBe('Research')
  const restartedSidebar = await sidebar()
  await expect(restartedSidebar.locator('.row.tab-group', { hasText: 'Research' })).toBeVisible()
  await dispatch({ type: 'activate', id: groupedItem })
  const wcAfterRestart = await wcIdFor(groupedItem)

  const afterRestart = await runInExtension<{ group: { id: number; title: string; color: string }; tabGroupId: number }>(
    ['tabGroups', 'tabs'],
    `const group = await chrome.tabGroups.get(${initial.groupId})
    const tab = await chrome.tabs.get(${wcAfterRestart})
    return { group: { id: group.id, title: group.title, color: group.color }, tabGroupId: tab.groupId }`
  )
  expect(afterRestart).toEqual({
    group: { id: initial.groupId, title: 'Research', color: 'purple' },
    tabGroupId: initial.groupId
  })
})
