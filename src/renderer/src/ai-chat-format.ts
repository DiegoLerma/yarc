import {
  PROVIDER_MODELS,
  type AiChatBlock,
  type AiChatMessage,
  type AiChatProvider,
  type AiChatProviderInfo,
  type AiChatToolEvent,
  type AiChatViewState
} from '../../shared/ai-chat.ts'
import type { AgentAccess, ID } from '../../shared/types.ts'
import type { IconName } from './icons.tsx'

const TOOL_LABELS: Record<string, [string, string]> = {
  read_page: ['Reading page', 'Read page'],
  list_tabs: ['Listing tabs', 'Checked tabs'],
  list_spaces: ['Listing Spaces', 'Checked Spaces'],
  open_tab: ['Opening tab', 'Opened tab'],
  select_tab: ['Switching tab', 'Switched tab'],
  close_tab: ['Closing tab', 'Closed tab'],
  pin_tab: ['Pinning tab', 'Pinned tab'],
  move_tab: ['Moving tab', 'Moved tab'],
  split: ['Splitting tabs', 'Split tabs'],
  navigate: ['Navigating', 'Navigated page'],
  click: ['Clicking', 'Clicked element'],
  type: ['Typing text', 'Typed text'],
  press_key: ['Pressing key', 'Pressed key'],
  scroll: ['Scrolling page', 'Scrolled page'],
  drag: ['Dragging element', 'Dragged element'],
  find: ['Searching page', 'Searched page'],
  wait_for: ['Waiting for page', 'Waited for page'],
  screenshot: ['Capturing screenshot', 'Captured page'],
  inspect: ['Inspecting elements', 'Inspected elements'],
  list_bends: ['Listing Bends', 'Checked Bends'],
  read_bend: ['Reading Bend', 'Read Bend'],
  write_bend: ['Creating Bend', 'Created Bend'],
  search_archive: ['Searching archive', 'Searched archive'],
  search_history: ['Searching history', 'Searched history']
}

export const RECIPE_ICONS: Record<string, IconName> = {
  summarize: 'note',
  verify: 'shieldCheck',
  compare: 'split',
  'create-bend': 'bend',
  'clean-tabs': 'list'
}

export const ACCESS_OPTIONS: { value: AgentAccess | ''; label: string; tone: 'none' | 'read' | 'act'; detail: string }[] = [
  { value: '', label: 'Off', tone: 'none', detail: 'Direct chat only. No browser tabs are shared.' },
  { value: 'read', label: 'Read', tone: 'read', detail: 'AI chat can read tabs, Bends, closed archive, and single-space profile history here.' },
  { value: 'act', label: 'Act', tone: 'act', detail: 'AI chat can click, type, and navigate here; asks before sending data or opening new sites.' }
]

export interface DraftMention {
  id: ID
  token: string
}

export type RenderSegment =
  | { id: string; kind: 'text'; text: string }
  | { id: string; kind: 'trace'; steps: Extract<AiChatBlock, { kind: 'thinking' | 'tool' }>[] }

export type MarkdownBlock =
  | { kind: 'code'; code: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'table'; header: string[]; rows: string[][] }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; start: number; items: string[] }
  | { kind: 'paragraph'; text: string }

function shortModelLabel(label: string): string {
  return label.replace(/^Claude\s+/i, '')
}

function stripToolPrefix(rawName: string): string {
  return rawName.replace(/^mcp__yarc_assistant(?:_\d+)?__/, '')
}

export function friendlyModelName(raw: string | undefined, providers?: readonly AiChatProviderInfo[]): string | undefined {
  if (!raw) return undefined
  for (const provider of providers ?? []) {
    const found = provider.models.find((option) => option.id === raw)
    if (found) return shortModelLabel(found.label)
  }
  for (const list of Object.values(PROVIDER_MODELS)) {
    const found = list.find((option) => option.id === raw)
    if (found) return shortModelLabel(found.label)
  }
  const claudeMatch = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2})(?=$|[-[]))?/i.exec(raw)
  if (claudeMatch) {
    const family = claudeMatch[1].charAt(0).toUpperCase() + claudeMatch[1].slice(1).toLowerCase()
    const version = claudeMatch[3] ? `${claudeMatch[2]}.${claudeMatch[3]}` : claudeMatch[2]
    return `${family} ${version}`
  }
  const gptMatch = /^gpt-([0-9.]+)-([a-z]+)$/i.exec(raw)
  if (gptMatch) {
    const suffix = gptMatch[2].charAt(0).toUpperCase() + gptMatch[2].slice(1).toLowerCase()
    return `GPT-${gptMatch[1]}-${suffix}`
  }
  return raw
}

export function friendlyToolLabel(rawName: string, done = false): { title: string; raw: string } {
  const short = stripToolPrefix(rawName)
  return { title: Object.hasOwn(TOOL_LABELS, short) ? TOOL_LABELS[short][done ? 1 : 0] : short, raw: short }
}

export function accessAriaLabel(state: AiChatViewState): string {
  return state.spaceAccess === 'act' ? 'Act' : state.spaceAccess === 'read' ? 'Read' : 'Off'
}

export function formatUsage(message: AiChatMessage, providers?: readonly AiChatProviderInfo[]): { text?: string; detail?: string } {
  const usage = message.usage
  if (!usage) return {}
  const parts: string[] = []
  const modelName = friendlyModelName(usage.model, providers)
  if (modelName) parts.push(modelName)
  if (usage.durationMs) parts.push(`${(usage.durationMs / 1000).toFixed(1)}s`)
  const detail = usage.outputTokens ? `${usage.outputTokens} output tokens` : undefined
  return { text: parts.length ? parts.join(' · ') : undefined, detail }
}

export function compactModelTriggerLabel(provider: AiChatProvider, modelLabel: string | undefined, modelId?: string): string {
  if (modelLabel) return shortModelLabel(modelLabel)
  if (modelId) return friendlyModelName(modelId) ?? modelId
  const fallback = PROVIDER_MODELS[provider][0]?.label
  return fallback ? shortModelLabel(fallback) : provider === 'codex' ? 'Codex' : 'Claude'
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

const HEADING_RE = /^(#{1,6})\s+(.*)$/
const UL_RE = /^\s*[-*•]\s+/
const OL_RE = /^\s*(\d+)\.\s+/
const PIPE_RE = /^\s*\|/
const isPipeTableRow = (line: string): boolean => /^\s*\|.+\|\s*$/.test(line)
const isPipeTableSep = (line: string): boolean => /^\s*\|[\s:|-]+\|\s*$/.test(line) && line.includes('-')
const isBlockStart = (line: string): boolean =>
  line.startsWith('```') || HEADING_RE.test(line) || PIPE_RE.test(line) || UL_RE.test(line) || OL_RE.test(line)
const parsePipeRow = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim())

export function parseMarkdownBlocks(text: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  let lineIndex = 0
  while (lineIndex < lines.length) {
    const line = lines[lineIndex]
    if (line.startsWith('```')) {
      const codeLines: string[] = []
      lineIndex++
      while (lineIndex < lines.length && !lines[lineIndex].startsWith('```')) {
        codeLines.push(lines[lineIndex])
        lineIndex++
      }
      lineIndex++
      blocks.push({ kind: 'code', code: codeLines.join('\n') })
      continue
    }
    const headingMatch = HEADING_RE.exec(line)
    if (headingMatch) {
      const title = headingMatch[2].trim()
      if (title) blocks.push({ kind: 'heading', level: headingMatch[1].length, text: title })
      else blocks.push({ kind: 'paragraph', text: line.trimEnd() })
      lineIndex++
      continue
    }
    if (isPipeTableRow(line) && lineIndex + 1 < lines.length && isPipeTableSep(lines[lineIndex + 1])) {
      const header = parsePipeRow(line)
      lineIndex += 2
      const rows: string[][] = []
      while (lineIndex < lines.length && isPipeTableRow(lines[lineIndex])) {
        rows.push(parsePipeRow(lines[lineIndex]))
        lineIndex++
      }
      blocks.push({ kind: 'table', header, rows })
      continue
    }
    if (PIPE_RE.test(line)) {
      const pipeLines: string[] = []
      while (lineIndex < lines.length && PIPE_RE.test(lines[lineIndex])) {
        pipeLines.push(lines[lineIndex])
        lineIndex++
      }
      blocks.push({ kind: 'code', code: pipeLines.join('\n') })
      continue
    }
    if (UL_RE.test(line)) {
      const items: string[] = []
      while (lineIndex < lines.length && UL_RE.test(lines[lineIndex])) {
        items.push(lines[lineIndex].replace(UL_RE, ''))
        lineIndex++
      }
      blocks.push({ kind: 'ul', items })
      continue
    }
    const olMatch = OL_RE.exec(line)
    if (olMatch) {
      const start = Math.max(1, Number(olMatch[1]))
      const items: string[] = []
      while (lineIndex < lines.length && OL_RE.test(lines[lineIndex])) {
        items.push(lines[lineIndex].replace(OL_RE, ''))
        lineIndex++
      }
      blocks.push({ kind: 'ol', start, items })
      continue
    }
    if (!line.trim()) {
      lineIndex++
      continue
    }
    // Always consume at least the current line so partial streaming input can never stall the parser.
    const para: string[] = [lines[lineIndex++]]
    while (lineIndex < lines.length && lines[lineIndex].trim() && !isBlockStart(lines[lineIndex])) {
      para.push(lines[lineIndex++])
    }
    blocks.push({ kind: 'paragraph', text: para.join(' ') })
  }
  return blocks
}

export function describeToolDetail(tool: AiChatToolEvent): string | undefined {
  if (!tool.input) return undefined
  const short = stripToolPrefix(tool.name)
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
    const single = tools[0].tool
    const short = stripToolPrefix(single.name)
    const labelPair = Object.hasOwn(TOOL_LABELS, short) ? TOOL_LABELS[short] : undefined
    const title =
      single.status === 'error'
        ? `${labelPair ? labelPair[1] : short} failed`
        : single.status === 'interrupted'
          ? `${labelPair ? labelPair[0] : short} stopped`
          : labelPair
            ? labelPair[1]
            : short
    return steps.length > 1 ? `${title} · ${steps.length} steps` : title
  }
  if (tools.length > 1) {
    const failed = tools.filter((step) => step.tool.status === 'error').length
    const interrupted = tools.filter((step) => step.tool.status === 'interrupted').length
    if (failed > 0 && interrupted > 0) return `${tools.length} steps (${failed} failed, ${interrupted} stopped)`
    if (failed > 0) return `${tools.length} steps (${failed} failed)`
    if (interrupted > 0) return `${tools.length} steps (${interrupted} stopped)`
    return `${tools.length} steps completed`
  }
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
