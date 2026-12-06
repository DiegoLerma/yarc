import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { LINUX_WEB_MIMES, registerDefaultBrowserLinux, type CommandOutcome } from '../../src/main/core/default-browser-linux.ts'

describe('Setting YARC as the default browser on Linux', () => {
  const env = { CHROME_DESKTOP: 'yarc.desktop' }
  const home = '/home/alice'
  const installed = (path: string): boolean => path === '/home/alice/.local/share/applications/yarc.desktop'

  test('says a launcher is missing without changing anything when none is installed', async () => {
    const calls: string[] = []
    const result = await registerDefaultBrowserLinux({
      env,
      home,
      exists: () => false,
      run: async (command) => {
        calls.push(command)
        return 'ok'
      },
      setProtocolClient: (scheme) => {
        calls.push(scheme)
        return true
      }
    })
    assert.equal(result, 'no-desktop-entry')
    assert.deepEqual(calls, [])
  })

  test('refuses unsafe launcher names without invoking desktop tools', async () => {
    for (const badName of ['', '../yarc.desktop', '-yarc.desktop', 'sub/yarc.desktop', 'yarc', 'yarc.desktop;rm']) {
      const calls: string[] = []
      const result = await registerDefaultBrowserLinux({
        env: { CHROME_DESKTOP: badName },
        home,
        exists: () => true,
        run: async (command) => {
          calls.push(command)
          return 'ok'
        },
        setProtocolClient: () => {
          assert.fail('should not register an unsafe launcher name')
        }
      })
      assert.equal(result, 'no-desktop-entry', badName)
      assert.deepEqual(calls, [], badName)
    }
  })

  test('registers YARC for web links and HTML files when its launcher is installed, even when desktop settings refuse', async () => {
    for (const desktopSettingsOutcome of ['ok', 'failed', 'missing'] as CommandOutcome[]) {
      const calls: { command: string; args: readonly string[] }[] = []
      const result = await registerDefaultBrowserLinux({
        env,
        home,
        exists: installed,
        run: async (command, args) => {
          calls.push({ command, args })
          return command === 'xdg-settings' ? desktopSettingsOutcome : 'ok'
        },
        setProtocolClient: () => {
          assert.fail('should not fall back to web-link-only registration when full registration succeeded')
        }
      })
      assert.equal(result, 'set')
      assert.deepEqual(calls, [
        { command: 'xdg-settings', args: ['set', 'default-web-browser', 'yarc.desktop'] },
        { command: 'xdg-mime', args: ['default', 'yarc.desktop', ...LINUX_WEB_MIMES] }
      ])
    }
  })

  test('uses the launcher this copy was started from, not one a parent app passed on', async () => {
    const files = new Set([
      '/home/alice/.local/share/applications/yarc.desktop',
      '/home/alice/.local/share/applications/appimagekit_1234-YARC.desktop',
      '/home/alice/.local/share/applications/other-app.desktop'
    ])
    const exists = (path: string): boolean => files.has(path)

    const ownLauncherArgs: (readonly string[])[] = []
    const ownResult = await registerDefaultBrowserLinux({
      env: {
        CHROME_DESKTOP: 'yarc.desktop',
        GIO_LAUNCHED_DESKTOP_FILE: '/home/alice/.local/share/applications/appimagekit_1234-YARC.desktop',
        GIO_LAUNCHED_DESKTOP_FILE_PID: '42'
      },
      home,
      pid: 42,
      exists,
      run: async (command, args) => {
        if (command === 'xdg-mime') ownLauncherArgs.push(args)
        return 'ok'
      },
      setProtocolClient: () => false
    })
    assert.equal(ownResult, 'set')
    assert.equal(ownLauncherArgs[0][1], 'appimagekit_1234-YARC.desktop')

    const parentLauncherArgs: (readonly string[])[] = []
    const parentResult = await registerDefaultBrowserLinux({
      env: {
        CHROME_DESKTOP: 'yarc.desktop',
        GIO_LAUNCHED_DESKTOP_FILE: '/home/alice/.local/share/applications/other-app.desktop',
        GIO_LAUNCHED_DESKTOP_FILE_PID: '999'
      },
      home,
      pid: 42,
      exists,
      run: async (command, args) => {
        if (command === 'xdg-mime') parentLauncherArgs.push(args)
        return 'ok'
      },
      setProtocolClient: () => false
    })
    assert.equal(parentResult, 'set')
    assert.equal(parentLauncherArgs[0][1], 'yarc.desktop')
  })

  test('finds a launcher installed in a custom desktop data folder', async () => {
    const lookedUp: string[] = []
    const result = await registerDefaultBrowserLinux({
      env: { CHROME_DESKTOP: 'yarc.desktop', XDG_DATA_HOME: '/custom/share', XDG_DATA_DIRS: '/opt/share:/usr/share' },
      home,
      exists: (path) => {
        lookedUp.push(path)
        return path === '/opt/share/applications/yarc.desktop'
      },
      run: async () => 'ok',
      setProtocolClient: () => false
    })
    assert.equal(result, 'set')
    assert.deepEqual(lookedUp, ['/custom/share/applications/yarc.desktop', '/opt/share/applications/yarc.desktop'])
  })

  test('falls back to registering web links only when desktop tools are missing, not when they fail', async () => {
    const schemes: string[] = []
    const succeeded = await registerDefaultBrowserLinux({
      env,
      home,
      exists: installed,
      run: async () => 'missing',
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
      exists: installed,
      run: async () => 'missing',
      setProtocolClient: (scheme) => scheme === 'http'
    })
    assert.equal(partialFailure, 'failed')

    const toolFailed = await registerDefaultBrowserLinux({
      env,
      home,
      exists: installed,
      run: async () => 'failed',
      setProtocolClient: () => {
        assert.fail('should not report success via web-link-only fallback when full registration failed')
      }
    })
    assert.equal(toolFailed, 'failed')
  })
})
