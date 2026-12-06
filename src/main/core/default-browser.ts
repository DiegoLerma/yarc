import { app, shell } from 'electron'
import type { DefaultBrowserState } from '../../shared/types'
import { registerDefaultBrowserLinux, resolveLinuxDesktopEntry, type DefaultBrowserResult } from './default-browser-linux'

export type { DefaultBrowserResult }

let linuxDesktopSynced = false

function syncLinuxDesktopEntry(): void {
  if (process.platform !== 'linux' || linuxDesktopSynced) return
  linuxDesktopSynced = true
  const desktopName = resolveLinuxDesktopEntry()
  if (desktopName) process.env.CHROME_DESKTOP = desktopName
}

/** Windows opens Default apps; macOS prompts through Launch Services; Linux registers the full web browser via desktop tools. */
export async function becomeDefaultBrowser(): Promise<DefaultBrowserResult> {
  if (process.platform === 'win32') {
    void shell.openExternal('ms-settings:defaultapps?registeredAppUser=YARC')
    return 'settings-opened'
  }
  if (process.platform === 'linux') {
    const desktopName = resolveLinuxDesktopEntry()
    if (!desktopName) return 'no-desktop-entry'
    // Point Electron's in-process GLib protocol checks at the launcher we resolved, not just yarc.desktop.
    process.env.CHROME_DESKTOP = desktopName
    linuxDesktopSynced = true
    return registerDefaultBrowserLinux({
      desktopName,
      setProtocolClient: (scheme) => app.setAsDefaultProtocolClient(scheme),
      isProtocolDefault: () => app.isDefaultProtocolClient('https')
    })
  }
  const httpOk = app.setAsDefaultProtocolClient('http')
  const httpsOk = app.setAsDefaultProtocolClient('https')
  return httpOk || httpsOk ? 'prompted' : 'failed'
}

/** macOS names the app with its `.app`; asked again whenever a window comes to the front, since the user can change it in System Settings. */
export function defaultBrowserState(): DefaultBrowserState {
  syncLinuxDesktopEntry()
  const name = app.getApplicationNameForProtocol('https://').replace(/\.app$/i, '')
  const isYarc = name.toLowerCase() === app.getName().toLowerCase() || (process.platform === 'linux' && app.isDefaultProtocolClient('https'))
  return { name, isYarc }
}
