import type { CommandId } from '../../shared/keymap'
import { findItem, type FoundItem } from '../../shared/tree'
import type { Browser } from '../browser'

const NEEDS_PAGE = new Set<CommandId>([
  'copyUrl', 'copyUrlMarkdown', 'togglePin', 'devtools', 'reload', 'hardReload', 'zoomIn', 'zoomOut', 'zoomReset', 'duplicate', 'openInChrome',
  'print', 'savePage', 'savePagePdf', 'readPage', 'viewSource', 'muteTab', 'renameTab', 'capture', 'bendSite', 'zapSomething', 'reloadWithoutBends', 'sitePanel'
])
const NEEDS_PAGE_OR_CANVAS = new Set<CommandId>(['closeTab', 'find'])
const NOT_IN_INCOGNITO = new Set<CommandId>(['clearData', 'newCanvas', 'capture', 'bendSite', 'zapSomething', 'toggleAiChat', 'summarizePage'])

export const needsPage = (id: CommandId): boolean => NEEDS_PAGE.has(id) || NEEDS_PAGE_OR_CANVAS.has(id)

export function activeTabPlace({ space, state }: Browser): FoundItem['loc']['kind'] | undefined {
  return space.activeItemId ? findItem(state, space.activeItemId)?.loc.kind : undefined
}

/** Whether the command would do anything in the window in front, so nothing offers it when it wouldn't. */
export function canRun(browser: Browser, id: CommandId): boolean {
  const { activeItemId } = browser.space
  if (id === 'lockTitleBar') return browser.window.ownButtons
  if (browser.incognito && NOT_IN_INCOGNITO.has(id)) return false
  if (id === 'renameTab') return ['today', 'pinned'].includes(activeTabPlace(browser) ?? '')
  if (browser.activeTab()) return true
  return NEEDS_PAGE_OR_CANVAS.has(id) ? !!activeItemId : !NEEDS_PAGE.has(id)
}
