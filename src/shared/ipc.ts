import type { Action } from './actions'
import type { AgentBarOp, AgentBarState, AgentPick } from './agent'
import type { AiChatOp, AiChatUpdate } from './ai-chat'
import type { ZapPick } from './bend-views'
import type { CanvasFindOp } from './canvas-find'
import type { CanvasImage, CanvasLoad, CanvasScene, InboxItem, LiveCard } from './canvas'
import type { Clearable, ClearKind, ClearRange } from './clear-data'
import type { AppState, OverlayMode, Rect, SearchResult, SystemSources } from './types'
import type { IncomingAppState } from './state-sync'
import type { HistoryDevice, HistoryRow, LittleState } from './ipc-types'
import type { PermissionPrompt, PromptOp } from './permissions'
import type { SpaceTheme } from './sea'

export type { HistoryDevice, HistoryRow, LittleState } from './ipc-types'

export const TOAST_MS = 2200
const TOAST_WITH_BUTTON_MS = 6000
const LONGEST_TOAST_MS = 8000
const CHARACTERS_READ_AT_A_GLANCE = 30
const READING_MS_PER_CHARACTER = 60

export function toastMs(text: string, hasButton: boolean): number {
  const readingMs = TOAST_MS + Math.max(0, text.length - CHARACTERS_READ_AT_A_GLANCE) * READING_MS_PER_CHARACTER
  return Math.min(LONGEST_TOAST_MS, Math.max(readingMs, hasButton ? TOAST_WITH_BUTTON_MS : 0))
}

export const IPC = {
  state: 'arc:state',
  overlay: 'arc:overlay',
  toast: 'arc:toast',
  toastOp: 'arc:toast-op',
  toastRoom: 'arc:toast-room',
  question: 'arc:question',
  questionOp: 'arc:question-op',
  find: 'arc:find',
  little: 'arc:little-state',
  edit: 'arc:edit',
  still: 'arc:still',
  action: 'arc:action',
  getState: 'arc:get-state',
  getOverlay: 'arc:get-overlay',
  search: 'arc:search',
  suggest: 'arc:suggest',
  history: 'arc:history',
  historyDelete: 'arc:history-delete',
  historyDevices: 'arc:history-devices',
  clearable: 'arc:clearable',
  clearData: 'arc:clear-data',
  shareSources: 'arc:share-sources',
  littleOp: 'arc:little-op',
  prompt: 'arc:prompt',
  promptOp: 'arc:prompt-op',
  focus: 'arc:focus',
  focusArea: 'arc:focus-area',
  blur: 'arc:blur',
  float: 'arc:float',
  floatOp: 'arc:float-op',
  canvasLoad: 'arc:canvas-load',
  canvasSave: 'arc:canvas-save',
  canvasInbox: 'arc:canvas-inbox',
  canvasTakeInbox: 'arc:canvas-take-inbox',
  canvasRenamed: 'arc:canvas-renamed',
  canvasFind: 'arc:canvas-find',
  canvasOpenUrl: 'arc:canvas-open-url',
  canvasSpotlightAction: 'arc:canvas-spotlight-action',
  canvasExport: 'arc:canvas-export',
  canvasLive: 'arc:canvas-live',
  canvasShown: 'arc:canvas-shown',
  capturePick: 'arc:capture-pick',
  downloadDrag: 'arc:download-drag',
  swipe: 'arc:swipe',
  bendPick: 'arc:bend-pick',
  agentPick: 'arc:agent-pick',
  agentBar: 'arc:agent-bar',
  agentBarOp: 'arc:agent-bar-op',
  aiChat: 'arc:ai-chat',
  aiChatOp: 'arc:ai-chat-op',
  reduceMotion: 'arc:reduce-motion'
} as const

/** What web pages and extensions can send on (src/main/core/page-ipc.ts); Ghostery's preload fixes the names of its two. */
export const PAGE_IPC = {
  swipe: 'yarc:swipe',
  swipeEnd: 'yarc:swipe-end',
  mayAskToNotify: 'yarc:may-ask-to-notify',
  adblockScriptlets: 'yarc:adblock-scriptlets',
  cosmeticFilters: '@ghostery/adblocker/inject-cosmetic-filters',
  mutationObserverEnabled: '@ghostery/adblocker/is-mutation-observer-enabled',
  netRules: 'yarc-dnr',
  extensionApi: 'yarc:extension-api',
  extensionEvent: 'yarc:extension-event',
  bends: 'yarc:bends',
  bendsChanged: 'yarc:bends-changed',
  bendsProbe: 'yarc:bends-probe',
  bendsProbed: 'yarc:bends-probed',
  bendRan: 'yarc:bend-ran',
  saveDialogClosed: 'yarc:save-dialog-closed',
  chosenFileAskedAbout: 'yarc:chosen-file-asked-about'
} as const

export interface EditRequest {
  kind: 'rename' | 'renameFolder' | 'renameCanvas'
  id: string
}

export interface PageStill {
  id: string
  /** A data: URL. */
  image: string
}

/** Find-in-page results, or a request to step to the next/previous match (Cmd+G). */
export interface FindEvent {
  matches?: number
  active?: number
  step?: 1 | -1
}

/** 'sync' asks for the current state once the toolbar listens. */
export type LittleOp =
  | 'sync'
  | 'openInMain'
  | 'copyUrl'
  | 'editAddress'
  | 'profileMenu'
  | 'spaceMenu'

export interface FloatState {
  title: string
  playing: boolean
  muted: boolean
  progress?: FloatProgress
}

/** In seconds. A live stream's `end` is Infinity, and it is NaN while the page doesn't know it yet. */
export interface FloatProgress {
  time: number
  end: number
  muted: boolean
}

/** 'sync' asks for the state once the controls listen, 'progress' for how far the video is. Drag positions are screen points. */
export type FloatOp =
  | { kind: 'sync' | 'progress' | 'back' | 'toggle' | 'mute' | 'minimize' | 'close' }
  | { kind: 'skip'; seconds: number }
  | { kind: 'seek'; time: number }
  /** F6 (1) or Shift+F6 (-1). */
  | { kind: 'leave'; step: 1 | -1 }
  | { kind: 'drag'; phase: 'start' | 'move' | 'end'; x: number; y: number }

/** 'sync' asks for the toasts sent before the stack listened; 'size' is the stack's size with room for its shadow, 0 by 0 once it's empty. */
export type ToastOp = { kind: 'sync' } | { kind: 'size'; width: number; height: number } | { kind: 'press'; press: ToastPress }

/** What YARC asks before something that can't be taken back, in a card over the window. `button` names what yes does; `theme` is the space the window shows. */
export interface AskedQuestion {
  id: number
  message: string
  detail: string
  button: string
  cancel?: string
  harmless?: boolean
  theme: SpaceTheme
}

/** 'ready' asks for a question put before the card listened. */
export type QuestionOp = { kind: 'ready' } | { kind: 'answer'; id: number; yes: boolean }

/** What pressing a toast does: Undo or Open is a button on it; a download's toast is pressed as a whole. */
export type ToastPress =
  | { kind: 'undo'; step: number }
  | { kind: 'activate'; id: string }
  | { kind: 'adblockOn'; turnedOff: number }
  | { kind: 'aiHintsOn'; turnedOff: number }
  | { kind: 'download'; id: string }
  | { kind: 'downloadAgain'; id: string }
  | { kind: 'openPopup'; tabId: string; id: number }

/** `key`: a later toast with the same key takes this one's place, as "Downloaded" does of "Downloading". */
export interface ToastMessage {
  text: string
  theme: SpaceTheme
  key?: string
  press?: ToastPress
  /** How long it stays before fading; unset, as long as it takes to read (`toastMs`). */
  ms?: number
}

/** F6 (1) or Shift+F6 (-1), for the UI that has the keyboard. `entering`: it just got it, so from its first or last area. */
export interface FocusAreaMove {
  step: 1 | -1
  entering: boolean
}

/** A page being swiped `offset` points away from its `rect` (window points); at `progress` 1 letting go goes. */
export interface SwipeHint {
  rect: Rect
  offset: number
  step: 'back' | 'forward'
  progress: number
}

/** In window coordinates. */
export interface LittleAnchor {
  x: number
  y: number
}

export interface ArcApi {
  platform: NodeJS.Platform
  reduceMotion: boolean
  onReduceMotion(cb: (on: boolean) => void): () => void
  getState(): Promise<AppState>
  getOverlay(): Promise<OverlayMode>
  /** A toast sent before this screen listened, while it would still show. */
  onState(cb: (s: IncomingAppState) => void): () => void
  onOverlay(cb: (m: OverlayMode) => void): () => void
  /** A theme alone updates the stack without restarting the cards' timers. */
  onToast(cb: (message: ToastMessage | { theme: SpaceTheme }) => void): () => void
  toast(op: ToastOp): Promise<void>
  onToastRoom(cb: (pageWidth: number) => void): () => void
  /** The question to show, or null once it is answered. */
  onQuestion(cb: (asked: AskedQuestion | null) => void): () => void
  question(op: QuestionOp): Promise<void>
  onFind(cb: (f: FindEvent) => void): () => void
  onLittle(cb: (s: LittleState) => void): () => void
  onEdit(cb: (e: EditRequest) => void): () => void
  onStill(cb: (s: PageStill) => void): () => void
  onSwipe(cb: (hint: SwipeHint | null) => void): () => void
  dispatch(action: Action): Promise<void>
  search(query: string): Promise<SearchResult[]>
  suggest(query: string): Promise<string[]>
  /** `device`: only that device's visits ('' is this computer); every device's without it. */
  history(query: string, offset: number, device?: string): Promise<HistoryRow[]>
  /** This computer first, then every other device with visits in the active profile's history. */
  historyDevices(): Promise<HistoryDevice[]>
  deleteHistory(url: string): Promise<void>
  clearable(range: ClearRange): Promise<Clearable>
  /** Of the active profile; done once everything is gone. */
  clearData(range: ClearRange, kinds: ClearKind[]): Promise<void>
  /** For the open share picker. The system may ask the person something first. */
  shareSources(kind: 'window' | 'screen'): Promise<SystemSources>
  little(op: LittleOp, at?: LittleAnchor): Promise<void>
  onPrompt(cb: (p: PermissionPrompt | null) => void): () => void
  prompt(op: PromptOp): Promise<void>
  /** Gives this view the keyboard; a page may have it, even after a click here. */
  focus(): Promise<void>
  onFocusArea(cb: (move: FocusAreaMove) => void): () => void
  /** Lost the keyboard to another view; the document isn't told and its focused element gets no blur. */
  onBlur(cb: () => void): () => void
  /** Undefined once no video floats. */
  onFloat(cb: (state: FloatState | undefined) => void): () => void
  float(op: FloatOp): Promise<void>
  canvasLoad(): Promise<CanvasLoad>
  /** Fire-and-forget, so it still works while the page unloads. */
  canvasSave(scene: CanvasScene, newFiles: Record<string, CanvasImage>): void
  canvasTakeInbox(): Promise<InboxItem[]>
  onCanvasInbox(cb: () => void): () => void
  onCanvasFind(cb: (op: CanvasFindOp) => void): () => void
  onCanvasRenamed(cb: (r: { from: string; to: string }) => void): () => void
  canvasOpenUrl(url: string): Promise<void>
  canvasSpotlightAction(command: string): Promise<void>
  canvasExport(png: Uint8Array, to: 'file' | 'clipboard'): Promise<void>
  /** Every live card, each time one moves, resizes or is hidden; none while the page isn't shown. */
  canvasLive(cards: LiveCard[]): void
  /** Taking the page out of the window doesn't hide its document. */
  onCanvasShown(cb: (shown: boolean) => void): () => void
  /** In overlay page coordinates; `depth` steps out to the element's ancestors. */
  capturePick(x: number, y: number, depth: number): Promise<Rect | undefined>
  bendPick(x: number, y: number, depth: number): Promise<ZapPick | undefined>
  /** In overlay page coordinates, while the note to an AI app is open. */
  agentPick(x: number, y: number): Promise<AgentPick | undefined>
  onAgentBar(cb: (state: AgentBarState | null) => void): () => void
  agentBar(op: AgentBarOp): Promise<void>
  onAiChat(cb: (update: AiChatUpdate) => void): () => void
  aiChat(op: AiChatOp): Promise<boolean>
  /** From a row's cancelled dragstart: only main can start a drag of a file on disk. */
  dragDownload(id: string): void
}
