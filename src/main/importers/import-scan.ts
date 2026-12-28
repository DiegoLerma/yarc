import type { FoundChoice } from './index'
import type { ImportChoice } from '../../shared/types'

export class ImportScan {
  found?: FoundChoice[]
  private scan?: Promise<void>
  private readonly onFound: () => void

  constructor(onFound: () => void) {
    this.onFound = onFound
  }

  rows(): ImportChoice[] | undefined {
    this.scan ??= import('./index')
      .then(({ findImportChoices }) => findImportChoices())
      .catch(() => [])
      .then((found) => {
        this.found = found
        this.onFound()
      })
    return this.found?.map(({ id, browser, name, detail, ticked }) => ({ id, browser, name, detail, ticked }))
  }

  chosen(ids: string[]): FoundChoice[] {
    return (this.found ?? []).filter((choice) => ids.includes(choice.id))
  }
}
