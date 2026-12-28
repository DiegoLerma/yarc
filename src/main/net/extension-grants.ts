import { existsSync, readFileSync } from 'node:fs'
import { writeFileAtomic } from '../core/atomic-file.ts'

export interface Grant {
  origins: string[]
  permissions: string[]
}

export function readGrants(file: string): Record<string, Grant> {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, Grant>
  } catch {
    return {}
  }
}

/** What the user allowed extensions beyond what their manifests require (chrome.permissions.request), per profile. */
export class ExtensionGrants {
  private file: string
  private all: Record<string, Grant>

  constructor(file: string, untilSaved: Record<string, Grant> = {}) {
    this.file = file
    this.all = existsSync(file) ? readGrants(file) : untilSaved
  }

  get(extensionId: string): Grant {
    return this.all[extensionId] ?? { origins: [], permissions: [] }
  }

  set(extensionId: string, grant: Grant): void {
    this.all[extensionId] = grant
    this.save()
  }

  forget(extensionId: string): void {
    if (!(extensionId in this.all)) return
    delete this.all[extensionId]
    this.save()
  }

  private save(): void {
    try {
      writeFileAtomic(this.file, JSON.stringify(this.all))
    } catch (err) {
      console.warn('[extensions] could not save granted permissions', err)
    }
  }
}
