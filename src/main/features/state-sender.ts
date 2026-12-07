import type { IncomingAppState } from '../../shared/state-sync.ts'
import type { AppState, ArchivedTab, ID } from '../../shared/types.ts'

interface SentArchive {
  items: ArchivedTab[]
  spaceIds: ID[]
}

function sameArchive(sent: SentArchive | undefined, current: ArchivedTab[]): boolean {
  if (!sent || sent.items.length !== current.length) return false
  for (let index = 0; index < current.length; index++) {
    if (sent.items[index] !== current[index] || sent.spaceIds[index] !== current[index].spaceId) return false
  }
  return true
}

const sentArchiveOf = (archive: ArchivedTab[]): SentArchive => ({ items: archive.slice(), spaceIds: archive.map((tab) => tab.spaceId) })

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function cloneValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneValue)
  if (!isPlainObject(value)) return value
  const copy: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) copy[key] = cloneValue(entry)
  return copy
}

function cloneBody(snap: AppState): Record<string, unknown> {
  const copy: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(snap)) {
    if (key !== 'archive') copy[key] = cloneValue(entry)
  }
  return copy
}

function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    for (let index = 0; index < left.length; index++) if (!sameValue(left[index], right[index])) return false
    return true
  }
  if (!isPlainObject(left) || !isPlainObject(right)) return false
  const leftKeys = Object.keys(left)
  if (leftKeys.length !== Object.keys(right).length) return false
  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(right, key) || !sameValue(left[key], right[key])) return false
  }
  return true
}

function sameBody(prev: Record<string, unknown>, snap: AppState): boolean {
  const nextObj = snap as unknown as Record<string, unknown>
  let count = 0
  for (const key of Object.keys(nextObj)) {
    if (key === 'archive') continue
    count++
    if (!Object.prototype.hasOwnProperty.call(prev, key) || !sameValue(prev[key], nextObj[key])) return false
  }
  return count === Object.keys(prev).length
}

export class StateTarget {
  private body: Record<string, unknown> | undefined
  private archive: SentArchive | undefined

  reset(): void {
    this.body = undefined
    this.archive = undefined
  }

  record(snap: AppState, archive?: ArchivedTab[]): void {
    this.body = cloneBody(snap)
    this.archive = archive ? sentArchiveOf(archive) : undefined
  }

  payloadFor(snap: AppState, archive?: ArchivedTab[]): IncomingAppState {
    const archiveUnchanged = !!archive && sameArchive(this.archive, archive)
    const payload: IncomingAppState = archiveUnchanged ? { ...snap, archive: undefined } : snap
    this.record(snap, archive)
    return payload
  }

  payloadIfChanged(snap: AppState, archive?: ArchivedTab[]): IncomingAppState | undefined {
    const archiveUnchanged = !archive ? this.archive === undefined : sameArchive(this.archive, archive)
    if (this.body && archiveUnchanged && sameBody(this.body, snap)) return undefined
    return this.payloadFor(snap, archive)
  }
}
