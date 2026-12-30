import type { Action } from '../../shared/actions'
import type { SettingId } from '../../shared/settings-list'
import { foldText } from '../../shared/text.ts'
import type { SearchResult, SettingsSection, Space } from '../../shared/types'
import type { Candidate } from './search-rank'

interface Words {
  /** Enter runs the command, so nothing people also search the web for. */
  names?: string
  onlyFinds?: string
  subtitle?: string
}

export interface SaidAs {
  names: string[]
  onlyFinds: string
}

const UNSAID = /:| (the|this|my|an?|current)(?= |$)/g
export const wordsThatCount = (text: string): string => foldText(text).replace(UNSAID, '')

const saidAs = ({ names, onlyFinds = '' }: Words = {}): SaidAs => ({ names: names?.split(', ') ?? [], onlyFinds })

const COMMAND_WORDS: Record<string, Words> = {
  'Hide Sidebar': { names: 'close sidebar, collapse sidebar, toggle sidebar' },
  'Show Sidebar': { names: 'open sidebar, expand sidebar, toggle sidebar' },
  'Lock Title Bar': { names: 'show title bar', onlyFinds: 'toolbar' },
  'Unlock Title Bar': { names: 'hide title bar', onlyFinds: 'toolbar' },
  'Copy URL': { names: 'copy link, copy address, copy page link', onlyFinds: 'share' },
  'Copy URL as Markdown': { names: 'copy link as markdown, copy as markdown' },
  'New Little Window': { names: 'little window, little arc, new little arc' },
  'New Window': { names: 'open new window' },
  'New Incognito Window': { names: 'incognito, incognito window, incognito mode, new private window, private window, private browsing, private mode' },
  'Close Tab': { names: 'close, close page, archive tab' },
  'Reopen Closed Tab': { names: 'reopen tab, reopen last closed tab, restore tab, restore closed tab, undo close tab, open closed tab, recently closed' },
  'Undo Last Sidebar Change': { names: 'undo, undo move, undo pin, undo delete, undo clear' },
  'Pin Tab': { names: 'pin, pin page, pin site, bookmark page, bookmark tab, add bookmark, save tab' },
  'Unpin Tab': { names: 'unpin, unpin page, unpin site, remove bookmark' },
  'Add to Favorites': { names: 'favorite, favorite tab, favorite page, add favorite, add tab to favorites, add page to favorites, favourite, add to favourites, add to essentials' },
  'Remove from Favorites': { names: 'unfavorite, remove favorite, remove tab from favorites, remove from favourites, unpin, unpin tab' },
  'Clear Unpinned Tabs': { names: 'clear, clear tabs, clear all tabs, clear today, close all tabs' },
  'Go to Start Page': { names: 'start page, home page, go home, new tab page' },
  'Go Back': { names: 'previous page' },
  'Go Forward': { names: 'next page' },
  'Add Split View': { names: 'split view, split screen, split tab, new split', onlyFinds: 'side by side' },
  'Close Split View': { names: 'exit split view, exit split screen, close split screen, remove split view, unsplit' },
  'Find in Page': { names: 'find on page, search page, search in page, search on page' },
  'Show History': { names: 'history, view history, open history, search history, browsing history' },
  'Show Downloads': { names: 'downloads, view downloads, open downloads' },
  'Open Library': { names: 'show archive, view archive, open archive, archived tabs', onlyFinds: 'archive' },
  'Clear Browsing Data…': { names: 'clear history, clear browsing history, clear cookies, clear cache, delete history, delete cookies, delete cache, delete browsing data', onlyFinds: 'history cookies cache privacy erase' },
  'Developer Tools': { names: 'devtools, dev tools, inspect, inspect element, inspect page', onlyFinds: 'console' },
  'Reload Page': { names: 'reload, reload tab, refresh, refresh page, refresh tab' },
  'Hard Reload': { names: 'force reload, hard refresh, force refresh, reload without cache' },
  'Zoom In': { names: 'bigger text, larger text, make text bigger, make text larger', onlyFinds: 'font text size' },
  'Zoom Out': { names: 'smaller text, make text smaller', onlyFinds: 'font text size' },
  'Actual Size': { names: 'reset zoom', onlyFinds: 'normal zoom' },
  Settings: { names: 'preferences, open settings, browser settings, yarc settings', onlyFinds: 'options' },
  'New Space': { names: 'create space, create new space, add space', onlyFinds: 'workspace' },
  'Edit Space': { names: 'theme, space theme, edit theme, space color, edit theme color, change color, rename space, space icon', onlyFinds: 'color colour background wallpaper gradient', subtitle: 'Name, icon and color' },
  'Delete Space…': { names: 'remove space' },
  'New Folder': { names: 'create folder, create new folder, add folder, new tab group', onlyFinds: 'group' },
  'Duplicate Tab': { names: 'duplicate, duplicate page, clone tab, copy tab' },
  'Open in Chrome': { names: 'open in google chrome' },
  Print: { names: 'print page' },
  'Save as PDF': { names: 'save page as pdf, print to pdf', onlyFinds: 'pdf' },
  'Save Page As': { names: 'save page, save as, download page' },
  'Read This Page': { names: 'reader view, reading mode, reader mode, reading view, read page', onlyFinds: 'reader article' },
  'Close Reader': { names: 'exit reader, leave reader, close reader view, exit reader view, exit reader mode, exit reading mode, reader view, reader mode, reading mode, reading view', onlyFinds: 'article' },
  'View Page Source': { names: 'view source, page source, show source', onlyFinds: 'html' },
  'Full Screen': { names: 'fullscreen, enter full screen, go full screen', onlyFinds: 'maximize' },
  'Exit Full Screen': { names: 'fullscreen, full screen, leave full screen, exit fullscreen' },
  'Mute Tab': { names: 'mute, mute page, mute site, silence tab, turn off sound', onlyFinds: 'sound volume' },
  'Unmute Tab': { names: 'unmute, unmute page, unmute site, turn on sound', onlyFinds: 'sound volume' },
  'Rename Tab': { names: 'rename page, change tab name' },
  'Import from Chrome': { names: 'import from google chrome, import from edge, import from brave', onlyFinds: 'bookmarks history' },
  'Export Spaces as Bookmarks': { names: 'export bookmarks, export spaces', onlyFinds: 'backup' },
  'Export Everything': { names: 'export data', onlyFinds: 'backup' },
  'Get Extensions (Chrome Web Store)': { names: 'add extension, install extension, install extensions, chrome web store', onlyFinds: 'addons add-ons plugins' },
  'Make YARC the Default Browser': { names: 'default browser, set default browser, set as default browser' },
  'Check for Updates…': { names: 'update yarc, update browser', onlyFinds: 'upgrade' },
  'Restart to Update': { names: 'update yarc, update browser, install update', onlyFinds: 'upgrade' },
  "What's New in YARC": { names: 'whats new, what’s new', onlyFinds: 'release notes' },
  'Take the YARC Tour': { onlyFinds: 'help tutorial' },
  'Try the Floating Player': { onlyFinds: 'picture in picture pip' },
  'New Canvas': { names: 'new easel, new whiteboard, create canvas', onlyFinds: 'easel whiteboard note' },
  'Capture to Canvas': { names: 'screenshot, take screenshot, capture page', onlyFinds: 'snip' },
  'Bend This Site': { names: 'bend, boost, boost site, new boost, new bend, create boost', onlyFinds: 'customize' },
  'Zap Something': { names: 'zap element, hide element', onlyFinds: 'boost' },
  'All Bends': { names: 'boosts, bends, all boosts, view boosts' },
  'Reload Without Bends': { names: 'reload without boosts', onlyFinds: 'boost' },
  'About This Site': { names: 'site info, site information, page info, forget site', onlyFinds: 'permissions cookies' },
  'Toggle AI Chat Sidebar': { names: 'ai chat, ai chat sidebar, close ai chat, assistant sidebar', onlyFinds: 'claude codex assistant' },
  'Summarize Page with AI': { names: 'summarize page, summarize this page, ai summary', onlyFinds: 'claude codex assistant' }
}

const SETTING_WORDS: Partial<Record<SettingId | SettingsSection, Words>> = {
  theme: { names: 'theme, change theme, dark mode, light mode, night mode, dark theme, light theme, switch to dark mode, switch to light mode, turn on dark mode, turn off dark mode', subtitle: 'System, light or dark' },
  adblock: { names: 'block ads, ad blocker, ad blocking, adblocker, block trackers, turn off ad blocker, disable ad blocker' },
  searchEngine: { names: 'search engine, default search engine, change search engine', onlyFinds: 'duckduckgo bing kagi brave', subtitle: 'Google, DuckDuckGo, Bing, Kagi or Brave' },
  appIcon: { names: 'change app icon', subtitle: 'Classic or day cycle' },
  sidebarWidth: { names: 'sidebar width' },
  sidebarRight: { names: 'move sidebar, sidebar on right, sidebar position' },
  reduceMotion: { names: 'reduce motion, turn off animations' },
  floatVideos: { names: 'float videos', onlyFinds: 'floating picture in picture pip media' },
  archiveAfterHours: { names: 'auto archive', onlyFinds: 'automatically old' },
  extensions: { names: 'extensions, manage extensions' },
  sites: { names: 'site permissions, site settings', onlyFinds: 'privacy notifications mic camera microphone location' },
  sync: { names: 'history sync, sync history', onlyFinds: 'icloud onedrive google drive dropbox webdav devices backup' },
  shortcuts: { names: 'keyboard shortcuts, open shortcuts, change shortcuts, edit shortcuts' },
  import: { names: 'import bookmarks, import history, import tabs' }
}

type Row = Omit<SearchResult, 'kind'>

export function commandNamed(row: Row, names?: string[]): Candidate {
  const words = COMMAND_WORDS[row.title]
  return { source: 'command', saidAs: names ? { names: names.map(wordsThatCount), onlyFinds: '' } : saidAs(words), result: { kind: 'command', subtitle: words?.subtitle, ...row } }
}

export const switchToSpace = ({ id, name, emoji, color }: Pick<Space, 'id' | 'name' | 'emoji' | 'color'>): Candidate =>
  commandNamed(
    { id: `space:${id}`, title: `Switch to ${name}`, space: { emoji, color }, action: { type: 'switchSpace', id } },
    ['go to', 'focus on', 'switch space to'].map((words) => `${words} ${name}`)
  )

export const moveTabTo = (name: string, row: Omit<Row, 'title'>): Candidate =>
  commandNamed(
    { ...row, id: `move:${row.id}`, title: `Move Tab to ${name}` },
    ['move to', 'move page to', 'send to', 'send tab to', 'add to', ...(row.icon === 'folder' ? ['pin to'] : [])].map((words) => `${words} ${name}`)
  )

export function settingNamed(id: SettingId | SettingsSection, title: string, alsoCalled: string, action: Action, value?: unknown): Candidate {
  const { names, onlyFinds = alsoCalled, subtitle = typeof value === 'boolean' ? (value ? 'On' : 'Off') : undefined } = SETTING_WORDS[id] ?? {}
  return { source: 'settings', saidAs: saidAs({ names, onlyFinds: `${title} ${onlyFinds}`.toLowerCase() }), result: { kind: 'command', id: `settings:${id}`, title: `Settings: ${title}`, subtitle, icon: 'settings', action } }
}
