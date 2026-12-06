import { app, shell } from 'electron'
import type { DefaultBrowserState } from '../../shared/types'
import { registerDefaultBrowserLinux, type DefaultBrowserResult } from './default-browser-linux'

export type { DefaultBrowserResult }

/** Windows opens Default apps; macOS prompts through Launch Services; Linux registers the full web browser via desktop tools. */
export async function becomeDefaultBrowser(): Promise<DefaultBrowserResult> {
  if (process.platform === 'win32') {
    void shell.openExternal('ms-settings:defaultapps?registeredAppUser=YARC')
    return 'settings-opened'
  }
  if (process.platform === 'linux') {
    return registerDefaultBrowserLinux({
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
  const name = app.getApplicationNameForProtocol('https://').replace(/\.app$/i, '')
  const isYarc = name.toLowerCase() === app.getName().toLowerCase() || (process.platform === 'linux' && app.isDefaultProtocolClient('https'))
  return { name, isYarc }
}
