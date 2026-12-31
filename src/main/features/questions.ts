import type { ID } from '../../shared/types'
import type { Browser } from '../browser'

export interface Question {
  message: string
  detail: string
  /** What saying yes does: the button's name. */
  button: string
  /** The other button's name, and the default. Cancel without it. */
  cancel?: string
  harmless?: boolean
}

export const CLEARING_THE_ARCHIVE: Question = { message: 'Clear the archive?', detail: 'Archived tabs from every space will be removed. This can’t be undone.', button: 'Clear' }

export const PROTECTED_FOLDER: Question = { message: 'Websites can’t use this folder', detail: 'It holds files that belong to your computer. Choose another one.', button: 'Choose Another', harmless: true }

export const SAVING_WITHOUT_EDITS: Question = { message: 'Save the PDF without what you filled in?', detail: 'YARC couldn’t copy your changes. They are still in the tab.', button: 'Save Without Changes', harmless: true }

export const leavingPage = (site: string): Question => ({ message: site ? `Leave ${site}?` : 'Leave this page?', detail: 'What you changed on this page may not be saved.', button: 'Leave', cancel: 'Stay' })

export const openingManyPages = (count: number): Question => ({ message: `Open ${count} pages?`, detail: 'Each gets a tab of its own.', button: `Open ${count} Pages`, harmless: true })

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

export function forgettingSite(site: string, page: string, losesText: boolean, losesClosedPage: boolean): Question {
  const gone = page === site ? 'You’ll be signed out, and what it saved is deleted.' : `You’ll be signed out of everything on ${site}, and what ${page} saved is deleted.`
  const lost = losesClosedPage ? ', and what you typed there or in a tab you just closed is lost' : losesText ? ', and what you typed there is lost' : ''
  return { message: `Forget ${site}?`, detail: `${gone} Its open tabs reload${lost}.`, button: 'Forget' }
}

export function removingExtension(browser: Browser, profileId: ID, id: string): Question {
  const extension = browser.extensionList[profileId]?.find((listed) => listed.id === id)
  const name = extension?.name ?? 'this extension'
  const profile = browser.store.profile(profileId)?.name ?? 'this profile'
  const folderStays = extension?.unpacked ? ' Its folder stays where it is.' : ''
  return { message: `Remove “${name}”?`, detail: `It is removed from the profile “${profile}”, along with its data.${folderStays}`, button: 'Remove' }
}
