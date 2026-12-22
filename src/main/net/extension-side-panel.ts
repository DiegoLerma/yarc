import { randomUUID } from 'node:crypto'
import { app, type Event, type Extension, type Input, type Session, type View, type WebContentsView } from 'electron'
import type { ID } from '../../shared/types'
import { createExtensionPanelView, type ExtensionPanelView } from '../core/extension-panel-view'
import { extensionIdOf, type ExtensionApis } from './extension-apis'
import {
  filterExtensionContexts,
  isValidTabId,
  SidePanelRegistry,
  type ExtensionContext,
  type ExtensionContextFilter,
  type SidePanelBehavior,
  type SidePanelOptionsInput
} from './extension-side-panel-state'
import { SidePanelStore } from './extension-side-panel-store'

const WINDOW_ID_CURRENT = -2
const MAX_TAB_PANELS = 16
const USER_GESTURE_MS = 5_000

export interface SidePanelTabTarget {
  tabId: number
  windowId: number
}

export interface ExtensionSidePanelHost {
  profileId: ID
  currentWindowId(): number
  hasMainWindow(windowId: number): boolean
  tabForId(tabId: number): SidePanelTabTarget | undefined
  activeTabIdInWindow(windowId: number): number | undefined
  lastTabActivationAt(windowId: number): number
  openExternalUrl(windowId: number, profileId: ID, url: string): void
  onLayoutChanged(windowId: number): void
  onInput(windowId: number, event: Event, input: Input): void
}

export interface VisibleSidePanel {
  extensionId: string
  profileId: ID
  title: string
  view: WebContentsView
}

interface OpenSidePanel {
  extensionId: string
  title: string
  configuredUrl: string
  url: string
  tabId: number | undefined
  windowId: number
  contextId: string
  documentId: string
  panel: ExtensionPanelView
}

const bySession = new WeakMap<Session, ExtensionSidePanels>()
let watchingExtensionInput = false

function isGestureInput(type: string): boolean {
  return type === 'mouseDown' || type === 'mouseUp' || type === 'keyDown' || type === 'rawKeyDown' || type === 'touchEnd'
}

function watchExtensionInput(): void {
  if (watchingExtensionInput) return
  watchingExtensionInput = true
  app.on('web-contents-created', (_event, wc) => {
    const panels = bySession.get(wc.session)
    if (!panels) return
    let listening = false
    const maybeAttach = (): void => {
      if (listening || wc.isDestroyed() || !extensionIdOf(wc.getURL())) return
      listening = true
      wc.on('input-event', (_inputEvent, input) => {
        if (!isGestureInput(input.type) || wc.isDestroyed()) return
        const extensionId = extensionIdOf(wc.getURL())
        if (extensionId) panels.recordUserGesture(extensionId)
      })
    }
    maybeAttach()
    wc.on('did-navigate', maybeAttach)
  })
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

export class ExtensionSidePanels {
  private readonly registry = new SidePanelRegistry()
  private readonly store: SidePanelStore
  private readonly tabPanels = new Map<number, OpenSidePanel>()
  private readonly windowPanels = new Map<number, OpenSidePanel>()
  private readonly lastExtensionGesture = new Map<string, number>()
  private readonly lastClosedAt = new Map<string, number>()

  constructor(
    private readonly apis: ExtensionApis,
    private readonly host: ExtensionSidePanelHost,
    stateFile: string
  ) {
    this.store = new SidePanelStore(stateFile)
    bySession.set(apis.session, this)
    watchExtensionInput()
    this.store.load(this.registry)
    for (const extension of apis.session.extensions.getAllExtensions()) this.registerExtension(extension)
    this.registerHandlers()
  }

  private registerHandlers(): void {
    this.apis.register('sidePanel.setOptions', (extension, args) => {
      this.apis.requirePermission(extension, 'sidePanel')
      const input = asRecord(args[0]) as SidePanelOptionsInput
      const scopedTabId = input.tabId === null ? undefined : input.tabId
      if (scopedTabId !== undefined) {
        if (!isValidTabId(scopedTabId) || !this.host.tabForId(scopedTabId)) throw new Error(`No tab with id: ${String(input.tabId)}.`)
      }
      this.registry.setOptions(extension.id, input)
      if (scopedTabId === undefined) this.store.save(this.registry)
      this.syncOpenPanelsAfterOptions(extension.id, scopedTabId)
      return undefined
    })
    this.apis.register('sidePanel.getOptions', (extension, args) => {
      this.apis.requirePermission(extension, 'sidePanel')
      const input = asRecord(args[0]) as { tabId?: number | null }
      return this.registry.getOptions(extension.id, input.tabId)
    })
    this.apis.register('sidePanel.open', (extension, args) => {
      this.apis.requirePermission(extension, 'sidePanel')
      this.openPanel(extension, asRecord(args[0]), false)
      return undefined
    })
    this.apis.register('sidePanel.close', (extension, args) => {
      this.apis.requirePermission(extension, 'sidePanel')
      this.closePanel(extension.id, asRecord(args[0]))
      return undefined
    })
    this.apis.register('sidePanel.setPanelBehavior', (extension, args) => {
      this.apis.requirePermission(extension, 'sidePanel')
      this.registry.setPanelBehavior(extension.id, asRecord(args[0]) as Partial<SidePanelBehavior>)
      this.store.save(this.registry)
      return undefined
    })
    this.apis.register('sidePanel.getPanelBehavior', (extension) => {
      this.apis.requirePermission(extension, 'sidePanel')
      return this.registry.getPanelBehavior(extension.id)
    })
    this.apis.register('runtime.getContexts', (extension, args) => {
      const filter = args[0] && typeof args[0] === 'object' ? (args[0] as ExtensionContextFilter) : undefined
      return filterExtensionContexts(this.contextsFor(extension.id), filter)
    })
  }

  recordUserGesture(extensionId: string): void {
    this.lastExtensionGesture.set(extensionId, Date.now())
  }

  registerExtension(extension: Extension): void {
    const rawPath = (extension.manifest as { side_panel?: { default_path?: unknown } }).side_panel?.default_path
    this.registry.setDefaultPath(extension.id, rawPath)
  }

  private resolveVisiblePanel(windowId: number, activeTabId?: number): { open: OpenSidePanel; url: string } | undefined {
    const tabPanel = activeTabId !== undefined ? this.tabPanels.get(activeTabId) : undefined
    if (tabPanel && !tabPanel.panel.wc.isDestroyed()) {
      const resolved = this.registry.resolveTarget(tabPanel.extensionId, activeTabId)
      if (resolved.enabled && resolved.url) return { open: tabPanel, url: resolved.url }
    }
    const windowPanel = this.windowPanels.get(windowId)
    if (!windowPanel || windowPanel.panel.wc.isDestroyed()) return undefined
    const resolved = this.registry.resolveTarget(windowPanel.extensionId, activeTabId)
    if (!resolved.enabled || !resolved.url) return undefined
    return { open: windowPanel, url: resolved.url }
  }

  visibleFor(windowId: number, activeTabId?: number, keepElsewhere?: (view: View) => boolean): VisibleSidePanel | undefined {
    const match = this.resolveVisiblePanel(windowId, activeTabId)
    if (!match) return undefined
    const { open, url } = match
    if (keepElsewhere?.(open.panel.view)) return undefined
    if (open.tabId !== undefined) open.windowId = windowId
    if (url && url !== open.configuredUrl) {
      open.configuredUrl = url
      open.url = url
      open.panel.navigate(url)
    }
    return { extensionId: open.extensionId, profileId: this.host.profileId, title: open.title, view: open.panel.view }
  }

  isPanelView(view: View): boolean {
    for (const open of [...this.tabPanels.values(), ...this.windowPanels.values()]) {
      if (open.panel.view === view) return true
    }
    return false
  }

  handleActionClick(extensionId: string, tabId: number | undefined, windowId?: number): boolean {
    this.recordUserGesture(extensionId)
    const extension = this.apis.session.extensions.getExtension(extensionId)
    if (!extension || !this.apis.hasPermission(extension, 'sidePanel')) return false
    if (!this.registry.getPanelBehavior(extensionId).openPanelOnActionClick) return false
    const resolvedWindowId = windowId !== undefined && this.host.hasMainWindow(windowId) ? windowId : this.host.currentWindowId()
    if (!this.host.hasMainWindow(resolvedWindowId)) return false
    const target = this.registry.resolveTarget(extensionId, tabId)
    if (!target.enabled || !target.url) return false
    const current = this.resolveVisiblePanel(resolvedWindowId, tabId)
    if (current?.open.extensionId === extensionId) {
      this.noteUserClose(resolvedWindowId, extensionId)
      this.destroyVisibleAndFallback(current.open, resolvedWindowId)
    } else {
      const globalOptions = this.registry.getOptions(extensionId)
      const scope = globalOptions.enabled && globalOptions.path ? { windowId: resolvedWindowId } : { windowId: resolvedWindowId, tabId }
      this.openPanel(extension, scope, true)
    }
    return true
  }

  closeVisible(windowId: number, activeTabId?: number): boolean {
    const match = this.resolveVisiblePanel(windowId, activeTabId)
    if (!match) return false
    this.noteUserClose(windowId, match.open.extensionId)
    this.destroyVisibleAndFallback(match.open, windowId)
    return true
  }

  private noteUserClose(windowId: number, extensionId: string): void {
    this.lastExtensionGesture.delete(extensionId)
    this.lastClosedAt.set(`${windowId}:${extensionId}`, Date.now())
  }

  private destroyVisibleAndFallback(open: OpenSidePanel, windowId: number): void {
    const fallback = open.tabId !== undefined ? this.windowPanels.get(windowId) : undefined
    if (fallback && fallback.extensionId === open.extensionId) this.destroyPanel(fallback, false)
    this.destroyPanel(open)
  }

  tabRemoved(tabId: number): void {
    this.registry.removeTab(tabId)
    const tabPanel = this.tabPanels.get(tabId)
    if (tabPanel) this.destroyPanel(tabPanel)
  }

  windowClosed(windowId: number): void {
    const windowPanel = this.windowPanels.get(windowId)
    if (windowPanel) this.destroyPanel(windowPanel, false)
    for (const tabPanel of this.tabPanels.values()) {
      if (tabPanel.windowId !== windowId) continue
      const remaining = tabPanel.tabId !== undefined ? this.host.tabForId(tabPanel.tabId) : undefined
      tabPanel.windowId = remaining && remaining.windowId !== windowId ? remaining.windowId : -1
    }
  }

  unloadExtension(extensionId: string): void {
    this.lastExtensionGesture.delete(extensionId)
    this.registry.clearTabOverrides(extensionId)
    this.closeExtensionPanels(extensionId)
  }

  removeExtension(extensionId: string): void {
    this.lastExtensionGesture.delete(extensionId)
    this.registry.removeExtension(extensionId)
    this.store.save(this.registry)
    this.closeExtensionPanels(extensionId)
  }

  private closeExtensionPanels(extensionId: string): void {
    for (const panel of [...this.tabPanels.values(), ...this.windowPanels.values()]) {
      if (panel.extensionId === extensionId) this.destroyPanel(panel)
    }
  }

  private hasRecentUserGesture(extensionId: string, windowId: number): boolean {
    const closedAt = this.lastClosedAt.get(`${windowId}:${extensionId}`) ?? 0
    const latestGesture = Math.max(this.lastExtensionGesture.get(extensionId) ?? 0, this.host.lastTabActivationAt(windowId))
    return latestGesture > closedAt && Date.now() - latestGesture < USER_GESTURE_MS
  }

  private openPanel(extension: Extension, input: { tabId?: unknown; windowId?: unknown }, fromActionClick: boolean): void {
    const { tabId, windowId } = this.resolveScope(input)
    if (!fromActionClick && !this.hasRecentUserGesture(extension.id, windowId)) {
      throw new Error('sidePanel.open() may only be called in response to a user gesture.')
    }
    const activeTabId = tabId ?? this.host.activeTabIdInWindow(windowId)
    const target = this.registry.resolveTarget(extension.id, activeTabId)
    if (!target.enabled || !target.url) {
      throw new Error('No active side panel for the requested target.')
    }
    // Chrome's open({ tabId }) opens the global window panel unless that tab has its own path override.
    const scopedTabId = tabId !== undefined && this.registry.hasTabPanel(extension.id, tabId) ? tabId : undefined
    if (scopedTabId === undefined) {
      const windowActiveTabId = this.host.activeTabIdInWindow(windowId)
      const shadowing = windowActiveTabId !== undefined ? this.tabPanels.get(windowActiveTabId) : undefined
      const canShow = windowActiveTabId === activeTabId || this.registry.resolveTarget(extension.id, windowActiveTabId).enabled
      if (shadowing && shadowing.extensionId !== extension.id && canShow) this.destroyPanel(shadowing, false)
    }
    const existing = scopedTabId !== undefined ? this.tabPanels.get(scopedTabId) : this.windowPanels.get(windowId)
    if (existing && existing.extensionId === extension.id && !existing.panel.wc.isDestroyed()) {
      existing.windowId = windowId
      if (existing.configuredUrl !== target.url) {
        existing.configuredUrl = target.url
        existing.url = target.url
        existing.panel.navigate(target.url)
      }
      this.host.onLayoutChanged(windowId)
      return
    }
    if (existing) this.destroyPanel(existing, false)

    if (scopedTabId !== undefined && this.tabPanels.size >= MAX_TAB_PANELS) {
      const oldestHidden = [...this.tabPanels.values()].find((entry) => entry.tabId !== this.host.activeTabIdInWindow(entry.windowId))
      if (oldestHidden) this.destroyPanel(oldestHidden, false)
    }

    let openRef: OpenSidePanel | undefined
    const panel = createExtensionPanelView({
      session: this.apis.session,
      extensionId: extension.id,
      url: target.url,
      onOpenExternalUrl: (externalUrl) => {
        if (!openRef) return
        const currentVisible = this.resolveVisiblePanel(openRef.windowId, this.host.activeTabIdInWindow(openRef.windowId))
        if (currentVisible?.open !== openRef) return
        this.host.openExternalUrl(openRef.windowId, this.host.profileId, externalUrl)
      },
      onNavigated: (navigatedUrl) => {
        if (!openRef) return
        openRef.url = navigatedUrl
        openRef.documentId = randomUUID()
      },
      onClosed: () => {
        if (openRef) this.forgetPanel(openRef)
      },
      onInput: (event, keyInput) => {
        if (openRef) this.host.onInput(openRef.windowId, event, keyInput)
      }
    })
    openRef = {
      extensionId: extension.id,
      title: extension.name,
      configuredUrl: target.url,
      url: target.url,
      tabId: scopedTabId,
      windowId,
      contextId: randomUUID(),
      documentId: randomUUID(),
      panel
    }
    if (scopedTabId !== undefined) this.tabPanels.set(scopedTabId, openRef)
    else this.windowPanels.set(windowId, openRef)
    this.host.onLayoutChanged(windowId)
  }

  private closePanel(extensionId: string, input: { tabId?: unknown; windowId?: unknown }): void {
    const { tabId, windowId } = this.resolveScope(input)
    if (tabId !== undefined) {
      const tabPanel = this.tabPanels.get(tabId)
      if (tabPanel?.extensionId === extensionId) {
        this.destroyPanel(tabPanel)
        return
      }
      if (this.registry.hasTabPanel(extensionId, tabId)) return
    }
    const windowPanel = this.windowPanels.get(windowId)
    if (windowPanel?.extensionId === extensionId) this.destroyPanel(windowPanel)
  }

  private resolveScope(input: { tabId?: unknown; windowId?: unknown }): { tabId?: number; windowId: number } {
    const hasTabId = input.tabId !== undefined && input.tabId !== null
    const hasWindowId = input.windowId !== undefined && input.windowId !== null
    if (!hasTabId && !hasWindowId) throw new Error('At least one of tabId and windowId must be provided.')
    let windowId: number | undefined
    if (hasWindowId) {
      if (typeof input.windowId !== 'number' || !Number.isInteger(input.windowId)) throw new Error(`Invalid window id: ${String(input.windowId)}.`)
      windowId = input.windowId === WINDOW_ID_CURRENT ? this.host.currentWindowId() : input.windowId
      if (!this.host.hasMainWindow(windowId)) throw new Error(`No window with id: ${windowId}.`)
    }
    let tabId: number | undefined
    if (hasTabId) {
      if (!isValidTabId(input.tabId)) throw new Error(`Invalid tab id: ${String(input.tabId)}.`)
      const target = this.host.tabForId(input.tabId)
      if (!target) throw new Error(`No tab with id: ${input.tabId}.`)
      if (windowId !== undefined && target.windowId !== windowId) throw new Error('The specified tab does not belong to the specified window.')
      if (!this.host.hasMainWindow(target.windowId)) throw new Error('Side panel can only open in a browser window.')
      tabId = target.tabId
      windowId = target.windowId
    }
    return { tabId, windowId: windowId! }
  }

  private syncOpenPanelsAfterOptions(extensionId: string, scopedTabId?: number): void {
    const touchedWindows = new Set<number>()
    for (const panel of [...this.tabPanels.values()]) {
      if (panel.extensionId !== extensionId) continue
      if (scopedTabId !== undefined && panel.tabId !== scopedTabId) continue
      const target = this.registry.resolveTarget(extensionId, panel.tabId)
      if (!target.enabled || !target.url) {
        this.destroyPanel(panel)
      } else if (target.url !== panel.configuredUrl) {
        panel.configuredUrl = target.url
        panel.url = target.url
        panel.panel.navigate(target.url)
        touchedWindows.add(panel.windowId)
      }
    }
    for (const panel of [...this.windowPanels.values()]) {
      if (panel.extensionId !== extensionId) continue
      const activeTabId = this.host.activeTabIdInWindow(panel.windowId)
      const globalOptions = this.registry.getOptions(extensionId)
      if (!globalOptions.enabled && scopedTabId === undefined) {
        this.destroyPanel(panel)
        continue
      }
      const target = this.registry.resolveTarget(extensionId, activeTabId)
      if (target.enabled && target.url && target.url !== panel.configuredUrl) {
        panel.configuredUrl = target.url
        panel.url = target.url
        panel.panel.navigate(target.url)
      }
      touchedWindows.add(panel.windowId)
    }
    for (const windowId of touchedWindows) this.host.onLayoutChanged(windowId)
  }

  private contextsFor(extensionId: string): ExtensionContext[] {
    const contexts: ExtensionContext[] = []
    for (const open of [...this.tabPanels.values(), ...this.windowPanels.values()]) {
      if (open.extensionId !== extensionId || open.panel.wc.isDestroyed()) continue
      contexts.push({
        contextType: 'SIDE_PANEL',
        contextId: open.contextId,
        documentId: open.documentId,
        documentOrigin: `chrome-extension://${open.extensionId}`,
        documentUrl: open.panel.wc.getURL() || open.url,
        incognito: false,
        tabId: open.tabId ?? -1,
        windowId: open.windowId
      })
    }
    return contexts
  }

  private forgetPanel(open: OpenSidePanel): void {
    let removed = false
    if (open.tabId !== undefined && this.tabPanels.get(open.tabId) === open) {
      this.tabPanels.delete(open.tabId)
      removed = true
    }
    if (open.tabId === undefined && this.windowPanels.get(open.windowId) === open) {
      this.windowPanels.delete(open.windowId)
      removed = true
    }
    if (removed) this.host.onLayoutChanged(open.windowId)
  }

  private destroyPanel(open: OpenSidePanel, notify = true): void {
    if (open.tabId !== undefined && this.tabPanels.get(open.tabId) === open) this.tabPanels.delete(open.tabId)
    if (open.tabId === undefined && this.windowPanels.get(open.windowId) === open) this.windowPanels.delete(open.windowId)
    open.panel.destroy()
    if (notify) this.host.onLayoutChanged(open.windowId)
  }
}
