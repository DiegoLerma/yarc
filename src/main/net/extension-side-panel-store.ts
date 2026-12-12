import { readFileSync } from 'node:fs'
import { writeFileAtomic } from '../core/atomic-file'
import type { PersistedSidePanelEntry, SidePanelRegistry } from './extension-side-panel-state'

export class SidePanelStore {
  private lastSavedJson = ''

  constructor(private readonly stateFile: string) {}

  load(registry: SidePanelRegistry): void {
    try {
      const text = readFileSync(this.stateFile, 'utf8')
      const parsed = JSON.parse(text) as Record<string, PersistedSidePanelEntry>
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        registry.importPersisted(parsed)
        this.lastSavedJson = JSON.stringify(registry.exportPersisted())
      }
    } catch {}
  }

  save(registry: SidePanelRegistry): void {
    const nextJson = JSON.stringify(registry.exportPersisted())
    if (nextJson === this.lastSavedJson) return
    try {
      writeFileAtomic(this.stateFile, nextJson)
      this.lastSavedJson = nextJson
    } catch {}
  }
}
