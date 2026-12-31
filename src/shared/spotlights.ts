// Keyed by id, not version: a spotlight ships in its feature's PR, before the version is known.
import type { CommandId } from './keymap'

export interface SpotlightAction {
  label: string
  command: CommandId
}

export interface Spotlight {
  /** Stable forever: profiles remember it as seen. Also names its picture. */
  id: string
  title: string
  text: string
  actions?: SpotlightAction[]
  /** About something Windows and Linux have and the Mac always had or never will. */
  notOnMac?: boolean
}

/** Newest first. */
export const SPOTLIGHTS: Spotlight[] = [
  {
    id: 'ai-chat',
    title: 'Chat with AI beside any page',
    text:
      'Open the built-in AI chat sidebar to ask questions, compare tabs, or summarize what you are reading with your own local Claude Code or Codex CLI. ' +
      'Every space starts at Off until you allow Read or Act, and the assistant stays strictly in your browser with no file or terminal access.',
    actions: [{ label: 'Toggle AI Chat', command: 'toggleAiChat' }]
  },
  {
    id: 'reader',
    title: 'Read an article by itself',
    text:
      'On a page with an article, a book appears in the address field. It shows the words and pictures and leaves out the rest, in the light of your space, by day and by night. ' +
      'Make the text larger or switch between Serif and Sans, and YARC remembers. Press Esc and the page is back, where you stopped reading.'
  },
  {
    id: 'gallery',
    title: 'A coast for each space',
    text:
      'Choose Gallery in Edit Space to keep a favorite coast or wake up to a different one each morning. ' +
      'You can also choose a photo of your own. It stays on this computer.',
    actions: [{ label: 'Edit Space', command: 'editSpace' }]
  },
  {
    id: 'blank-windows',
    title: 'A window of its own for any tab',
    text:
      'Choose Move to Blank Window from a tab’s menu or the command bar to open it in a distraction-free window without Spaces, favorites or pinned tabs. ' +
      'Drag more tabs in, split them side by side, press ⌘O (Ctrl+O on Windows) to send a tab back, or close the window to put every tab back where it came from.',
    actions: [{ label: 'Move Tab to Blank Window', command: 'openTabInNewWindow' }]
  },
  {
    id: 'sea-clock',
    title: 'The Sea keeps the time',
    text:
      'The Sea now follows the time of day: its sun rises and sets, and at night the moon and the stars come out, the North Star among them. ' +
      'A space on the Sea turns dark with it. In Edit Space, turn on Follow the sun where I am for the real sunrise and sunset of your time zone, worked out on this computer.',
    actions: [{ label: 'Edit Space', command: 'editSpace' }]
  },
  {
    id: 'extension-side-panel',
    title: 'Extensions beside the page',
    text:
      'Extensions with a side panel now open it beside the page. ' +
      'Drag its left edge to resize it, or close it from its header.',
    actions: [{ label: 'Extensions', command: 'extensions' }]
  },
  {
    id: 'ai-hints',
    title: 'Know when a site is written by AI',
    text:
      'Land on a site that is on a public list of AI content farms and a notice drops from the top of the page; its tab keeps a small AI badge. ' +
      'Point at Says who? to see whose list it is, or switch the notice off for a site you read anyway. The list is downloaded once a day and checked on this computer: ' +
      'nothing about what you visit is sent anywhere. Turn it off in Settings.',
    actions: [{ label: 'Settings', command: 'settings' }]
  },
  {
    id: 'address-in-sidebar',
    title: 'The address in the sidebar is back',
    text:
      'Missed it at the top of the sidebar? It’s back, now as an option: turn on Address in the sidebar and the bar across the top goes, ' +
      'so pages reach the top of the window. Move the pointer to the top edge and a title bar drops down to drag the window or minimize, ' +
      'maximize and close it. Pin it, or press Ctrl+Shift+S, to keep it there.',
    actions: [{ label: 'Settings', command: 'settings' }],
    notOnMac: true
  },
  {
    id: 'sea',
    title: 'The Sea, and a start page',
    text:
      'Give a space the Sea as its background: slow waves under a frosted sidebar. When no tab is open, a start page waits there ' +
      'with a search field. Open Explore YARC for tips or dismiss it to keep just the search field.',
    actions: [{ label: 'Edit Space', command: 'editSpace' }]
  },
  {
    id: 'ai-apps',
    title: 'Let AI apps use your tabs',
    text:
      'Claude Code, Cursor, Codex and other AI apps can now read and use the tabs of the spaces you choose, over MCP, on this computer only. ' +
      'They ask before going to a new site after reading, typing a password, or sending most forms. Pause one from the bar at the top, point at part of a page and tell it what to do there. Off until you turn it on.',
    actions: [{ label: 'Set Up AI Apps', command: 'agentSettings' }]
  },
  {
    id: 'bends',
    title: 'Bend any site your way',
    text:
      'A Bend changes one site and keeps it that way: hide the parts in your way with a click, wash the page in your own colors, ' +
      'pick its font and text size, or add your own styles. Start from the Bend button in the address field. ' +
      'Boosts you made in Arc come over from Settings, under Import & Export.',
    actions: [
      { label: 'Bend This Site', command: 'bendSite' },
      { label: 'All Bends', command: 'allBends' }
    ]
  },
  {
    id: 'spaces-sync',
    title: 'Your spaces follow you',
    text:
      'Spaces, their pinned tabs and folders, favorites and settings now sync between your computers, sealed with your sync password like your history. ' +
      'The first time, YARC asks which spaces on each computer are the same and puts them together. Today tabs and canvases stay on each computer.',
    actions: [{ label: 'Set Up Sync', command: 'historySync' }]
  },
  {
    id: 'history-sync',
    title: 'Your history syncs, and stays yours',
    text:
      'History now syncs between your computers, encrypted with a password only you know before it leaves this one. ' +
      'Keep the files in iCloud Drive, in a folder you already sync, or bring your own server: any WebDAV address works, ' +
      'such as Nextcloud or a NAS. There is no YARC account and no YARC server.',
    actions: [{ label: 'Set Up Sync', command: 'historySync' }]
  },
  {
    id: 'canvas-notes',
    title: 'Take notes on a canvas',
    text:
      'Press N on a canvas and click for a note: a card that wraps what you write. Start a line with - for a list, [ ] for a checkbox ' +
      'you can tick, or # for a heading. Drag the side of any text to set its width, and ⌘-click (Ctrl-click on Windows) a link to peek at it.',
    actions: [{ label: 'New Canvas', command: 'newCanvas' }]
  },
  {
    id: 'live-folders',
    title: 'Folders that fill themselves',
    text:
      'A live folder in your sidebar keeps up with your open pull requests, the ones waiting for your review, a repository’s, ' +
      'or any RSS or Atom feed. YARC asks GitHub with the space’s own login, so nothing passes through anyone else.',
    actions: [{ label: 'New Live Folder', command: 'newLiveFolder' }]
  },
  {
    id: 'traffic-control',
    title: 'Links from other apps land in the right space',
    text:
      'Tell Traffic Control which space a site belongs to: github.com to Work, a shared doc to your side project. ' +
      'Links you click in Slack, Mail or any other app then open as a tab right there, not wherever you happen to be.',
    actions: [{ label: 'Set Up Rules', command: 'trafficControl' }]
  },
  {
    id: 'nothing-collected',
    title: 'YARC collects nothing',
    text:
      'No telemetry, no usage counts, no account and no YARC server: the short-lived daily install count is gone again. ' +
      'YARC’s own requests are only update checks, ad-blocking lists, search suggestions and extension updates.'
  },
  {
    id: 'canvases',
    title: 'Collect bits of the web on a canvas',
    text:
      'Capture part of any page with ⌘⇧2 (Ctrl+Shift+2 on Windows) and send it to a canvas in your sidebar: a board for moodboards, ' +
      'research and plans. Add text, shapes, arrows and drawings, and open any capture’s page again from its card.',
    actions: [{ label: 'New Canvas', command: 'newCanvas' }]
  },
  {
    id: 'floating-player',
    title: 'Videos keep playing when you leave their tab',
    text:
      'Switch away from a playing video and it floats in a small player in front of all your apps. Drag it anywhere, resize it, ' +
      'or double-click it to go back to the tab. Music and other sound get a card at the bottom of the sidebar.',
    actions: [
      { label: 'Try It', command: 'floatingPlayerDemo' },
      { label: 'Settings', command: 'settings' }
    ]
  }
]

export const RECENT_SPOTLIGHTS = 3

/** What this computer's What's New can show. */
export const spotlightsFor = (platform: string, catalogue = SPOTLIGHTS): Spotlight[] => catalogue.filter((feature) => !(feature.notOnMac && platform === 'darwin'))

export function unseenSpotlights(catalogue: Spotlight[], seen: readonly string[] | undefined): string[] {
  return catalogue.filter((s) => !seen?.includes(s.id)).map((s) => s.id)
}

export function recentSpotlights(catalogue: Spotlight[], count = RECENT_SPOTLIGHTS): string[] {
  return catalogue.slice(0, count).map((s) => s.id)
}

export function spotlight(id: string, catalogue = SPOTLIGHTS): Spotlight | undefined {
  return catalogue.find((s) => s.id === id)
}
