import type { AppState, SettingsSection } from './types.ts'

interface Findable {
  title: string
  hint?: string
  alsoCalled?: string
}

export const SETTINGS_SECTIONS = [
  { id: 'general', label: 'General', icon: 'settings', hint: 'Browsing, appearance, Little Windows and updates.', alsoCalled: 'preferences options' },
  { id: 'traffic', label: 'Traffic Control', icon: 'link', hint: 'Which space links from other apps open in.', alsoCalled: 'rules route sites default browser' },
  { id: 'profiles', label: 'Profiles', icon: 'profile', hint: 'Each has its own logins, cookies, history and extensions.', alsoCalled: 'accounts people users' },
  { id: 'sync', label: 'Sync', icon: 'cloud', hint: 'Spaces, pinned tabs and history on all your computers, encrypted.', alsoCalled: 'icloud onedrive google drive dropbox webdav password devices backup' },
  { id: 'sites', label: 'Site Permissions', icon: 'lock', hint: 'Which sites may use your camera, microphone and location, or notify you.', alsoCalled: 'privacy notifications mic' },
  { id: 'import', label: 'Import & Export', icon: 'download', hint: 'Spaces, tabs, bookmarks and history, from and to other browsers.', alsoCalled: 'move switch migrate' },
  { id: 'extensions', label: 'Extensions', icon: 'puzzle', hint: 'Add, set up and remove them.', alsoCalled: 'addons add-ons plugins' },
  { id: 'shortcuts', label: 'Keyboard Shortcuts', icon: 'command', hint: 'Change the keys of any command.', alsoCalled: 'hotkeys keybindings' },
  { id: 'agents', label: 'AI Apps', icon: 'sparkle', hint: 'What AI apps on this computer may do in each space.', alsoCalled: 'mcp claude codex cursor agents' },
  { id: 'about', label: 'About', icon: undefined, hint: 'The version of YARC, and its log file.', alsoCalled: 'version licence help' }
] as const satisfies ({ id: SettingsSection; label: string; icon: string | undefined } & Omit<Findable, 'title'>)[]

type SettingsNow = Pick<AppState, 'platform' | 'settings' | 'incognito'>

interface Setting extends Findable {
  section: SettingsSection
  shownWhen?: (now: SettingsNow) => boolean
}

const onMac = ({ platform }: SettingsNow) => platform === 'darwin'
const notOnMac = (now: SettingsNow) => !onMac(now)

const ROWS = {
  searchEngine: { section: 'general', title: 'Search engine', hint: 'Used for searches typed in the command bar.', alsoCalled: 'default google duckduckgo bing kagi brave' },
  adblock: {
    section: 'general',
    title: 'Block ads and trackers',
    hint: 'Built in, using uBlock Origin / EasyList-compatible lists. Turn it off per site from the shield in the URL bar.',
    alsoCalled: 'adblock adblocker blocker blocking tracking privacy'
  },
  aiHints: {
    section: 'general',
    title: 'Hint at AI-written sites',
    hint: 'An AI badge on the tab of a site that is on a list of AI content farms, and a notice at the top of its page when you arrive there. The list is downloaded once a day and checked on this computer: nothing about what you visit is sent anywhere.',
    alsoCalled: 'slop generated'
  },
  aiHintsOff: {
    section: 'general',
    title: 'Sites with AI hints or notices switched off',
    shownWhen: ({ settings }) => settings.aiHints && settings.aiHintsOff.length + settings.aiHintsQuiet.length > 0
  },
  archiveAfterHours: { section: 'general', title: 'Archive unpinned tabs', hint: "Tabs in Today that you haven't used for a while move to the Archive.", alsoCalled: 'close automatically old clear' },
  clearData: {
    section: 'general',
    title: 'Clear browsing data',
    hint: 'History, cookies and cached files.',
    alsoCalled: 'delete remove archive cache privacy',
    shownWhen: ({ incognito }) => !incognito
  },
  theme: { section: 'general', title: 'Theme', alsoCalled: 'dark light mode night appearance' },
  solidLandscapeFrame: {
    section: 'general',
    title: 'Solid frame for landscapes',
    hint: 'Give the sidebar and toolbar an opaque gradient. The landscape fits inside the frame.',
    alsoCalled: 'frosted glass transparency harbour sea gallery background'
  },
  appIcon: { section: 'general', title: 'App icon', hint: 'Day cycle follows the sun and moon in your local time.', alsoCalled: 'logo dock taskbar' },
  appIconPreview: { section: 'general', title: 'Day cycle preview', shownWhen: ({ settings }) => settings.appIcon === 'dynamic' },
  sidebarWidth: { section: 'general', title: 'Sidebar width', alsoCalled: 'size wide narrow' },
  sidebarRight: { section: 'general', title: 'Sidebar on the right', hint: 'Put the sidebar on the other side of the window.', alsoCalled: 'left position' },
  reduceMotion: {
    section: 'general',
    title: 'Reduce motion',
    hint: 'Turn off sidebar slides, panel animations and moving waves without changing your system setting.',
    alsoCalled: 'accessibility'
  },
  addressInSidebar: {
    section: 'general',
    title: 'Address in the sidebar',
    hint: 'The address and buttons sit atop the sidebar. The bar across the top, to move the window and minimize, maximize or close it, drops down when the pointer reaches the top.',
    alsoCalled: 'url toolbar title mouse',
    shownWhen: notOnMac
  },
  titleBarLocked: {
    section: 'general',
    title: 'Lock the title bar',
    hint: 'Keep the bar with the window’s buttons shown above the page, instead of dropping it down when the pointer reaches the top.',
    alsoCalled: 'toolbar mouse',
    shownWhen: (now) => notOnMac(now) && now.settings.addressInSidebar
  },
  littleArcForExternalLinks: {
    section: 'general',
    title: 'Open links from other apps in a Little Window',
    hint: 'When off, they open as a new tab in the current space.',
    alsoCalled: 'external default browser'
  },
  littleCloseAfterHours: { section: 'general', title: 'Close Little Windows', hint: 'A Little Window you leave in the background closes after this long. Its page goes to the Archive.' },
  littleArcProfileId: { section: 'general', title: 'Little Window profile', hint: 'Which logins and history Little Windows use.', alsoCalled: 'account' },
  peekPinnedLinks: { section: 'general', title: 'Open other sites from pinned tabs in Peek', hint: 'Links from pinned tabs and favorites to another site open in a Peek preview.' },
  floatVideos: {
    section: 'general',
    title: 'Float playing videos when you leave their tab',
    hint: 'The video keeps playing in a small window in front of your other apps. Move it, resize it, double-click it to go back to the tab.',
    alsoCalled: 'picture in picture pip media player'
  },
  autoUpdate: { section: 'general', title: 'Check for updates automatically', alsoCalled: 'version upgrade' },
  importArc: { section: 'import', title: 'Arc', hint: 'Spaces, pinned tabs, folders, favorites and history.', alsoCalled: 'import' },
  importBoosts: {
    section: 'import',
    title: 'Boosts from Arc',
    hint: 'Each Boost becomes a Bend: its zaps, styles, font, text size and colors. Read from the copy Arc keeps on this Mac.',
    alsoCalled: 'import colours',
    shownWhen: onMac
  },
  importZen: { section: 'import', title: 'Zen', hint: 'Spaces, pinned tabs, folders, essentials and history.', alsoCalled: 'import' },
  importChrome: { section: 'import', title: 'Chromium browsers', hint: 'History and bookmarks from Chrome, Edge or Brave.', alsoCalled: 'import' },
  importBookmarks: {
    section: 'import',
    title: 'Bookmarks file',
    hint: 'Exported from any browser, such as Safari or Firefox. A file YARC exported brings back its spaces.',
    alsoCalled: 'import html favourites'
  },
  exportBookmarks: { section: 'import', title: 'Export', hint: "Every space's pinned tabs and folders, and your favorites, as a bookmarks file any browser can import.", alsoCalled: 'save backup' },
  exportEverything: {
    section: 'import',
    title: 'Everything',
    hint: 'Bookmarks, history, your extensions and Bends in one folder, with a note on where each goes in another browser.',
    alsoCalled: 'export backup leave'
  },
  webStore: { section: 'extensions', title: 'Chrome Web Store', hint: 'Install Chrome extensions into this profile.', alsoCalled: 'addons add-ons plugins' },
  unpackedExtension: { section: 'extensions', title: 'From a folder', hint: 'An unpacked extension, such as one you’re making. YARC loads it from that folder.', alsoCalled: 'developer mode' },
  agentControl: {
    section: 'agents',
    title: 'Let AI apps use YARC',
    hint: "Turns itself off when YARC quits, so it's on only while you want it. Nothing listens while it's off.",
    alsoCalled: 'mcp server claude codex cursor agents'
  }
} satisfies Record<string, Setting>

export type SettingId = keyof typeof ROWS
export const SETTINGS: Record<SettingId, Setting> = ROWS

export function isOffered(setting: SettingId, now: SettingsNow): boolean {
  const { shownWhen } = SETTINGS[setting]
  return !shownWhen || shownWhen(now)
}

export interface FoundSetting extends Findable {
  section: SettingsSection
  setting?: SettingId
}

const typedWords = (typed: string): string[] => typed.match(/[\p{L}\p{N}]+/gu) ?? []

export function findSettings(typed: string, now: SettingsNow): FoundSetting[] {
  const wordStarts = typedWords(typed).map((word) => new RegExp(`\\b${word}`, 'i'))
  if (!wordStarts.length) return []
  const sections = SETTINGS_SECTIONS.map(({ id, label, hint, alsoCalled }) => ({ section: id, title: label, hint, alsoCalled }))
  const rows = (Object.keys(SETTINGS) as SettingId[]).filter((setting) => isOffered(setting, now)).map((setting) => ({ ...SETTINGS[setting], setting }))
  const nameThenHint = ({ title, alsoCalled = '', hint = '' }: FoundSetting) => [title, alsoCalled, hint]
  return [...sections, ...rows]
    .map((found) => ({ found, places: wordStarts.map((word) => nameThenHint(found).findIndex((text) => word.test(text))) }))
    .filter(({ places }) => !places.includes(-1))
    .sort((one, other) => Math.max(...one.places) - Math.max(...other.places))
    .map(({ found }) => found)
}

export const cutAtMatches = (title: string, typed: string): { text: string; matched: boolean }[] =>
  title.split(new RegExp(`\\b(${typedWords(typed).join('|')})`, 'i')).map((text, index) => ({ text, matched: index % 2 === 1 }))
