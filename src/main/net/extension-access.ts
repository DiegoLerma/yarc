import type { WebContents } from 'electron'
import { EXTENSION_STORES } from '../../shared/url.ts'
import { ActiveTabGrants } from './extension-capture-policy.ts'
import type { ExtensionGrants, Grant } from './extension-grants.ts'
import { patternCovers, patternMatches, patternsCoverPages } from './match-patterns.ts'

/** Chrome ignores these in optional_permissions. */
const NEVER_OPTIONAL = new Set(['debugger', 'declarativeNetRequest', 'devtools', 'experimental', 'geolocation', 'mdns', 'proxy', 'tts', 'ttsEngine', 'wallpaper'])

interface Declared {
  required: Grant
  optional: Grant
  /** The pages Chromium runs its scripts on, whatever origins it has: all of them for a page in the developer tools. */
  scripted: string[]
}

export type Manifest = Record<string, unknown>

export function distinctStrings(list: unknown): string[] {
  return Array.isArray(list) ? [...new Set(list.filter((entry) => typeof entry === 'string'))] : []
}

const isPattern = (entry: string): boolean => entry === '<all_urls>' || entry.includes('://')

function scriptedPages({ content_scripts: scripts, devtools_page: devtoolsPage }: Manifest): string[] {
  const pages = Array.isArray(scripts) ? scripts.flatMap((script: { matches?: unknown } | null) => distinctStrings(script?.matches)) : []
  return devtoolsPage ? ['<all_urls>', ...pages] : pages
}

function readDeclared(manifest: Manifest): Declared {
  const required = distinctStrings(manifest.permissions)
  const optional = distinctStrings(manifest.optional_permissions)
  const hostsAreSeparate = Number(manifest.manifest_version) >= 3
  return {
    required: {
      permissions: required.filter((entry) => !isPattern(entry)),
      origins: hostsAreSeparate ? distinctStrings(manifest.host_permissions) : required.filter(isPattern)
    },
    optional: {
      permissions: optional.filter((entry) => !isPattern(entry) && !NEVER_OPTIONAL.has(entry)),
      origins: hostsAreSeparate ? distinctStrings(manifest.optional_host_permissions) : optional.filter(isPattern)
    },
    scripted: scriptedPages(manifest)
  }
}

const isCovered = (origin: string, patterns: string[]): boolean => patterns.some((pattern) => patternCovers(pattern, origin))
const joined = (some: string[], more: string[]): string[] => [...new Set([...some, ...more])]

/** The one answer to "may this extension do this, on this address": what its manifest requires, plus what the user allowed of what it lists as optional. */
export class ExtensionAccess {
  private readonly grants: ExtensionGrants
  private readonly readManifest: (extensionId: string) => Manifest | undefined
  private readonly declared = new Map<string, Declared>()
  private readonly holding = new Map<string, Grant>()
  private readonly activeTabs = new ActiveTabGrants()
  private readonly watchedTabs = new WeakSet<WebContents>()

  constructor(grants: ExtensionGrants, readManifest: (extensionId: string) => Manifest | undefined) {
    this.grants = grants
    this.readManifest = readManifest
  }

  reset(extensionId: string): void {
    this.declared.delete(extensionId)
    this.holding.delete(extensionId)
    this.activeTabs.clearExtension(extensionId)
  }

  held(extensionId: string): Grant {
    const known = this.holding.get(extensionId)
    if (known) return known
    const { required, optional } = this.declaredBy(extensionId)
    const granted = this.grants.get(extensionId)
    const held = {
      permissions: joined(required.permissions, granted.permissions.filter((permission) => optional.permissions.includes(permission))),
      origins: joined(required.origins, granted.origins.filter((origin) => isCovered(origin, optional.origins)))
    }
    this.holding.set(extensionId, held)
    return held
  }

  has(extensionId: string, permission: string): boolean {
    return this.held(extensionId).permissions.includes(permission)
  }

  reaches(extensionId: string, address: string): boolean {
    const url = URL.parse(address)
    return !!url && this.held(extensionId).origins.some((origin) => patternMatches(origin, url))
  }

  seesTab(extensionId: string, tabId: number, address: string): boolean {
    return this.has(extensionId, 'tabs') || address.startsWith(`chrome-extension://${extensionId}/`) || this.reachesTab(extensionId, tabId, address)
  }

  changesTab(extensionId: string, tabId: number, address: string): boolean {
    return this.reachesTab(extensionId, tabId, address) && !EXTENSION_STORES.test(URL.parse(address)?.hostname ?? '')
  }

  onActiveTab(extensionId: string, tabId: number, address: string): boolean {
    return this.has(extensionId, 'activeTab') && this.activeTabs.has(extensionId, tabId, address)
  }

  grantActiveTab(extensionId: string, tab: WebContents): void {
    if (tab.isDestroyed() || !this.has(extensionId, 'activeTab')) return
    const tabId = tab.id
    if (!this.activeTabs.grant(extensionId, tabId, tab.getURL()) || this.watchedTabs.has(tab)) return
    this.watchedTabs.add(tab)
    // Stricter than Chrome, which keeps activeTab while the tab stays on the same site.
    tab.on('did-navigate', () => this.activeTabs.clearTab(tabId))
    tab.once('destroyed', () => this.activeTabs.clearTab(tabId))
  }

  missing(extensionId: string, wanted: Grant): Grant {
    const { permissions, origins } = this.held(extensionId)
    return {
      permissions: wanted.permissions.filter((permission) => !permissions.includes(permission)),
      origins: wanted.origins.filter((origin) => !isCovered(origin, origins))
    }
  }

  /** What a new version's manifest requires that the extension doesn't have now. */
  missingFor(extensionId: string, manifest: Manifest): Grant {
    const { permissions, origins } = this.held(extensionId)
    const { required, scripted } = readDeclared(manifest)
    const scriptedNow = [...origins, ...this.declaredBy(extensionId).scripted]
    return {
      permissions: required.permissions.filter((permission) => !permissions.includes(permission)),
      origins: [...required.origins.filter((origin) => !patternsCoverPages(origins, origin)), ...scripted.filter((origin) => !patternsCoverPages(scriptedNow, origin))]
    }
  }

  isOptional(extensionId: string, { permissions, origins }: Grant): boolean {
    const { optional } = this.declaredBy(extensionId)
    return permissions.every((permission) => optional.permissions.includes(permission)) && origins.every((origin) => isCovered(origin, optional.origins))
  }

  requiresAnyOf(extensionId: string, { permissions, origins }: Grant): boolean {
    const { required } = this.declaredBy(extensionId)
    return permissions.some((permission) => required.permissions.includes(permission)) || origins.some((origin) => isCovered(origin, required.origins))
  }

  allow(extensionId: string, added: Grant): void {
    const granted = this.grants.get(extensionId)
    this.save(extensionId, { permissions: joined(granted.permissions, added.permissions), origins: joined(granted.origins, added.origins) })
  }

  withdraw(extensionId: string, removed: Grant): void {
    const granted = this.grants.get(extensionId)
    this.save(extensionId, {
      permissions: granted.permissions.filter((permission) => !removed.permissions.includes(permission)),
      origins: granted.origins.filter((origin) => !isCovered(origin, removed.origins))
    })
  }

  private save(extensionId: string, grant: Grant): void {
    this.grants.set(extensionId, grant)
    this.holding.delete(extensionId)
  }

  private declaredBy(extensionId: string): Declared {
    const known = this.declared.get(extensionId)
    if (known) return known
    const declared = readDeclared(this.readManifest(extensionId) ?? {})
    this.declared.set(extensionId, declared)
    return declared
  }

  private reachesTab(extensionId: string, tabId: number, address: string): boolean {
    return this.reaches(extensionId, address) || this.onActiveTab(extensionId, tabId, address)
  }
}
