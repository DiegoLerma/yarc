import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import type { Extension, WebContents } from 'electron'
import { ExtensionAccess, type Manifest } from '../../src/main/net/extension-access.ts'
import { ExtensionGrants, type Grant } from '../../src/main/net/extension-grants.ts'
import { ExtensionGuard } from '../../src/main/net/extension-guard.ts'
import { ExtensionPermissions, onlyUnasked, wantsInWords } from '../../src/main/net/extension-permissions.ts'

const ID = 'abcdefghijklmnopabcdefghijklmnop'
const OTHER_ID = 'ponmlkjihgfedcbaponmlkjihgfedcba'
const BANK = 'https://bank.test/account'
const NEWS = 'https://news.test/'
const TAB = 7

/** One extension with this manifest, and a user who answers its questions. */
function install(manifest: Manifest, { answer = true, file = join(mkdtempSync(join(tmpdir(), 'yarc-grants-')), 'grants.json') } = {}) {
  const user = { answer, clicked: false, isAsked: false }
  const asked: string[][] = []
  const told: string[] = []
  const access = new ExtensionAccess(new ExtensionGrants(file), (id) => (id === ID ? { manifest_version: 3, ...manifest } : undefined))
  const permissions = new ExtensionPermissions(access, {
    spendGesture: () => {
      const { clicked } = user
      user.clicked = false
      return clicked
    },
    ask: async (_extension, wants) => {
      asked.push(wants)
      return user.answer
    },
    changed: (_id, event) => void told.push(event)
  })
  const guard = new ExtensionGuard(access, permissions, { fromUi: () => false, tabAddress: (tabId) => (tabId === TAB ? BANK : undefined), questionIsOpen: () => user.isAsked })
  const extension = { id: ID, name: 'Test', url: `chrome-extension://${ID}/` } as Extension
  const call = (api: string, details?: unknown, result?: unknown) => guard.call(extension, api, [details], () => result)
  return { access, guard, call, user, asked, told, file }
}

const tab = (url: string, more = {}) => ({ id: TAB, windowId: 1, mutedInfo: { muted: false }, active: true, url, title: 'Title', favIconUrl: `${url}icon.png`, ...more })
const cookie = (domain: string, secure = true) => ({ name: 'session', value: 'secret', domain, secure })

function pageAt(url: string) {
  const page = { url, leave: () => {} }
  const wc = {
    id: TAB,
    isDestroyed: () => false,
    getURL: () => page.url,
    on: (_event: string, listener: () => void) => (page.leave = listener),
    once: () => {}
  }
  return { page, wc: wc as unknown as WebContents }
}

describe('which sites an extension reaches', () => {
  test('the hosts its manifest lists, and not the pages its content scripts run on', () => {
    const { access } = install({ host_permissions: ['https://bank.test/*'], content_scripts: [{ matches: ['<all_urls>'], js: ['page.js'] }] })
    assert.ok(access.reaches(ID, BANK))
    assert.ok(!access.reaches(ID, NEWS))
    assert.ok(!access.reaches(OTHER_ID, BANK))
  })

  test('an older manifest lists its hosts among its permissions; a newer one can’t', () => {
    assert.ok(install({ manifest_version: 2, permissions: ['https://bank.test/*'] }).access.reaches(ID, BANK))
    assert.ok(!install({ manifest_version: 3, permissions: ['https://bank.test/*'] }).access.reaches(ID, BANK))
  })

  test('what the user allowed before counts only while the manifest still lists it as optional', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'yarc-grants-')), 'grants.json')
    writeFileSync(file, JSON.stringify({ [ID]: { origins: ['https://bank.test/*'], permissions: ['tabs', 'debugger'] } }))
    const listed = install({ optional_permissions: ['tabs', 'debugger'], optional_host_permissions: ['*://*/*'] }, { file }).access
    assert.ok(listed.reaches(ID, BANK) && listed.has(ID, 'tabs'))
    assert.ok(!listed.has(ID, 'debugger'), 'never optional')
    const unlisted = install({}, { file }).access
    assert.ok(!unlisted.reaches(ID, BANK) && !unlisted.has(ID, 'tabs'))
  })
})

test('from an older profile only what needs no question counts, and nothing once an answer was saved', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'yarc-grants-')), 'grants.json')
  const before = onlyUnasked({ [ID]: { permissions: ['contextMenus', 'tabs', 'nativeMessaging', 'privacy', 'cookies'], origins: ['<all_urls>'] } })
  const grants = new ExtensionGrants(file, before)
  assert.deepEqual(grants.get(ID), { permissions: ['contextMenus'], origins: [] })
  grants.set(ID, { permissions: [], origins: [] })
  assert.deepEqual(new ExtensionGrants(file, before).get(ID), { permissions: [], origins: [] })
  writeFileSync(file, 'damaged')
  assert.deepEqual(new ExtensionGrants(file, before).get(ID), { permissions: [], origins: [] })
})

describe('what an extension sees of tabs', () => {
  test('without the right to see a page it still gets the tab, but not the address, title and icon', async () => {
    const { call } = install({})
    const [seen] = (await call('tabs.query', {}, [tab(NEWS)])) as object[]
    assert.deepEqual(seen, { id: TAB, windowId: 1, mutedInfo: { muted: false }, active: true })
    const window = (await call('windows.get', 1, { id: 1, tabs: [tab(NEWS)] })) as { tabs: object[] }
    assert.ok(!('url' in window.tabs[0]))
  })

  test('“tabs” shows every tab; a host shows the tabs on that host; its own pages are always its own', async () => {
    const all = [tab(BANK), tab(NEWS), tab(`chrome-extension://${ID}/options.html`), tab(`chrome-extension://${OTHER_ID}/options.html`)]
    const seen = async (manifest: Manifest) => ((await install(manifest).call('tabs.query', {}, all)) as { url?: string }[]).map((entry) => !!entry.url)
    assert.deepEqual(await seen({ permissions: ['tabs'] }), [true, true, true, true])
    assert.deepEqual(await seen({ host_permissions: ['https://bank.test/*'] }), [true, false, true, false])
    assert.deepEqual(await seen({ permissions: ['activeTab'] }), [false, false, true, false])
  })

  test('using the extension on a tab shows it that tab, until the tab goes to another page', () => {
    const { access } = install({ permissions: ['activeTab'] })
    const { page, wc } = pageAt(BANK)
    access.grantActiveTab(ID, wc)
    assert.ok(access.seesTab(ID, TAB, BANK))
    assert.ok(!access.seesTab(ID, TAB + 1, BANK))
    page.leave()
    assert.ok(!access.seesTab(ID, TAB, BANK))
  })

  test('using an extension that didn’t ask for that shows it nothing', () => {
    const { access } = install({})
    access.grantActiveTab(ID, pageAt(BANK).wc)
    assert.ok(!access.seesTab(ID, TAB, BANK))
  })

  test('a change of a tab it can’t see tells it the state, not the page', () => {
    const { guard } = install({})
    const [tabId, changes, details] = guard.event(ID, 'tabs.onUpdated', [TAB, { status: 'loading', url: NEWS, title: 'News' }, tab(NEWS)])!
    assert.equal(tabId, TAB)
    assert.deepEqual(changes, { status: 'loading' })
    assert.ok(!('url' in (details as object)))
  })

  test('without tabGroups permission, groupId is masked to -1 and group-only updates stay hidden', async () => {
    const groupedTab = tab(NEWS, { groupId: 42 })
    const unpermitted = install({ permissions: ['tabs'] })
    const [masked] = (await unpermitted.call('tabs.query', {}, [groupedTab])) as Array<{ groupId?: number }>
    assert.equal(masked.groupId, -1)
    assert.deepEqual(await unpermitted.call('tabs.query', { groupId: 42 }, [groupedTab]), [])
    const queryUnassigned = { groupId: -1 }
    const [ungroupedView] = (await unpermitted.call('tabs.query', queryUnassigned, [groupedTab])) as Array<{ groupId?: number }>
    assert.equal(ungroupedView.groupId, -1)
    assert.equal('groupId' in queryUnassigned, false)
    assert.equal(unpermitted.guard.event(ID, 'tabs.onUpdated', [TAB, { groupId: 42 }, groupedTab]), undefined)
    const [, mixedChanges, mixedDetails] = unpermitted.guard.event(ID, 'tabs.onUpdated', [TAB, { status: 'complete', groupId: 42 }, groupedTab])!
    assert.deepEqual(mixedChanges, { status: 'complete' })
    assert.equal((mixedDetails as { groupId?: number }).groupId, -1)

    const permitted = install({ permissions: ['tabs', 'tabGroups'] })
    const [visible] = (await permitted.call('tabs.query', { groupId: 42 }, [groupedTab])) as Array<{ groupId?: number }>
    assert.equal(visible.groupId, 42)
    const [, permittedChanges, permittedDetails] = permitted.guard.event(ID, 'tabs.onUpdated', [TAB, { groupId: 42 }, groupedTab])!
    assert.deepEqual(permittedChanges, { groupId: 42 })
    assert.equal((permittedDetails as { groupId?: number }).groupId, 42)
  })
})

describe('cookies', () => {
  test('need the permission', async () => {
    const { call, guard } = install({ host_permissions: ['<all_urls>'] })
    await assert.rejects(call('cookies.getAll', {}, [cookie('bank.test')]), /"cookies" permission/)
    assert.equal(guard.event(ID, 'cookies.onChanged', [{ cookie: cookie('bank.test') }]), undefined)
  })

  test('an extension gets those of the sites it reaches', async () => {
    const { call, guard } = install({ permissions: ['cookies'], host_permissions: ['https://bank.test/*'] })
    const cookies = [cookie('bank.test'), cookie('.bank.test'), cookie('bank.test', false), cookie('www.bank.test'), cookie('news.test')]
    assert.deepEqual(await call('cookies.getAll', {}, cookies), cookies.slice(0, 2))
    assert.ok(guard.event(ID, 'cookies.onChanged', [{ cookie: cookie('bank.test') }]))
    assert.equal(guard.event(ID, 'cookies.onChanged', [{ cookie: cookie('news.test') }]), undefined)
  })

  test('one cookie is read, set and removed only on a site it reaches', async () => {
    const { call } = install({ permissions: ['cookies'], host_permissions: ['https://bank.test/*'] })
    for (const api of ['cookies.get', 'cookies.set', 'cookies.remove']) {
      assert.equal(await call(api, { url: BANK, name: 'session' }, 'done'), 'done')
      await assert.rejects(call(api, { url: NEWS, name: 'session' }), /No host permissions/)
      await assert.rejects(call(api, { name: 'session' }), /Invalid url/)
    }
    assert.deepEqual(await call('cookies.getAll', { url: NEWS }, [cookie('news.test')]), [])
  })
})

describe('the other APIs', () => {
  test('those with a permission need it, also when it was granted later', async () => {
    const needed = { 'contextMenus.create': 'contextMenus', 'notifications.create': 'notifications', 'webNavigation.getAllFrames': 'webNavigation', 'runtime.sendNativeMessage': 'nativeMessaging' }
    for (const [api, permission] of Object.entries(needed)) {
      await assert.rejects(install({}).call(api), new RegExp(`"${permission}" permission`))
      await install({ permissions: [permission] }).call(api)
      const { call, user } = install({ optional_permissions: [permission] })
      user.clicked = true
      assert.equal(await call('permissions.request', { permissions: [permission] }), true)
      await call(api)
    }
  })

  test('an event is only sent to extensions with its permission', () => {
    assert.equal(install({}).guard.event(ID, 'webNavigation.onCommitted', [{ url: NEWS }]), undefined)
    assert.ok(install({ permissions: ['webNavigation'] }).guard.event(ID, 'webNavigation.onCommitted', [{ url: NEWS }]))
  })

  test('a style is added only to a page it reaches', async () => {
    const insert = (manifest: Manifest, tabId = TAB) => {
      const { guard } = install(manifest)
      return guard.call({ id: ID } as Extension, 'tabs.insertCSS', [tabId, { code: 'body {}' }], () => 'added')
    }
    assert.equal(await insert({ host_permissions: ['https://bank.test/*'] }), 'added')
    await assert.rejects(insert({ permissions: ['tabs'] }), /Cannot access contents/)
    await assert.rejects(insert({ host_permissions: ['<all_urls>'] }, TAB + 1), /No tab with id/)
  })

  test('an extension opens web pages and its own pages, and no file or page of the browser, however it is written', async () => {
    const { call } = install({ permissions: ['tabs'], host_permissions: ['<all_urls>'] })
    const files = ['file:///C:/notes.txt', ' FILE:///etc/hosts', 'C:\\notes.txt', 'c:/notes.txt', 'view-source:file:///etc/hosts', 'view-source: view-source: File:///etc/hosts', 'view-source:C:\\notes.txt', 'view-source:\\\\server\\notes.txt']
    for (const url of [...files, 'devtools://devtools/bundled/inspector.html', 'view-source:chrome://gpu', 'yarc://ui/index.html', 'https://']) {
      await assert.rejects(call('tabs.create', { url }), /can't open/, url)
      await assert.rejects(call('windows.create', { url: [NEWS, url] }), /can't open/, url)
    }
    for (const url of [NEWS, 'options.html', '/options.html#look', `view-source:${NEWS}`, 'about:blank', 'data:text/html,hi', `blob:chrome-extension://${ID}/1`, undefined]) {
      assert.equal(await call('tabs.create', { url }, 'opened'), 'opened', url)
    }
  })

  test('a message counts as an extension’s only when it comes from that extension', () => {
    const { guard } = install({})
    type Event = Parameters<typeof guard.speaksFor>[0]
    const page = (origin: string) => ({ type: 'frame', senderFrame: { origin } }) as unknown as Event
    const worker = (scope: string) => ({ type: 'service-worker', serviceWorker: { scope } }) as unknown as Event
    assert.ok(guard.speaksFor(page(`chrome-extension://${ID}`), ID))
    assert.ok(!guard.speaksFor(page(`chrome-extension://${OTHER_ID}`), ID))
    assert.ok(!guard.speaksFor(page('https://news.test'), ID))
    assert.ok(guard.speaksFor(worker(`chrome-extension://${ID}/`), ID))
    assert.ok(!guard.speaksFor(worker(`chrome-extension://${OTHER_ID}/`), ID))
    assert.ok(!guard.speaksFor(worker(`chrome-extension://${ID}/`)))
    assert.ok(!guard.speaksFor(page(`chrome-extension://${ID}`)))
  })
})

test('a popup opens by itself only while the user is asked nothing', async () => {
  const { call, user } = install({})
  assert.equal(await call('browserAction.openPopup', undefined, 'opened'), 'opened')
  user.isAsked = true
  await assert.rejects(call('browserAction.openPopup', undefined, 'opened'), /asked a question/)
})

describe('an extension that asks for more', () => {
  const optional: Manifest = { permissions: ['storage'], optional_permissions: ['tabs', 'cookies', 'alarms'], optional_host_permissions: ['*://*.bank.test/*'] }
  const wanted = { permissions: ['tabs'], origins: ['https://bank.test/*'] }

  test('gets it when the user allows it, keeps it, and isn’t asked about again', async () => {
    const { call, user, asked, told, access, file } = install(optional)
    user.clicked = true
    assert.equal(await call('permissions.request', wanted), true)
    assert.deepEqual(asked, [['read and change what you see on bank.test', 'see your open tabs']])
    assert.deepEqual(told, ['permissions.onAdded'])
    assert.ok(access.has(ID, 'tabs') && access.reaches(ID, BANK))
    assert.equal(await call('permissions.request', wanted), true)
    assert.equal(asked.length, 1)
    assert.ok(install(optional, { file }).access.has(ID, 'tabs'), 'also the next time YARC starts')
  })

  test('gets nothing when the user says no', async () => {
    const { call, user, access, told } = install(optional, { answer: false })
    user.clicked = true
    assert.equal(await call('permissions.request', wanted), false)
    assert.ok(!access.has(ID, 'tabs') && !access.reaches(ID, BANK))
    assert.deepEqual(told, [])
  })

  test('only right after the user did something in it, once each time', async () => {
    const { call, user, asked } = install(optional, { answer: false })
    await assert.rejects(call('permissions.request', wanted), /user gesture/)
    user.clicked = true
    await call('permissions.request', wanted)
    await assert.rejects(call('permissions.request', wanted), /user gesture/)
    assert.equal(asked.length, 1)
  })

  test('can’t ask for what its manifest doesn’t list as optional', async () => {
    const { call, user, asked } = install(optional)
    for (const unlisted of [{ permissions: ['history'] }, { origins: ['https://news.test/*'] }, { origins: ['<all_urls>'] }, { permissions: ['tabs', 'history'] }]) {
      user.clicked = true
      await assert.rejects(call('permissions.request', unlisted), /specified in the manifest/)
    }
    assert.deepEqual(asked, [])
  })

  test('can’t ask for a permission YARC has no words for', async () => {
    for (const unknown of ['somethingNew', 'constructor']) {
      const { call, user, asked } = install({ optional_permissions: ['tabs', unknown] })
      user.clicked = true
      await assert.rejects(call('permissions.request', { permissions: ['tabs', unknown] }), /not a recognized permission/)
      assert.deepEqual(asked, [])
    }
  })

  test('is asked about once for what it names many times', async () => {
    const { call, user, asked } = install(optional)
    user.clicked = true
    await call('permissions.request', { permissions: Array(30).fill('tabs'), origins: Array(30).fill('https://bank.test/*') })
    assert.deepEqual(asked, [['read and change what you see on bank.test', 'see your open tabs']])
  })

  test('gets what reaches nothing of the user’s without a question', async () => {
    const { call, user, asked } = install(optional)
    user.clicked = true
    assert.equal(await call('permissions.request', { permissions: ['alarms'] }), true)
    assert.deepEqual(asked, [])
  })

  test('hears what it has, and can give back only what was optional', async () => {
    const { call, user, access } = install(optional)
    user.clicked = true
    await call('permissions.request', wanted)
    assert.equal(await call('permissions.contains', { origins: ['https://bank.test/account'] }), true)
    assert.equal(await call('permissions.contains', { origins: ['*://*.bank.test/*'] }), false)
    assert.deepEqual(await call('permissions.getAll'), { permissions: ['storage', 'tabs'], origins: ['https://bank.test/*'] })
    assert.equal(await call('permissions.remove', wanted), true)
    assert.ok(!access.has(ID, 'tabs') && !access.reaches(ID, BANK))
    await assert.rejects(call('permissions.remove', { permissions: ['storage'] }), /required/)
  })

  test('the question names every site first, the widest before the others, and then everything else it wants', () => {
    assert.deepEqual(wantsInWords({ permissions: ['notifications', 'storage', 'tabs'], origins: ['https://a.test/*', 'http://a.test/*', 'https://b.test/*', '*://*.c.test/*'] }), [
      'read and change what you see on all c.test sites, a.test, and b.test',
      'send you notifications',
      'see your open tabs'
    ])
    assert.deepEqual(wantsInWords({ permissions: [], origins: ['https://a.test/*', '<all_urls>'] }), ['read and change what you see on all sites'])
  })
})

describe('what a new version of an extension wants beyond what it may do now', () => {
  const news = (before: Manifest, after: Manifest, allowed: Partial<Grant> = {}) => {
    const { access } = install(before)
    access.allow(ID, { permissions: [], origins: [], ...allowed })
    return wantsInWords(access.missingFor(ID, { manifest_version: 3, ...after }))
  }
  const scriptsOn = (...matches: string[]) => ({ content_scripts: [{ matches, js: ['page.js'] }] })
  const allSites = ['read and change what you see on all sites']
  const onBank = ['read and change what you see on bank.test']

  test('what it already requires, or what Chrome gives without a question, is nothing', () => {
    assert.deepEqual(news({ permissions: ['tabs'], host_permissions: ['https://*/*'] }, { permissions: ['tabs', 'storage', 'declarativeContent'], host_permissions: ['https://bank.test/*'] }), [])
  })

  test('what you allowed when it was optional is nothing, and what you didn’t is something', () => {
    const before = { optional_permissions: ['tabs', 'history'], optional_host_permissions: ['*://*/*'] }
    const after = { permissions: ['tabs', 'history'], host_permissions: ['https://bank.test/*'] }
    assert.deepEqual(news(before, after), [...onBank, 'see your open tabs', 'see and change your history'])
    assert.deepEqual(news(before, after, { permissions: ['tabs'], origins: ['https://bank.test/*'] }), ['see and change your history'])
  })

  test('a permission the version you have gave up counts again', () => {
    assert.deepEqual(news({ permissions: ['storage'] }, { permissions: ['storage', 'tabs'] }), ['see your open tabs'])
  })

  test('its sites are the same when they move to a manifest of version 3', () => {
    const older = { manifest_version: 2, permissions: ['tabs', 'http://*/*', 'https://*/*'] }
    assert.deepEqual(news(older, { permissions: ['tabs', 'scripting'], host_permissions: ['<all_urls>'] }), [])
    assert.deepEqual(news({ manifest_version: 2, permissions: ['https://bank.test/*'] }, { host_permissions: ['https://*.bank.test/*'] }), ['read and change what you see on all bank.test sites'])
  })

  test('scripts on pages it had neither scripts nor permission for count as those sites', () => {
    assert.deepEqual(news(scriptsOn('https://bank.test/*'), scriptsOn('https://bank.test/account/*')), [])
    assert.deepEqual(news({ host_permissions: ['https://bank.test/*'] }, scriptsOn('https://bank.test/*')), [])
    assert.deepEqual(news({}, scriptsOn('https://bank.test/*')), onBank)
    assert.deepEqual(news(scriptsOn('https://bank.test/*'), scriptsOn('<all_urls>')), allSites)
  })

  test('permission for a site is more than scripts on it, and a page in the developer tools is all sites', () => {
    assert.deepEqual(news(scriptsOn('https://bank.test/*'), { host_permissions: ['https://bank.test/*'] }), onBank)
    assert.deepEqual(news({}, { devtools_page: 'devtools.html' }), allSites)
    assert.deepEqual(news({ devtools_page: 'devtools.html' }, { devtools_page: 'devtools.html', ...scriptsOn('<all_urls>') }), [])
  })

  test('a site pattern YARC can’t read counts as all sites, once', () => {
    const files = { host_permissions: ['file:///*'] }
    assert.deepEqual(news({}, files), allSites)
    assert.deepEqual(news(files, files), [])
    assert.deepEqual(news({ host_permissions: ['<all_urls>'] }, files), [])
    assert.deepEqual(news(files, { host_permissions: ['<all_urls>'] }), allSites)
  })

  test('a permission YARC has no words for is still named as something, without its own name', () => {
    assert.deepEqual(news({ permissions: ['tabs'] }, { permissions: ['tabs', 'Press Update!', 'constructor'] }), ['use a permission YARC doesn’t know'])
    assert.deepEqual(news({ permissions: ['somethingNew'] }, { permissions: ['somethingNew'] }), [])
  })
})
