import type { Cookie, Extension, IpcMainEvent, IpcMainInvokeEvent, IpcMainServiceWorkerEvent, IpcMainServiceWorkerInvokeEvent } from 'electron'
import { TAB_GROUP_ID_NONE } from '../../shared/tab-groups.ts'
import type { ExtensionAccess } from './extension-access.ts'
import { extensionIdOf } from './extension-debugger-policy.ts'
import type { ExtensionPermissions } from './extension-permissions.ts'

/** Reaches the extension as an error; anything else thrown reaches it as an empty answer (patches/electron-chrome-extensions.patch). */
export class Refused extends Error {
  override name = 'Refused'
}

const PERMISSION_FOR: Record<string, string> = {
  contextMenus: 'contextMenus',
  cookies: 'cookies',
  notifications: 'notifications',
  webNavigation: 'webNavigation',
  'runtime.connectNative': 'nativeMessaging',
  'runtime.disconnectNative': 'nativeMessaging',
  'runtime.sendNativeMessage': 'nativeMessaging'
}
const permissionFor = (api: string): string | undefined => PERMISSION_FOR[api] ?? PERMISSION_FOR[api.split('.')[0]]

const OPENS_PAGES = new Set(['tabs.create', 'tabs.update', 'windows.create'])
const OPENED_SCHEMES = new Set(['http:', 'https:', 'chrome-extension:', 'about:', 'data:', 'blob:'])

type PageEvent = IpcMainEvent | IpcMainInvokeEvent
type IpcEvent = PageEvent | IpcMainServiceWorkerEvent | IpcMainServiceWorkerInvokeEvent

export interface ExtensionGuardHost {
  fromUi(event: PageEvent): boolean
  tabAddress(tabId: number): string | undefined
  /** Whether the user sees a question about what an extension may do. */
  questionIsOpen(): boolean
}

interface TabDetails {
  id?: number
  url?: string
  title?: string
  favIconUrl?: string
  pendingUrl?: string
  groupId?: number
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const isTab = (value: Record<string, unknown>): boolean => 'windowId' in value && 'mutedInfo' in value

function withoutPage({ url: _url, title: _title, favIconUrl: _favIconUrl, pendingUrl: _pendingUrl, ...rest }: TabDetails): TabDetails {
  return rest
}

function withoutGroupId({ groupId: _groupId, ...rest }: TabDetails): TabDetails {
  return rest
}

/** The address Chrome checks a cookie against. */
function cookieAddress({ domain = '', secure }: Pick<Cookie, 'domain' | 'secure'>): string {
  return `${secure ? 'https' : 'http'}://${domain.replace(/^\./, '')}/`
}

/** What electron-chrome-extensions asks before it does what an extension wants, and before it tells it anything. */
export class ExtensionGuard {
  private readonly access: ExtensionAccess
  private readonly permissions: ExtensionPermissions
  private readonly host: ExtensionGuardHost

  constructor(access: ExtensionAccess, permissions: ExtensionPermissions, host: ExtensionGuardHost) {
    this.access = access
    this.permissions = permissions
    this.host = host
  }

  /** Whether a message comes from the extension it names, or from YARC's own UI when it names none. */
  speaksFor(event: IpcEvent, extensionId?: string): boolean {
    if (event.type === 'service-worker') return !!extensionId && extensionIdOf(event.serviceWorker.scope) === extensionId
    return extensionId ? extensionIdOf(event.senderFrame?.origin) === extensionId : this.host.fromUi(event)
  }

  async call(extension: Extension, api: string, args: unknown[], run: () => unknown): Promise<unknown> {
    if (api.startsWith('permissions.')) return this.permissions.answer(extension, api, args[0])
    const permission = permissionFor(api)
    if (permission && !this.access.has(extension.id, permission)) throw new Refused(`The extension needs the "${permission}" permission.`)
    if (api.startsWith('cookies.')) this.checkCookieAddress(extension.id, api, args[0])
    if (OPENS_PAGES.has(api)) this.checkOpenedAddresses(extension, args)
    if (api === 'browserAction.openPopup' && this.host.questionIsOpen()) throw new Refused("A popup can't open while the user is asked a question.")
    if (api === 'tabs.insertCSS') this.checkChangedPage(extension.id, args[0])
    if (api === 'tabs.query' && !this.access.has(extension.id, 'tabGroups') && isObject(args[0]) && args[0].groupId !== undefined) {
      if (args[0].groupId !== TAB_GROUP_ID_NONE) return []
      delete args[0].groupId
    }
    const answer = await run()
    if (api === 'cookies.getAll') return (answer as Cookie[]).filter((cookie) => this.access.reaches(extension.id, cookieAddress(cookie)))
    return this.asSeenBy(extension.id, answer)
  }

  event(extensionId: string, name: string, args: unknown[]): unknown[] | undefined {
    const permission = permissionFor(name)
    if (permission && !this.access.has(extensionId, permission)) return undefined
    if (name === 'cookies.onChanged' && !this.access.reaches(extensionId, cookieAddress((args[0] as { cookie: Cookie }).cookie))) return undefined
    if (name === 'tabs.onUpdated') {
      const seesPage = this.seesTab(extensionId, args[2] as TabDetails)
      let change = seesPage ? (args[1] as TabDetails) : withoutPage(args[1] as TabDetails)
      let details = seesPage ? (args[2] as TabDetails) : withoutPage(args[2] as TabDetails)
      if (!this.access.has(extensionId, 'tabGroups')) {
        if ('groupId' in change) {
          change = withoutGroupId(change)
          if (Object.keys(change).length === 0) return undefined
        }
        if ('groupId' in details && details.groupId !== TAB_GROUP_ID_NONE) {
          details = { ...details, groupId: TAB_GROUP_ID_NONE }
        }
      }
      return [args[0], change, details]
    }
    return args.map((arg) => this.asSeenBy(extensionId, arg))
  }

  seesTab(extensionId: string, tab: TabDetails): boolean {
    return this.access.seesTab(extensionId, tab.id ?? -1, tab.url ?? '')
  }

  private asSeenBy(extensionId: string, answer: unknown): unknown {
    if (Array.isArray(answer)) return answer.map((entry) => this.asSeenBy(extensionId, entry))
    if (!isObject(answer)) return answer
    if (Array.isArray(answer.tabs)) return { ...answer, tabs: this.asSeenBy(extensionId, answer.tabs) }
    if (!isTab(answer)) return answer
    const visible = this.seesTab(extensionId, answer) ? answer : withoutPage(answer)
    if ('groupId' in visible && visible.groupId !== TAB_GROUP_ID_NONE && !this.access.has(extensionId, 'tabGroups')) {
      return { ...visible, groupId: TAB_GROUP_ID_NONE }
    }
    return visible
  }

  private checkCookieAddress(extensionId: string, api: string, details: unknown): void {
    if (api === 'cookies.getAllCookieStores') return
    const address = isObject(details) ? details.url : undefined
    const wantsMany = api === 'cookies.getAll'
    if (wantsMany && (address === undefined || address === null)) return
    if (typeof address !== 'string' || !URL.canParse(address)) throw new Refused(`Invalid url: "${String(address)}".`)
    if (!wantsMany && !this.access.reaches(extensionId, address)) throw new Refused(`No host permissions for cookies at url: "${address}".`)
  }

  private checkOpenedAddresses(extension: Extension, args: unknown[]): void {
    for (const address of args.filter(isObject).flatMap(({ url }) => url ?? [])) {
      // Chromium accepts more than one spelling of an address.
      const shown = URL.parse(String(address), extension.url)?.href.replace(/^(view-source:\s*)+/i, '')
      if (!shown || !OPENED_SCHEMES.has(URL.parse(shown)?.protocol ?? '')) throw new Refused(`An extension can't open "${String(address)}".`)
    }
  }

  private checkChangedPage(extensionId: string, tabId: unknown): void {
    const address = typeof tabId === 'number' ? this.host.tabAddress(tabId) : undefined
    if (address === undefined) throw new Refused(`No tab with id: ${String(tabId)}.`)
    if (this.access.changesTab(extensionId, tabId as number, address)) return
    throw new Refused('Cannot access contents of the page. Extension manifest must request permission to access the respective host.')
  }
}
