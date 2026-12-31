import type { AgentAccess, ID } from './types.ts'

export type AiChatProvider = 'claude' | 'codex'

export type AiChatEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface AiChatModelOption {
  id: string
  label: string
  hint?: string
  efforts?: AiChatEffort[]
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
  binaryPath?: string
  detail?: string
  versionNotice?: string
  models: AiChatModelOption[]
  efforts: AiChatEffort[]
}

export interface AiChatToolEvent {
  id: string
  name: string
  status: 'running' | 'done' | 'interrupted' | 'error'
  input?: string
  output?: string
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
  createdAt: number
  provider?: AiChatProvider
  pending?: boolean
  interrupted?: boolean
  error?: string
  blocks?: AiChatBlock[]
  usage?: AiChatUsage
  mentions?: { id: ID; title: string; token?: string }[]
  selectionPreview?: string
  sharedAccess?: boolean
}

export interface AiChatThreadSummary {
  id: string
  title: string
  updatedAt: number
  provider: AiChatProvider
  messageCount: number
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
  tabId?: ID | null
  selection?: { text: string; url: string; title: string; truncated: boolean }
  requestedAccess?: AgentAccess
}

export interface AiChatViewState {
  spaceId: ID
  spaceName: string
  spaceEmoji?: string
  spaceAccess?: AgentAccess
  appearance?: 'light' | 'dark'
  scene?: string
  accent: string
  accent2?: string
  threadId: string
  threads: AiChatThreadSummary[]
  provider: AiChatProvider
  model: string
  modelUnavailable?: boolean
  effort: AiChatEffort
  providers: AiChatProviderInfo[]
  modelsRefreshing?: boolean
  busy: boolean
  canRetry?: boolean
  otherBusySpaces: number
  activeTab?: AiChatTabRef
  activeTabNotice?: string
  providerNotice?: string
  tabs: AiChatTabRef[]
  messages: AiChatMessage[]
  recipes: AiChatRecipe[]
  draftSelection?: { text: string; preview: string; url: string; title: string; truncated: boolean }
  queuedCount: number
  queuedPreview?: string
}

export interface AiChatStreamChunk {
  kind: 'text' | 'thinking'
  blockId: string
  text: string
}

export interface AiChatDelta {
  kind: 'delta'
  spaceId: ID
  threadId: string
  messageId: string
  chunks: AiChatStreamChunk[]
}

export type AiChatUpdate = { kind: 'state'; state: AiChatViewState } | AiChatDelta

export type AiChatOp =
  | { kind: 'sync' }
  | { kind: 'close' }
  | { kind: 'setModel'; model: string; provider?: AiChatProvider; spaceId: ID }
  | { kind: 'refreshModels'; force?: boolean }
  | { kind: 'setEffort'; effort: AiChatEffort; spaceId: ID }
  | { kind: 'send'; text: string; mentions?: ID[]; mentionLabels?: Record<string, string>; spaceId: ID; threadId?: string; expectedAccess?: AgentAccess | '' }
  | { kind: 'summarize'; fromSelection?: boolean; spaceId: ID; expectedAccess?: AgentAccess | '' }
  | { kind: 'retry'; spaceId: ID; threadId?: string }
  | { kind: 'cancel'; spaceId: ID; threadId?: string }
  | { kind: 'newThread'; spaceId: ID }
  | { kind: 'selectThread'; threadId: string; spaceId: ID }
  | { kind: 'deleteThread'; threadId: string; spaceId: ID }
  | { kind: 'clearSelection'; spaceId: ID }
  | { kind: 'clearQueue'; spaceId: ID }
  | { kind: 'grantSpace'; access: AgentAccess | ''; spaceId: ID }
  | { kind: 'copyText'; text: string }
  | { kind: 'openUrl'; url: string }

export const AI_CHAT_MAX_SELECTION_CHARS = 16_000
export const AI_CHAT_MAX_HISTORY_CHARS = 16_000
export const AI_CHAT_MAX_QUEUED = 10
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

export const CLAUDE_DEFAULT_MODELS: AiChatModelOption[] = [
  { id: 'opus', label: 'Claude Opus', hint: 'For complex work and everyday tasks' },
  { id: 'sonnet', label: 'Claude Sonnet', hint: 'Most efficient for simpler tasks' },
  { id: 'haiku', label: 'Claude Haiku', hint: 'Fastest for quick answers' }
]

export const CLAUDE_EFFORTS: AiChatEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']

export const CODEX_DEFAULT_MODELS: AiChatModelOption[] = [
  { id: 'default', label: 'Codex Default', hint: 'Uses your Codex CLI default model' }
]

export const CODEX_EFFORTS: AiChatEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']

export const PROVIDER_MODELS: Record<AiChatProvider, AiChatModelOption[]> = {
  claude: CLAUDE_DEFAULT_MODELS,
  codex: CODEX_DEFAULT_MODELS
}

export const PROVIDER_EFFORTS: Record<AiChatProvider, AiChatEffort[]> = {
  claude: CLAUDE_EFFORTS,
  codex: CODEX_EFFORTS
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

export function isSafeAiChatModelId(model?: string): model is string {
  return typeof model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@/[\]-]{0,119}$/.test(model)
}

export function normalizeAiChatModel(provider: AiChatProvider, model?: string, availableModels?: readonly AiChatModelOption[]): string {
  const catalog = availableModels?.length ? availableModels : PROVIDER_MODELS[provider]
  if (model && catalog.some((entry) => entry.id === model)) return model
  return catalog[0]?.id ?? PROVIDER_MODELS[provider][0].id
}

/** Expands YARC recipes locally and ensures the prompt sent to an agent never begins with `/`, avoiding collisions with CLI slash commands. */
export function expandAiChatPrompt(raw: string, recipes: readonly AiChatRecipe[]): string {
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

const MENTION_LEAD_PUNCTUATION = new Set(['(', '[', '{', '"', "'", '“', '‘'])
const MENTION_TRAIL_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', ')', ']', '}', '"', "'", '”', '’'])

function isMentionLeadBoundary(char: string | undefined): boolean {
  return !char || /\s/.test(char) || MENTION_LEAD_PUNCTUATION.has(char)
}

function isMentionTrailBoundary(char: string | undefined): boolean {
  return !char || /\s/.test(char) || MENTION_TRAIL_PUNCTUATION.has(char)
}

export interface MentionTextSegment {
  kind: 'text' | 'mention'
  text: string
  token?: string
}

export function splitMentionTokens(text: string, tokens: readonly string[]): MentionTextSegment[] {
  const unique = [...new Set(tokens.filter(Boolean))].sort((first, second) => second.length - first.length)
  if (!unique.length) return text ? [{ kind: 'text', text }] : []
  const segments: MentionTextSegment[] = []
  let last = 0
  let cursor = 0
  while (cursor < text.length) {
    const atIndex = text.indexOf('@', cursor)
    if (atIndex < 0) break
    if (!isMentionLeadBoundary(atIndex > 0 ? text[atIndex - 1] : undefined)) {
      cursor = atIndex + 1
      continue
    }
    const matched = unique.find(
      (token) => text.startsWith(token, atIndex + 1) && isMentionTrailBoundary(text[atIndex + 1 + token.length])
    )
    if (!matched) {
      cursor = atIndex + 1
      continue
    }
    if (atIndex > last) segments.push({ kind: 'text', text: text.slice(last, atIndex) })
    const mentionEnd = atIndex + 1 + matched.length
    segments.push({ kind: 'mention', text: text.slice(atIndex, mentionEnd), token: matched })
    last = mentionEnd
    cursor = mentionEnd
  }
  if (last < text.length) segments.push({ kind: 'text', text: text.slice(last) })
  return segments
}

export function appendAiChatBlockChunk(
  blocks: AiChatBlock[],
  kind: 'text' | 'thinking',
  chunk: string,
  blockId?: string,
  createId?: () => string
): string {
  let block: Extract<AiChatBlock, { kind: 'text' | 'thinking' }> | undefined
  if (blockId) {
    const existing = blocks.find((entry) => entry.kind === kind && entry.id === blockId)
    if (existing && existing.kind === kind) block = existing
  } else {
    const last = blocks[blocks.length - 1]
    if (last && last.kind === kind) block = last
  }
  if (block) {
    block.text += chunk
    return block.id
  }
  const id = blockId ?? createId?.() ?? `${kind}-${blocks.length}`
  blocks.push({ id, kind, text: chunk })
  return id
}

export function joinAiChatTextBlocks(blocks: readonly AiChatBlock[]): string {
  return blocks
    .filter((entry): entry is Extract<AiChatBlock, { kind: 'text' }> => entry.kind === 'text')
    .map((entry) => entry.text)
    .join('\n\n')
}

export function applyAiChatDelta(prev: AiChatViewState | null, delta: AiChatDelta): AiChatViewState | null {
  if (!prev || prev.spaceId !== delta.spaceId || prev.threadId !== delta.threadId || !delta.chunks.length) return prev
  const targetIndex = prev.messages.findIndex((entry) => entry.id === delta.messageId)
  if (targetIndex < 0) return prev
  const original = prev.messages[targetIndex]
  const blocks: AiChatBlock[] = (original.blocks ?? []).map((entry) => (entry.kind === 'tool' ? entry : { ...entry }))
  let textChanged = false
  for (const chunk of delta.chunks) {
    appendAiChatBlockChunk(blocks, chunk.kind, chunk.text, chunk.blockId)
    if (chunk.kind === 'text') textChanged = true
  }
  const text = textChanged ? joinAiChatTextBlocks(blocks) : original.text
  const messages = prev.messages.slice()
  messages[targetIndex] = { ...original, blocks, text }
  return { ...prev, messages }
}

export function findMentionTokensInText(text: string, tokens: readonly string[]): Set<string> {
  const found = new Set<string>()
  for (const segment of splitMentionTokens(text, tokens)) {
    if (segment.kind === 'mention' && segment.token) found.add(segment.token)
  }
  return found
}

export function validateLocalYarcMcpUrl(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('Invalid local MCP server URL.')
  }
  const port = Number(parsed.port)
  if (
    parsed.protocol !== 'http:' ||
    parsed.hostname !== '127.0.0.1' ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    parsed.pathname !== '/mcp' ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('MCP server URL must be a local YARC endpoint (http://127.0.0.1:<port>/mcp).')
  }
  return parsed.href
}

export function redactSecretToken(text: string, token?: string): string {
  return token ? text.split(token).join('[redacted]') : text
}

function splitStreamingRedaction(raw: string, token?: string): { safe: string; pending: string } {
  if (!token) return { safe: raw, pending: '' }
  const clean = redactSecretToken(raw, token)
  // Hold a trailing prefix of the ephemeral token until the next chunk arrives so a split token cannot leak.
  let hold = 0
  if (token.length > 1) {
    const maxLen = Math.min(token.length - 1, clean.length)
    for (let len = maxLen; len >= 1; len--) {
      if (token.startsWith(clean.slice(clean.length - len))) {
        hold = len
        break
      }
    }
  }
  if (hold > 0) {
    return { safe: clean.slice(0, clean.length - hold), pending: clean.slice(clean.length - hold) }
  }
  return { safe: clean, pending: '' }
}

export class BlockStreamRedactor {
  private readonly pending = new Map<string, string>()
  private readonly token?: string

  constructor(token?: string) {
    this.token = token
  }

  push(blockId: string, chunk: string): string {
    if (!chunk) return ''
    const { safe, pending } = splitStreamingRedaction((this.pending.get(blockId) ?? '') + chunk, this.token)
    if (pending) this.pending.set(blockId, pending)
    else this.pending.delete(blockId)
    return safe
  }

  flush(blockId: string): string {
    const rest = this.pending.get(blockId)
    if (!rest) return ''
    this.pending.delete(blockId)
    return redactSecretToken(rest, this.token)
  }

  flushAll(emit: (text: string, blockId: string) => void): void {
    for (const [blockId, rest] of [...this.pending]) {
      this.pending.delete(blockId)
      const clean = redactSecretToken(rest, this.token)
      if (clean) emit(clean, blockId)
    }
  }

  clear(): void {
    this.pending.clear()
  }
}

export function redactStderrTail(raw: string, truncated: boolean, token?: string): string {
  let text = raw
  if (truncated) {
    // Drop a potentially split first line so a token sliced by the ring buffer cannot survive redaction.
    const newline = text.indexOf('\n')
    text = newline >= 0 ? text.slice(newline + 1) : ''
  }
  return redactSecretToken(text, token)
}

export function redactToolEvent(tool: AiChatToolEvent, token?: string): AiChatToolEvent {
  return {
    ...tool,
    id: redactSecretToken(tool.id, token),
    name: redactSecretToken(tool.name, token),
    input: tool.input !== undefined ? redactSecretToken(tool.input, token) : undefined,
    output: tool.output !== undefined ? redactSecretToken(tool.output, token) : undefined
  }
}

export function redactUsage(usage: AiChatUsage | undefined, token?: string): AiChatUsage | undefined {
  if (!usage) return undefined
  return usage.model !== undefined ? { ...usage, model: redactSecretToken(usage.model, token) } : usage
}
