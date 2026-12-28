import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import type { Cookie, CookiesSetDetails, Session } from 'electron'
import { createCookieCipher, unavailableCipher, type SystemEncryption } from '../../src/main/core/cookie-cipher.ts'
import { decodeCookies, encodeCookies, SessionCookieJar, SessionCookies, setDetailsFor } from '../../src/main/core/session-cookies.ts'
import { holdFile } from './held-file-fixture.ts'

/** Microsoft's sign-in cookie: no expiry, so Electron drops it at quit. */
const signIn: Cookie = { name: 'ESTSAUTH', value: 'token-1', domain: '.login.microsoftonline.com', path: '/', hostOnly: false, secure: true, httpOnly: true, session: true, sameSite: 'no_restriction' }
/** A cookie with an expiry: the Cookies database keeps it already. */
const remembered: Cookie = { name: 'SID', value: 'sid-1', domain: '.google.com', path: '/', hostOnly: false, secure: true, httpOnly: true, session: false, expirationDate: 2_000_000_000, sameSite: 'unspecified' }
/** A portal's login, only for its own host. */
const portal: Cookie = { name: '__Host-session', value: 'p-1', domain: 'portal.example.com', path: '/', hostOnly: true, secure: true, httpOnly: true, session: true, sameSite: 'lax' }

/** Stands in for safeStorage: reversible, and not plain text. */
const system: SystemEncryption = {
  encrypt: async (text) => Buffer.from(text.split('').reverse().join('')),
  decrypt: async (data) => data.toString().split('').reverse().join('')
}
const savedBeforeDecember2026 = async (cookies: Cookie[]) => JSON.stringify({ version: 1, cookies: (await system.encrypt(JSON.stringify(cookies))).toString('base64') })

describe('which cookies are kept', () => {
  test('session cookies are kept; cookies with an expiry are left to the Cookies database', () => {
    const jar = new SessionCookieJar()
    jar.apply(signIn, false)
    jar.apply(remembered, false)
    assert.deepEqual(jar.list(), [signIn])
  })

  test('a new value replaces the old one', () => {
    const jar = new SessionCookieJar()
    jar.apply(signIn, false)
    jar.apply({ ...signIn, value: 'token-2' }, false)
    assert.deepEqual(jar.list().map((c) => c.value), ['token-2'])
  })

  test('signing out (the site removes the cookie) forgets it', () => {
    const jar = new SessionCookieJar()
    jar.apply(signIn, false)
    jar.apply(signIn, true)
    assert.deepEqual(jar.list(), [])
  })

  test('a session cookie the site replaces with a lasting one is no longer kept', () => {
    const jar = new SessionCookieJar()
    jar.apply(signIn, false)
    jar.apply({ ...signIn, session: false, expirationDate: 2_000_000_000 }, false)
    assert.deepEqual(jar.list(), [])
  })

  test('the same name on another domain or path is another cookie', () => {
    const jar = new SessionCookieJar()
    jar.apply(signIn, false)
    jar.apply({ ...signIn, domain: '.login.live.com' }, false)
    jar.apply({ ...signIn, path: '/common' }, false)
    assert.equal(jar.list().length, 3)
  })
})

describe('setting a saved cookie again', () => {
  test('a domain cookie comes back for the domain and its subdomains', () => {
    assert.deepEqual(setDetailsFor(signIn), {
      url: 'https://login.microsoftonline.com/',
      name: 'ESTSAUTH',
      value: 'token-1',
      domain: '.login.microsoftonline.com',
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'no_restriction'
    })
  })

  test('a host-only cookie comes back without a domain, as __Host- cookies require', () => {
    const details = setDetailsFor(portal)
    assert.equal(details.domain, undefined)
    assert.equal(details.url, 'https://portal.example.com/')
  })

  test('a cookie that isn\'t secure is set from an http address, under its own path', () => {
    const details = setDetailsFor({ ...portal, name: 'app', secure: false, path: '/app' })
    assert.equal(details.url, 'http://portal.example.com/app')
    assert.equal(details.path, '/app')
  })

  test('an IPv6 host gets its brackets', () => {
    assert.equal(setDetailsFor({ ...portal, domain: '::1' }).url, 'https://[::1]/')
  })
})

describe('the saved file', () => {
  test('cookies come back as they were saved', async () => {
    assert.deepEqual(await decodeCookies(encodeCookies([signIn, portal])), [signIn, portal])
  })

  test('encrypted (Windows, Linux), the cookie values are not in the file, and the next run reads them with a key of its own', async () => {
    const text = encodeCookies([signIn], await createCookieCipher(system))
    assert.ok(!text.includes('token-1'))
    assert.deepEqual(await decodeCookies(text, await createCookieCipher(system)), [signIn])
  })

  test('cookies an older version encrypted are still read', async () => {
    assert.deepEqual(await decodeCookies(await savedBeforeDecember2026([signIn, portal]), await createCookieCipher(system)), [signIn, portal])
  })

  test('cookies saved unencrypted, before the keyring was there, are still read', async () => {
    assert.deepEqual(await decodeCookies(encodeCookies([signIn]), await createCookieCipher(system)), [signIn])
  })

  test('an encrypted file without the key, or a damaged one, restores nothing', async () => {
    const cipher = await createCookieCipher(system)
    const text = encodeCookies([signIn], cipher)
    const { cookies } = JSON.parse(text)
    const changed = Buffer.from(cookies.data, 'base64')
    changed[20] ^= 1
    assert.deepEqual(await decodeCookies(text), [])
    assert.deepEqual(await decodeCookies(JSON.stringify({ version: 1, cookies: { ...cookies, data: changed.toString('base64') } }), cipher), [])
    assert.deepEqual(await decodeCookies('{"version":1,"cookies":[{"na', cipher), [])
    assert.deepEqual(await decodeCookies('{"version":2,"cookies":[]}', cipher), [])
  })
})

describe('across a restart', () => {
  /** A session's cookie store: records what's set, and lets the test fire change events. */
  function fakeSession() {
    const set: CookiesSetDetails[] = []
    let listener: ((e: unknown, c: Cookie, cause: string, removed: boolean) => void) | undefined
    const cookies = {
      on: (_event: string, fn: typeof listener) => void (listener = fn),
      off: () => void (listener = undefined),
      set: async (details: CookiesSetDetails) => {
        if (details.name === 'refused') throw new Error('invalid')
        set.push(details)
      }
    }
    const change = (c: Cookie, removed = false) => listener?.({}, c, removed ? 'explicit' : 'inserted', removed)
    return { session: { cookies } as unknown as Session, set, change, listening: () => !!listener }
  }
  const tempFile = () => join(mkdtempSync(join(tmpdir(), 'yarc-cookies-')), 'Profiles', 'p1', 'session-cookies.json')
  const savedNames = async (file: string) => (await decodeCookies(readFileSync(file, 'utf8'))).map((cookie) => cookie.name).sort()
  const fileHolding = (text: string) => {
    const file = tempFile()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    return file
  }
  const waitForTheNextSave = (context: TestContext) => {
    context.mock.timers.enable({ apis: ['setTimeout'] })
    return () => context.mock.timers.tick(2000)
  }
  const saveOnItsWay = (file: string) => existsSync(dirname(file)) && readdirSync(dirname(file)).some((name) => name.endsWith('.tmp'))
  const until = async (done: () => boolean) => {
    const deadline = Date.now() + 10_000
    while (!done()) {
      assert.ok(Date.now() < deadline, `still waiting for ${done}`)
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  test('the session cookies saved at quit are set again at the next launch', async () => {
    const file = tempFile()
    const first = fakeSession()
    const before = new SessionCookies(first.session, file)
    first.change(signIn)
    first.change(remembered)
    before.save()

    const second = fakeSession()
    await new SessionCookies(second.session, file).restore()
    assert.deepEqual(second.set.map((d) => d.name), ['ESTSAUTH'])
  })

  // Windows has no POSIX file modes (statSync reports 0o666 there); the profile folder's ACL protects it.
  test('only its owner can read the file', { skip: process.platform === 'win32' }, () => {
    const file = tempFile()
    const s = fakeSession()
    const kept = new SessionCookies(s.session, file)
    s.change(signIn)
    kept.save()
    assert.equal(statSync(file).mode & 0o777, 0o600)
  })

  test('restored cookies are saved again at the next quit, even before their change events arrive', async () => {
    const file = tempFile()
    const first = fakeSession()
    const run1 = new SessionCookies(first.session, file)
    first.change(signIn)
    run1.save()

    const second = fakeSession()
    const run2 = new SessionCookies(second.session, file)
    await run2.restore()
    second.change(portal)
    run2.save()
    assert.deepEqual(await savedNames(file), ['ESTSAUTH', '__Host-session'])
  })

  test('one cookie the store refuses doesn\'t keep the others out', async () => {
    const file = tempFile()
    const first = fakeSession()
    const kept = new SessionCookies(first.session, file)
    first.change({ ...portal, name: 'refused' })
    first.change(signIn)
    kept.save()

    const second = fakeSession()
    await new SessionCookies(second.session, file).restore()
    assert.deepEqual(second.set.map((d) => d.name), ['ESTSAUTH'])
  })

  test('a removed profile stops saving and its file is deleted', async () => {
    const file = tempFile()
    const s = fakeSession()
    const kept = new SessionCookies(s.session, file)
    s.change(signIn)
    kept.save()
    kept.forget()
    assert.equal(s.listening(), false)

    const next = fakeSession()
    await new SessionCookies(next.session, file).restore()
    assert.deepEqual(next.set, [])
  })

  test('a first launch has nothing to restore', async () => {
    const s = fakeSession()
    await new SessionCookies(s.session, tempFile()).restore()
    assert.deepEqual(s.set, [])
  })

  test('the cookies an older version saved are set again after an update, and saved in today\'s form', async () => {
    const file = fileHolding(await savedBeforeDecember2026([signIn]))
    const updated = fakeSession()
    const kept = new SessionCookies(updated.session, file, await createCookieCipher(system))
    await kept.restore()
    assert.deepEqual(updated.set.map((details) => details.name), ['ESTSAUTH'])

    updated.change(signIn)
    kept.save()
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8')).cookies), ['key', 'data'])
  })

  test('while YARC runs, a changed cookie is saved a moment later', async (context) => {
    const aMomentLater = waitForTheNextSave(context)
    const file = tempFile()
    const site = fakeSession()
    new SessionCookies(site.session, file)
    site.change(signIn)
    aMomentLater()
    await until(() => existsSync(file))
    assert.deepEqual(await savedNames(file), ['ESTSAUTH'])
  })

  test('quitting while a save is on its way keeps the newest cookies, and leaves nothing else behind', async (context) => {
    const aMomentLater = waitForTheNextSave(context)
    const file = tempFile()
    const site = fakeSession()
    const kept = new SessionCookies(site.session, file)
    site.change(signIn)
    aMomentLater()
    await until(() => saveOnItsWay(file))
    site.change(portal)
    kept.save()
    await until(() => !saveOnItsWay(file))
    assert.deepEqual(await savedNames(file), ['ESTSAUTH', '__Host-session'])
    assert.deepEqual(readdirSync(dirname(file)), ['session-cookies.json'])
  })

  test('cookies cleared while a save is on its way don\'t come back', async (context) => {
    const aMomentLater = waitForTheNextSave(context)
    const file = fileHolding(encodeCookies([portal]))
    const site = fakeSession()
    const kept = new SessionCookies(site.session, file)
    site.change(signIn)
    aMomentLater()
    await until(() => saveOnItsWay(file))
    kept.forget()
    await until(() => !saveOnItsWay(file))
    assert.equal(existsSync(file), false)
  })

  test('cookies cleared while the saved ones are still being decrypted don\'t come back', async () => {
    let finishDecrypting = () => {}
    const decrypting = new Promise<void>((resolve) => (finishDecrypting = resolve))
    const slow: SystemEncryption = { ...system, decrypt: (data) => decrypting.then(() => system.decrypt(data)) }
    const file = fileHolding(encodeCookies([signIn], await createCookieCipher(system)))
    const site = fakeSession()
    const kept = new SessionCookies(site.session, file, await createCookieCipher(slow))
    const restored = kept.restore()
    kept.forget()
    finishDecrypting()
    await restored
    assert.deepEqual(site.set, [])
    assert.equal(existsSync(file), false)
  })

  test('without the system\'s encryption nothing is saved, rather than unencrypted', () => {
    const file = tempFile()
    const site = fakeSession()
    const kept = new SessionCookies(site.session, file, unavailableCipher(new Error('no key')))
    site.change(signIn)
    kept.save()
    assert.equal(existsSync(file), false)
  })

  test('a file another program holds for a moment is still read', async (context) => {
    const file = fileHolding(encodeCookies([signIn]))
    holdFile(context, file, 3)
    const site = fakeSession()
    await new SessionCookies(site.session, file).restore()
    assert.deepEqual(site.set.map((details) => details.name), ['ESTSAUTH'])
  })

  test('a file another program keeps holding is not saved over', async (context) => {
    const file = fileHolding(encodeCookies([signIn]))
    const held = holdFile(context, file)
    const site = fakeSession()
    const kept = new SessionCookies(site.session, file)
    await kept.restore()
    site.change(portal)
    kept.save()
    held.letGo()
    assert.deepEqual(await savedNames(file), ['ESTSAUTH'])
  })
})
