import type { ID } from '../../shared/types'
import type { Browser } from '../browser'

export interface Question {
  message: string
  detail: string
  /** What saying yes does: the button's name. Cancel is the other one, and the default. */
  button: string
  harmless?: boolean
}

export const CLEARING_THE_ARCHIVE: Question = { message: 'Clear the archive?', detail: 'Archived tabs from every space will be removed. This can’t be undone.', button: 'Clear' }

export const SAVING_WITHOUT_EDITS: Question = { message: 'Save the PDF without what you filled in?', detail: 'YARC couldn’t copy your changes. They are still in the tab.', button: 'Save Without Changes', harmless: true }

export const stoppingDownloads = (names: string[]): Question =>
  names.length === 1
    ? { message: 'A download is still running', detail: `${names[0]} stops if you quit now.`, button: 'Quit Anyway' }
    : { message: `${names.length} downloads are still running`, detail: 'They stop if you quit now.', button: 'Quit Anyway' }

export function deletingSpace(browser: Browser, id: ID): Question | undefined {
  const { spaces } = browser.state
  const space = browser.store.space(id)
  if (!space) return undefined
  const profile = browser.store.profile(space.profileId)?.name ?? 'this profile'
  const sharing = spaces.filter((other) => other.id !== id && other.profileId === space.profileId).map((other) => other.name)
  const whatOfTheProfile = sharing.length
    ? `The profile “${profile}” is kept, because ${sharing.join(', ')} still use${sharing.length === 1 ? 's' : ''} it.`
    : `No other space uses the profile “${profile}”, so its logins, cookies, history, favorites and extensions will be deleted too.`
  return { message: `Delete the space “${space.name}”?`, detail: `Its pinned and open tabs will be removed. ${whatOfTheProfile}`, button: 'Delete' }
}

export function removingExtension(browser: Browser, profileId: ID, id: string): Question {
  const extension = browser.extensionList[profileId]?.find((listed) => listed.id === id)
  const name = extension?.name ?? 'this extension'
  const profile = browser.store.profile(profileId)?.name ?? 'this profile'
  const folderStays = extension?.unpacked ? ' Its folder stays where it is.' : ''
  return { message: `Remove “${name}”?`, detail: `It is removed from the profile “${profile}”, along with its data.${folderStays}`, button: 'Remove' }
}
