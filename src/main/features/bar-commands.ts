import { BINDINGS, type Binding } from '../../shared/keymap'
import { isOffered, SETTINGS, SETTINGS_SECTIONS, type SettingId } from '../../shared/settings-list'
import { splitOf } from '../../shared/split'
import { findItem, foldersTakingTabs } from '../../shared/tree'
import type { Settings } from '../../shared/types'
import type { Browser } from '../browser'
import { activeTabPlace, canRun } from './can-run'
import { commandNamed, moveTabTo, settingNamed, switchToSpace } from './command-words'
import { readerTitle } from './page-actions'
import type { Candidate } from './search-rank'

function titleNow(browser: Browser, { id, title, palette }: Binding): string | undefined {
  const { space, state } = browser
  const pageNow = () => browser.activeTab()?.wc
  const onlyIf = (possible: unknown) => (possible ? title : undefined)
  switch (id) {
    case 'toggleSidebar':
      return state.settings.sidebarVisible ? 'Hide Sidebar' : 'Show Sidebar'
    case 'lockTitleBar':
      return state.settings.titleBarLocked ? 'Unlock Title Bar' : title
    case 'togglePin': {
      const place = activeTabPlace(browser)
      return place === 'today' ? 'Pin Tab' : place === 'pinned' ? 'Unpin Tab' : undefined
    }
    case 'muteTab':
      return browser.activeTab()?.muted ? 'Unmute Tab' : 'Mute Tab'
    case 'readPage':
      return readerTitle(browser)
    case 'fullScreen':
      return browser.window.win.isFullScreen() ? 'Exit Full Screen' : title
    case 'back':
      return pageNow()?.navigationHistory.canGoBack() ? 'Go Back' : undefined
    case 'forward':
      return pageNow()?.navigationHistory.canGoForward() ? 'Go Forward' : undefined
    case 'installUpdate':
      return browser.updater.actionTitle()
    case 'reopenClosed':
      return onlyIf(browser.tabs.lastClosed())
    case 'undoSidebar':
      return onlyIf(browser.sidebarUndo.hasSteps())
    case 'clearToday':
      return onlyIf(space.today.length)
    case 'showStart':
      return onlyIf(space.activeItemId)
    case 'splitClose':
      return onlyIf(space.activeItemId && splitOf(space.splits, space.activeItemId))
    case 'nextSpace':
      return onlyIf(space !== state.spaces.at(-1))
    case 'prevSpace':
      return onlyIf(space !== state.spaces[0])
    case 'setDefaultBrowser':
      return onlyIf(!browser.defaultBrowser?.isYarc)
    default:
      return onlyIf(palette)
  }
}

function spaceCommands({ space: active, state }: Browser): Candidate[] {
  if (state.spaces.length < 2) return []
  const others = state.spaces.filter((space) => space !== active)
  return [...others.map(switchToSpace), commandNamed({ id: 'cmd:deleteSpace', title: 'Delete Space…', subtitle: active.name, action: { type: 'deleteSpace', id: active.id, ask: true } })]
}

function commandsForTab({ space: active, state }: Browser): Candidate[] {
  const found = active.activeItemId && findItem(state, active.activeItemId)
  if (!found) return []
  const { id } = found.item
  if (found.loc.kind === 'favorite') return [commandNamed({ id: 'cmd:removeFavorite', title: 'Remove from Favorites', action: { type: 'move', id, to: { section: 'today', index: 0 } } })]
  const spaces = state.spaces.filter((space) => space !== active)
  const folders = foldersTakingTabs(active, found.loc.kind === 'pinned' ? found.loc.folder : undefined)
  return [
    commandNamed({ id: 'cmd:addFavorite', title: 'Add to Favorites', action: { type: 'addFavorite', id } }),
    ...spaces.map(({ id: spaceId, name, emoji, color }) => moveTabTo(name, { id: spaceId, space: { emoji, color }, action: { type: 'moveToSpace', id, spaceId } })),
    ...folders.map((folder) =>
      moveTabTo(folder.name, { id: folder.id, subtitle: 'Folder', icon: 'folder', action: { type: 'move', id, to: { section: 'pinned', folderId: folder.id, index: folder.children.length } } })
    ),
    moveTabTo('New Folder', { id: 'newFolder', icon: 'folder', action: { type: 'newFolder', tabId: id } })
  ]
}

const HAS_A_COMMAND = new Set<SettingId>(['clearData', 'titleBarLocked', 'appIconPreview'])

function settingsRows({ state: { settings }, incognito }: Browser): Candidate[] {
  const now = { platform: process.platform, settings, incognito }
  const general = (Object.keys(SETTINGS) as SettingId[]).filter((id) => SETTINGS[id].section === 'general' && !HAS_A_COMMAND.has(id) && isOffered(id, now))
  return [
    ...general.map((id) => settingNamed(id, SETTINGS[id].title, SETTINGS[id].alsoCalled ?? '', { type: 'overlay', mode: { kind: 'settings', section: 'general', setting: id } }, settings[id as keyof Settings])),
    ...SETTINGS_SECTIONS.map(({ id, label, alsoCalled }) => settingNamed(id, label, alsoCalled, { type: 'overlay', mode: { kind: 'settings', section: id } }))
  ]
}

export function barCommands(browser: Browser): Candidate[] {
  const commands = BINDINGS.flatMap((binding) => {
    const title = titleNow(browser, binding)
    return title && canRun(browser, binding.id) ? [commandNamed({ id: `cmd:${binding.id}`, title, target: binding.id })] : []
  })
  return [...settingsRows(browser), ...commands, ...commandsForTab(browser), ...spaceCommands(browser)]
}
