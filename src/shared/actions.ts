import type { AgentConnectFormat, AgentNote } from './agent'
import type { BendOp } from './bend-views'
import type { Side } from './split'
import type { CloudDrive } from './sync'
import type { TourStep } from './tour'
import type { ID, LiveSource, OverlayMode, Rect, SearchResult, Settings, Space, SplitAt } from './types'

/** `index` is within the target list. `groupId` marks a drop inside that Today group's rows. */
export type DropTarget =
  | { section: 'favorites'; index: number }
  | { section: 'pinned'; folderId?: ID; index: number }
  | { section: 'today'; index: number; groupId?: ID }

export type Action =
  | { type: 'activate'; id: ID }
  | { type: 'close'; id: ID }
  | { type: 'openPages'; addresses: string[] }
  | { type: 'open'; url: string; where?: 'tab' | 'current' | 'split' | 'background' | 'little'; splitAt?: SplitAt; openerId?: ID; addedHttps?: boolean }
  | { type: 'reopenClosed' }
  /** Shows YARC's own log file in the file manager: it stays on this computer, and this is how to look at it. */
  | { type: 'showLog' }
  /** Takes back the last change to the sidebar: a tab closed, moved or pinned, a folder deleted, Today cleared. */
  | { type: 'undo' }
  | { type: 'togglePin'; id: ID }
  | { type: 'addFavorite'; id: ID }
  | { type: 'resetToSaved'; id: ID }
  | { type: 'duplicate'; id: ID }
  | { type: 'rename'; id: ID; title: string }
  | { type: 'move'; id: ID; to: DropTarget }
  | { type: 'moveToSpace'; id: ID; spaceId: ID }
  | { type: 'clearToday' }
  | { type: 'showStart' }
  | { type: 'unload'; id: ID }
  | { type: 'mute'; id: ID }
  | { type: 'media'; id: ID; op: 'back' | 'toggle' | 'float' | 'dismiss' }
  /** Navigation acts on tab `id` (a split pane's bar), else the active tab. `behind`: that page opens in a new tab behind it. */
  | { type: 'back'; id?: ID; behind?: boolean }
  | { type: 'forward'; id?: ID; behind?: boolean }
  /** The pages Back or Forward leads to, in a menu at x, y of the view that sent it. */
  | { type: 'pagesMenu'; step: 'back' | 'forward'; id?: ID; x: number; y: number }
  | { type: 'reload'; hard?: boolean; id?: ID }
  | { type: 'stop'; id?: ID }
  | { type: 'openDespiteCertificate'; id: ID; refusedCertificate: string }
  | { type: 'openWithoutHttps'; id: ID }
  /** Puts the card of a page that doesn't respond away, until it stops responding again. */
  | { type: 'waitForPage'; id: ID }
  | { type: 'copyUrl'; markdown?: boolean; id?: ID }
  | { type: 'zoom'; delta: 1 | -1 | 0 }
  | { type: 'devtools'; id?: ID }
  | { type: 'devtoolsPopOut'; id?: ID }
  | { type: 'closeSidePanel' }
  | { type: 'detachDebugger'; id?: ID; profileId?: ID; extensionId?: string }
  /** Without a name, the sidebar opens it for typing. `tabId`: a tab that goes in it. */
  | { type: 'newFolder'; name?: string; tabId?: ID }
  | { type: 'toggleFolder'; id: ID }
  | { type: 'renameFolder'; id: ID; name: string }
  /** A live folder goes with its tabs; any other folder leaves them in its place. */
  | { type: 'deleteFolder'; id: ID }
  | { type: 'toggleTabGroup'; id: ID }
  | { type: 'ungroupTabGroup'; id: ID }
  | { type: 'closeTabGroup'; id: ID }
  /** No `id` = a new live folder at the top of Pinned. */
  | { type: 'saveLiveFolder'; id?: ID; name: string; source: LiveSource }
  | { type: 'refreshLiveFolder'; id: ID }
  | { type: 'switchSpace'; id: ID }
  | { type: 'clickSpaceIcon'; id: ID; x: number; y: number }
  | { type: 'switchSpaceRelative'; delta: 1 | -1 }
  /** `index`: its place in the row of spaces once it has moved. */
  | { type: 'moveSpace'; id: ID; index: number }
  | { type: 'createSpace'; name: string; emoji?: string; color: string; color2?: string; appearance?: Space['appearance']; background?: Space['background']; gallery?: Space['gallery']; profileId?: ID | 'new'; profileName?: string }
  /** `color2: ''` goes back to one color, `appearance: ''` to following YARC's own. */
  | { type: 'updateSpace'; id: ID; name?: string; emoji?: string; color?: string; color2?: string; appearance?: Space['appearance'] | ''; background?: Space['background'] | ''; gallery?: Space['gallery']; profileId?: ID; agentAccess?: Space['agentAccess'] | '' }
  /** Shown until the space editor closes; saved only by `updateSpace`/`createSpace`. No `spaceId` = the space being created. */
  | { type: 'previewSpaceColors'; spaceId?: ID; background?: Space['background'] | ''; gallery?: Space['gallery']; color: string; color2?: string }
  /** `ask`: first asks on the window, and does nothing on Cancel; the same for the two below. */
  | { type: 'deleteSpace'; id: ID; ask?: boolean }
  | { type: 'renameProfile'; id: ID; name: string }
  /** `at`: next to a given pane instead of at the right of the split. */
  | { type: 'splitWith'; id: ID; at?: SplitAt }
  | { type: 'unsplit'; id?: ID }
  /** `path`: child indexes from the split's root to the group. */
  | { type: 'resizeSplit'; splitId: ID; path: number[]; sizes: number[] }
  | { type: 'placeInSplit'; id: ID; target: ID; side: Side }
  /** At window point x, y. */
  | { type: 'splitMenu'; id: ID; x: number; y: number }
  | { type: 'moveInSplit'; id: ID; delta: -1 | 1 }
  /** The command bar opens a tab on `side` of pane `id`. */
  | { type: 'addSplit'; id: ID; side: Side }
  | { type: 'separateFromSplit'; id: ID }
  | { type: 'flipSplit'; id: ID }
  /** Starts with an `id`, ends without one. */
  | { type: 'tabDrag'; id?: ID }
  | { type: 'toggleSidebar' }
  /** The UI has drawn what the pages are about to uncover. */
  | { type: 'sidebarDrawn' }
  /** The peeking sidebar has come in and stands still. */
  | { type: 'peekingSidebarDrawn' }
  | { type: 'sidebarReveal'; show: boolean }
  /** F6 (1) or Shift+F6 (-1) past the last of the UI's own areas. */
  | { type: 'focusPastUi'; step: 1 | -1 }
  | { type: 'showTitleBar' }
  | { type: 'lockTitleBar' }
  | { type: 'windowButton'; button: 'minimize' | 'maximize' | 'close' }
  | { type: 'overlay'; mode: OverlayMode }
  | { type: 'rememberPick'; typed: string; targets: string[] }
  | { type: 'removeSuggestion'; typed: string; row: SearchResult }
  /** The pointer is over a card of the Ctrl+Tab switcher. */
  | { type: 'highlightInSwitcher'; index: number }
  /** Escape in the overlay, when no open dropdown or popover took it. */
  | { type: 'dismissPanel' }
  | { type: 'panelFailed'; panel: OverlayMode['kind']; error: string }
  /** After the welcome leaves the window. `tour`: Show Me Around. */
  | { type: 'finishOnboarding'; tour: boolean }
  | { type: 'endTour'; browse?: boolean }
  /** On the practice tab; `step`: the card to start on (Try Split View in Explore YARC). */
  | { type: 'startTour'; step?: TourStep }
  /** The tour card's Skip This One and Back. */
  | { type: 'moveTourCard'; to: 'next' | 'back' }
  | { type: 'settings'; patch: Partial<Settings> }
  /** While Settings records a shortcut, key presses reach it instead of running commands. */
  | { type: 'recordShortcut'; on: boolean }
  | { type: 'littleArc'; url?: string }
  | { type: 'peek'; op: 'close' | 'expand' | 'split' }
  | { type: 'openInChrome'; id?: ID }
  /** With `step`, on to the next or previous match of the same query. */
  | { type: 'find'; query: string; step?: 1 | -1 }
  | { type: 'stopFind' }
  | { type: 'downloadOpen'; id: ID; reveal?: boolean }
  | { type: 'downloadPause'; id: ID }
  /** Also Try Again on one that failed or was cancelled. */
  | { type: 'downloadResume'; id: ID }
  | { type: 'downloadCancel'; id: ID }
  | { type: 'downloadsClear' }
  | { type: 'archiveRestore'; id: ID }
  /** Tabs YARC archived by itself, back in their place in Today. */
  | { type: 'bringBackPutAway'; id: ID }
  | { type: 'bringBackAllPutAway' }
  | { type: 'hidePutAway' }
  | { type: 'archiveClear'; ask?: boolean }
  /** `keepOverlay`: from the welcome screen, which stays open for its other steps. */
  | { type: 'import'; source: 'arc' | 'zen' | 'chrome' | 'bookmarks'; path?: string; keepOverlay?: boolean }
  | { type: 'exportBookmarks' }
  | { type: 'exportEverything' }
  | { type: 'importChoices'; ids: string[] }
  | { type: 'command'; id: string; keepOverlay?: boolean }
  | { type: 'relaunchUpdate' }
  // history sync
  | { type: 'syncPickFolder' }
  | { type: 'syncICloud' }
  | { type: 'syncNearby' }
  | { type: 'syncCloud'; drive: CloudDrive }
  /** Sets up a WebDAV server, or signs in to it again when it refused the password. */
  | { type: 'syncServer'; url: string; username: string; password: string }
  /** Signs in to the cloud drive again after it signed YARC out. */
  | { type: 'syncSignIn' }
  /** `create`: start a new sync with this password, in place of the one already kept there, or when nearby sync found no computer to join. */
  | { type: 'syncConnect'; password: string; create?: boolean }
  | { type: 'syncChangePassword'; password: string }
  | { type: 'syncCancel' }
  | { type: 'syncProfile'; id: ID; on: boolean }
  /** This computer's space → the synced space it is; spaces left out are added as they are. */
  | { type: 'syncLinkSpaces'; links: Record<ID, ID> }
  | { type: 'syncNow' }
  /** What this computer is called in the other computers' history. */
  | { type: 'syncDeviceName'; name: string }
  | { type: 'syncOff' }
  /** The sidebar's menus: `x` and `y` are in the view that shows it. */
  | { type: 'itemMenu'; id: ID; x: number; y: number }
  | { type: 'folderMenu'; id: ID; x: number; y: number }
  | { type: 'tabGroupMenu'; id: ID; x: number; y: number }
  | { type: 'spaceMenu'; id: ID; x: number; y: number }
  | { type: 'canvasMenu'; id: ID; x: number; y: number }
  | { type: 'sidebarMenu'; x: number; y: number }
  /** In window coordinates. */
  | { type: 'appMenu'; x: number; y: number }
  | { type: 'extensionsStore' }
  | { type: 'loadUnpackedExtension'; profileId: ID }
  | { type: 'reloadExtension'; profileId: ID; id: string }
  | { type: 'removeExtension'; profileId: ID; id: string; ask?: boolean }
  | { type: 'extensionOptions'; profileId: ID; id: string }
  /** `wants`: what the user was shown the new version wants. */
  | { type: 'answerExtensionUpdate'; profileId: ID; id: string; wants: string[]; allowed: boolean }
  | { type: 'adblockToggleSite'; id?: ID }
  /** Without an anchor it opens at the top of the page. */
  | { type: 'sitePanel'; anchor?: Rect }
  | { type: 'forgetSite'; profileId: ID; origin: string }
  /** `anchor`: the shield, in the coordinates of the view that sent it. */
  | { type: 'adblockPopover'; anchor: Rect }
  | { type: 'adblockOff' }
  | { type: 'adblockOn'; turnedOff: number }
  /** `anchor`: the tab's badge in the sidebar, in the coordinates of the view that sent it. */
  | { type: 'aiHintsPopover'; id: ID; anchor: Rect }
  /** The pointer came to or left the notice's Says who?. */
  | { type: 'aiHintsExplain'; on: boolean }
  | { type: 'aiHintsSiteOff'; id: ID }
  /** No more notices on the tab's site; its badge stays. */
  | { type: 'aiHintsQuietSite'; id: ID }
  | { type: 'aiHintsOff' }
  | { type: 'aiHintsOn'; turnedOff: number }
  /** No `sourceId` = cancel. */
  | { type: 'sharePick'; id: string; sourceId?: string; withSound?: boolean }
  | { type: 'openScreenRecordingSettings' }
  | { type: 'stopSharing'; id: ID }
  /** `reset` forgets the answer so the site asks again. */
  | { type: 'sitePermission'; profileId: ID; origin: string; key: string; setting: 'allow' | 'block' | 'reset' }
  | { type: 'extensionPin'; profileId: ID; extensionId: string; pinned: boolean }
  /** `anchor`: the puzzle button, in the coordinates of the view that sent it. */
  | { type: 'extensionsPopover'; profileId: ID; anchor: Rect; hiddenPins: string[] }
  | { type: 'renameCanvas'; id: ID; name: string }
  | { type: 'hideWhatsNew' }
  | { type: 'hideGetStarted' }
  | { type: 'agentNewToken' }
  | { type: 'agentCopyCommand'; format?: AgentConnectFormat }
  | { type: 'agentCopyUrl' }
  | { type: 'agentNote'; itemId: ID; text: string; pick?: AgentNote['pick'] }
  /** The canvas made for a big feature (docs/whats-new-canvas.md). */
  | { type: 'openBoard'; spotlight: string }
  /** `rect` is in overlay page coordinates. */
  | { type: 'capture'; rect: Rect; to: CaptureTo; whole?: boolean }
  | ({ type: 'bend' } & BendOp)

export type CaptureTo = ID | 'new' | 'copy' | 'save'
