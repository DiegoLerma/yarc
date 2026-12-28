import type { Extension, Session } from 'electron'
import { checkForUpdates, downloadExtensionFromURL, uninstallExtension } from 'electron-chrome-web-store'
import { existsSync, readFileSync } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { ExtensionInfo } from '../../shared/types'
import { writeFileAtomic } from '../core/atomic-file'
import type { ExtensionAccess, Manifest } from './extension-access'
import { wantsInWords } from './extension-permissions'
import { foldersIn, isInside } from './unpacked-extensions'

const CHECK_EVERY = 5 * 3600_000
const FIRST_CHECK_AFTER = 60_000
/** The library names a version's folder so once all of it is there. */
const WHOLE_VERSION = /_0$/
const DECLINED = 'declined.json'

type StoreUpdate = Awaited<ReturnType<typeof checkForUpdates>>[number]

interface WaitingUpdate {
  folder: string
  manifest: Manifest
  declined: string[]
}

const byVersion = (first: string, second: string): number => first.localeCompare(second, 'en', { numeric: true })
const removeFolder = (folder: string): Promise<void> => rm(folder, { recursive: true, force: true })
const warn = (err: unknown): void => console.warn('[extensions] update failed', err)
const versionsIn = (folder: string): string[] => foldersIn(folder).filter((name) => WHOLE_VERSION.test(name)).sort(byVersion).map((name) => join(folder, name))

/** The store's new versions of a profile's extensions. Each is kept in `waitingRoom`, where a start doesn't look for extensions, and takes the place of the one you have only when it wants nothing you haven't allowed. */
export class ExtensionUpdates {
  /** Unloaded for a moment, not gone. */
  replacing?: string
  private readonly waiting = new Map<string, WaitingUpdate>()
  private lastTurn: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly session: Session,
    private readonly installed: string,
    private readonly waitingRoom: string,
    private readonly access: ExtensionAccess,
    private readonly changed: () => void
  ) {
    for (const extensionId of foldersIn(waitingRoom)) {
      const newest = versionsIn(join(waitingRoom, extensionId)).at(-1)
      try {
        if (newest && existsSync(join(installed, extensionId))) this.keepWaiting(extensionId, newest)
      } catch (err) {
        warn(err)
      }
      void this.tidy(extensionId).catch(warn)
    }
  }

  /** After a crash the version that was to be replaced can still lie beside a new one that Chromium refuses. */
  async loadVersionBeforeRefused(): Promise<void> {
    for (const extensionId of foldersIn(this.installed)) {
      const [before, newest] = versionsIn(join(this.installed, extensionId)).slice(-2)
      if (!newest || this.session.extensions.getExtension(extensionId)) continue
      await removeFolder(newest).catch(warn)
      await this.session.extensions.loadExtension(before).catch(warn)
    }
  }

  keepChecking(): void {
    const check = () => this.check().catch(warn)
    setTimeout(check, FIRST_CHECK_AFTER)
    setInterval(check, CHECK_EVERY)
  }

  async check(): Promise<void> {
    for (const update of await checkForUpdates(this.session)) await this.download(update).catch(warn)
    for (const extensionId of [...this.waiting.keys()]) await this.install(extensionId, []).catch(warn)
    this.changed()
  }

  waitingFor(extensionId: string): ExtensionInfo['update'] {
    const update = this.installedFromStore(extensionId) && this.waiting.get(extensionId)
    const wants = update ? this.wants(extensionId, update) : []
    return update && wants.length ? { wants, undecided: wants.some((wish) => !update.declined.includes(wish)) } : undefined
  }

  /** A version that wants something else than `allowed` goes on waiting. */
  install(extensionId: string, allowed: string[]): Promise<void> {
    return this.inTurn(async () => {
      const current = this.installedFromStore(extensionId)
      const update = this.waiting.get(extensionId)
      if (!current || !update || this.wants(extensionId, update).some((wish) => !allowed.includes(wish))) return
      const folder = join(this.installed, extensionId, basename(update.folder))
      await rename(update.folder, folder)
      this.waiting.delete(extensionId)
      await this.replace(extensionId, current.path, folder)
      await Promise.all([removeFolder(current.path), this.tidy(extensionId)]).catch(warn)
    })
  }

  decline(extensionId: string, wants: string[]): void {
    const update = this.waiting.get(extensionId)
    if (!update) return
    update.declined = wants
    writeFileAtomic(join(this.waitingRoom, extensionId, DECLINED), JSON.stringify(wants))
    this.changed()
  }

  uninstall(extensionId: string): Promise<void> {
    return this.inTurn(async () => {
      this.waiting.delete(extensionId)
      await uninstallExtension(extensionId, { session: this.session, extensionsPath: this.installed })
      await this.tidy(extensionId)
    })
  }

  private async download({ extension, id, version, url }: StoreUpdate): Promise<void> {
    const folder = join(this.waitingRoom, id, `${version}_0`)
    if (!isInside(this.installed, extension.path) || this.waiting.get(id)?.folder === folder) return
    try {
      const downloaded = await downloadExtensionFromURL(url, this.waitingRoom, id)
      if (downloaded !== folder) {
        await removeFolder(downloaded)
        throw new Error(`the store announced ${version} and sent another version`)
      }
      const stillInstalled = this.installedFromStore(id)?.path === extension.path
      if (stillInstalled) this.keepWaiting(id, folder)
    } finally {
      await this.tidy(id)
    }
  }

  private async replace(extensionId: string, current: string, next: string): Promise<void> {
    const { extensions } = this.session
    this.replacing = extensionId
    try {
      extensions.removeExtension(extensionId)
      await extensions.loadExtension(next)
    } catch (err) {
      await removeFolder(next).catch(warn)
      await extensions.loadExtension(current)
      throw err
    } finally {
      this.replacing = undefined
    }
  }

  private installedFromStore(extensionId: string): Extension | undefined {
    const extension = this.session.extensions.getExtension(extensionId)
    return extension && isInside(this.installed, extension.path) ? extension : undefined
  }

  private wants(extensionId: string, { manifest }: WaitingUpdate): string[] {
    return wantsInWords(this.access.missingFor(extensionId, manifest))
  }

  private keepWaiting(extensionId: string, folder: string): void {
    const declined = join(this.waitingRoom, extensionId, DECLINED)
    this.waiting.set(extensionId, {
      folder,
      manifest: JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')) as Manifest,
      declined: existsSync(declined) ? (JSON.parse(readFileSync(declined, 'utf8')) as string[]) : []
    })
  }

  private async tidy(extensionId: string): Promise<void> {
    const room = join(this.waitingRoom, extensionId)
    const kept = this.waiting.get(extensionId)?.folder
    const leftovers = kept ? foldersIn(room).map((folder) => join(room, folder)).filter((folder) => folder !== kept) : [room]
    await Promise.all(leftovers.map(removeFolder))
  }

  private inTurn(task: () => Promise<void>): Promise<void> {
    const turn = this.lastTurn.then(task)
    this.lastTurn = turn.catch(() => {})
    return turn
  }
}
