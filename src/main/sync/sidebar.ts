import { readFileSync, rmSync } from 'node:fs'
import type { SpaceLinking } from '../../shared/sync'
import type { Bend } from '../../shared/bends.ts'
import type { ID, PersistedState } from '../../shared/types'
import { newSyncId, writeAtomic, type SyncEngine } from './engine.ts'
import { alive, mergeMaps, ownEntries, settleSavedUrls, sidebarValues, stampChanges, type SidebarMap } from './sidebar-map.ts'
import { freshInstallLinks, hasOwnSidebar, linkProfiles, newSyncedSpaceIds, spaceLinking } from './space-link.ts'

export interface SidebarHost {
  readonly state: PersistedState
  readonly mac: boolean
  bends(): readonly Bend[]
  applySidebar(map: SidebarMap, links: Record<ID, ID>): void
  /** Its history starts over under its new key. */
  profileRekeyed(profileId: ID): void
  saveState(): void
  /** Resolves a cached `yarc://favicon/` URL back to a `data:` URI for new `look/` entries. */
  faviconData?(favicon: string): string | undefined
}

const CHECK_DELAY = 2_000

/** Spaces, pinned tabs, favorites and settings, as one sealed file per device that every device merges (docs/history-sync.md). */
export class SidebarSync {
  linking: SpaceLinking | undefined
  private base: SidebarMap | undefined
  private readonly file: string
  private readonly folderId: string
  private readonly deviceId: string
  private readonly host: SidebarHost
  private sentValues = ''
  private checkTimer: NodeJS.Timeout | undefined

  constructor(file: string, folderId: string, deviceId: string, host: SidebarHost) {
    this.file = file
    this.folderId = folderId
    this.deviceId = deviceId
    this.host = host
    this.base = this.load()
  }

  /** Profiles a synced space or favorite already names: history sync mustn't give them another key. */
  knownProfileKeys(): Set<string> {
    return new Set(Object.keys(this.base ?? {}).flatMap((key) => (key.startsWith('profile/') && alive(this.base!, key) ? [key.slice(8)] : [])))
  }

  async pass(engine: SyncEngine): Promise<void> {
    this.giveProfilesKeys()
    const { entries: remote, complete } = await engine.readSidebars()
    if (!this.base) {
      // Deciding on half the files could skip Link your spaces, or send this computer's defaults to all the others.
      if (!complete) return
      const state = this.host.state
      if (newSyncedSpaceIds(state, remote).length && hasOwnSidebar(state)) {
        this.linking = spaceLinking(state, remote)
        return
      }
      this.link(remote, freshInstallLinks(state, remote))
    }
    const local = stampChanges(this.base!, this.values(), this.deviceId, undefined, this.host.faviconData)
    const merged = mergeMaps(local, remote)
    if (differs(merged, local)) this.host.applySidebar(merged, {})
    this.record(merged)
    engine.writeSidebar(ownEntries(this.base!, this.deviceId))
  }

  async answerLinking(engine: SyncEngine, links: Record<ID, ID>): Promise<void> {
    if (!this.linking) return
    const known = new Set(this.linking.synced.map((space) => space.id))
    const { entries, complete } = await engine.readSidebars()
    if (!complete) return
    this.linking = undefined
    this.link(entries, Object.fromEntries(Object.entries(links).filter(([, synced]) => known.has(synced))))
  }

  /** At quit, synchronously: edits made since the last pass. */
  sendNow(engine: SyncEngine): void {
    this.stop()
    if (!this.base) return
    this.record(this.base)
    engine.writeSidebar(ownEntries(this.base, this.deviceId))
  }

  /** Called on every state change; a pass follows only when something the sync carries changed. */
  changedSoon(sendSoon: () => void): void {
    if (this.checkTimer || !this.base) return
    this.checkTimer = setTimeout(() => {
      this.checkTimer = undefined
      if (this.comparableValues() !== this.sentValues) sendSoon()
    }, CHECK_DELAY)
  }

  stop(): void {
    clearTimeout(this.checkTimer)
    this.checkTimer = undefined
  }

  forget(): void {
    this.stop()
    this.base = undefined
    this.linking = undefined
    rmSync(this.file, { force: true })
  }

  private link(remote: SidebarMap, links: Record<ID, ID>): void {
    const state = this.host.state
    const keys = new Map(state.profiles.map((profile) => [profile.id, profile.syncKey]))
    linkProfiles(state, remote, links)
    for (const profile of state.profiles) if (keys.get(profile.id) !== profile.syncKey) this.host.profileRekeyed(profile.id)
    if (Object.keys(remote).length) this.host.applySidebar(remote, links)
    this.save(remote)
  }

  private record(merged: SidebarMap): void {
    const values = this.values()
    const next = stampChanges(merged, values, this.deviceId, undefined, this.host.faviconData)
    this.sentValues = comparable(values)
    if (!this.base || differs(next, this.base)) this.save(next)
  }

  private save(map: SidebarMap): void {
    this.base = map
    writeAtomic(this.file, Buffer.from(JSON.stringify({ folderId: this.folderId, map })))
  }

  private comparableValues(): string {
    return comparable(this.values())
  }

  private values(): Map<string, unknown> {
    return sidebarValues(this.host.state, this.host.mac, this.host.bends())
  }

  private giveProfilesKeys(): void {
    const missing = this.host.state.profiles.filter((profile) => !profile.syncKey)
    for (const profile of missing) profile.syncKey = newSyncId()
    if (settleSavedUrls(this.host.state) || missing.length) this.host.saveState()
  }

  private load(): SidebarMap | undefined {
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8')) as { folderId: string; map: SidebarMap }
      return saved.folderId === this.folderId ? saved.map : undefined
    } catch {
      return undefined
    }
  }
}

function differs(map: SidebarMap, other: SidebarMap): boolean {
  return Object.keys(map).length !== Object.keys(other).length || Object.keys(map).some((key) => map[key] !== other[key])
}

/** Without titles and icons, which change as pages are browsed and are only sent once. */
function comparable(values: Map<string, unknown>): string {
  return JSON.stringify([...values].filter(([key]) => !key.startsWith('look/')))
}
