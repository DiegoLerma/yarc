import type { DropTarget } from '../../shared/actions'
import { gatherAllSplits, paneIds, removeFromSplits, splitOf } from '../../shared/split'
import { containsNode, findCanvas, findFolder, findInPinned, findItem, profileOfItem, spaceItems, stripKind, walkPinned } from '../../shared/tree'
import type { ID, PinnedNode, PinnedTab, Space, SplitAt, TabItem } from '../../shared/types'
import { resolveInput } from '../../shared/url'
import type { Browser } from '../browser'
import { MAX_ARCHIVE, newId } from '../core/store'
import type { LiveTab } from '../core/tab'
import { addHeldTab, removeHeldTab, visibleToFullIndex } from './blank-state'
import { HiddenTabs, isUnderMemoryPressure } from './hidden-tabs'
import { inAnyView } from './window-state'

interface ClosedTab {
  url: string
  title: string
  spaceId: ID
  profileId?: ID
}

/** The tabs of the sidebar: opening, closing, archiving, pinning and moving them. */
export class Tabs {
  /** Most recently used first. */
  mru: ID[] = []
  private closedTabs: ClosedTab[] = []
  readonly hidden = new HiddenTabs()
  private readonly browser: Browser

  constructor(browser: Browser) {
    this.browser = browser
  }

  used(id: ID): void {
    this.mru = [id, ...this.mru.filter((recent) => recent !== id)].slice(0, 200)
  }

  takeInAsTodayTab(tab: LiveTab, space: Space): ID {
    const item: TabItem = { id: newId(), url: tab.wc.getURL(), title: tab.wc.getTitle(), favicon: tab.favicon, lastActive: Date.now() }
    space.today.unshift(item)
    tab.itemId = item.id
    this.browser.live.set(item.id, tab)
    return item.id
  }

  newTab(url: string, opts: { activate?: boolean; spaceId?: ID; inBlank?: boolean } = {}): TabItem {
    const blank = this.browser.cur?.blank
    const space =
      (opts.spaceId && this.browser.store.space(opts.spaceId)) ||
      (blank && this.browser.store.space(blank.homeSpaceId)) ||
      this.browser.space
    const item: TabItem = { id: newId(), url, title: url, lastActive: Date.now() }
    space.today.unshift(item)
    const holdInBlank = !!blank && opts.inBlank !== false && (opts.inBlank === true || !opts.spaceId) && space.profileId === blank.profileId
    if (holdInBlank) addHeldTab(blank, item.id, { activate: opts.activate !== false })
    if (opts.activate !== false) this.browser.activate(item.id)
    else this.browser.changed()
    return item
  }

  open(input: string, where: 'tab' | 'current' | 'split' | 'background' | 'little' = 'tab', splitAt?: SplitAt): void {
    const url = resolveInput(input, this.browser.state.settings.searchEngine)
    if (where === 'little') return void this.browser.openLittle(url)
    if (where === 'current') {
      const tab = this.browser.activeTab()
      if (tab) return void tab.load(url)
      where = 'tab'
    }
    if (where === 'split') {
      const item = this.newTab(url, { activate: false })
      return this.browser.splits.splitWith(item.id, splitAt)
    }
    this.newTab(url, { activate: where === 'tab' })
  }

  nextActiveAfter(space: Space, closedId: ID, splitPartner?: ID): ID | undefined {
    const held = this.browser.heldTabIds()
    if (splitPartner && !held.has(splitPartner)) return splitPartner
    const visible = new Set(spaceItems(this.browser.state, space).map((item) => item.id).filter((id) => !held.has(id)))
    visible.delete(closedId)
    const recent = this.mru.find((id) => visible.has(id) && this.browser.live.has(id))
    if (recent) return recent
    return space.today.find((item) => item.id !== closedId && !held.has(item.id))?.id
  }

  close(id: ID): void {
    if (this.browser.cur?.blank && this.browser.cur.blank.held.includes(id)) {
      const blankWindow = this.browser.cur
      const blank = blankWindow.blank!
      const found = findItem(this.browser.state, id)
      const liveIds = this.browser.liveIds()
      const { removed, nextActiveId } = removeHeldTab(blank, id, { mru: this.mru, liveIds })
      if (!removed) return
      this.browser.dropLive(id)
      this.mru = this.mru.filter((recent) => recent !== id)
      if (found) {
        if (found.loc.kind === 'today') {
          found.loc.list.splice(found.loc.index, 1)
          const originSpace = this.browser.store.space(found.loc.spaceId)
          if (originSpace) {
            originSpace.splits = removeFromSplits(originSpace.splits, id)
            if (originSpace.splits.length) Object.assign(originSpace, gatherAllSplits(originSpace))
          }
          this.archiveClosed(found.item, found.loc.spaceId)
        } else if (found.item.savedUrl) {
          found.item.url = found.item.savedUrl
        }
      }
      if (blank.held.length === 0) {
        if (blankWindow.open) blankWindow.main.win.close()
        this.browser.changed()
        return
      }
      if (nextActiveId) return this.browser.activate(nextActiveId)
      return this.browser.relayout()
    }
    const canvas = findCanvas(this.browser.state, id)
    if (canvas) {
      // Closing a canvas only deselects it; Delete Canvas is in its menu.
      if (canvas.space.activeItemId === id) canvas.space.activeItemId = undefined
      if (canvas.canvas.temporary) this.browser.canvases.discard(id)
      this.browser.layout()
      return this.browser.changed()
    }
    const found = findItem(this.browser.state, id)
    if (!found) return
    const loc = found.loc
    const space = loc.kind === 'favorite' ? this.browser.space : this.browser.store.space(loc.spaceId)!
    const split = splitOf(space.splits, id)
    const partner = split && paneIds(split.root).find((paneId) => paneId !== id)
    const wasActive = space.activeItemId === id
    space.splits = removeFromSplits(space.splits, id)
    this.browser.dropLive(id)
    this.mru = this.mru.filter((recent) => recent !== id)
    if (loc.kind === 'today') {
      loc.list.splice(loc.index, 1)
      this.archiveClosed(found.item, space.id)
    } else if (found.item.savedUrl) found.item.url = found.item.savedUrl
    if (space.splits.length) Object.assign(space, gatherAllSplits(space))
    const holder = this.browser.blankWindowHolding(id)
    if (holder) this.browser.reconcileBlankWindows()
    if (wasActive) {
      space.activeItemId = this.nextActiveAfter(space, id, partner)
      if (space.activeItemId && !this.browser.cur?.blank) return this.browser.activate(space.activeItemId)
    }
    this.browser.relayout()
  }

  archive(item: Pick<TabItem, 'url' | 'title' | 'favicon'>, spaceId: ID, profileId = this.browser.store.space(spaceId)?.profileId): void {
    if (!/^https?:/.test(item.url)) return
    this.browser.state.archive.unshift({ id: newId(), url: item.url, title: item.title, favicon: item.favicon, spaceId, profileId, archivedAt: Date.now() })
    if (this.browser.state.archive.length > MAX_ARCHIVE) this.browser.state.archive.length = MAX_ARCHIVE
  }

  archiveClosed(item: Pick<TabItem, 'url' | 'title' | 'favicon'>, spaceId: ID, profileId = this.browser.store.space(spaceId)?.profileId): void {
    this.archive(item, spaceId, profileId)
    this.closedTabs.push({ url: item.url, title: item.title, spaceId, profileId })
  }

  freezeAllArchiveProfiles(soleProfileId?: ID): void {
    const spaceProfile = new Map(this.browser.state.spaces.map((space) => [space.id, space.profileId]))
    for (const entry of this.browser.state.archive) {
      if (entry.profileId) continue
      const inferred = spaceProfile.get(entry.spaceId) ?? soleProfileId
      if (inferred) entry.profileId = inferred
    }
    for (const entry of this.closedTabs) {
      if (entry.profileId) continue
      const inferred = spaceProfile.get(entry.spaceId) ?? soleProfileId
      if (inferred) entry.profileId = inferred
    }
  }

  freezeSpaceProfile(spaceId: ID, profileId: ID): void {
    for (const entry of this.browser.state.archive) {
      if (entry.spaceId === spaceId && !entry.profileId) entry.profileId = profileId
    }
    for (const entry of this.closedTabs) {
      if (entry.spaceId === spaceId && !entry.profileId) entry.profileId = profileId
    }
  }

  pruneClosedForProfile(profileId: ID): void {
    this.closedTabs = this.closedTabs.filter((entry) => entry.profileId !== profileId)
  }

  private resolveHistorySpace(entry: { spaceId: ID; profileId?: ID }): { space?: Space; profileId?: ID } {
    const space = this.browser.store.space(entry.spaceId)
    const profileId = entry.profileId ?? space?.profileId
    if (!profileId) return { space: undefined, profileId: undefined }
    if (space && space.profileId === profileId) return { space, profileId }
    return { space: this.browser.state.spaces.find((candidate) => candidate.profileId === profileId), profileId }
  }

  /** A closed tab that is back in the sidebar is no longer in the archive, or waiting to be reopened. */
  cameBack(item: TabItem, spaceId: ID): void {
    const closedHere = (closed: { url: string; spaceId: ID }) => closed.url === item.url && closed.spaceId === spaceId
    const archived = this.browser.state.archive.findIndex(closedHere)
    if (archived >= 0) this.browser.state.archive.splice(archived, 1)
    const closed = this.closedTabs.findLastIndex(closedHere)
    if (closed >= 0) this.closedTabs.splice(closed, 1)
  }

  shownOrPlaying(id: ID): boolean {
    return inAnyView(this.browser.state.windows, id) || this.browser.heldTabIds().has(id) || (this.browser.live.get(id)?.info().audible ?? false)
  }

  autoArchive(): void {
    const hours = this.browser.state.settings.archiveAfterHours
    if (!hours) return
    const cutoff = Date.now() - hours * 3600_000
    let any = false
    this.browser.captureCurrent()
    for (const space of this.browser.state.spaces) {
      const keep: TabItem[] = []
      for (const item of space.today) {
        if (!this.shownOrPlaying(item.id) && item.lastActive < cutoff) {
          this.archive(item, space.id)
          this.browser.dropLive(item.id)
          any = true
        } else keep.push(item)
      }
      space.today = keep
    }
    if (any) this.browser.changed()
  }

  unloadHiddenTabs(options?: { now?: number; underPressure?: boolean; maxHidden?: number }): ID[] {
    this.browser.captureCurrent()
    const now = options?.now ?? Date.now()
    const underPressure = options?.underPressure ?? isUnderMemoryPressure(process.getSystemMemoryInfo(), process.platform)
    const held = this.browser.heldTabIds()
    const loaded = [...this.browser.live]
      .filter(([, tab]) => !tab.destroyed)
      .map(([id, tab]) => {
        const playing = tab.playing || tab.wc.isCurrentlyAudible()
        const inUse = inAnyView(this.browser.state.windows, id) || held.has(id) || playing || this.browser.media.keepsLoaded(id)
        if (inUse) this.browser.profiles.renewMediaGrant(tab.wc.id, now)
        const found = findItem(this.browser.state, id)
        return {
          id,
          inUse,
          protected: tab.wc.isLoadingMainFrame() || this.browser.profiles.hasActiveMediaGrant(tab.wc.id, now) || !!this.browser.agent?.actingIn(tab.wc),
          priority: found?.loc.kind ?? 'today',
          lastUsed: found?.item.lastActive,
          canEvictEarly: /^https?:/i.test(tab.wc.getURL())
        }
      })
    const slept: ID[] = []
    for (const id of this.hidden.dueAt(now, loaded, { underPressure, maxHidden: options?.maxHidden })) if (this.browser.sleepLive(id)) slept.push(id)
    this.browser.pruneSleeping()
    if (slept.length) this.browser.emitSoon()
    return slept
  }

  clearToday(): void {
    const space = this.browser.space
    const held = this.browser.heldTabIds()
    const kept: TabItem[] = []
    let clearedActive = false
    for (const item of space.today) {
      if (held.has(item.id)) {
        kept.push(item)
        continue
      }
      if (item.id === space.activeItemId) clearedActive = true
      this.archiveClosed(item, space.id)
      space.splits = removeFromSplits(space.splits, item.id)
      this.browser.dropLive(item.id)
    }
    space.today = kept
    if (space.splits.length) Object.assign(space, gatherAllSplits(space))
    if (clearedActive) space.activeItemId = undefined
    this.browser.relayout()
  }

  showStart(): void {
    const space = this.browser.space
    if (!space.activeItemId) return
    this.browser.stampActiveLeft()
    space.activeItemId = undefined
    this.browser.relayout()
  }

  reopenClosed(): void {
    this.closedTabs = this.closedTabs.filter((entry) => !entry.profileId || !!this.browser.store.profile(entry.profileId))
    const blank = this.browser.cur?.blank
    if (blank) {
      const index = this.closedTabs.findLastIndex((entry) => {
        const resolved = this.resolveHistorySpace(entry)
        return resolved.profileId === blank.profileId && !!resolved.space
      })
      if (index < 0) return
      const [last] = this.closedTabs.splice(index, 1)
      const { space } = this.resolveHistorySpace(last)
      if (!space) return
      this.newTab(last.url, { spaceId: space.id, inBlank: true })
      return
    }
    const index = this.closedTabs.findLastIndex((entry) => {
      const resolved = this.resolveHistorySpace(entry)
      if (resolved.space) return true
      return !entry.profileId && this.browser.state.profiles.length <= 1
    })
    if (index < 0) return
    const [last] = this.closedTabs.splice(index, 1)
    const { space } = this.resolveHistorySpace(last)
    const targetSpace = space ?? (!last.profileId && this.browser.state.profiles.length <= 1 ? this.browser.space : undefined)
    if (!targetSpace) return
    this.browser.state.activeSpaceId = targetSpace.id
    this.newTab(last.url, { spaceId: targetSpace.id })
  }

  togglePin(id: ID): void {
    const found = findItem(this.browser.state, id)
    if (!found) return
    this.browser.tourEvent('togglePin')
    const item = found.item
    const space = found.loc.kind === 'favorite' ? this.browser.space : this.browser.store.space(found.loc.spaceId)!
    found.loc.list.splice(found.loc.index, 1)
    if (found.loc.kind === 'today') {
      const pinned: PinnedTab = { ...stripKind(item), kind: 'tab', savedUrl: item.url, savedTitle: item.savedTitle }
      space.pinned.push(pinned)
      this.browser.toast('Pinned tab')
    } else {
      const unpinned = stripKind(item)
      delete unpinned.savedUrl
      space.today.unshift(unpinned)
    }
    this.browser.changed()
  }

  addFavorite(id: ID): void {
    const found = findItem(this.browser.state, id)
    if (!found || found.loc.kind === 'favorite') return
    const space = this.browser.store.space(found.loc.spaceId)!
    const profile = this.browser.store.profile(space.profileId)!
    found.loc.list.splice(found.loc.index, 1)
    const fav = stripKind(found.item)
    fav.savedUrl ??= fav.url
    profile.favorites.push(fav)
    this.browser.changed()
  }

  move(id: ID, to: DropTarget): void {
    const space = this.browser.space
    const profile = this.browser.store.profile(space.profileId)!
    let node: PinnedNode | TabItem | undefined
    let fromList: (PinnedNode | TabItem)[] | undefined
    const pinnedHit = findInPinned(space.pinned, id)
    if (pinnedHit) {
      node = pinnedHit.list[pinnedHit.index]
      fromList = pinnedHit.list
    } else {
      const found = findItem(this.browser.state, id)
      if (!found) return
      node = found.item
      fromList = found.loc.list
    }
    // Folders and canvases move as they are, and only among pinned items.
    const isFolder = 'kind' in node && (node.kind === 'folder' || node.kind === 'canvas')
    let target: unknown[]
    if (to.section === 'favorites') target = profile.favorites
    else if (to.section === 'today') target = space.today
    else {
      const folder = to.folderId ? findFolder(space, to.folderId) : undefined
      if (folder && (folder.live || containsNode(node as PinnedNode, folder.id))) return
      target = folder ? folder.children : space.pinned
    }
    if (isFolder && to.section !== 'pinned') return
    const split = isFolder || to.section === 'favorites' ? undefined : splitOf(space.splits, id)
    const ids = split ? paneIds(split.root) : [id]
    const group = fromList.filter((member) => ids.includes(member.id))
    const profileBefore = new Map(group.map((member) => [member.id, profileOfItem(this.browser.state, member.id)]))
    let index = to.index
    if (to.section === 'today') {
      const held = this.browser.heldTabIds()
      if (held.size > 0) index = visibleToFullIndex(space.today, held, to.index)
    }
    if (fromList === target) index -= group.filter((member) => fromList.indexOf(member) < index).length
    for (const member of group) fromList.splice(fromList.indexOf(member), 1)
    const moved = group.map((member) => {
      if (isFolder) return member
      const item = stripKind(member as TabItem)
      if (to.section === 'today') delete item.savedUrl
      else item.savedUrl ??= item.url
      return to.section === 'pinned' ? ({ ...item, kind: 'tab' } satisfies PinnedTab) : item
    })
    target.splice(Math.max(0, Math.min(index, target.length)), 0, ...moved)
    if (space.splits.length) Object.assign(space, gatherAllSplits(space))
    if (!isFolder) {
      for (const member of group) {
        if (profileOfItem(this.browser.state, member.id) === profileBefore.get(member.id)) continue
        this.browser.dropLive(member.id)
        if (space.activeItemId === member.id) this.browser.activate(member.id)
      }
    }
    this.browser.relayout()
  }

  moveToSpace(id: ID, spaceId: ID): void {
    const canvas = findCanvas(this.browser.state, id)
    if (canvas) return this.moveCanvasToSpace(id, spaceId)
    const found = findItem(this.browser.state, id)
    const target = this.browser.store.space(spaceId)
    if (!found || !target || found.loc.kind === 'favorite') return
    const from = this.browser.store.space(found.loc.spaceId)!
    if (from.id === target.id) return
    found.loc.list.splice(found.loc.index, 1)
    from.splits = removeFromSplits(from.splits, id)
    if (from.splits.length) Object.assign(from, gatherAllSplits(from))
    const item = stripKind(found.item)
    if (found.loc.kind === 'pinned') target.pinned.push({ ...item, kind: 'tab' })
    else target.today.unshift(item)
    if (from.profileId !== target.profileId) {
      this.browser.dropLive(id)
      this.browser.reconcileBlankWindows()
    }
    if (from.activeItemId === id) {
      from.activeItemId = undefined
      this.browser.activate(id)
    } else this.browser.relayout()
  }

  /** For tabs already taken out of the sidebar. */
  forgetPinned(space: Space, nodes: PinnedNode[]): void {
    const wasActive = space.activeItemId
    for (const node of walkPinned(nodes)) {
      if (node.kind !== 'tab') continue
      this.browser.dropLive(node.id)
      space.splits = removeFromSplits(space.splits, node.id)
      this.mru = this.mru.filter((recent) => recent !== node.id)
      if (space.activeItemId === node.id) space.activeItemId = this.nextActiveAfter(space, node.id)
    }
    if (space.splits.length) Object.assign(space, gatherAllSplits(space))
    this.browser.reconcileBlankWindows()
    if (space.activeItemId !== wasActive && space.activeItemId) return this.browser.activate(space.activeItemId)
    this.browser.relayout()
  }

  resetToSaved(id: ID): void {
    const item = findItem(this.browser.state, id)?.item
    if (!item?.savedUrl) return
    this.browser.forgetSleep(id)
    item.url = item.savedUrl
    void this.browser.live.get(id)?.load(item.savedUrl)
    this.browser.activate(id)
  }

  unload(id: ID): void {
    if (this.browser.blankWindowHolding(id)) return
    const item = findItem(this.browser.state, id)?.item
    this.browser.dropLive(id)
    if (item?.savedUrl) item.url = item.savedUrl
    if (this.browser.space.activeItemId === id) this.browser.space.activeItemId = this.nextActiveAfter(this.browser.space, id)
    this.browser.relayout()
  }

  restoreArchived(id: ID): void | Promise<void> {
    const entry = this.browser.state.archive.find((archived) => archived.id === id)
    if (!entry) return
    const { space: entrySpace, profileId } = this.resolveHistorySpace(entry)
    const blank = this.browser.cur?.blank
    if (entrySpace) {
      this.browser.state.archive = this.browser.state.archive.filter((archived) => archived.id !== id)
      this.browser.setOverlay({ kind: 'none' }, false)
      if (blank && entrySpace.profileId !== blank.profileId) {
        this.browser.ensureWindow()
        this.newTab(entry.url, { spaceId: entrySpace.id, inBlank: false })
        this.browser.focusWindow()
        return
      }
      this.newTab(entry.url, { spaceId: entrySpace.id, inBlank: !!blank })
      return
    }
    if (profileId && this.browser.store.profile(profileId)) {
      this.browser.toast('Create a Space in that profile to restore this tab')
      return
    }
    if (!profileId && this.browser.state.profiles.length <= 1) {
      this.browser.state.archive = this.browser.state.archive.filter((archived) => archived.id !== id)
      this.browser.setOverlay({ kind: 'none' }, false)
      if (blank) {
        this.browser.ensureWindow()
        this.newTab(entry.url, { inBlank: false })
        this.browser.focusWindow()
        return
      }
      this.newTab(entry.url)
      return
    }
    const originWindow = this.browser.cur
    const targetSpace = this.browser.spaceOfActiveTab()
    const targetSpaceId = targetSpace.id
    const targetProfileId = targetSpace.profileId
    const targetSpaceName = targetSpace.name
    const url = entry.url
    return this.browser
      .ask({
        message: 'Restore archived tab here?',
        detail: `This tab came from a removed Space. Open it in “${targetSpaceName}”?`,
        button: `Open in ${targetSpaceName}`
      })
      .then((confirmed) => {
        if (!confirmed) return
        this.browser.resumeIn(originWindow, () => {
          if (!this.browser.state.archive.some((archived) => archived.id === id)) return
          const destination = this.browser.store.space(targetSpaceId)
          if (!destination) {
            this.browser.toast('That Space is no longer available, so the archived tab was kept')
            return
          }
          if (destination.profileId !== targetProfileId) {
            this.browser.toast('That Space changed profile, so the archived tab was kept')
            return
          }
          this.browser.state.archive = this.browser.state.archive.filter((archived) => archived.id !== id)
          this.browser.setOverlay({ kind: 'none' }, false)
          if (this.browser.cur?.blank && destination.profileId !== this.browser.cur.blank.profileId) {
            this.browser.ensureWindow()
            this.newTab(url, { spaceId: destination.id, inBlank: false })
            this.browser.focusWindow()
            return
          }
          this.newTab(url, { spaceId: destination.id, inBlank: !!this.browser.cur?.blank })
        })
      })
  }

  moveCanvasToSpace(id: ID, spaceId: ID): void {
    const hit = findCanvas(this.browser.state, id)
    const target = this.browser.store.space(spaceId)
    if (!hit || !target || hit.space.id === target.id) return
    this.browser.canvases.moveFiles(id, hit.space.profileId, target.profileId)
    hit.list.splice(hit.index, 1)
    target.pinned.push(hit.canvas)
    if (hit.space.activeItemId === id) hit.space.activeItemId = undefined
    this.browser.layout()
    this.browser.changed()
  }
}
