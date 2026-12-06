import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { LINUX_WEB_MIMES, registerDefaultBrowserLinux, type CommandOutcome, type CommandResult } from '../../src/main/core/default-browser-linux.ts'

describe('Setting YARC as the default browser on Linux', () => {
  const env = { CHROME_DESKTOP: 'yarc.desktop' }
  const home = '/home/alice'
  const installed = (path: string): boolean => path === '/home/alice/.local/share/applications/yarc.desktop'
  const emptyDir = (): readonly string[] => []
  const noFile = (): undefined => undefined

  const okRun = (desktopName: string) => async (command: string, args: readonly string[]): Promise<CommandResult> => {
    if (command === 'xdg-mime' && args[0] === 'query') return { outcome: 'ok', stdout: `${desktopName}\n` }
    return { outcome: 'ok', stdout: '' }
  }

  test('says a launcher is missing without changing anything when none is installed', async () => {
    const calls: string[] = []
    const result = await registerDefaultBrowserLinux({
      env,
      home,
      execPath: '/opt/yarc/yarc',
      exists: () => false,
      readDir: emptyDir,
      readFile: noFile,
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
      const result = await registerDefaultBrowserLinux({
        env: { CHROME_DESKTOP: badName },
        home,
        execPath: '/opt/yarc/yarc',
        exists: () => true,
        readDir: emptyDir,
        readFile: noFile,
        run: async (command) => {
          calls.push(command)
          return { outcome: 'ok', stdout: '' }
        },
        setProtocolClient: () => {
          assert.fail('should not register an unsafe launcher name')
        },
        isProtocolDefault: () => false
      })
      assert.equal(result, 'no-desktop-entry', badName)
      assert.deepEqual(calls, [], badName)
    }
  })

  test('registers YARC for web links and HTML files when its launcher is installed, even when desktop settings refuse', async () => {
    for (const desktopSettingsOutcome of ['ok', 'failed', 'missing'] as CommandOutcome[]) {
      const calls: { command: string; args: readonly string[]; timeoutMs: number }[] = []
      const result = await registerDefaultBrowserLinux({
        env,
        home,
        execPath: '/opt/yarc/yarc',
        exists: installed,
        readDir: emptyDir,
        readFile: noFile,
        run: async (command, args, timeoutMs) => {
          calls.push({ command, args, timeoutMs })
          if (command === 'xdg-settings') return { outcome: desktopSettingsOutcome, stdout: '' }
          if (args[0] === 'query') return { outcome: 'ok', stdout: 'yarc.desktop\n' }
          return { outcome: 'ok', stdout: '' }
        },
        setProtocolClient: () => {
          assert.fail('should not fall back to web-link-only registration when full registration succeeded')
        },
        isProtocolDefault: () => false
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
    const overridden = await registerDefaultBrowserLinux({
      env,
      home,
      execPath: '/opt/yarc/yarc',
      exists: installed,
      readDir: emptyDir,
      readFile: noFile,
      run: async (_command, args) => ({
        outcome: 'ok',
        stdout: args[0] === 'query' ? 'other-browser.desktop\n' : ''
      }),
      setProtocolClient: () => false,
      isProtocolDefault: () => false
    })
    assert.equal(overridden, 'failed')

    const queryFailed = await registerDefaultBrowserLinux({
      env,
      home,
      execPath: '/opt/yarc/yarc',
      exists: installed,
      readDir: emptyDir,
      readFile: noFile,
      run: async (_command, args) => ({
        outcome: args[0] === 'query' ? 'failed' : 'ok',
        stdout: ''
      }),
      setProtocolClient: () => false,
      isProtocolDefault: () => false
    })
    assert.equal(queryFailed, 'failed')
  })

  test('uses the launcher this copy was started from, not one a parent app or another folder passed on', async () => {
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
      execPath: '/opt/yarc/yarc',
      exists,
      readDir: emptyDir,
      readFile: noFile,
      run: async (command, args) => {
        if (command === 'xdg-mime' && args[0] === 'default') ownLauncherArgs.push(args)
        if (command === 'xdg-mime' && args[0] === 'query') return { outcome: 'ok', stdout: 'appimagekit_1234-YARC.desktop\n' }
        return { outcome: 'ok', stdout: '' }
      },
      setProtocolClient: () => false,
      isProtocolDefault: () => false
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
      execPath: '/opt/yarc/yarc',
      exists,
      readDir: emptyDir,
      readFile: noFile,
      run: async (command, args) => {
        if (command === 'xdg-mime' && args[0] === 'default') parentLauncherArgs.push(args)
        if (command === 'xdg-mime' && args[0] === 'query') return { outcome: 'ok', stdout: 'yarc.desktop\n' }
        return { outcome: 'ok', stdout: '' }
      },
      setProtocolClient: () => false,
      isProtocolDefault: () => false
    })
    assert.equal(parentResult, 'set')
    assert.equal(parentLauncherArgs[0][1], 'yarc.desktop')

    const outsideLauncherArgs: (readonly string[])[] = []
    const outsideResult = await registerDefaultBrowserLinux({
      env: {
        CHROME_DESKTOP: 'yarc.desktop',
        GIO_LAUNCHED_DESKTOP_FILE: '/home/alice/.config/autostart/appimagekit_1234-YARC.desktop',
        GIO_LAUNCHED_DESKTOP_FILE_PID: '42'
      },
      home,
      pid: 42,
      execPath: '/opt/yarc/yarc',
      exists: (path) => files.has(path) || path === '/home/alice/.config/autostart/appimagekit_1234-YARC.desktop',
      readDir: emptyDir,
      readFile: noFile,
      run: async (command, args) => {
        if (command === 'xdg-mime' && args[0] === 'default') outsideLauncherArgs.push(args)
        if (command === 'xdg-mime' && args[0] === 'query') return { outcome: 'ok', stdout: 'yarc.desktop\n' }
        return { outcome: 'ok', stdout: '' }
      },
      setProtocolClient: () => false,
      isProtocolDefault: () => false
    })
    assert.equal(outsideResult, 'set')
    assert.equal(outsideLauncherArgs[0][1], 'yarc.desktop')
  })

  test('finds an integrated app launcher on any desktop or after a restart, without mistaking a parent app or hidden launcher for YARC', async () => {
    const userApps = '/home/alice/.local/share/applications'
    const systemApps = '/usr/share/applications'
    const launcherName = 'appimagekit_1234-YARC.desktop'
    const launcherPath = `${userApps}/${launcherName}`
    const appImagePath = '/home/alice/My Apps/YARC.AppImage'

    for (const desktopText of [
      `[Desktop Entry]\nName=Custom YARC\nExec="${appImagePath}" %U\n`,
      `[Desktop Entry]\nExec=env WAYLAND_DISPLAY=1 "${appImagePath}" %U\n[Desktop Action new-window]\nExec=/usr/bin/other\n`
    ]) {
      const registered: string[] = []
      const result = await registerDefaultBrowserLinux({
        env: {
          CHROME_DESKTOP: 'yarc.desktop',
          APPDIR: '/tmp/.mount_YARC1234',
          APPIMAGE: appImagePath
        },
        home,
        pid: 200,
        execPath: '/tmp/.mount_YARC1234/yarc',
        exists: (path) => path === launcherPath,
        readDir: (dir) => (dir === userApps ? ['other.desktop', launcherName] : []),
        readFile: (path) => (path === launcherPath ? desktopText : '[Desktop Entry]\nExec=/usr/bin/other %U\n'),
        run: async (command, args) => {
          if (command === 'xdg-mime' && args[0] === 'default') registered.push(args[1])
          if (command === 'xdg-mime' && args[0] === 'query') return { outcome: 'ok', stdout: `${launcherName}\n` }
          return { outcome: 'ok', stdout: '' }
        },
        setProtocolClient: () => false,
        isProtocolDefault: () => false
      })
      assert.equal(result, 'set')
      assert.deepEqual(registered, [launcherName])
    }

    const hiddenShadow = await registerDefaultBrowserLinux({
      env: {
        CHROME_DESKTOP: 'yarc.desktop',
        APPDIR: '/tmp/.mount_YARC1234',
        APPIMAGE: appImagePath
      },
      home,
      execPath: '/tmp/.mount_YARC1234/yarc',
      exists: () => false,
      readDir: (dir) => (dir === userApps || dir === systemApps ? [launcherName] : []),
      readFile: (path) =>
        path === launcherPath
          ? `[Desktop Entry]\nExec="${appImagePath}" %U\nHidden=true\n`
          : `[Desktop Entry]\nExec="${appImagePath}" %U\n`,
      run: okRun(launcherName),
      setProtocolClient: () => false,
      isProtocolDefault: () => false
    })
    assert.equal(hiddenShadow, 'no-desktop-entry')

    const parentLauncherName = 'parent-app.desktop'
    const inheritedParent = await registerDefaultBrowserLinux({
      env: {
        CHROME_DESKTOP: 'yarc.desktop',
        APPDIR: '/tmp/.mount_Parent99',
        APPIMAGE: '/home/alice/Applications/Parent.AppImage',
        GIO_LAUNCHED_DESKTOP_FILE: `${userApps}/${parentLauncherName}`,
        GIO_LAUNCHED_DESKTOP_FILE_PID: '100'
      },
      home,
      pid: 200,
      execPath: '/opt/yarc/yarc',
      exists: (path) => path === `${userApps}/${parentLauncherName}`,
      readDir: (dir) => (dir === userApps ? [parentLauncherName] : []),
      readFile: () => '[Desktop Entry]\nExec=/home/alice/Applications/Parent.AppImage %U\n',
      run: okRun(parentLauncherName),
      setProtocolClient: () => false,
      isProtocolDefault: () => false
    })
    assert.equal(inheritedParent, 'no-desktop-entry')

    const terminalWrapper = await registerDefaultBrowserLinux({
      env: {
        CHROME_DESKTOP: 'yarc.desktop',
        APPDIR: '/tmp/.mount_YARC1234',
        APPIMAGE: appImagePath
      },
      home,
      pid: 200,
      execPath: '/tmp/.mount_YARC1234/yarc',
      exists: (path) => path === `${userApps}/${parentLauncherName}`,
      readDir: (dir) => (dir === userApps ? [parentLauncherName] : []),
      readFile: () => `[Desktop Entry]\nExec=/usr/bin/terminal -- "${appImagePath}"\n`,
      run: okRun(parentLauncherName),
      setProtocolClient: () => false,
      isProtocolDefault: () => false
    })
    assert.equal(terminalWrapper, 'no-desktop-entry')
  })

  test('finds a launcher installed in a custom desktop data folder', async () => {
    const lookedUp: string[] = []
    const result = await registerDefaultBrowserLinux({
      env: { CHROME_DESKTOP: 'yarc.desktop', XDG_DATA_HOME: '/custom/share', XDG_DATA_DIRS: '/opt/share:/usr/share' },
      home,
      execPath: '/opt/yarc/yarc',
      exists: (path) => {
        lookedUp.push(path)
        return path === '/opt/share/applications/yarc.desktop'
      },
      readDir: emptyDir,
      readFile: noFile,
      run: okRun('yarc.desktop'),
      setProtocolClient: () => false,
      isProtocolDefault: () => false
    })
    assert.equal(result, 'set')
    assert.deepEqual(lookedUp, ['/custom/share/applications/yarc.desktop', '/opt/share/applications/yarc.desktop'])
  })

  test('falls back to registering web links only when desktop tools are missing, not when they fail', async () => {
    const schemes: string[] = []
    const succeeded = await registerDefaultBrowserLinux({
      env,
      home,
      execPath: '/opt/yarc/yarc',
      exists: installed,
      readDir: emptyDir,
      readFile: noFile,
      run: async () => ({ outcome: 'missing', stdout: '' }),
      setProtocolClient: (scheme) => {
        schemes.push(scheme)
        return true
      },
      isProtocolDefault: () => true
    })
    assert.equal(succeeded, 'set')
    assert.deepEqual(schemes, ['http', 'https'])

    const notConfirmed = await registerDefaultBrowserLinux({
      env,
      home,
      execPath: '/opt/yarc/yarc',
      exists: installed,
      readDir: emptyDir,
      readFile: noFile,
      run: async () => ({ outcome: 'missing', stdout: '' }),
      setProtocolClient: () => true,
      isProtocolDefault: () => false
    })
    assert.equal(notConfirmed, 'failed')

    const partialFailure = await registerDefaultBrowserLinux({
      env,
      home,
      execPath: '/opt/yarc/yarc',
      exists: installed,
      readDir: emptyDir,
      readFile: noFile,
      run: async () => ({ outcome: 'missing', stdout: '' }),
      setProtocolClient: (scheme) => scheme === 'http',
      isProtocolDefault: () => true
    })
    assert.equal(partialFailure, 'failed')

    const toolFailed = await registerDefaultBrowserLinux({
      env,
      home,
      execPath: '/opt/yarc/yarc',
      exists: installed,
      readDir: emptyDir,
      readFile: noFile,
      run: async () => ({ outcome: 'failed', stdout: '' }),
      setProtocolClient: () => {
        assert.fail('should not report success via web-link-only fallback when full registration failed')
      },
      isProtocolDefault: () => false
    })
    assert.equal(toolFailed, 'failed')
  })
})
