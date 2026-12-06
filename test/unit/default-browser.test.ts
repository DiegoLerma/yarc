import assert from 'node:assert/strict'
import { normalize } from 'node:path/posix'
import { describe, test } from 'node:test'
import {
  LINUX_WEB_MIMES,
  registerDefaultBrowserLinux,
  type CommandOutcome,
  type CommandResult,
  type LinuxDefaultDeps
} from '../../src/main/core/default-browser-linux.ts'

describe('Setting YARC as the default browser on Linux', () => {
  const home = '/home/alice'
  const userApps = `${home}/.local/share/applications`
  const installed = (path: string): boolean => path === `${userApps}/yarc.desktop`

  const okRun = (desktopName = 'yarc.desktop') => async (command: string, args: readonly string[]): Promise<CommandResult> => {
    if (command === 'xdg-mime' && args[0] === 'query') return { outcome: 'ok', stdout: `${desktopName}\n` }
    return { outcome: 'ok', stdout: '' }
  }

  const register = (overrides: Partial<LinuxDefaultDeps> = {}) =>
    registerDefaultBrowserLinux({
      env: { CHROME_DESKTOP: 'yarc.desktop' },
      home,
      execPath: '/opt/yarc/yarc',
      exists: installed,
      readDir: () => [],
      readFile: () => undefined,
      realPath: normalize,
      run: okRun(),
      setProtocolClient: () => false,
      isProtocolDefault: () => false,
      ...overrides
    })

  test('says a launcher is missing without changing anything when none is installed', async () => {
    const calls: string[] = []
    const result = await register({
      exists: () => false,
      run: async (command) => {
        calls.push(command)
        return { outcome: 'ok', stdout: '' }
      },
      setProtocolClient: (scheme) => {
        calls.push(scheme)
        return true
      },
      isProtocolDefault: () => true
    })
    assert.equal(result, 'no-desktop-entry')
    assert.deepEqual(calls, [])
  })

  test('refuses unsafe launcher names without invoking desktop tools', async () => {
    for (const badName of ['', '../yarc.desktop', '-yarc.desktop', 'sub/yarc.desktop', 'yarc', 'yarc.desktop;rm']) {
      const calls: string[] = []
      const result = await register({
        env: { CHROME_DESKTOP: badName },
        exists: () => true,
        run: async (command) => {
          calls.push(command)
          return { outcome: 'ok', stdout: '' }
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
      const calls: { command: string; args: readonly string[]; timeoutMs: number }[] = []
      const result = await register({
        run: async (command, args, timeoutMs) => {
          calls.push({ command, args, timeoutMs })
          if (command === 'xdg-settings') return { outcome: desktopSettingsOutcome, stdout: '' }
          if (args[0] === 'query') return { outcome: 'ok', stdout: 'yarc.desktop\n' }
          return { outcome: 'ok', stdout: '' }
        },
        setProtocolClient: () => {
          assert.fail('should not fall back to web-link-only registration when full registration succeeded')
        }
      })
      assert.equal(result, 'set')
      assert.deepEqual(
        calls.map(({ command, args }) => ({ command, args })),
        [
          { command: 'xdg-settings', args: ['set', 'default-web-browser', 'yarc.desktop'] },
          { command: 'xdg-mime', args: ['default', 'yarc.desktop', ...LINUX_WEB_MIMES] },
          { command: 'xdg-mime', args: ['query', 'default', 'x-scheme-handler/https'] }
        ]
      )
      assert.ok(calls[0].timeoutMs > calls[1].timeoutMs && calls[1].timeoutMs === calls[2].timeoutMs)
    }
  })

  test('reports failure when the desktop keeps another browser as default after registration', async () => {
    const overridden = await register({
      run: async (_command, args) => ({ outcome: 'ok', stdout: args[0] === 'query' ? 'other-browser.desktop\n' : '' })
    })
    assert.equal(overridden, 'failed')

    const queryFailed = await register({
      run: async (_command, args) => ({ outcome: args[0] === 'query' ? 'failed' : 'ok', stdout: '' })
    })
    assert.equal(queryFailed, 'failed')
  })

  test('uses the launcher this copy was started from, not one a parent app or another folder passed on', async () => {
    const files = new Set([`${userApps}/yarc.desktop`, `${userApps}/appimagekit_1234-YARC.desktop`, `${userApps}/other-app.desktop`])
    const exists = (path: string): boolean => files.has(path)

    const captureRegistered = async (env: NodeJS.ProcessEnv, expected: string, customExists = exists) => {
      const registered: string[] = []
      const result = await register({
        env,
        pid: 42,
        exists: customExists,
        run: async (command, args) => {
          if (command === 'xdg-mime' && args[0] === 'default') registered.push(args[1])
          if (command === 'xdg-mime' && args[0] === 'query') return { outcome: 'ok', stdout: `${expected}\n` }
          return { outcome: 'ok', stdout: '' }
        }
      })
      assert.equal(result, 'set')
      assert.deepEqual(registered, [expected])
    }

    await captureRegistered(
      {
        CHROME_DESKTOP: 'yarc.desktop',
        GIO_LAUNCHED_DESKTOP_FILE: `${userApps}/appimagekit_1234-YARC.desktop`,
        GIO_LAUNCHED_DESKTOP_FILE_PID: '42'
      },
      'appimagekit_1234-YARC.desktop'
    )

    await captureRegistered(
      {
        CHROME_DESKTOP: 'yarc.desktop',
        GIO_LAUNCHED_DESKTOP_FILE: `${userApps}/other-app.desktop`,
        GIO_LAUNCHED_DESKTOP_FILE_PID: '999'
      },
      'yarc.desktop'
    )

    await captureRegistered(
      {
        CHROME_DESKTOP: 'yarc.desktop',
        GIO_LAUNCHED_DESKTOP_FILE: `${home}/.config/autostart/appimagekit_1234-YARC.desktop`,
        GIO_LAUNCHED_DESKTOP_FILE_PID: '42'
      },
      'yarc.desktop',
      (path) => files.has(path) || path === `${home}/.config/autostart/appimagekit_1234-YARC.desktop`
    )
  })

  test('finds an integrated app launcher on any desktop, through symlinks or after a restart, without matching other apps', async () => {
    const launcherName = 'appimagekit_1234-YARC.desktop'
    const launcherPath = `${userApps}/${launcherName}`
    const appImagePath = `${home}/My Apps/YARC-0.4.8.AppImage`
    const symlinkPath = `${home}/My Apps/YARC.AppImage`

    for (const desktopText of [
      `[Desktop Entry]\nName=Custom YARC\nExec="${appImagePath}" %U\n`,
      `[Desktop Entry]\nExec=env WAYLAND_DISPLAY=1 "${symlinkPath}" %U\n[Desktop Action new-window]\nExec=/usr/bin/other\n`
    ]) {
      const registered: string[] = []
      const result = await register({
        env: { CHROME_DESKTOP: 'yarc.desktop', APPDIR: '/tmp/.mount_YARC1234', APPIMAGE: appImagePath },
        pid: 200,
        execPath: '/tmp/.mount_YARC1234/yarc',
        exists: (path) => path === launcherPath,
        readDir: (dir) => (dir === userApps ? ['other.desktop', launcherName] : []),
        readFile: (path) => (path === launcherPath ? desktopText : '[Desktop Entry]\nExec=/usr/bin/other %U\n'),
        realPath: (path) => (normalize(path) === symlinkPath ? appImagePath : normalize(path)),
        run: async (command, args) => {
          if (command === 'xdg-mime' && args[0] === 'default') registered.push(args[1])
          if (command === 'xdg-mime' && args[0] === 'query') return { outcome: 'ok', stdout: `${launcherName}\n` }
          return { outcome: 'ok', stdout: '' }
        }
      })
      assert.equal(result, 'set')
      assert.deepEqual(registered, [launcherName])
    }

    const hiddenShadow = await register({
      env: { CHROME_DESKTOP: 'yarc.desktop', APPDIR: '/tmp/.mount_YARC1234', APPIMAGE: appImagePath },
      execPath: '/tmp/.mount_YARC1234/yarc',
      exists: () => false,
      readDir: (dir) => (dir === userApps || dir === '/usr/share/applications' ? [launcherName] : []),
      readFile: (path) =>
        path === launcherPath ? `[Desktop Entry]\nExec="${appImagePath}" %U\nHidden=true\n` : `[Desktop Entry]\nExec="${appImagePath}" %U\n`,
      run: okRun(launcherName)
    })
    assert.equal(hiddenShadow, 'no-desktop-entry')

    const sharedRuntime = await register({
      env: { CHROME_DESKTOP: 'yarc.desktop' },
      execPath: '/usr/lib/electron45/electron',
      exists: installed,
      readDir: (dir) => (dir === userApps ? ['obsidian.desktop', 'yarc.desktop'] : []),
      readFile: (path) =>
        path === `${userApps}/obsidian.desktop`
          ? '[Desktop Entry]\nExec=/usr/lib/electron45/electron /usr/lib/obsidian/app.asar %U\n'
          : '[Desktop Entry]\nExec=yarc %U\n',
      run: okRun('yarc.desktop')
    })
    assert.equal(sharedRuntime, 'set')

    const parentLauncherName = 'parent-app.desktop'
    const inheritedParent = await register({
      env: {
        CHROME_DESKTOP: 'yarc.desktop',
        APPDIR: '/tmp/.mount_Parent99',
        APPIMAGE: `${home}/Applications/Parent.AppImage`,
        GIO_LAUNCHED_DESKTOP_FILE: `${userApps}/${parentLauncherName}`,
        GIO_LAUNCHED_DESKTOP_FILE_PID: '100'
      },
      pid: 200,
      exists: (path) => path === `${userApps}/${parentLauncherName}`,
      readDir: (dir) => (dir === userApps ? [parentLauncherName] : []),
      readFile: () => `[Desktop Entry]\nExec=${home}/Applications/Parent.AppImage %U\n`,
      run: okRun(parentLauncherName)
    })
    assert.equal(inheritedParent, 'no-desktop-entry')

    const terminalWrapper = await register({
      env: { CHROME_DESKTOP: 'yarc.desktop', APPDIR: '/tmp/.mount_YARC1234', APPIMAGE: appImagePath },
      pid: 200,
      execPath: '/tmp/.mount_YARC1234/yarc',
      exists: (path) => path === `${userApps}/${parentLauncherName}`,
      readDir: (dir) => (dir === userApps ? [parentLauncherName] : []),
      readFile: () => `[Desktop Entry]\nExec=/usr/bin/terminal -- "${appImagePath}"\n`,
      run: okRun(parentLauncherName)
    })
    assert.equal(terminalWrapper, 'no-desktop-entry')
  })

  test('finds a launcher installed in a custom desktop data folder', async () => {
    const lookedUp: string[] = []
    const result = await register({
      env: { CHROME_DESKTOP: 'yarc.desktop', XDG_DATA_HOME: '/custom/share', XDG_DATA_DIRS: '/opt/share:/usr/share' },
      exists: (path) => {
        lookedUp.push(path)
        return path === '/opt/share/applications/yarc.desktop'
      }
    })
    assert.equal(result, 'set')
    assert.deepEqual(lookedUp, ['/custom/share/applications/yarc.desktop', '/opt/share/applications/yarc.desktop'])
  })

  test('falls back to registering web links only when desktop tools are missing, not when they fail', async () => {
    const schemes: string[] = []
    const succeeded = await register({
      run: async () => ({ outcome: 'missing', stdout: '' }),
      setProtocolClient: (scheme) => {
        schemes.push(scheme)
        return true
      },
      isProtocolDefault: () => true
    })
    assert.equal(succeeded, 'set')
    assert.deepEqual(schemes, ['http', 'https'])

    assert.equal(
      await register({ run: async () => ({ outcome: 'missing', stdout: '' }), setProtocolClient: () => true, isProtocolDefault: () => false }),
      'failed'
    )

    assert.equal(
      await register({
        run: async () => ({ outcome: 'missing', stdout: '' }),
        setProtocolClient: (scheme) => scheme === 'http',
        isProtocolDefault: () => true
      }),
      'failed'
    )

    assert.equal(
      await register({
        run: async () => ({ outcome: 'failed', stdout: '' }),
        setProtocolClient: () => {
          assert.fail('should not report success via web-link-only fallback when full registration failed')
        }
      }),
      'failed'
    )
  })
})
