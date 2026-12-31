import type { Action } from './actions'
import type { AppIconMode } from './day-cycle'
import type { GalleryChoice } from './gallery'
import type { Shortcuts } from './keymap'
import type { LinkRoute } from './link-routes'
import type { PageProblem } from './page-problems'
import type { SitePermissionRow } from './permissions'
import type { Reader } from './reader'
import type { SettingId } from './settings-list'
import type { Side } from './split'
import type { ImportSummary, OnboardingScreen } from './onboarding'
import type { TourProgress } from './tour'
import type { HistorySyncStatus, SyncLocation } from './sync'
import type { BendEditorTab, BendsPanel } from './bend-views'

export type ID = string

/** What AI apps may do in a space; unset is nothing. `act`: also open, navigate, click and type, asking before anything that sends data (src/shared/agent.ts). */
export type AgentAccess = 'read' | 'act'

export interface TabItem {
  id: ID
  url: string
  title: string
  favicon?: string
  /** Home URL for favorites and pinned tabs; unset for Today tabs. */
  savedUrl?: string
  savedTitle?: string
  /** Epoch ms; drives auto-archive and MRU. */
  lastActive: number
}

export interface PinnedTab extends TabItem {
  kind: 'tab'
}

export interface PinnedFolder {
  kind: 'folder'
  id: ID
  name: string
  open: boolean
  children: PinnedNode[]
  /** Set on a live folder, whose children come from it (src/main/features/live-folders.ts). */
  live?: LiveSource
  /** Why the last refresh failed; cleared by the next one that works. */
  liveError?: string
}

/** `query` uses GitHub's own search syntax, e.g. `is:pr is:open author:@me`. */
export type LiveSource = { kind: 'github'; query: string } | { kind: 'feed'; url: string }

/** Its contents are files in its profile's folder (src/main/features/canvas-store.ts), not in state.json. */
export interface PinnedCanvas {
  kind: 'canvas'
  /** Also the name of its folder under Profiles/<profile>/Canvases/. */
  id: ID
  name: string
  lastActive: number
  /** The What's New board until the user keeps it: closing it deletes it. */
  temporary?: boolean
}

export type PinnedNode = PinnedTab | PinnedFolder | PinnedCanvas

export interface Profile {
  id: ID
  name: string
  favorites: TabItem[]
  pinnedExtensions?: string[]
  /** Random ID naming this profile's history in the sync folder, the same on every device that syncs it. */
  syncKey?: string
  /** Whether this profile's history syncs while sync is on; unset means it does. */
  syncHistory?: boolean
}

export interface SplitPane {
  itemId: ID
}

export interface SplitGroup {
  dir: 'row' | 'column'
  children: SplitNode[]
  /** One per child, summing to 1. */
  sizes: number[]
}

export type SplitNode = SplitPane | SplitGroup

/** 2-4 tabs shown together. */
export interface Split {
  id: ID
  root: SplitGroup
}

export interface Space {
  id: ID
  name: string
  emoji?: string
  color: string
  /** Where the sidebar's gradient ends; unset is `color` alone. */
  color2?: string
  /** Sidebar text appearance over the theme color; unset follows the system. */
  appearance?: 'light' | 'dark'
  /** Unset is the space's colour. Sea and Harbour follow the sun. */
  background?: 'sea' | 'harbour' | 'gallery'
  gallery?: GalleryChoice
  profileId: ID
  pinned: PinnedNode[]
  /** Newest first. */
  today: TabItem[]
  splits: Split[]
  activeItemId?: ID
  /** What AI apps may do here over MCP (src/main/features/agent.ts); unset is nothing. Not synced: it is this computer's choice. */
  agentAccess?: AgentAccess
}

export interface ArchivedTab {
  id: ID
  url: string
  title: string
  favicon?: string
  spaceId: ID
  archivedAt: number
  closedByHand?: boolean
  /** Only on a Today tab YARC archived by itself (src/main/features/put-away.ts). */
  putAway?: PutAway
}

export interface PutAway {
  itemId: ID
  /** The Today tab that came after it, which may be put away too. */
  nextId?: ID
  savedTitle?: string
  /** Going to this many other tabs in its space, with the sidebar in sight, takes it off the sidebar's line. */
  visitsLeft: number
}

export type SearchEngine = 'google' | 'duckduckgo' | 'bing' | 'kagi' | 'brave'

export const SIDEBAR_WIDTH = { min: 200, max: 480 }

export type SettingsSection = 'general' | 'traffic' | 'profiles' | 'sync' | 'sites' | 'import' | 'extensions' | 'shortcuts' | 'agents' | 'about'

export interface Settings {
  sidebarVisible: boolean
  sidebarWidth: number
  devtoolsWidth: number
  devtoolsHeight: number
  devtoolsBottom: boolean
  sidePanelWidth: number
  sidebarRight: boolean
  solidLandscapeFrame: boolean
  /** Windows, Linux: the address and the nav buttons sit atop the sidebar as on the Mac, with no strip across the top; YARC draws the window's buttons, shown when the pointer reaches the top-right corner. */
  addressInSidebar: boolean
  /** With `addressInSidebar`: the title bar stays shown and the page starts below it, instead of dropping down when the pointer reaches the top. */
  titleBarLocked: boolean
  /** 0 = never. */
  archiveAfterHours: number
  searchEngine: SearchEngine
  littleArcForExternalLinks: boolean
  /** Checked before `littleArcForExternalLinks`; the first match wins. */
  linkRoutes: LinkRoute[]
  /** 0 = never. */
  littleCloseAfterHours: number
  /** Empty = profile of the active space. */
  littleArcProfileId: ID | ''
  /** Links from pinned tabs and favorites to other sites open in Peek instead of replacing the page. */
  peekPinnedLinks: boolean
  theme: 'system' | 'light' | 'dark'
  appIcon: AppIconMode
  reduceMotion: boolean
  adblock: boolean
  adblockAllowlist: string[]
  /** A badge on the tab of a site a list says is written by AI, and a notice over its page on arriving there (src/main/features/ai-hints.ts). */
  aiHints: boolean
  /** Sites the hints are switched off on, as `hostOf` names them. */
  aiHintsOff: string[]
  /** Sites whose notice at the top of the page is switched off: the badge on the tab stays. */
  aiHintsQuiet: string[]
  autoUpdate: boolean
  floatVideos: boolean
  shortcuts: Shortcuts
  /** History sync through `syncLocation` (see src/main/sync). */
  syncHistory: boolean
  syncLocation?: SyncLocation
  /** While sync is on, spaces, pinned tabs, favorites and some settings sync too (src/main/sync/sidebar.ts). */
  syncSpaces: boolean
  /** Settings → Sync no longer says how to add the other computer. */
  syncReminderHidden: boolean
  /** AI apps can reach YARC's MCP server on 127.0.0.1:`agentPort` (src/main/features/agent.ts). */
  agentControl: boolean
  agentPort: number
  /** Current window's AI chat sidebar visibility (mirrored per window in WindowView). */
  aiChatVisible: boolean
  /** Hide Explore YARC on the start page. */
  startSurfaceHidden: boolean
  /** The sea's sun rises and sets when it really does in this computer's time zone, instead of at 07:00 and 19:00. */
  seaFollowsSun: boolean
  /** Of an article in the reader, in pixels. */
  readerTextSize: number
  readerSans: boolean
}

export interface PersistedState {
  version: 1
  profiles: Profile[]
  spaces: Space[]
  /** The current window's space. `Space.activeItemId`, `Space.splits` and `Settings.sidebarVisible` are also the current window's. */
  activeSpaceId: ID
  settings: Settings
  archive: ArchivedTab[]
  littleArc: LittleArcMemory
  /** So the next newer version shows What's New. */
  lastSeenVersion?: string
  seenSpotlights?: string[]
  /** What the empty command bar no longer suggests, because it was used, answered in the welcome or hidden. */
  getStartedUsed?: string[]
  /** The newest version whose changes the What's New board showed, or its pill was hidden for. */
  whatsNewSeenVersion?: string
  waitingUpdate?: WaitingUpdate
  /** The last focused one last. */
  windows: WindowView[]
}

/** The canvas made for a big feature (docs/whats-new-canvas.md), as the What's New pill lists it. */
export interface FeatureBoard {
  spotlight: string
  title: string
}

/** Survives a restart that didn't install the update; stale once a version other than `from` runs. */
export interface WaitingUpdate {
  from: string
  /** When this version first had an update ready, in ms since the epoch. */
  since: number
  /** When the relaunch card last opened by itself. */
  askedAt?: number
}

/** What one main window shows; the sidebar's contents are shared by all windows. */
export interface WindowView {
  id: ID
  activeSpaceId: ID
  /** Space id → tab id. */
  selected: Record<ID, ID>
  splits: Record<ID, Split[]>
  sidebarVisible: boolean
  aiChatVisible?: boolean
  /** Normal (un-maximized) bounds. */
  bounds?: Rect
  maximized?: boolean
}

/** A browser profile found on this computer that the tour can import. `name` is empty when it's the browser's only profile. */
export interface ImportChoice {
  id: string
  browser: string
  name: string
  detail: string
  ticked: boolean
}

export interface ReleaseNotes {
  version: string
  changes: string[]
  /** GitHub logins of the outside contributors whose PRs this version has. */
  thanks: string[]
}

export interface LittleArcMemory {
  /** Absent = a size that suits the screen. */
  size?: { width: number; height: number }
  profileByHost: Record<string, ID>
}

/** A site's name in two parts: `owner` is what somebody registered, `before` is what they put in front of it. */
export interface ShownSite {
  before: string
  owner: string
}

export interface LiveInfo {
  wcId: number
  /** '' until the first page has come. */
  url: string
  /** What the address field shows: `url`, or while no page has come the address asked for. */
  address: string
  /** Of `address`, when that is on the web. */
  site?: ShownSite
  title: string
  favicon?: string
  loading: boolean
  audible: boolean
  muted: boolean
  /** May be silent; false once paused or ended. */
  playing: boolean
  canGoBack: boolean
  canGoForward: boolean
  zoom: number
  /** Ads/trackers blocked on the current page. */
  blocked: number
  /** Globally enabled and the site isn't allowlisted. */
  shielded: boolean
  /** The color along the top of the page, for its bar in a split view. */
  barColor?: string
  bends: number
  bendsAttention: boolean
  /** An AI app read or acted on this tab in the last 30 seconds. */
  agent?: boolean
  /** The site a page of which is being shown this tab. */
  sharedWith?: string
  /** The page isn't showing: the window says why, where the page would be. */
  problem?: PageProblem
  /** Others on the network can read along: no https, or a certificate that couldn't be checked. */
  notSecure?: boolean
  reader?: Reader
  /** On the list of AI-written sites, while AI hints are on and not switched off for the site. */
  aiListed?: boolean
}

export interface DownloadItemInfo {
  id: ID
  filename: string
  path: string
  /** Where it came from. */
  url: string
  /** Where it was asked for, which can be asked again; empty when its page made it itself. */
  address: string
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  received: number
  total: number
  startedAt: number
  paused?: boolean
  /** In words, once the speed has settled. */
  timeLeft?: string
  /** Why it failed, in words. */
  failure?: string
  /** Moved or deleted since. */
  missing?: boolean
}

export interface ExtensionInfo {
  id: string
  name: string
  optionsUrl?: string
  unpacked?: boolean
  /** A new version waits, because it wants more than the extension may do. `undecided`: the user hasn't said Not Now to all of it. */
  update?: { wants: string[]; undecided: boolean }
}

export interface SidePanelLayout {
  extensionId: string
  profileId: ID
  title: string
  bar: Rect
  rect: Rect
}

export interface DebuggerBarLayout {
  id: ID
  profileId?: ID
  extensionId: string
  extensionName: string
  rect: Rect
  fullscreen?: boolean
  background?: boolean
}

/** `artwork` is the picture itself, as a data URL. */
export interface Song {
  title: string
  artist: string
  artwork?: string
}

export interface AppState extends PersistedState {
  live: Record<ID, LiveInfo>
  downloads: DownloadItemInfo[]
  extensions: Record<ID, ExtensionInfo[]>
  incognito: boolean
  platform: NodeJS.Platform
  maximized: boolean
  fullscreen: boolean
  /** True while the collapsed sidebar is temporarily shown over the page. */
  sidebarReveal: boolean
  /** Present when this window is a temporary Blank Window without Spaces. */
  blankWindow?: {
    activeSpaceId: ID
    activeSpaceName: string
    tabCount: number
    spaces: { id: ID; name: string; color: string }[]
  }
  /** Pinned or Favorite tabs currently open in a Blank Window (clicking focuses that window). */
  detachedTabs?: ID[]
  /** While set, the page area shows split drop zones. */
  tabDrag?: ID
  /** The command bar is open to make a new tab, so the sidebar highlights "New Tab". */
  newTabOpen: boolean
  /** A second Clear in this space will also close tabs currently in use. */
  clearTodayArmed?: boolean
  /** This space's Today tabs that YARC archived by itself, while the sidebar still says so. */
  putAway: TabItem[]
  /** The window is in front and its start surface shows, so the sea's waves move. */
  galleryPhotos?: string[]
  seaMoving: boolean
  /** The hour the sea is drawn at instead of the clock's, so a test or a recording always shows the same sea. */
  seaHour?: number
  peek?: LiveInfo
  /** The running YARC's version, for About; empty in a development build. */
  appVersion: string
  /** `elsewhere`: live in another window, shown here as a still. `bar`: a split pane's bar above the page. */
  layout: { windowWidth: number; content: Rect; views: { id: ID; rect: Rect; bar?: Rect; elsewhere?: boolean }[]; splitId?: ID; devtools?: { id: ID; bar: Rect; rect: Rect }[]; sidePanel?: SidePanelLayout; debuggers?: DebuggerBarLayout[]; aiChat?: Rect }
  update: UpdateStatus
  /** While changes wait that the user hasn't looked at: the sidebar's What's New pill. Nothing opens by itself. */
  whatsNew?: { boards: FeatureBoard[] }
  sitePermissions: Record<ID, SitePermissionRow[]>
  /** Only while the shield's popover or the site panel is open: what was blocked on its tab's page, most first. */
  blockedHosts: { host: string; count: number }[]
  /** The blocker every window shares; an incognito window's settings are a copy. */
  adblockOn: boolean
  /** Only on the tour's and the welcome's import step; undefined while still looking. */
  importChoices?: ImportChoice[]
  /** Only while the welcome shows: what its import brought, and which app opens links. */
  lastImport?: ImportSummary
  defaultBrowser?: DefaultBrowserState
  /** `waiting`: hidden under the welcome. `arriving`: just after it, sliding in once. */
  sidebarEntrance?: 'waiting' | 'arriving'
  /** The pages are on their way to cover or uncover the pinned sidebar. */
  pagesMoving?: 'sliding' | 'jumping'
  /** While the practice tour runs. */
  tour?: TourProgress
  /** Tabs playing out of sight. `cards`: oldest first. `videos`: cards whose video can float again. `songs`: what their pages say they play. */
  media: { cards: ID[]; floating?: ID; videos: ID[]; songs: Record<ID, Song> }
  historySync: HistorySyncStatus
  bends?: BendsPanel
  /** AI apps that called a tool in the last minute. */
  agentClients: string[]
  /** The user paused AI apps: their next call waits. */
  agentPaused: boolean
  /** Only while Settings is open. */
  agentConnect?: AgentConnect
}

/** The token stays in main: Copy Command puts it on the clipboard from there. */
export interface AgentConnect {
  listening: boolean
  error?: string
  address: string
}

/** 'available': Linux, or a Mac that can't replace its app, downloads it by hand. */
export type UpdateStatus =
  | { state: 'none' }
  | { state: 'downloading'; version: string }
  | { state: 'ready'; version: string; /** Every version since the running one, newest first. */ notes?: ReleaseNotes[] }
  | { state: 'available'; version: string }

export interface SplitAt {
  target: ID
  side: Side
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export type ShareSource = { id: string; name: string } & (
  | { kind: 'tab'; url: string; favicon?: string }
  /** `thumbnail`: a data: URL. */
  | { kind: 'window' | 'screen'; thumbnail: string }
)

/** 'not-allowed': macOS hasn't given YARC its Screen Recording permission. */
export type SystemSources = ShareSource[] | 'not-allowed'

export interface CommandBarPlace {
  x: number
  y: number
  width: number
}

export type OverlayMode =
  | { kind: 'none' }
  | {
      kind: 'command'
      initial?: string
      editCurrent?: boolean
      target?: 'tab' | 'split' | 'current'
      splitAt?: SplitAt
      place?: CommandBarPlace
    }
  | { kind: 'find' }
  | { kind: 'share-picker'; id: string; site: string; tabs: ShareSource[]; withSound: ShareSource['kind'][] }
  /** A short message over the top of the page that doesn't take the keyboard. */
  | { kind: 'notice'; text: string }
  /** `explained`: the pointer is on Says who?, so the view has room for what it says under the notice. */
  | { kind: 'ai-notice'; itemId: ID; site: string; explained?: boolean }
  /** `searching`: Esc clears the search first. */
  | { kind: 'settings'; section?: SettingsSection; setting?: SettingId; searching?: boolean }
  | { kind: 'library'; tab?: 'archive' | 'history' | 'downloads' | 'spaces' | 'bends' }
  | { kind: 'bends'; anchor: Rect }
  /** As it was when it opened: how many cookies the site had, and whether its page is a PDF, which zooms on its own. */
  | { kind: 'site'; itemId: ID; profileId: ID; origin: string; cookies: number; pdf: boolean; anchor?: Rect }
  | { kind: 'bend-editor'; bendId: ID; tab: BendEditorTab; picking?: boolean; repick?: string; height?: number }
  | { kind: 'bend-import' }
  | { kind: 'bend-review' }
  | { kind: 'space-editor'; spaceId?: ID }
  /** No `folderId` = a new one. */
  | { kind: 'live-folder'; folderId?: ID }
  | { kind: 'clear-data' }
  /** `focus`: F6 (1) or Shift+F6 (-1) brought it out, for the keyboard. */
  | { kind: 'sidebar'; focus?: 1 | -1 }
  /** For `Settings.addressInSidebar`: a title bar that drops down over the top of the page, to drag the window, with minimize, maximize and close. */
  | { kind: 'title-bar' }
  /** `anchor`: the puzzle button, in the overlay's coordinates. `overSidebar`: opened from the peeking sidebar, which stays out under it. */
  | { kind: 'extensions'; profileId: ID; anchor: Rect; hiddenPins: string[]; overSidebar?: boolean }
  | { kind: 'adblock'; itemId: ID; anchor: Rect }
  | { kind: 'ai-hints'; itemId: ID; anchor: Rect }
  | { kind: 'switcher'; order: ID[]; index: number }
  /** The overlay draws the dimmed backdrop, the card behind the page and Peek's buttons beside it. */
  | { kind: 'peek'; card: Rect; page: Rect; finding: boolean }
  | { kind: 'split-drop' }
  | { kind: 'tour' }
  /** The welcome on a new profile, over the whole window. */
  | { kind: 'onboarding'; screen: OnboardingScreen }
  /** Spotlight cards first, then the releases since the user's last version, newest first. */
  | { kind: 'whats-new'; releases: ReleaseNotes[]; spotlights: string[]; /** The spotlights with a board to try the feature on (src/main/features/whats-new-boards.ts). */ boards: string[] }
  | { kind: 'update' }
  /** `page`: where the active page sits in the overlay, which covers the content area. */
  | { kind: 'capture'; page: Rect }
  /** `page`: in overlay pixels. `readable`: its space is shared with AI apps, so a click can point at an element. */
  | { kind: 'agent-note'; itemId: ID; page: Rect; readable: boolean }

export interface SearchResult {
  /** `pastSearch`: something searched for before, found in history; its `url` is the query. */
  kind: 'tab' | 'favorite' | 'pinned' | 'history' | 'pastSearch' | 'suggestion' | 'url' | 'command' | 'archive' | 'canvas'
  id: string
  title: string
  subtitle?: string
  url?: string
  /** Typed without a scheme: YARC put https:// in front of `url`. */
  addedHttps?: boolean
  favicon?: string
  /** For tabs and canvases: the item to activate. For commands: the command id, or `action` instead. */
  target?: string
  action?: Action
  icon?: 'folder' | 'layers' | 'settings'
  space?: Pick<Space, 'emoji' | 'color'>
  spaceId?: ID
  /** A heading the command bar shows above the first result of a group. */
  section?: string
  /** Has only the typed letters, in order: "stg" in "Settings"; or is one of many a common word finds. */
  farFetched?: true
  pickedBefore?: true
  rememberAs?: string[]
}

/** `name`: the app that opens web links now, as the system calls it; empty when it doesn't say. */
export interface DefaultBrowserState {
  name: string
  isYarc: boolean
  busy?: boolean
}
