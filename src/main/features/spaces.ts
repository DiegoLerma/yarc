import type { Action } from '../../shared/actions'
import { cleanLiveSource, liveFolderName } from '../../shared/live-folders'
import { findCanvas, findFolder, findInPinned, findItem, profileOfItem, spaceCanvases, spaceItems, walkPinned } from '../../shared/tree'
import type { ID, LiveSource, Space } from '../../shared/types'
import type { Browser } from '../browser'
import { newId, SPACE_COLORS } from '../core/store'
import { applyView } from './window-state'
import { applySidebar, deletedProfileKeys, type SidebarMap } from '../sync/sidebar-map'
import { foldLinkedSpaces } from '../sync/space-link'

/** Spaces and the folders in them. */
export class Spaces {
  private readonly browser: Browser

  constructor(browser: Browser) {
    this.browser = browser
  }

  switchSpace(id: ID): void {
    const space = this.browser.store.space(id)
    if (!space) return
    this.browser.closePeek()
    this.browser.stampActiveLeft(space.activeItemId)
    this.browser.state.activeSpaceId = id
    if (space.activeItemId && this.browser.hasItem(space.activeItemId)) this.browser.activate(space.activeItemId)
    else {
      space.activeItemId = undefined
      this.browser.extensions.reconcileAll()
      this.browser.relayout()
    }
  }

  createSpace(action: Extract<Action, { type: 'createSpace' }>): void {
    let profileId = action.profileId && action.profileId !== 'new' ? action.profileId : undefined
    if (!profileId) {
      profileId = newId()
      this.browser.state.profiles.push({ id: profileId, name: action.profileName || action.name, favorites: [] })
    }
    const space: Space = {
      id: newId(),
      name: action.name || 'New Space',
      emoji: action.emoji,
      color: action.color || SPACE_COLORS[this.browser.state.spaces.length % SPACE_COLORS.length],
      color2: action.color2 || undefined,
      appearance: action.appearance,
      background: action.background || undefined,
      gallery: action.background === 'gallery' ? action.gallery : undefined,
      profileId,
      pinned: [],
      today: [],
      splits: []
    }
    this.browser.state.spaces.push(space)
    this.switchSpace(space.id)
  }

  moveSpace(id: ID, index: number): void {
    const { spaces } = this.browser.state
    const space = this.browser.store.space(id)
    if (!space) return
    spaces.splice(spaces.indexOf(space), 1)
    spaces.splice(index, 0, space)
    this.browser.changed()
  }

  /** Spaces sync merged edits from other computers (sync/sidebar.ts). */
  takeSynced(map: SidebarMap, links: Record<ID, ID>): void {
    const browser = this.browser
    const state = browser.state
    browser.captureCurrent()
    const spacesBefore = [...state.spaces]
    const spaceProfileBefore = new Map(spacesBefore.map((space) => [space.id, space.profileId]))
    const itemsBefore = this.itemIds()
    const profileBefore = new Map([...itemsBefore].map((id) => [id, profileOfItem(state, id)]))
    const canvasProfileBefore = new Map(state.spaces.flatMap((space) => spaceCanvases(space).map((canvas) => [canvas.id, space.profileId] as const)))
    applySidebar(state, map, process.platform === 'darwin', newId)
    browser.externalizeFavicons()
    for (const space of state.spaces) {
      for (const canvas of spaceCanvases(space)) {
        const from = canvasProfileBefore.get(canvas.id)
        if (from && from !== space.profileId) browser.canvases.moveFiles(canvas.id, from, space.profileId)
      }
    }
    this.moveLinkedCanvasFiles(links)
    foldLinkedSpaces(state, links)
    const removedSpaces = spacesBefore.filter((space) => !state.spaces.includes(space))
    for (const space of removedSpaces) browser.agent?.closeSpaceSession(space.id)
    for (const space of state.spaces) {
      if (spaceProfileBefore.get(space.id) && spaceProfileBefore.get(space.id) !== space.profileId) browser.agent?.closeSpaceSession(space.id)
    }
    this.keepWhatOnlyThisComputerHas(removedSpaces)
    const used = new Set(state.spaces.map((space) => space.profileId))
    const deleted = deletedProfileKeys(map)
    const gone = state.profiles.filter((profile) => !used.has(profile.id) && deleted.has(profile.syncKey!))
    for (const profile of gone) {
      browser.downloads.leaveProfile(profile.id)
      void browser.profiles.remove(profile.id)
    }
    state.profiles = state.profiles.filter((profile) => !gone.includes(profile))
    const itemsNow = this.itemIds()
    // A page keeps its profile's session: one whose space moved to another profile reopens there.
    for (const id of itemsBefore) if (!itemsNow.has(id) || profileOfItem(state, id) !== profileBefore.get(id)) browser.dropLive(id)
    browser.tabs.mru = browser.tabs.mru.filter((id) => itemsNow.has(id))
    if (browser.cur && !browser.cur.blank) applyView(state, browser.cur.view)
    browser.reconcileBlankWindows(false)
    if (browser.cur) applyView(state, browser.cur.view, browser.cur.blank ? new Set(browser.cur.blank.held) : undefined)
    browser.adblock.sync(state.settings)
    browser.aiHints.sync(state.settings.aiHints)
    browser.syncTheme()
    browser.syncAppearance(state.settings)
    browser.relayout()
  }

  /** A canvas's files live in its profile's folder, and a linked space can take the synced space's profile. */
  private moveLinkedCanvasFiles(links: Record<ID, ID>): void {
    const spaceWithId = (id: ID) => this.browser.state.spaces.find((space) => space.id === id)
    for (const [hereId, syncedId] of Object.entries(links)) {
      const here = spaceWithId(hereId)
      const target = spaceWithId(syncedId)
      if (here && target) for (const canvas of spaceCanvases(here)) this.browser.canvases.moveFiles(canvas.id, here.profileId, target.profileId)
    }
  }

  /** Canvases and Today tabs never sync, so a space deleted on another computer hands them to the current space. */
  private keepWhatOnlyThisComputerHas(removed: Space[]): void {
    const state = this.browser.state
    const keeper = state.spaces.find((space) => space.id === state.activeSpaceId) ?? state.spaces[0]
    for (const space of removed) {
      const canvases = spaceCanvases(space).filter((canvas) => !findCanvas(state, canvas.id))
      for (const canvas of canvases) this.browser.canvases.moveFiles(canvas.id, space.profileId, keeper.profileId)
      keeper.pinned.push(...canvases)
      keeper.today.unshift(...space.today.filter((tab) => !findItem(state, tab.id)))
    }
  }

  private itemIds(): Set<ID> {
    return new Set(this.browser.state.spaces.flatMap((space) => spaceItems(this.browser.state, space).map((item) => item.id)))
  }

  deleteSpace(id: ID): void {
    if (this.browser.state.spaces.length <= 1) return this.browser.toast('You need at least one space')
    const space = this.browser.store.space(id)
    if (!space) return
    this.browser.agent?.closeSpaceSession(id)
    for (const canvas of spaceCanvases(space)) this.browser.canvases.delete(canvas.id)
    for (const item of spaceItems(this.browser.state, space)) if (!this.browser.state.profiles.some((profile) => profile.favorites.includes(item))) this.browser.dropLive(item.id)
    this.browser.state.spaces = this.browser.state.spaces.filter((other) => other.id !== id)
    this.browser.state.settings.linkRoutes = this.browser.state.settings.linkRoutes.filter((route) => route.spaceId !== id)
    if (!this.browser.state.spaces.some((other) => other.profileId === space.profileId)) {
      const profile = this.browser.store.profile(space.profileId)
      for (const favorite of profile?.favorites ?? []) this.browser.dropLive(favorite.id)
      this.browser.downloads.leaveProfile(space.profileId)
      this.browser.state.profiles = this.browser.state.profiles.filter((other) => other.id !== space.profileId)
      this.browser.closedPages?.endAll()
      void this.browser.profiles.remove(space.profileId)
      this.browser.historySync?.profilesChanged()
    }
    const wasActive = this.browser.state.activeSpaceId === id
    this.browser.reconcileBlankWindows()
    if (wasActive) this.switchSpace(this.browser.state.spaces[0].id)
    else this.browser.changed()
  }

  saveLiveFolder(space: Space, id: ID | undefined, name: string, source: LiveSource): void {
    const live = cleanLiveSource(source)
    if (!live) return this.browser.toast('That address can’t be used as a feed')
    let folder = id ? findFolder(space, id) : undefined
    if (id && !folder) return
    if (!folder) {
      folder = { kind: 'folder', id: newId(), name: '', open: true, children: [] }
      space.pinned.unshift(folder)
    }
    folder.name = name.trim() || liveFolderName(live)
    if (JSON.stringify(folder.live) !== JSON.stringify(live)) {
      folder.live = live
      folder.liveError = undefined
    }
    this.browser.changed()
    void this.browser.liveFolders.refresh(folder.id)
  }

  deleteFolder(space: Space, id: ID): void {
    const hit = findInPinned(space.pinned, id)
    const folder = hit?.list[hit.index]
    if (!hit || folder?.kind !== 'folder') return
    if (!folder.live) {
      hit.list.splice(hit.index, 1, ...folder.children)
      return this.browser.changed()
    }
    hit.list.splice(hit.index, 1)
    this.browser.tabs.forgetPinned(space, folder.children)
  }

  updateSpace(action: Extract<Action, { type: 'updateSpace' }>): void {
    const space = this.browser.store.space(action.id)
    if (!space) return
    if (action.name !== undefined) space.name = action.name
    if (action.emoji !== undefined) space.emoji = action.emoji || undefined
    if (action.color) space.color = action.color
    if (action.color2 !== undefined) space.color2 = action.color2 || undefined
    if (action.appearance !== undefined) space.appearance = action.appearance || undefined
    const prevAccess = space.agentAccess
    if (action.agentAccess !== undefined) space.agentAccess = action.agentAccess === 'read' || action.agentAccess === 'act' ? action.agentAccess : undefined
    if (action.background !== undefined) {
      space.background = action.background || undefined
      space.gallery = space.background === 'gallery' ? action.gallery ?? space.gallery : undefined
    }
    if (action.background !== undefined || action.appearance !== undefined || action.color !== undefined || action.color2 !== undefined) {
      this.browser.syncWindowThemes(space.id)
    }
    if (action.profileId && action.profileId !== space.profileId && this.browser.store.profile(action.profileId)) {
      for (const canvas of spaceCanvases(space)) this.browser.canvases.moveFiles(canvas.id, space.profileId, action.profileId)
      for (const node of walkPinned(space.pinned)) if (node.kind === 'tab') this.browser.dropLive(node.id)
      for (const item of space.today) this.browser.dropLive(item.id)
      space.profileId = action.profileId
      space.splits = []
      this.browser.agent?.closeSpaceSession(space.id)
      if (space.activeItemId && !findCanvas(this.browser.state, space.activeItemId) && profileOfItem(this.browser.state, space.activeItemId) !== action.profileId) {
        space.activeItemId = undefined
      }
      this.browser.reconcileBlankWindows()
      if (space.id === this.browser.space.id && space.activeItemId) this.browser.activate(space.activeItemId)
      this.browser.relayoutAll()
    } else if (!space.agentAccess && prevAccess) {
      this.browser.agent?.closeSpaceSession(space.id)
    } else if (prevAccess === 'act' && space.agentAccess === 'read') {
      this.browser.agent?.resetSpaceApprovals(space.id)
    } else if (prevAccess === 'read' && space.agentAccess === 'act') {
      // Only tear down when a Read-scoped AI chat turn is actively in flight so it cannot inherit Act powers mid-turn.
      this.browser.aiChat?.spaceAccessUpgraded(space.id)
    }
    this.browser.relayout()
  }
}
