import type { NavigationEntry } from 'electron'
import { pruneAbandonedTemps, readSavedFile, writeFileAtomic, writeFileAtomicAsync } from './atomic-file.ts'
import type { ID } from '../../shared/types'
import { withoutSignIn } from '../../shared/url.ts'
import type { LiveTab, SleepingSnapshot } from './tab'

const MOST_BACK = 10
const MOST_FORWARD = 5
const SAVE_DELAY = 2000
const SHORT_WEB_ADDRESS = /^https?:.{1,4000}$/

// Never `pageState`: Chromium puts what was typed into the page there.
const addressesAndTitles = (entries: NavigationEntry[]) => entries.filter(({ url }) => SHORT_WEB_ADDRESS.test(url)).map(({ url, title }) => ({ url: withoutSignIn(url), title }))

function whatToKeep({ entries, index, url, profileId }: SleepingSnapshot): SleepingSnapshot {
  const upToHere = addressesAndTitles(entries.slice(0, index + 1)).slice(-MOST_BACK - 1)
  const ahead = addressesAndTitles(entries.slice(index + 1)).slice(0, MOST_FORWARD)
  return { entries: [...upToHere, ...ahead], index: upToHere.length - 1, url, profileId }
}

function readHistories(file: string): Map<ID, SleepingSnapshot> {
  pruneAbandonedTemps(file)
  try {
    const saved = JSON.parse(readSavedFile(file) ?? '[]') as [ID, SleepingSnapshot][]
    return new Map(saved.filter(([, { entries, index, url }]) => Number.isInteger(index) && entries[index].url === url))
  } catch (error) {
    // Never the error itself: a JSON error quotes a piece of the file, which names sites.
    console.error('[tabs] could not read where Back leads:', (error as Error).name)
    return new Map()
  }
}

export class TabHistories {
  readonly kept: Map<ID, SleepingSnapshot>
  private readonly changedTabs = new Map<ID, LiveTab>()
  private saveTimer: NodeJS.Timeout | undefined
  private readonly file: string

  constructor(file: string) {
    this.file = file
    this.kept = readHistories(file)
  }

  tabChanged(tab: LiveTab): void {
    this.changedTabs.set(tab.itemId, tab)
    this.saveSoon()
  }

  keep(id: ID, snapshot: SleepingSnapshot): void {
    if (SHORT_WEB_ADDRESS.test(snapshot.url)) this.kept.set(id, whatToKeep(snapshot))
    this.saveSoon()
  }

  forget(id: ID): void {
    this.changedTabs.delete(id)
    if (this.kept.delete(id)) this.saveSoon()
  }

  forgetProfile(profileId: ID): void {
    this.captureChangedTabs()
    for (const [id, snapshot] of this.kept) if (snapshot.profileId === profileId) this.kept.delete(id)
    void this.save()
  }

  flush(): void {
    writeFileAtomic(this.file, this.prepareSave())
  }

  private async save(): Promise<void> {
    try {
      await writeFileAtomicAsync(this.file, this.prepareSave())
    } catch (error) {
      console.error('[tabs] could not save where Back leads', error)
      this.saveSoon()
    }
  }

  private saveSoon(): void {
    this.saveTimer ??= setTimeout(() => void this.save(), SAVE_DELAY)
  }

  private prepareSave(): string {
    this.captureChangedTabs()
    clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    return JSON.stringify([...this.kept])
  }

  private captureChangedTabs(): void {
    for (const [id, tab] of this.changedTabs) {
      const snapshot = tab.captureSnapshot()
      if (snapshot) this.keep(id, snapshot)
    }
    this.changedTabs.clear()
  }
}
