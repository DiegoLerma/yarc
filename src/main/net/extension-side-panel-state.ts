export interface SidePanelOptionsInput {
  tabId?: number | null
  path?: string
  enabled?: boolean
}

export interface SidePanelOptionsResult {
  tabId?: number
  path?: string
  enabled: boolean
}

export interface SidePanelBehavior {
  openPanelOnActionClick: boolean
}

export interface PersistedSidePanelEntry {
  openPanelOnActionClick?: boolean
  path?: string
  enabled?: boolean
}

export interface ExtensionContext {
  contextType: 'TAB' | 'POPUP' | 'BACKGROUND' | 'OFFSCREEN_DOCUMENT' | 'SIDE_PANEL' | 'DEVELOPER_TOOLS'
  contextId: string
  documentId: string
  documentOrigin: string
  documentUrl: string
  incognito: boolean
  tabId: number
  windowId: number
}

export interface ExtensionContextFilter {
  contextTypes?: string[]
  contextIds?: string[]
  documentIds?: string[]
  documentOrigins?: string[]
  documentUrls?: string[]
  tabIds?: number[]
  windowIds?: number[]
  incognito?: boolean
}

interface ExtensionSidePanelConfig {
  defaultPath?: string
  globalPath?: string
  globalEnabled: boolean
  tabOverrides: Map<number, { path?: string; enabled?: boolean }>
  openPanelOnActionClick: boolean
}

function isOwnExtensionUrl(parsed: URL, extensionId: string): boolean {
  // WHATWG URL gives non-special schemes like chrome-extension: an opaque "null" origin in Node.
  return parsed.protocol === 'chrome-extension:' && parsed.host === extensionId && !parsed.username && !parsed.password && !parsed.port
}

export function resolveSidePanelUrl(extensionId: string, rawPath: string): { url: string; normalizedPath: string } {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') {
    throw new Error('Side panel path must be a non-empty string.')
  }
  const base = `chrome-extension://${extensionId}/`
  const parsed = URL.parse(rawPath, base)
  if (!parsed || !isOwnExtensionUrl(parsed, extensionId)) {
    throw new Error('Side panel path must stay within the extension origin.')
  }
  const stripped = parsed.pathname.replace(/^\/+/, '')
  // Keep a single leading slash when the first segment contains ":" so reparsing doesn't mistake it for a URL scheme or host.
  const pathPart = /^[^/]*:/.test(stripped) ? `/${stripped}` : stripped
  const normalizedPath = `${pathPart}${parsed.search}${parsed.hash}`
  if (!stripped) throw new Error('Side panel path must point to a document.')
  return { url: parsed.href, normalizedPath }
}

export function isValidTabId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

export class SidePanelRegistry {
  private readonly configs = new Map<string, ExtensionSidePanelConfig>()

  private ensure(extensionId: string): ExtensionSidePanelConfig {
    let config = this.configs.get(extensionId)
    if (!config) {
      config = { globalEnabled: true, tabOverrides: new Map(), openPanelOnActionClick: false }
      this.configs.set(extensionId, config)
    }
    return config
  }

  importPersisted(raw: Record<string, PersistedSidePanelEntry>): void {
    for (const [extensionId, entry] of Object.entries(raw)) {
      if (!/^[a-p]{32}$/.test(extensionId) || !entry || typeof entry !== 'object') continue
      const config = this.ensure(extensionId)
      if (typeof entry.openPanelOnActionClick === 'boolean') config.openPanelOnActionClick = entry.openPanelOnActionClick
      if (typeof entry.enabled === 'boolean') config.globalEnabled = entry.enabled
      if (typeof entry.path === 'string') {
        try {
          config.globalPath = resolveSidePanelUrl(extensionId, entry.path).normalizedPath
        } catch {}
      }
    }
  }

  exportPersisted(): Record<string, PersistedSidePanelEntry> {
    const out: Record<string, PersistedSidePanelEntry> = {}
    for (const [extensionId, config] of this.configs) {
      const entry: PersistedSidePanelEntry = {}
      if (config.openPanelOnActionClick) entry.openPanelOnActionClick = true
      if (config.globalPath !== undefined) entry.path = config.globalPath
      if (!config.globalEnabled) entry.enabled = false
      if (Object.keys(entry).length > 0) out[extensionId] = entry
    }
    return out
  }

  setDefaultPath(extensionId: string, rawPath: unknown): void {
    const existing = this.configs.get(extensionId)
    if (typeof rawPath !== 'string' || rawPath.trim() === '') {
      if (existing) existing.defaultPath = undefined
      return
    }
    try {
      const { normalizedPath } = resolveSidePanelUrl(extensionId, rawPath)
      this.ensure(extensionId).defaultPath = normalizedPath
    } catch {
      if (existing) existing.defaultPath = undefined
    }
  }

  setOptions(extensionId: string, options: SidePanelOptionsInput): void {
    const config = this.ensure(extensionId)
    const tabId = options.tabId === null ? undefined : options.tabId
    if (tabId !== undefined && !isValidTabId(tabId)) {
      throw new Error(`Invalid tab id: ${String(options.tabId)}.`)
    }
    if (options.enabled !== undefined && typeof options.enabled !== 'boolean') {
      throw new Error('Side panel enabled must be a boolean.')
    }
    const normalizedPath = options.path !== undefined ? resolveSidePanelUrl(extensionId, options.path).normalizedPath : undefined
    if (tabId !== undefined) {
      const current = config.tabOverrides.get(tabId) ?? {}
      if (normalizedPath !== undefined) current.path = normalizedPath
      if (options.enabled !== undefined) current.enabled = options.enabled
      config.tabOverrides.set(tabId, current)
      return
    }
    if (normalizedPath !== undefined) config.globalPath = normalizedPath
    if (options.enabled !== undefined) config.globalEnabled = options.enabled
  }

  getOptions(extensionId: string, rawTabId?: number | null): SidePanelOptionsResult {
    const tabId = rawTabId === null ? undefined : rawTabId
    if (tabId !== undefined && !isValidTabId(tabId)) {
      throw new Error(`Invalid tab id: ${String(rawTabId)}.`)
    }
    const config = this.configs.get(extensionId)
    const tabOverride = tabId !== undefined ? config?.tabOverrides.get(tabId) : undefined
    const path = tabOverride?.path ?? config?.globalPath ?? config?.defaultPath
    const enabled = tabOverride?.enabled ?? config?.globalEnabled ?? true
    const result: SidePanelOptionsResult = { enabled }
    if (tabId !== undefined) result.tabId = tabId
    if (path !== undefined) result.path = path
    return result
  }

  hasTabPanel(extensionId: string, tabId: number): boolean {
    return this.configs.get(extensionId)?.tabOverrides.get(tabId)?.path !== undefined
  }

  resolveTarget(extensionId: string, tabId?: number): { enabled: boolean; url?: string } {
    const options = this.getOptions(extensionId, tabId)
    if (!options.enabled || !options.path) return { enabled: options.enabled }
    return { enabled: true, url: resolveSidePanelUrl(extensionId, options.path).url }
  }

  setPanelBehavior(extensionId: string, behavior: Partial<SidePanelBehavior>): void {
    if (behavior.openPanelOnActionClick !== undefined && typeof behavior.openPanelOnActionClick !== 'boolean') {
      throw new Error('openPanelOnActionClick must be a boolean.')
    }
    if (behavior.openPanelOnActionClick !== undefined) {
      this.ensure(extensionId).openPanelOnActionClick = behavior.openPanelOnActionClick
    }
  }

  getPanelBehavior(extensionId: string): SidePanelBehavior {
    return { openPanelOnActionClick: this.configs.get(extensionId)?.openPanelOnActionClick ?? false }
  }

  removeTab(tabId: number): void {
    for (const config of this.configs.values()) config.tabOverrides.delete(tabId)
  }

  clearTabOverrides(extensionId: string): void {
    this.configs.get(extensionId)?.tabOverrides.clear()
  }

  removeExtension(extensionId: string): void {
    this.configs.delete(extensionId)
  }
}

export function filterExtensionContexts(contexts: readonly ExtensionContext[], filter?: ExtensionContextFilter): ExtensionContext[] {
  if (!filter || typeof filter !== 'object') return [...contexts]
  return contexts.filter((context) => {
    if (Array.isArray(filter.contextTypes) && !filter.contextTypes.includes(context.contextType)) return false
    if (Array.isArray(filter.contextIds) && !filter.contextIds.includes(context.contextId)) return false
    if (Array.isArray(filter.documentIds) && !filter.documentIds.includes(context.documentId)) return false
    if (Array.isArray(filter.documentOrigins) && !filter.documentOrigins.includes(context.documentOrigin)) return false
    if (Array.isArray(filter.documentUrls) && !filter.documentUrls.includes(context.documentUrl)) return false
    if (Array.isArray(filter.tabIds) && !filter.tabIds.includes(context.tabId)) return false
    if (Array.isArray(filter.windowIds) && !filter.windowIds.includes(context.windowId)) return false
    if (typeof filter.incognito === 'boolean' && filter.incognito !== context.incognito) return false
    return true
  })
}
