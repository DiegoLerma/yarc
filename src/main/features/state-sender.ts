import { APP_STATE_FIELDS, deepEqual, diffLive, type IncomingAppState, type LivePatch } from '../../shared/state-sync.ts'
import type { AppState, ArchivedTab, ID, LiveInfo } from '../../shared/types.ts'

const STRUCTURE_KEYS = (Object.keys(APP_STATE_FIELDS) as (keyof AppState)[]).filter((key) => APP_STATE_FIELDS[key] === 'structure')
const PANEL_KEYS = (Object.keys(APP_STATE_FIELDS) as (keyof AppState)[]).filter((key) => APP_STATE_FIELDS[key] === 'panel' && key !== 'archive')

interface SentViewState {
  live: Record<ID, LiveInfo>
  peekKey: string
  mediaKey: string
  layoutKey: string
  activeSpaceId: ID
  activeItemId: ID | null
  seaMoving: boolean
  maximized: boolean
  fullscreen: boolean
}

interface SentArchive {
  items: ArchivedTab[]
  spaceIds: ID[]
}

export interface OverlayPanelSpec {
  archive?: ArchivedTab[]
}

export type PlannedSend =
  | { kind: 'none' }
  | { kind: 'live'; patch: LivePatch }
  | { kind: 'full'; payload: IncomingAppState }

function cloneStructureValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneStructureValue)
  if (!value || typeof value !== 'object') return value
  const record = value as Record<string, unknown>
  const isTab = 'url' in record
  const copy: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(record)) {
    if (entry === undefined || key === 'activeItemId' || (key === 'lastActive' && isTab)) continue
    copy[key] = cloneStructureValue(entry)
  }
  return copy
}

export function captureStructure(snap: AppState): Record<string, unknown> {
  const fields: Record<string, unknown> = {}
  for (const key of STRUCTURE_KEYS) fields[key] = cloneStructureValue(snap[key])
  return fields
}

function panelKeyOf(snap: AppState): string {
  const panel: Record<string, unknown> = {}
  for (const key of PANEL_KEYS) panel[key] = snap[key]
  return JSON.stringify(panel)
}

function sentViewOf(snap: AppState): SentViewState {
  const space = snap.spaces.find((candidate) => candidate.id === snap.activeSpaceId) ?? snap.spaces[0]
  return {
    live: snap.live,
    peekKey: JSON.stringify(snap.peek) ?? '',
    mediaKey: JSON.stringify(snap.media),
    layoutKey: JSON.stringify(snap.layout),
    activeSpaceId: snap.activeSpaceId,
    activeItemId: space?.activeItemId ?? null,
    seaMoving: snap.seaMoving,
    maximized: snap.maximized,
    fullscreen: snap.fullscreen
  }
}

function buildLivePatch(prev: SentViewState, next: SentViewState, snap: AppState): LivePatch | undefined {
  const patch: LivePatch = {}
  const { liveSet, liveDeleted } = diffLive(prev.live, next.live)
  if (liveSet) patch.liveSet = liveSet
  if (liveDeleted) patch.liveDeleted = liveDeleted
  if (prev.peekKey !== next.peekKey) patch.peek = snap.peek ?? null
  if (prev.mediaKey !== next.mediaKey) patch.media = snap.media
  if (prev.layoutKey !== next.layoutKey) patch.layout = snap.layout
  if (prev.activeSpaceId !== next.activeSpaceId) patch.activeSpaceId = next.activeSpaceId
  if (prev.activeItemId !== next.activeItemId || prev.activeSpaceId !== next.activeSpaceId) patch.activeItemId = next.activeItemId
  if (prev.seaMoving !== next.seaMoving) patch.seaMoving = next.seaMoving
  if (prev.maximized !== next.maximized) patch.maximized = next.maximized
  if (prev.fullscreen !== next.fullscreen) patch.fullscreen = next.fullscreen
  return Object.keys(patch).length > 0 ? patch : undefined
}

function sameArchive(sent: SentArchive | undefined, current: ArchivedTab[]): boolean {
  if (!sent || sent.items.length !== current.length) return false
  for (let index = 0; index < current.length; index++) {
    if (sent.items[index] !== current[index] || sent.spaceIds[index] !== current[index].spaceId) return false
  }
  return true
}

const sentArchiveOf = (archive: ArchivedTab[]): SentArchive => ({ items: archive.slice(), spaceIds: archive.map((tab) => tab.spaceId) })

export class StateTarget {
  private structure: Record<string, unknown> | undefined
  private view: SentViewState | undefined
  private archive: SentArchive | undefined
  private panelKey: string | undefined

  resetPanel(): void {
    this.archive = undefined
    this.panelKey = undefined
  }

  recordFull(snap: AppState, panel?: OverlayPanelSpec, structure = captureStructure(snap)): void {
    this.structure = structure
    this.view = sentViewOf(snap)
    this.archive = panel?.archive ? sentArchiveOf(panel.archive) : undefined
    this.panelKey = panel ? panelKeyOf(snap) : undefined
  }

  prepareFull(snap: AppState, panel?: OverlayPanelSpec, structure = captureStructure(snap)): IncomingAppState {
    const archiveUnchanged = !!panel?.archive && sameArchive(this.archive, panel.archive)
    const payload: IncomingAppState = archiveUnchanged ? { ...snap, archive: undefined } : snap
    this.recordFull(snap, panel, structure)
    return payload
  }

  plan(snap: AppState, panel?: OverlayPanelSpec, structure = captureStructure(snap)): PlannedSend {
    const view = sentViewOf(snap)
    const archiveUnchanged = !panel?.archive ? this.archive === undefined : sameArchive(this.archive, panel.archive)
    const nextPanelKey = panel ? panelKeyOf(snap) : undefined
    const panelKeyUnchanged = this.panelKey === nextPanelKey
    if (this.structure && this.view && archiveUnchanged && panelKeyUnchanged && deepEqual(this.structure, structure)) {
      const patch = buildLivePatch(this.view, view, snap)
      if (!patch) return { kind: 'none' }
      this.view = view
      return { kind: 'live', patch }
    }
    return { kind: 'full', payload: this.prepareFull(snap, panel, structure) }
  }
}
