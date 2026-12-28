import type { Extension } from 'electron'
import { distinctStrings, type ExtensionAccess } from './extension-access.ts'
import type { Grant } from './extension-grants.ts'
import { Refused } from './extension-guard.ts'
import { patternInWords } from './match-patterns.ts'

export interface ExtensionPermissionsHost {
  /** Whether the user just pressed something in the extension; each press allows one question. */
  spendGesture(extensionId: string): boolean
  /** `wants`: what the extension would get, each as it reads after "This extension wants to:". False at once while its last question is still there to answer. */
  ask(extension: Extension, wants: string[]): Promise<boolean>
  changed(extensionId: string, event: 'permissions.onAdded' | 'permissions.onRemoved', change: Grant): void
}

const IN_WORDS = new Map([
  ['bookmarks', 'see and change your bookmarks'],
  ['browsingData', 'clear your browsing data'],
  ['clipboardRead', 'see what you copy'],
  ['clipboardWrite', 'change what you copy'],
  ['contentSettings', 'change what sites are allowed to do'],
  ['cookies', 'see and change cookies on the sites it can use'],
  ['debugger', 'inspect and control the pages you open'],
  ['declarativeNetRequest', 'block parts of the pages you open'],
  ['declarativeNetRequestFeedback', 'see what pages load'],
  ['desktopCapture', 'see your screen'],
  ['downloads', 'manage your downloads'],
  ['downloads.open', 'open files you downloaded'],
  ['favicon', 'see the icons of sites you visit'],
  ['geolocation', 'see your location'],
  ['history', 'see and change your history'],
  ['identity.email', 'see your email address'],
  ['management', 'manage your extensions'],
  ['nativeMessaging', 'talk to other apps on this computer'],
  ['notifications', 'send you notifications'],
  ['pageCapture', 'save the pages you open'],
  ['privacy', 'change your privacy settings'],
  ['proxy', 'choose how you connect to the internet'],
  ['readingList', 'see and change your reading list'],
  ['sessions', 'see the tabs you closed'],
  ['system.storage', 'see and eject your drives'],
  ['tabCapture', 'see and hear your tabs'],
  ['tabGroups', 'see and change your tab groups'],
  ['tabs', 'see your open tabs'],
  ['topSites', 'see the sites you visit most'],
  ['ttsEngine', 'see the text that is read aloud'],
  ['userScripts', 'run scripts you add to it'],
  ['webNavigation', 'see the pages you open']
])

/** Chrome gives these without a question: alone they reach nothing of the user's. */
const UNASKED = new Set([
  'activeTab', 'alarms', 'background', 'contextMenus', 'declarativeContent', 'declarativeNetRequestWithHostAccess', 'downloads.shelf', 'downloads.ui', 'fontSettings', 'gcm', 'identity', 'idle', 'offscreen', 'power',
  'scripting', 'search', 'sidePanel', 'storage', 'system.cpu', 'system.display', 'system.memory', 'tts', 'unlimitedStorage', 'webRequest', 'webRequestAuthProvider', 'webRequestBlocking'
])

/** What of these grants needs no question. */
export function onlyUnasked(grants: Record<string, Grant>): Record<string, Grant> {
  return Object.fromEntries(Object.entries(grants).map(([extensionId, { permissions }]) => [extensionId, { permissions: distinctStrings(permissions).filter((permission) => UNASKED.has(permission)), origins: [] }]))
}

const isKnown = (permission: string): boolean => IN_WORDS.has(permission) || UNASKED.has(permission)

function sitesInWords(origins: string[]): string {
  const sites = [...new Set(origins.map(patternInWords))].sort((first, second) => Number(second.startsWith('all ')) - Number(first.startsWith('all ')))
  return sites.includes('all sites') ? 'all sites' : new Intl.ListFormat('en-US').format(sites)
}

export function wantsInWords({ permissions, origins }: Grant): string[] {
  const onSites = origins.length ? [`read and change what you see on ${sitesInWords(origins)}`] : []
  const unknown = permissions.every(isKnown) ? [] : ['use a permission YARC doesn’t know']
  return [...onSites, ...permissions.flatMap((permission) => IN_WORDS.get(permission) ?? []), ...unknown]
}

/** chrome.permissions: an extension gets more than its manifest requires only after the user allows it. */
export class ExtensionPermissions {
  private readonly access: ExtensionAccess
  private readonly host: ExtensionPermissionsHost

  constructor(access: ExtensionAccess, host: ExtensionPermissionsHost) {
    this.access = access
    this.host = host
  }

  answer(extension: Extension, api: string, details: unknown): unknown {
    const { permissions, origins } = (details ?? {}) as Partial<Record<keyof Grant, unknown>>
    const wanted: Grant = { permissions: distinctStrings(permissions), origins: distinctStrings(origins) }
    switch (api) {
      case 'permissions.getAll':
        return this.access.held(extension.id)
      case 'permissions.contains':
        return this.holds(extension.id, wanted)
      case 'permissions.remove':
        return this.remove(extension.id, wanted)
      case 'permissions.request':
        return this.request(extension, wanted)
      default:
        throw new Refused(`${api} is not supported.`)
    }
  }

  private holds(extensionId: string, wanted: Grant): boolean {
    const { permissions, origins } = this.access.missing(extensionId, wanted)
    return !permissions.length && !origins.length
  }

  private remove(extensionId: string, unwanted: Grant): boolean {
    if (this.access.requiresAnyOf(extensionId, unwanted)) throw new Refused('You cannot remove required permissions.')
    this.access.withdraw(extensionId, unwanted)
    this.host.changed(extensionId, 'permissions.onRemoved', unwanted)
    return true
  }

  private async request(extension: Extension, wanted: Grant): Promise<boolean> {
    if (this.holds(extension.id, wanted)) return true
    const missing = this.access.missing(extension.id, wanted)
    if (!this.access.isOptional(extension.id, missing)) throw new Refused('Only permissions specified in the manifest may be requested.')
    const unknown = missing.permissions.find((permission) => !isKnown(permission))
    if (unknown !== undefined) throw new Refused(`'${unknown}' is not a recognized permission.`)
    if (!this.host.spendGesture(extension.id)) throw new Refused('This function must be called during a user gesture')
    const wants = wantsInWords(missing)
    const allowed = !wants.length || (await this.host.ask(extension, wants))
    // It may have been removed while the question was open.
    if (!allowed || !this.access.isOptional(extension.id, missing)) return false
    this.access.allow(extension.id, missing)
    this.host.changed(extension.id, 'permissions.onAdded', missing)
    return true
  }
}
