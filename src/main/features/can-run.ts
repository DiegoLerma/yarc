import type { CommandId } from '../../shared/keymap'
import { findItem } from '../../shared/tree'
import type { Browser } from '../browser'

const NEEDS_PAGE = new Set<CommandId>([
  'copyUrl', 'copyUrlMarkdown', 'togglePin', 'devtools', 'reload', 'hardReload', 'zoomIn', 'zoomOut', 'zoomReset', 'duplicate', 'openInChrome',
  'print', 'savePage', 'savePagePdf', 'viewSource', 'muteTab', 'renameTab', 'capture', 'bendSite', 'zapSomething', 'reloadWithoutBends'
])
const NEEDS_PAGE_OR_CANVAS = new Set<CommandId>(['closeTab', 'find'])

export const needsPage = (id: CommandId): boolean => NEEDS_PAGE.has(id) || NEEDS_PAGE_OR_CANVAS.has(id)

/** Whether the command would do anything in the window in front, so nothing offers it when it wouldn't. */
export function canRun(browser: Browser, id: CommandId): boolean {
  const { activeItemId } = browser.space
  if (id === 'lockTitleBar') return browser.window.ownButtons
  if (id === 'clearData') return !browser.incognito
  const place = activeItemId && findItem(browser.state, activeItemId)?.loc.kind
  if (id === 'renameTab') return place === 'today' || place === 'pinned'
  if (browser.activeTab()) return true
  return NEEDS_PAGE_OR_CANVAS.has(id) ? !!activeItemId : !NEEDS_PAGE.has(id)
}
