import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  LINUX_WEB_MIMES,
  defaultBrowserToast,
  desktopEntryDirs,
  hasDesktopEntry,
  registerDefaultBrowserLinux,
  resolveDesktopEntry
} from '../../src/main/core/default-browser-linux.ts'

describe('Linux desktop entry lookup', () => {
  test('uses XDG_DATA_HOME and XDG_DATA_DIRS with standard defaults and no duplicates', () => {
    assert.deepEqual(desktopEntryDirs({}, '/home/alice'), [
      '/home/alice/.local/share/applications',
      '/usr/local/share/applications',
      '/usr/share/applications'
    ])
    assert.deepEqual(desktopEntryDirs({ XDG_DATA_HOME: '/custom/share', XDG_DATA_DIRS: '/opt/share:/usr/share:/opt/share' }, '/home/alice'), [
      '/custom/share/applications',
      '/opt/share/applications',
      '/usr/share/applications'
    ])
  })

  test('finds regular and vendor-prefixed desktop entries and rejects unsafe names', () => {
    const files = new Set(['/home/alice/.local/share/applications/yarc.desktop', '/usr/share/applications/vendor/browser.desktop'])
    const exists = (path: string): boolean => files.has(path)

    assert.equal(hasDesktopEntry('yarc.desktop', {}, '/home/alice', exists), true)
    assert.equal(hasDesktopEntry('vendor-browser.desktop', {}, '/home/alice', exists), true)
    assert.equal(hasDesktopEntry('missing.desktop', {}, '/home/alice', exists), false)
    for (const badName of ['', '../yarc.desktop', '-yarc.desktop', 'sub/yarc.desktop', 'yarc', 'yarc.desktop;rm']) {
      assert.equal(hasDesktopEntry(badName, {}, '/home/alice', () => true), false, badName)
    }
  })

  test('prefers PID-matched GIO_LAUNCHED_DESKTOP_FILE, falls back to CHROME_DESKTOP, and ignores inherited parent launchers', () => {
    const files = new Set([
      '/home/alice/.local/share/applications/yarc.desktop',
      '/home/alice/.local/share/applications/appimagekit_1234-YARC.desktop',
      '/home/alice/.local/share/applications/com.t3tools.T3Code.desktop'
    ])
    const exists = (path: string): boolean => files.has(path)

    assert.equal(
      resolveDesktopEntry(
        {
          CHROME_DESKTOP: 'yarc.desktop',
          GIO_LAUNCHED_DESKTOP_FILE: '/home/alice/.local/share/applications/appimagekit_1234-YARC.desktop',
          GIO_LAUNCHED_DESKTOP_FILE_PID: '42'
        },
        '/home/alice',
        42,
        exists
      ),
      'appimagekit_1234-YARC.desktop'
    )

    assert.equal(
      resolveDesktopEntry(
        {
          CHROME_DESKTOP: 'yarc.desktop',
          GIO_LAUNCHED_DESKTOP_FILE: '/home/alice/.local/share/applications/com.t3tools.T3Code.desktop',
          GIO_LAUNCHED_DESKTOP_FILE_PID: '999'
        },
        '/home/alice',
        42,
        exists
      ),
      'yarc.desktop'
    )

    assert.equal(
      resolveDesktopEntry(
        {
          CHROME_DESKTOP: 'missing.desktop',
          GIO_LAUNCHED_DESKTOP_FILE: '/home/alice/.local/share/applications/com.t3tools.T3Code.desktop',
          GIO_LAUNCHED_DESKTOP_FILE_PID: '999'
        },
        '/home/alice',
        42,
        exists
      ),
      undefined
    )
  })
})

describe('Linux default browser registration', () => {
  const env = { CHROME_DESKTOP: 'yarc.desktop' }
  const home = '/home/alice'
  const exists = (path: string): boolean => path === '/home/alice/.local/share/applications/yarc.desktop'

  test('reports missing desktop entry without invoking system tools', async () => {
    const calls: string[] = []
    const result = await registerDefaultBrowserLinux({
      env,
      home,
      exists: () => false,
      run: async (command) => {
        calls.push(command)
        return true
      },
      setProtocolClient: (scheme) => {
        calls.push(`electron:${scheme}`)
        return true
      }
    })
    assert.equal(result, 'no-desktop-entry')
    assert.deepEqual(calls, [])
  })

  test('registers via xdg-settings and adds xhtml when xdg-settings succeeds', async () => {
    const calls: { command: string; args: readonly string[] }[] = []
    const result = await registerDefaultBrowserLinux({
      env,
      home,
      exists,
      run: async (command, args) => {
        calls.push({ command, args })
        return command === 'xdg-settings'
      },
      setProtocolClient: () => {
        assert.fail('should not fall back to Electron protocol client when xdg-settings succeeded')
      }
    })
    assert.equal(result, 'set')
    assert.deepEqual(calls, [
      { command: 'xdg-settings', args: ['set', 'default-web-browser', 'yarc.desktop'] },
      { command: 'xdg-mime', args: ['default', 'yarc.desktop', 'application/xhtml+xml'] }
    ])
  })

  test('falls back to xdg-mime across all web types when xdg-settings fails', async () => {
    const calls: { command: string; args: readonly string[] }[] = []
    const result = await registerDefaultBrowserLinux({
      env,
      home,
      exists,
      run: async (command, args) => {
        calls.push({ command, args })
        return command === 'xdg-mime'
      },
      setProtocolClient: () => {
        assert.fail('should not fall back to Electron protocol client when xdg-mime succeeded')
      }
    })
    assert.equal(result, 'set')
    assert.deepEqual(calls, [
      { command: 'xdg-settings', args: ['set', 'default-web-browser', 'yarc.desktop'] },
      { command: 'xdg-mime', args: ['default', 'yarc.desktop', ...LINUX_WEB_MIMES] }
    ])
  })

  test('falls back to Electron protocol registration when xdg tools are unavailable', async () => {
    const schemes: string[] = []
    const succeeded = await registerDefaultBrowserLinux({
      env,
      home,
      exists,
      run: async () => false,
      setProtocolClient: (scheme) => {
        schemes.push(scheme)
        return true
      }
    })
    assert.equal(succeeded, 'set')
    assert.deepEqual(schemes, ['http', 'https'])

    const partialFailure = await registerDefaultBrowserLinux({
      env,
      home,
      exists,
      run: async () => false,
      setProtocolClient: (scheme) => scheme === 'http'
    })
    assert.equal(partialFailure, 'failed')
  })
})

describe('Default browser feedback messages', () => {
  test('confirms when set, stays quiet for OS prompts, and explains failures clearly', () => {
    assert.equal(defaultBrowserToast('set', true), 'YARC is now your default browser')
    assert.equal(defaultBrowserToast('set', false), 'YARC is now your default browser')
    assert.equal(defaultBrowserToast('prompted', true), undefined)
    assert.equal(defaultBrowserToast('settings-opened', true), undefined)
    assert.equal(defaultBrowserToast('settings-opened', false), 'Install YARC first, then pick it in Default apps')
    assert.equal(defaultBrowserToast('no-desktop-entry', true), 'Add a desktop launcher for YARC first, then pick it in Default apps')
    assert.equal(defaultBrowserToast('no-desktop-entry', false), 'Install YARC first, then pick it in Default apps')
    assert.equal(defaultBrowserToast('failed', true), 'Couldn’t set YARC as default — pick it in Default apps')
    assert.equal(defaultBrowserToast('failed', false), 'Install YARC first, then pick it in Default apps')
  })
})
