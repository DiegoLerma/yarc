import {
  PROVIDER_MODELS,
  type AiChatBlock,
  type AiChatMessage,
  type AiChatProvider,
  type AiChatToolEvent,
  type AiChatViewState
} from '../../shared/ai-chat'
import type { AgentAccess, ID } from '../../shared/types'
import type { IconName } from './icons'

const TOOL_LABELS: Record<string, string> = {
  read_page: 'Reading page',
  list_tabs: 'Listing tabs',
  list_spaces: 'Listing Spaces',
  open_tab: 'Opening tab',
  select_tab: 'Switching tab',
  close_tab: 'Closing tab',
  pin_tab: 'Pinning tab',
  move_tab: 'Moving tab',
  split: 'Splitting tabs',
  navigate: 'Navigating',
  click: 'Clicking',
  type: 'Typing text',
  press_key: 'Pressing key',
  scroll: 'Scrolling page',
  drag: 'Dragging element',
  find: 'Searching page',
  wait_for: 'Waiting for page',
  screenshot: 'Capturing screenshot',
  inspect: 'Inspecting elements',
  list_bends: 'Listing Bends',
  read_bend: 'Reading Bend',
  write_bend: 'Creating Bend',
  search_archive: 'Searching archive',
  search_history: 'Searching history',
  Bash: 'Running command',
  Edit: 'Editing files'
}

const TOOL_DONE_LABELS: Record<string, string> = {
  read_page: 'Read page',
  list_tabs: 'Checked tabs',
  list_spaces: 'Checked Spaces',
  open_tab: 'Opened tab',
  select_tab: 'Switched tab',
  close_tab: 'Closed tab',
  pin_tab: 'Pinned tab',
  move_tab: 'Moved tab',
  split: 'Split tabs',
  navigate: 'Navigated page',
  click: 'Clicked element',
  type: 'Typed text',
  press_key: 'Pressed key',
  scroll: 'Scrolled page',
  drag: 'Dragged element',
  find: 'Searched page',
  wait_for: 'Waited for page',
  screenshot: 'Captured page',
  inspect: 'Inspected elements',
  list_bends: 'Checked Bends',
  read_bend: 'Read Bend',
  write_bend: 'Created Bend',
  search_archive: 'Searched archive',
  search_history: 'Searched history',
  Bash: 'Ran command',
  Edit: 'Edited files'
}

export const RECIPE_ICONS: Record<string, IconName> = {
  summarize: 'note',
  verify: 'shieldCheck',
  compare: 'split',
  'create-bend': 'bend',
  'clean-tabs': 'list'
}

export const ACCESS_OPTIONS: { value: AgentAccess | ''; label: string; tone: 'none' | 'read' | 'act' }[] = [
  { value: '', label: 'Off', tone: 'none' },
  { value: 'read', label: 'Read', tone: 'read' },
  { value: 'act', label: 'Act', tone: 'act' }
]

export interface DraftMention {
  id: ID
  token: string
}

export type RenderSegment =
  | { id: string; kind: 'text'; text: string }
  | { id: string; kind: 'trace'; steps: Extract<AiChatBlock, { kind: 'thinking' | 'tool' }>[] }

function shortModelLabel(label: string): string {
  return label.replace(/^Claude\s+/i, '')
}

function friendlyModelName(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  for (const list of Object.values(PROVIDER_MODELS)) {
    const found = list.find((option) => option.id === raw)
    if (found) return shortModelLabel(found.label)
  }
  const claudeMatch = /^claude-([a-z]+)-(\d+)(?:-(\d+))?/i.exec(raw)
  if (claudeMatch) {
    const family = claudeMatch[1].charAt(0).toUpperCase() + claudeMatch[1].slice(1).toLowerCase()
    const version = claudeMatch[3] ? `${claudeMatch[2]}.${claudeMatch[3]}` : claudeMatch[2]
    return `${family} ${version}`
  }
  return raw
}

export function friendlyToolLabel(rawName: string): { title: string; raw: string } {
  const short = rawName.replace(/^mcp__yarc(?:_panel)?__/, '')
  return { title: TOOL_LABELS[short] ?? short, raw: short }
}

export function accessAriaLabel(state: AiChatViewState): string {
  const spaceLabel = state.spaceAccess === 'act' ? 'Act' : state.spaceAccess === 'read' ? 'Read' : 'Off'
  const isolationLabel = state.securityMode === 'full-access' ? 'Files & terminal' : 'Browser only'
  return `${spaceLabel} · ${isolationLabel}`
}

export function formatUsage(message: AiChatMessage): { text?: string; detail?: string } {
  const usage = message.usage
  if (!usage) return {}
  const parts: string[] = []
  const modelName = friendlyModelName(usage.model)
  if (modelName) parts.push(modelName)
  if (usage.durationMs) parts.push(`${(usage.durationMs / 1000).toFixed(1)}s`)
  const detail = usage.outputTokens ? `${usage.outputTokens} output tokens` : undefined
  return { text: parts.length ? parts.join(' · ') : undefined, detail }
}

export function resolvedBlocks(message: AiChatMessage): AiChatBlock[] {
  if (message.blocks?.length) return message.blocks
  const fallback: AiChatBlock[] = []
  if (message.thinking) fallback.push({ id: `${message.id}-think`, kind: 'thinking', text: message.thinking })
  for (const tool of message.tools ?? []) fallback.push({ id: tool.id, kind: 'tool', tool })
  if (message.text) fallback.push({ id: `${message.id}-text`, kind: 'text', text: message.text })
  return fallback
}

export function compactModelTriggerLabel(provider: AiChatProvider, modelLabel: string | undefined): string {
  if (modelLabel) return shortModelLabel(modelLabel)
  const fallback = PROVIDER_MODELS[provider][0]?.label
  return fallback ? shortModelLabel(fallback) : provider === 'codex' ? 'GPT-6.2 Sol' : 'Opus 5.5'
}

export function groupBlocks(blocks: AiChatBlock[]): RenderSegment[] {
  const segments: RenderSegment[] = []
  for (const block of blocks) {
    if (block.kind === 'text') {
      segments.push({ id: block.id, kind: 'text', text: block.text })
      continue
    }
    const prev = segments[segments.length - 1]
    if (prev && prev.kind === 'trace') prev.steps.push(block)
    else segments.push({ id: `trace-${block.id}`, kind: 'trace', steps: [block] })
  }
  return segments
}

export function describeToolDetail(tool: AiChatToolEvent): string | undefined {
  if (!tool.input) return undefined
  const short = tool.name.replace(/^mcp__yarc(?:_panel)?__/, '')
  let parsed: Record<string, unknown> | undefined
  try {
    const raw = JSON.parse(tool.input)
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) parsed = raw as Record<string, unknown>
  } catch {
    return undefined
  }
  if (!parsed) return undefined
  const formatHost = (rawUrl: unknown): string | undefined => {
    if (typeof rawUrl !== 'string' || !rawUrl) return undefined
    try {
      const url = new URL(rawUrl)
      const path = url.pathname && url.pathname !== '/' ? url.pathname.slice(0, 28) : ''
      return `${url.hostname.replace(/^www\./, '')}${path}`
    } catch {
      return rawUrl.slice(0, 40)
    }
  }
  if (short === 'navigate') {
    const host = formatHost(parsed.url)
    if (host) return host
    if (parsed.go === 'back') return 'Back'
    if (parsed.go === 'forward') return 'Forward'
    if (parsed.go === 'reload') return 'Reload'
  }
  if (short === 'open_tab') return formatHost(parsed.url)
  if ((short === 'find' || short === 'search_history' || short === 'search_archive') && typeof parsed.query === 'string') {
    return `“${parsed.query.slice(0, 40)}”`
  }
  if (short === 'type' && typeof parsed.text === 'string') {
    return `“${parsed.text.slice(0, 36)}${parsed.text.length > 36 ? '…' : ''}”`
  }
  if (short === 'click' && typeof parsed.x === 'number' && typeof parsed.y === 'number') {
    return `(${Math.round(parsed.x)}, ${Math.round(parsed.y)})`
  }
  if (short === 'scroll' && (parsed.direction === 'up' || parsed.direction === 'down')) {
    return parsed.direction === 'up' ? 'Scroll up' : 'Scroll down'
  }
  if (short === 'press_key' && typeof parsed.key === 'string') return parsed.key
  if (short === 'read_page' && typeof parsed.offset === 'number' && parsed.offset > 0) {
    return `From ${Math.round(parsed.offset).toLocaleString('en-US')} chars`
  }
  if (short === 'write_bend' && typeof parsed.name === 'string') return `“${parsed.name.slice(0, 36)}”`
  return undefined
}

export function traceSummaryLabel(
  steps: Extract<AiChatBlock, { kind: 'thinking' | 'tool' }>[],
  active: boolean,
  elapsedSec: number,
  durationMs?: number
): string {
  const tools = steps.filter((step): step is Extract<AiChatBlock, { kind: 'tool' }> => step.kind === 'tool')
  const lastStep = steps[steps.length - 1]
  if (active) {
    const runningTool = [...tools].reverse().find((step) => step.tool.status === 'running')
    const base = runningTool ? friendlyToolLabel(runningTool.tool.name).title : lastStep?.kind === 'thinking' ? 'Thinking' : 'Working'
    return elapsedSec > 0 ? `${base} ${elapsedSec}s` : `${base}…`
  }
  if (tools.length === 1) {
    const short = tools[0].tool.name.replace(/^mcp__yarc(?:_panel)?__/, '')
    const title = TOOL_DONE_LABELS[short] ?? friendlyToolLabel(tools[0].tool.name).title
    return steps.length > 1 ? `${title} · ${steps.length} steps` : title
  }
  if (tools.length > 1) return `${tools.length} steps completed`
  const secs = durationMs ? Math.max(1, Math.round(durationMs / 1000)) : undefined
  return secs ? `Thought for ${secs}s` : 'Reasoning'
}

export function makeMentionToken(rawTitle: string, existing: DraftMention[], tabId: ID): string {
  const reused = existing.find((entry) => entry.id === tabId)
  if (reused) return reused.token
  const base =
    rawTitle
      .replace(/[\r\n\t<>"]/g, ' ')
      .replace(/@/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 28)
      .trim() || 'Tab'
  if (!existing.some((entry) => entry.token === base)) return base
  let suffix = 2
  while (existing.some((entry) => entry.token === `${base} (${suffix})`)) suffix++
  return `${base} (${suffix})`
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function findMentionTokensInText(text: string, tokens: string[]): Set<string> {
  const unique = [...new Set(tokens.filter(Boolean))].sort((first, second) => second.length - first.length)
  const found = new Set<string>()
  if (!unique.length) return found
  const pattern = new RegExp(`(^|\\s)@(${unique.map(escapeRegExp).join('|')})(?=$|[\\s.,;:!?)\\]])`, 'g')
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) found.add(match[2])
  return found
}
