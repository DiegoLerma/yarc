import type { Action, DropTarget } from '../../shared/actions'
import { gatherSplit, paneIds, removeFromSplits, splitOf, todayInsertIndex } from '../../shared/split'
import { groupIntId, inheritedTabGroupId, resolveTodayGroupDrop, tabGroupRange, type TabGroupColor } from '../../shared/tab-groups'
import { containsNode, findCanvas, findFolder, findInPinned, findItem, profileOfItem, spaceItems, stripKind, walkPinned } from '../../shared/tree'
import type { ArchivedTab, ID, PersistedState, PinnedNode, PinnedTab, Space, SplitAt, TabGroup, TabItem } from '../../shared/types'
import { withoutSignIn } from '../../shared/url'
import type { Browser } from '../browser'
import { MAX_ARCHIVE, newId } from '../core/store'
import type { LiveTab, SleepingSnapshot } from '../core/tab'
import { PutAwayTabs } from './put-away'
import { HiddenTabs, isUnderMemoryPressure } from './hidden-tabs'
import { openingManyPages } from './questions'
import { addsHttps, NETWORK_FOLDER_REFUSED, resolveInput } from './typed-address'
import { inAnyView, shownInSpace, stateForView, viewFromState } from './window-state'

const MOST_PAGES_WITHOUT_ASKING = 15

type OpenIn = NonNullable<Extract<Action, { type: 'open' }>['where']>

interface ClosedTab {
  archived: ArchivedTab
  itemId?: ID
  page?: SleepingSnapshot
}

const ARCHIVABLE = /^https?:/
const MAX_CLOSED_PAGES = 10
const CLEAR_ARM_MS = 10_000

interface ClearArmed {
  spaceId: ID
  window: Browser['cur']
  keptIds: string
  selected?: ID
  splitsKey: string
  timer: ReturnType<typeof setTimeout>
}

function clearSnapshot(space: Space): { keptIds: string; selected?: ID; splitsKey: string } {
  return {
    keptIds: space.today.map((item) => item.id).join('\0'),
    selected: space.activeItemId,
    splitsKey: JSON.stringify(space.splits)
  }
}

/** The tabs of the sidebar: opening, closing, archiving, pinning and moving them. */
export class Tabs {
  /** Most recently used first. */
  mru: ID[] = []
  private closedTabs: ClosedTab[] = []
  private clearArmed?: ClearArmed
  readonly hidden = new HiddenTabs()
  readonly putAway: PutAwayTabs
  private readonly browser: Browser

  constructor(browser: Browser) {
    this.browser = browser
    this.putAway = new PutAwayTabs(browser)
  }

  used(id: ID): void {
    this.mru = [id, ...this.mru.filter((recent) => recent !== id)].slice(0, 200)
  }

  takeInAsTodayTab(tab: LiveTab, space: Space): ID {
    const item: TabItem = { id: newId(), url: tab.address, title: tab.wc.getTitle(), favicon: tab.favicon, lastActive: Date.now() }
    space.today.unshift(item)
    tab.itemId = item.id
    this.browser.live.set(item.id, tab)
    this.browser.profiles.tabHistories?.tabChanged(tab)
    return item.id
  }

  newTab(address: string, opts: { id?: ID; title?: string; activate?: boolean; spaceId?: ID; openerId?: ID } = {}): TabItem {
    const url = withoutSignIn(address)
    const openerFound = opts.openerId ? findItem(this.browser.state, opts.openerId) : undefined
    const openerSpaceId = openerFound && openerFound.loc.kind !== 'favorite' ? openerFound.loc.spaceId : undefined
    const space = (opts.spaceId && this.browser.store.space(opts.spaceId)) || (openerSpaceId && this.browser.store.space(openerSpaceId)) || this.browser.space
    const inheritedGroupId = inheritedTabGroupId(this.browser.state, space, opts.openerId)
    const item: TabItem = {
      id: opts.id ?? newId(),
      url,
      title: opts.title ?? url,
      lastActive: Date.now(),
      ...(inheritedGroupId ? { groupId: inheritedGroupId } : {})
    }
    space.today.splice(todayInsertIndex(space, opts.openerId), 0, item)
    const holdsSignIn = address !== url
    if (holdsSignIn) this.browser.liveFor(item, address)
    if (opts.activate !== false) this.browser.activate(item.id)
    else this.browser.changed()
    return item
  }

  open(input: string, where: OpenIn = 'tab', opts: { splitAt?: SplitAt; openerId?: ID; addedHttps?: boolean } = {}): void {
    const url = resolveInput(input, this.browser.state.settings.searchEngine)
    if (!url) return this.browser.toast(NETWORK_FOLDER_REFUSED)
    const tab = this.openPage(url, where, opts)
    if (opts.addedHttps || addsHttps(input)) tab?.offerWithoutHttps(url)
  }

  private openPage(url: string, where: OpenIn, { splitAt, openerId }: { splitAt?: SplitAt; openerId?: ID }): LiveTab | undefined {
    if (where === 'little') return this.browser.openLittle(url).liveTab
    const current = where === 'current' ? this.browser.activeTab() : undefined
    if (current) {
      void current.load(url)
      return current
    }
    const item = this.newTab(url, { activate: where === 'tab' || where === 'current', openerId })
    if (where === 'split') this.browser.splits.splitWith(item.id, splitAt)
    if (where === 'background') this.browser.liveInBackground(item)
    return this.browser.live.get(item.id)
  }

  async openPages(addresses: string[]): Promise<void> {
    const window = this.browser.cur
    if (addresses.length > MOST_PAGES_WITHOUT_ASKING && !(await this.browser.ask(openingManyPages(addresses.length)))) return
    this.browser.resumeIn(window, () => addresses.toReversed().forEach((address) => this.open(address, address === addresses[0] ? 'tab' : 'background')))
  }

  nextActiveAfter(space: Space, closedId: ID, splitPartner?: ID): ID | undefined {
    if (splitPartner) return splitPartner
    const visible = new Set(spaceItems(this.browser.state, space).map((item) => item.id))
    visible.delete(closedId)
    const recent = this.mru.find((id) => visible.has(id) && this.browser.live.has(id))
    if (recent) return recent
    return space.today.find((item) => item.id !== closedId)?.id
  }

  close(id: ID, archived = true): void {
    const canvas = findCanvas(this.browser.state, id)
    if (canvas) {
      // Closing a canvas only deselects it; Delete Canvas is in its menu.
      if (canvas.space.activeItemId === id) canvas.space.activeItemId = undefined
      if (canvas.canvas.temporary) this.browser.canvases.discard(id)
      this.browser.relayoutAll()
      return this.browser.changed()
    }
    const found = findItem(this.browser.state, id)
    if (!found) return
    const loc = found.loc
    const space = loc.kind === 'favorite' ? this.browser.space : this.browser.store.space(loc.spaceId)!
    const split = splitOf(space.splits, id)
    const partner = split && paneIds(split.root).find((paneId) => paneId !== id)
    const wasActive = space.activeItemId === id
    const page = this.browser.pageSnapshot(id)
    this.detach(space, id)
    if (loc.kind === 'today') {
      loc.list.splice(loc.index, 1)
      if (archived) this.archiveClosed(found.item, space.id, page)
    } else if (found.item.savedUrl) found.item.url = found.item.savedUrl
    if (wasActive) {
      space.activeItemId = this.nextActiveAfter(space, id, partner)
      if (space.activeItemId) return this.browser.activate(space.activeItemId)
    }
    this.browser.relayout()
  }

  archive(item: Pick<TabItem, 'url' | 'title' | 'favicon'>, spaceId: ID, closedByHand?: boolean): ArchivedTab {
    const archived: ArchivedTab = { id: newId(), url: item.url, title: item.title, favicon: item.favicon, spaceId, archivedAt: Date.now(), closedByHand }
    if (!ARCHIVABLE.test(item.url)) return archived
    this.browser.state.archive.unshift(archived)
    if (this.browser.state.archive.length > MAX_ARCHIVE) this.browser.state.archive.length = MAX_ARCHIVE
    return archived
  }

  archiveClosed(item: Pick<TabItem, 'url' | 'title' | 'favicon'> & { id?: ID }, spaceId: ID, page?: SleepingSnapshot): void {
    this.closedTabs.push({ archived: this.archive(item, spaceId, true), itemId: item.id, page })
    const tooOld = this.closedTabs.at(-MAX_CLOSED_PAGES - 1)
    if (tooOld) tooOld.page = undefined
  }

  clearArchive(): void {
    this.browser.state.archive = []
    this.closedTabs = []
    this.browser.closedPages?.endAll()
    this.browser.pruneSleeping()
    this.browser.changed()
  }

  forgetClosedPages(profileId: ID, isMeant: (address: string) => boolean = () => true): void {
    for (const closed of this.closedTabs) if (closed.page?.profileId === profileId && isMeant(closed.archived.url)) closed.page = undefined
  }

  /** A tab that is back in the sidebar is no longer in the archive, or waiting to be reopened. */
  cameBack(id: ID): void {
    const archived = this.closedTabs.find(({ itemId }) => itemId === id)?.archived ?? this.browser.state.archive.find(({ putAway }) => putAway?.itemId === id)
    if (archived) this.takeFromArchive(archived.id, id)
  }

  private takeFromArchive(archivedId: ID, itemId: ID): void {
    const page = this.closedTabs.find(({ archived }) => archived.id === archivedId)?.page
    if (page) this.browser.wakeFrom(itemId, page)
    this.closedTabs = this.closedTabs.filter(({ archived }) => archived.id !== archivedId)
    this.browser.state.archive = this.browser.state.archive.filter((archived) => archived.id !== archivedId)
  }

  private bringBack(archived: ArchivedTab): void {
    const id = this.closedTabs.find((closed) => closed.archived.id === archived.id)?.itemId ?? archived.putAway?.itemId
    const item = this.newTab(archived.url, { id, title: archived.title, activate: false, spaceId: this.browser.store.space(archived.spaceId)?.id })
    item.savedTitle = archived.putAway?.savedTitle
    this.takeFromArchive(archived.id, item.id)
    this.browser.activate(item.id)
  }

  archivedSince(profileId: ID, since: number): ArchivedTab[] {
    const spacesOfOtherProfiles = new Set(this.browser.state.spaces.filter((space) => space.profileId !== profileId).map((space) => space.id))
    return this.browser.state.archive.filter((tab) => tab.archivedAt >= since && !spacesOfOtherProfiles.has(tab.spaceId))
  }

  clearArchived(profileId: ID, since: number): void {
    const cleared = new Set(this.archivedSince(profileId, since).map((tab) => tab.id))
    this.browser.state.archive = this.browser.state.archive.filter((tab) => !cleared.has(tab.id))
    this.closedTabs = this.closedTabs.filter((closed) => !cleared.has(closed.archived.id))
    this.browser.closedPages?.endAll()
    this.browser.pruneSleeping()
    this.browser.changed()
  }

  shownOrPlaying(id: ID): boolean {
    return inAnyView(this.browser.state.windows, id) || !!this.browser.live.get(id)?.info().audible || !!this.browser.sharing?.needs(id)
  }

  autoArchive(): void {
    const hours = this.browser.state.settings.archiveAfterHours
    if (!hours) return
    const cutoff = Date.now() - hours * 3600_000
    let any = false
    this.browser.captureCurrent()
    for (const space of this.browser.state.spaces) {
      const unused = space.today.filter((item) => item.lastActive < cutoff && ARCHIVABLE.test(item.url) && !this.shownOrPlaying(item.id) && !this.browser.mayHoldText(item.id))
      if (!unused.length) continue
      this.putAway.add(unused, space)
      any = true
    }
    if (any) this.browser.changed()
  }

  unloadHiddenTabs(options?: { now?: number; underPressure?: boolean; maxHidden?: number }): ID[] {
    this.browser.captureCurrent()
    const now = options?.now ?? Date.now()
    const underPressure = options?.underPressure ?? isUnderMemoryPressure(process.getSystemMemoryInfo(), process.platform)
    const loaded = [...this.browser.live]
      .filter(([, tab]) => !tab.destroyed)
      .map(([id, tab]) => {
        const playing = tab.playing || tab.wc.isCurrentlyAudible()
        const inUse = inAnyView(this.browser.state.windows, id) || playing || this.browser.media.keepsLoaded(id) || !!this.browser.sharing?.needs(id)
        if (inUse) this.browser.profiles.renewMediaGrant(tab.wc.id, now)
        const debugged = Boolean(this.browser.extensions.debuggerOf(tab))
        const found = findItem(this.browser.state, id)
        if (!inUse) void tab.lookForText()
        return {
          id,
          inUse: inUse || debugged,
          protected: tab.wc.isLoadingMainFrame() || this.browser.profiles.hasActiveMediaGrant(tab.wc.id, now) || !!this.browser.agent?.actingIn(tab.wc),
          mayHoldText: tab.mayHoldText,
          mayNotify: !!found && found.loc.kind !== 'today' && this.browser.profiles.mayNotify(tab.profileId, tab.wc.getURL()),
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

  isClearArmed(state: PersistedState, window: Browser['cur']): boolean {
    const armed = this.clearArmed
    if (!armed || !armed.window.open || armed.window !== window || state.activeSpaceId !== armed.spaceId) return false
    const space = state.spaces.find((candidate) => candidate.id === armed.spaceId)
    if (!space || !space.today.length) return false
    const current = clearSnapshot(space)
    return current.keptIds === armed.keptIds && current.selected === armed.selected && current.splitsKey === armed.splitsKey
  }

  pruneClearArmed(): void {
    const armed = this.clearArmed
    if (!armed) return
    if (!armed.window.open) return this.disarmClear()
    const state = armed.window === this.browser.cur ? this.browser.state : stateForView(this.browser.state, armed.window.view)
    if (!this.isClearArmed(state, armed.window)) this.disarmClear()
  }

  private disarmClear(): void {
    if (!this.clearArmed) return
    clearTimeout(this.clearArmed.timer)
    this.clearArmed = undefined
  }

  private armClear(space: Space, window: Browser['cur']): void {
    if (this.clearArmed) clearTimeout(this.clearArmed.timer)
    const timer = setTimeout(() => {
      if (this.clearArmed?.timer !== timer) return
      this.clearArmed = undefined
      if (this.browser.wins.some((candidate) => candidate.open)) this.browser.emitSoon()
    }, CLEAR_ARM_MS)
    timer.unref?.()
    this.clearArmed = { spaceId: space.id, window, ...clearSnapshot(space), timer }
  }

  private protectedTodayIds(space: Space, now = Date.now()): Set<ID> {
    const openViews = this.browser.wins
      .filter((window) => window.open)
      .map((window) => (window === this.browser.cur ? viewFromState(this.browser.state, window.view.id) : window.view))
    const protectedIds = shownInSpace(this.browser.state, openViews, space.id)
    for (const window of this.browser.wins) {
      if (!window.open) continue
      for (const pane of window.layout.views) protectedIds.add(pane.id)
    }
    for (const item of space.today) {
      if (protectedIds.has(item.id)) continue
      if (this.browser.media.keepsLoaded(item.id) || this.browser.sharing?.needs(item.id) || this.browser.agent?.actedOn(item.id)) {
        protectedIds.add(item.id)
        continue
      }
      const tab = this.browser.live.get(item.id)
      if (!tab || tab.destroyed) continue
      const usesCameraOrMicrophone = this.browser.profiles.hasActiveMediaGrant(tab.wc.id, now)
      if (tab.mayHoldText || usesCameraOrMicrophone || tab.wc.isCurrentlyAudible() || this.browser.agent?.actingIn(tab.wc)) protectedIds.add(item.id)
    }
    return protectedIds
  }

  private closeTodayTabs(space: Space, remove: TabItem[], options: { armClear?: boolean; fallbackToNextActive?: boolean } = {}): void {
    const removedIds = new Set(remove.map((item) => item.id))
    const inSpace = new Set(spaceItems(this.browser.state, space).map((item) => item.id))
    const survivingPartnerIn = (splits: Space['splits'], activeId: ID | undefined) => {
      const split = activeId && removedIds.has(activeId) ? splitOf(splits, activeId) : undefined
      return split && paneIds(split.root).find((paneId) => !removedIds.has(paneId) && inSpace.has(paneId))
    }
    const survivingPartner = survivingPartnerIn(space.splits, space.activeItemId)
    const window = this.browser.cur
    const otherPartners = new Map(
      this.browser.wins
        .filter((other) => other !== window && other.open && other.layout.views.some((pane) => removedIds.has(pane.id)))
        .map((other) => [other, other.view.activeSpaceId === space.id ? survivingPartnerIn(other.view.splits[space.id] ?? [], other.view.selected[space.id]) : undefined])
    )
    for (const item of remove) {
      this.archiveClosed(item, space.id, this.browser.pageSnapshot(item.id))
      space.splits = removeFromSplits(space.splits, item.id)
      this.browser.closeLiveWithUndo(item.id)
    }
    this.mru = this.mru.filter((recent) => !removedIds.has(recent))
    space.today = space.today.filter((item) => !removedIds.has(item.id))
    const wasActiveRemoved = !!(space.activeItemId && removedIds.has(space.activeItemId))
    if (wasActiveRemoved) {
      space.activeItemId = survivingPartner ?? (options.fallbackToNextActive ? this.nextActiveAfter(space, remove[0].id) : undefined)
    }
    if (options.armClear) {
      if (space.today.length) this.armClear(space, window)
      else this.disarmClear()
    }
    for (const [other, partner] of otherPartners) {
      this.browser.inWin(other, () => (partner ? this.browser.activate(partner, false) : this.browser.layout()))
    }
    if (wasActiveRemoved && space.activeItemId) this.browser.activate(space.activeItemId)
    else this.browser.relayout()
  }

  clearToday(): void {
    const space = this.browser.space
    if (!space.today.length) return
    const window = this.browser.cur
    const armed = this.isClearArmed(this.browser.state, window)
    const protectedIds = armed ? undefined : this.protectedTodayIds(space)
    const remove = protectedIds ? space.today.filter((item) => !protectedIds.has(item.id)) : [...space.today]
    if (!remove.length) {
      this.armClear(space, window)
      this.browser.emitSoon()
      return
    }
    this.closeTodayTabs(space, remove, { armClear: true })
  }

  showStart(): void {
    const space = this.browser.space
    if (!space.activeItemId) return
    this.browser.stampActiveLeft()
    space.activeItemId = undefined
    this.browser.relayout()
  }

  lastClosed(): ArchivedTab | undefined {
    return this.closedTabs.at(-1)?.archived ?? this.browser.state.archive.find((archived) => archived.closedByHand)
  }

  reopenClosed(): void {
    const last = this.lastClosed()
    if (!last) return this.browser.toast('No closed tab to reopen')
    this.bringBack(last)
  }

  togglePin(id: ID): void {
    const found = findItem(this.browser.state, id)
    if (!found) return
    const item = found.item
    const space = found.loc.kind === 'favorite' ? this.browser.space : this.browser.store.space(found.loc.spaceId)!
    found.loc.list.splice(found.loc.index, 1)
    if (found.loc.kind === 'today') {
      const pinned: PinnedTab = { ...stripKind(item), kind: 'tab', savedUrl: item.url, savedTitle: item.savedTitle }
      delete pinned.groupId
      space.pinned.push(pinned)
      this.browser.toast('Pinned tab')
    } else {
      const unpinned = stripKind(item)
      delete unpinned.savedUrl
      delete unpinned.groupId
      space.today.unshift(unpinned)
    }
    // The next tour step can insert a tab at the front of Today, invalidating the index above.
    this.browser.tourEvent('togglePin')
    this.browser.changed()
  }

  addFavorite(id: ID): void {
    const found = findItem(this.browser.state, id)
    if (!found || found.loc.kind === 'favorite') return
    const space = this.browser.store.space(found.loc.spaceId)!
    const profile = this.browser.store.profile(space.profileId)!
    found.loc.list.splice(found.loc.index, 1)
    const fav = stripKind(found.item)
    delete fav.groupId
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
    const draggedGroupId = !isFolder && fromList === space.today ? (node as TabItem).groupId : undefined
    const group = fromList.filter((member) => {
      if (!ids.includes(member.id)) return false
      if (fromList === space.today && !isFolder && ('groupId' in member ? member.groupId : undefined) !== draggedGroupId) return false
      return true
    })
    const profileBefore = new Map(group.map((member) => [member.id, profileOfItem(this.browser.state, member.id)]))
    let index = to.index
    let nextTodayGroupId: ID | undefined
    if (!isFolder && to.section === 'today') {
      const resolved = resolveTodayGroupDrop(
        space.today,
        group.map((member) => member.id),
        to.index,
        to.groupId
      )
      index = resolved.index
      nextTodayGroupId = resolved.groupId
    }
    if (fromList === target) index -= group.filter((member) => fromList.indexOf(member) < index).length
    for (const member of group) fromList.splice(fromList.indexOf(member), 1)
    const moved = group.map((member) => {
      if (isFolder) return member
      const item = stripKind(member as TabItem)
      if (to.section === 'today') {
        delete item.savedUrl
        if (nextTodayGroupId) item.groupId = nextTodayGroupId
        else delete item.groupId
      } else {
        delete item.groupId
        item.savedUrl ??= item.url
      }
      return to.section === 'pinned' ? ({ ...item, kind: 'tab' } satisfies PinnedTab) : item
    })
    target.splice(Math.max(0, Math.min(index, target.length)), 0, ...moved)
    if (!isFolder && to.section === 'today' && split && draggedGroupId !== nextTodayGroupId) {
      const gathered = gatherSplit(space, id, id)
      space.today = gathered.today
      space.pinned = gathered.pinned
    }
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
    const item = stripKind(found.item)
    delete item.groupId
    if (found.loc.kind === 'pinned') target.pinned.push({ ...item, kind: 'tab' })
    else target.today.unshift(item)
    if (from.profileId !== target.profileId) this.browser.dropLive(id)
    else this.browser.agent?.releaseSpaceTab(from.id, id)
    if (from.activeItemId === id) {
      from.activeItemId = undefined
      this.browser.activate(id)
    } else this.browser.relayout()
  }

  detach(space: Space, id: ID): void {
    this.browser.closeLiveWithUndo(id)
    space.splits = removeFromSplits(space.splits, id)
    this.mru = this.mru.filter((recent) => recent !== id)
  }

  /** For tabs already taken out of the sidebar. */
  forgetPinned(space: Space, nodes: PinnedNode[]): void {
    const wasActive = space.activeItemId
    for (const node of walkPinned(nodes)) {
      if (node.kind !== 'tab') continue
      this.detach(space, node.id)
      if (space.activeItemId === node.id) space.activeItemId = this.nextActiveAfter(space, node.id)
    }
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
    const item = findItem(this.browser.state, id)?.item
    this.browser.closeLiveWithUndo(id)
    if (item?.savedUrl) item.url = item.savedUrl
    if (this.browser.space.activeItemId === id) this.browser.space.activeItemId = this.nextActiveAfter(this.browser.space, id)
    this.browser.relayout()
  }

  restoreArchived(id: ID): void {
    const archived = this.browser.state.archive.find((candidate) => candidate.id === id)
    if (!archived) return
    this.browser.setOverlay({ kind: 'none' }, false)
    this.bringBack(archived)
  }

  moveCanvasToSpace(id: ID, spaceId: ID): void {
    const hit = findCanvas(this.browser.state, id)
    const target = this.browser.store.space(spaceId)
    if (!hit || !target || hit.space.id === target.id) return
    this.browser.canvases.moveFiles(id, hit.space.profileId, target.profileId)
    hit.list.splice(hit.index, 1)
    target.pinned.push(hit.canvas)
    if (hit.space.activeItemId === id) hit.space.activeItemId = undefined
    this.browser.relayoutAll()
    this.browser.changed()
  }

  toggleTabGroup(id: ID): void {
    const group = this.browser.space.groups?.find((entry) => entry.id === id)
    if (!group) return
    group.collapsed = !group.collapsed
    this.browser.changed()
  }

  ungroupTabGroup(id: ID): void {
    const space = this.browser.space
    if (!space.groups?.some((entry) => entry.id === id)) return
    const ungroupedIds: ID[] = []
    for (const item of space.today) {
      if (item.groupId !== id) continue
      delete item.groupId
      ungroupedIds.push(item.id)
    }
    for (const itemId of ungroupedIds) {
      if (!splitOf(space.splits, itemId)) continue
      const gathered = gatherSplit(space, itemId)
      space.today = gathered.today
      space.pinned = gathered.pinned
    }
    this.browser.changed()
  }

  closeTabGroup(id: ID): void {
    const space = this.browser.space
    const members = space.today.filter((item) => item.groupId === id)
    if (!members.length) return
    this.closeTodayTabs(space, members, { fallbackToNextActive: true })
  }

  groupTodayTabs(options: { itemIds: ID[]; targetSpaceId: ID; existingGroupUuid?: ID; onCreated?: (groupUuid: ID) => void }): ID {
    const targetSpace = this.browser.store.space(options.targetSpaceId)
    if (!targetSpace) throw new Error('Target space not found.')
    let groupUuid = options.existingGroupUuid
    if (groupUuid) {
      if (!targetSpace.groups?.some((entry) => entry.id === groupUuid)) throw new Error('Tab group not found.')
    } else {
      const usedInts = new Set(
        this.browser.state.spaces
          .filter((candidate) => candidate.profileId === targetSpace.profileId)
          .flatMap((candidate) => (candidate.groups ?? []).map((entry) => groupIntId(entry.id)))
      )
      groupUuid = newId()
      while (usedInts.has(groupIntId(groupUuid))) groupUuid = newId()
      const created: TabGroup = { id: groupUuid, title: '', color: 'grey', collapsed: false }
      targetSpace.groups = [...(targetSpace.groups ?? []), created]
      options.onCreated?.(groupUuid)
    }
    let movedAcrossSpaces = false
    let currentWindowActiveMoved = false
    for (const itemId of options.itemIds) {
      const found = findItem(this.browser.state, itemId)
      if (!found || found.loc.kind !== 'today') continue
      const fromSpace = this.browser.store.space(found.loc.spaceId)
      if (!fromSpace || fromSpace.profileId !== targetSpace.profileId) continue
      const crossesSpace = fromSpace.id !== targetSpace.id
      if (crossesSpace) {
        const split = splitOf(fromSpace.splits, itemId)
        const partner = split && paneIds(split.root).find((paneId) => paneId !== itemId)
        fromSpace.today.splice(found.loc.index, 1)
        fromSpace.splits = removeFromSplits(fromSpace.splits, itemId)
        this.browser.agent?.releaseSpaceTab(fromSpace.id, itemId)
        if (fromSpace.activeItemId === itemId) {
          fromSpace.activeItemId = this.nextActiveAfter(fromSpace, itemId, partner)
          if (fromSpace.id === this.browser.space.id) currentWindowActiveMoved = true
        }
        found.item.groupId = groupUuid
        const range = tabGroupRange(targetSpace.today, groupUuid)
        if (range) targetSpace.today.splice(range.end + 1, 0, found.item)
        else targetSpace.today.unshift(found.item)
        movedAcrossSpaces = true
      } else {
        const range = options.existingGroupUuid ? tabGroupRange(targetSpace.today, groupUuid) : undefined
        if (range && found.item.groupId !== groupUuid) {
          targetSpace.today.splice(found.loc.index, 1)
          const updatedRange = tabGroupRange(targetSpace.today, groupUuid)!
          found.item.groupId = groupUuid
          targetSpace.today.splice(updatedRange.end + 1, 0, found.item)
        } else {
          found.item.groupId = groupUuid
        }
      }
    }
    if (movedAcrossSpaces) {
      if (currentWindowActiveMoved && this.browser.space.activeItemId) {
        this.browser.activate(this.browser.space.activeItemId, false)
        this.browser.relayoutAll()
      } else {
        this.browser.relayoutAll()
        this.browser.changed()
      }
    } else {
      this.browser.changed()
    }
    return groupUuid
  }

  ungroupTodayTabs(itemIds: ID[]): void {
    let mutated = false
    for (const itemId of itemIds) {
      const found = findItem(this.browser.state, itemId)
      if (found?.loc.kind === 'today' && found.item.groupId !== undefined) {
        delete found.item.groupId
        mutated = true
        const space = this.browser.store.space(found.loc.spaceId)
        if (space && splitOf(space.splits, itemId)) {
          const gathered = gatherSplit(space, itemId)
          space.today = gathered.today
          space.pinned = gathered.pinned
        }
      }
    }
    if (mutated) this.browser.changed()
  }

  updateTabGroup(groupUuid: ID, patch: { title?: string; color?: TabGroupColor; collapsed?: boolean }): boolean {
    for (const space of this.browser.state.spaces) {
      const group = space.groups?.find((entry) => entry.id === groupUuid)
      if (!group) continue
      if (patch.title !== undefined) group.title = patch.title
      if (patch.color !== undefined) group.color = patch.color
      if (patch.collapsed !== undefined) group.collapsed = patch.collapsed
      this.browser.changed()
      return true
    }
    return false
  }
}
