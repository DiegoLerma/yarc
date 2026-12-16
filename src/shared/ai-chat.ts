import type { AgentAccess, ID } from './types.ts'

export type AiChatProvider = 'claude' | 'codex'
export type AiChatSecurityMode = 'browser-only' | 'full-access'
export type AiChatIsolationLevel = 'verified' | 'partial'
export type AiChatEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface AiChatModelOption {
  id: string
  label: string
  hint?: string
}

export interface AiChatRecipe {
  id: string
  slash: string
  title: string
  prompt: string
}

export interface AiChatProviderInfo {
  id: AiChatProvider
  label: string
  available: boolean
  detail?: string
  isolation: AiChatIsolationLevel
  models: AiChatModelOption[]
  efforts: AiChatEffort[]
}

export interface AiChatToolEvent {
  id: string
  name: string
  status: 'running' | 'done' | 'error'
  input?: string
  output?: string
  screenshot?: string
}

export interface AiChatUsage {
  model?: string
  durationMs?: number
  inputTokens?: number
  outputTokens?: number
}

export type AiChatBlock =
  | { id: string; kind: 'thinking'; text: string }
  | { id: string; kind: 'text'; text: string }
  | { id: string; kind: 'tool'; tool: AiChatToolEvent }

export interface AiChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  thinking?: string
  createdAt: number
  provider?: AiChatProvider
  pending?: boolean
  interrupted?: boolean
  error?: string
  tools?: AiChatToolEvent[]
  blocks?: AiChatBlock[]
  usage?: AiChatUsage
  mentions?: { id: ID; title: string; token?: string }[]
  selectionPreview?: string
}

export interface AiChatThreadSummary {
  id: string
  title: string
  updatedAt: number
  provider: AiChatProvider
  messageCount: number
}

export interface AiChatPermissionRequest {
  id: string
  kind?: 'tool' | 'act-upgrade' | 'computer-upgrade' | 'page-approval'
  provider: AiChatProvider
  toolName: string
  summary: string
  reason?: string
  spaceName?: string
  site?: string
  pageSite?: string
  sensitive?: boolean
  allowOnce?: boolean
}

export interface AiChatTabRef {
  id: ID
  title: string
  url: string
  section: 'pinned' | 'today'
  active: boolean
}

export interface AiChatPendingAction {
  kind: 'send' | 'summarize'
  text: string
  mentions: ID[]
  mentionLabels?: Record<string, string>
  tabId?: ID
  selection?: { text: string; url: string; title: string; truncated: boolean }
  directWithoutMcp?: boolean
}

export interface AiChatViewState {
  spaceId: ID
  spaceName: string
  spaceEmoji?: string
  spaceAccess?: AgentAccess
  appearance: 'light' | 'dark'
  accent: string
  accent2?: string
  isSea?: boolean
  threadId: string
  threads: AiChatThreadSummary[]
  provider: AiChatProvider
  model: string
  effort: AiChatEffort
  providers: AiChatProviderInfo[]
  securityMode: AiChatSecurityMode
  followAgent: boolean
  busy: boolean
  otherBusySpaces: number
  activeTab?: AiChatTabRef
  activeTabNotice?: string
  tabs: AiChatTabRef[]
  messages: AiChatMessage[]
  recipes: AiChatRecipe[]
  permission?: AiChatPermissionRequest
  pendingPermissionCount?: number
  draftSelection?: { text: string; preview: string; url: string; title: string; truncated: boolean }
  queuedCount: number
  queuedPreview?: string
}

export type AiChatOp =
  | { kind: 'sync' }
  | { kind: 'close' }
  | { kind: 'setModel'; model: string; provider?: AiChatProvider }
  | { kind: 'setEffort'; effort: AiChatEffort }
  | { kind: 'setSecurityMode'; mode: AiChatSecurityMode }
  | { kind: 'setFollowAgent'; follow: boolean }
  | { kind: 'send'; text: string; mentions?: ID[]; mentionLabels?: Record<string, string> }
  | { kind: 'summarize' }
  | { kind: 'retry' }
  | { kind: 'cancel' }
  | { kind: 'newThread' }
  | { kind: 'selectThread'; threadId: string }
  | { kind: 'deleteThread'; threadId: string }
  | { kind: 'clearSelection' }
  | { kind: 'clearQueue' }
  | { kind: 'grantSpace'; access: AgentAccess | '' }
  | { kind: 'answerPermission'; id: string; allow: boolean; scope?: 'once' | 'space' | 'site' | 'page' | 'everything' }
  | { kind: 'copyText'; text: string }
  | { kind: 'openUrl'; url: string }

export const AI_CHAT_MAX_SELECTION_CHARS = 16_000
export const AI_CHAT_IDLE_MS = 10 * 60_000
export const AI_CHAT_MAX_THREADS_PER_SPACE = 25

export const AI_CHAT_EFFORT_LABELS: Record<AiChatEffort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max'
}

export const AI_CHAT_EFFORT_HINTS: Record<AiChatEffort, string> = {
  low: 'Quick and direct',
  medium: 'Everyday balance',
  high: 'Deep analysis',
  xhigh: 'Complex tasks',
  max: 'Maximum depth'
}

export const PROVIDER_MODELS: Record<AiChatProvider, AiChatModelOption[]> = {
  claude: [
    { id: 'opus', label: 'Claude Opus 5.5', hint: 'Strongest reasoning and synthesis' },
    { id: 'sonnet', label: 'Claude Sonnet 5.5', hint: 'Balanced for everyday browsing' },
    { id: 'fable', label: 'Claude Fable 5.2', hint: 'Advanced reasoning' },
    { id: 'haiku', label: 'Claude Haiku 5.5', hint: 'Fast and lightweight' }
  ],
  codex: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', hint: 'Complex tasks' },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', hint: 'Fast and versatile' },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', hint: 'Steady and accurate' },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna', hint: 'Compact and fast' }
  ]
}

export const DEFAULT_PROVIDER_MODEL: Record<AiChatProvider, string> = {
  claude: 'opus',
  codex: 'gpt-6.2-sol'
}

export function normalizeAiChatModel(provider: AiChatProvider, model?: string): string {
  if (model && PROVIDER_MODELS[provider].some((entry) => entry.id === model)) return model
  return DEFAULT_PROVIDER_MODEL[provider]
}

export const PROVIDER_EFFORTS: Record<AiChatProvider, AiChatEffort[]> = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high', 'xhigh', 'max']
}

export const DEFAULT_AI_CHAT_RECIPES: AiChatRecipe[] = [
  {
    id: 'summarize',
    slash: '/summarize',
    title: 'Summarize this page',
    prompt:
      'Summarize the active page clearly with bullets: main idea, key facts or dates, and practical takeaway. If read_page truncates the page, continue reading with offset before summarizing.'
  },
  {
    id: 'verify',
    slash: '/verify',
    title: 'Check claims & sources',
    prompt: 'Review the main claims on this page, note what evidence is presented, and highlight points worth double-checking.'
  },
  {
    id: 'compare',
    slash: '/compare',
    title: 'Compare tabs',
    prompt: 'Compare this tab with the mentioned tabs (or open tabs in this Space), highlighting key differences, pros, cons, and a recommendation.'
  },
  {
    id: 'create-bend',
    slash: '/create-bend',
    title: 'Create a Bend for this site',
    prompt: 'Inspect this page with inspect and propose a clean Bend (readable styling or zapping distractions) using write_bend.'
  },
  {
    id: 'clean-tabs',
    slash: '/clean-tabs',
    title: 'Organize Today tabs',
    prompt: 'Review the Today tabs in this Space, group them by topic, and tell me which ones to close or pin before making any changes.'
  }
]

/** Expands YARC recipes locally and ensures the prompt sent to an agent never begins with `/`, avoiding collisions with CLI slash commands. */
export function expandAiChatPrompt(raw: string, recipes: AiChatRecipe[]): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (!trimmed.startsWith('/')) return trimmed
  const spaceIdx = trimmed.search(/\s/)
  const token = (spaceIdx < 0 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase()
  const rest = spaceIdx < 0 ? '' : trimmed.slice(spaceIdx + 1).trim()
  const matched = recipes.find((recipe) => recipe.slash.toLowerCase() === token)
  if (matched) return rest ? `${matched.prompt}\n\nAdditional user instruction: ${rest}` : matched.prompt
  return `User request: ${trimmed}`
}
