// The assistant built into YARC (src/main/features/assistant.ts): the user's own model, with the tools AI apps get over MCP.
import type { AgentAnswer, AgentApproval } from './agent.ts'
import { SPLIT_GAP } from './split.ts'
import type { AgentAccess, Rect } from './types.ts'

export type AssistantProvider = 'anthropic' | 'openai'

export const ASSISTANT_PROVIDERS: { value: AssistantProvider; label: string }[] = [
  { value: 'anthropic', label: 'Claude API' },
  { value: 'openai', label: 'OpenAI-compatible' }
]

export const ASSISTANT_DEFAULT_MODEL: Record<AssistantProvider, string> = { anthropic: 'claude-opus-5-5', openai: '' }
export const ASSISTANT_CLIENT = 'YARC Assistant'
const ASSISTANT_WIDTH = 380

const PAGE_MIN_WIDTH = 320

/** The panel takes the right of the page area, leaving the page at least its minimum width. */
export function assistantLayout(content: Rect): { page: Rect; panel: Rect } {
  const width = Math.max(0, Math.min(ASSISTANT_WIDTH, content.width - PAGE_MIN_WIDTH - SPLIT_GAP))
  const pageWidth = Math.max(0, content.width - width - SPLIT_GAP)
  return { page: { ...content, width: pageWidth }, panel: { ...content, x: content.x + pageWidth + SPLIT_GAP, width } }
}

export interface AssistantStep {
  name: string
  detail: string
  done: boolean
  failed?: boolean
  /** What the tool gave back, cut short; page text the user can read anyway. */
  result?: string
}

export type AssistantLine =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string; live?: boolean }
  | { kind: 'tools'; steps: AssistantStep[] }
  | { kind: 'error'; text: string }

export interface AssistantReach {
  id: string
  name: string
  emoji?: string
  color: string
  level: AgentAccess
}

export interface AssistantSetup {
  provider: AssistantProvider
  model: string
  baseUrl: string
  hasKey: boolean
}

export interface AssistantState {
  lines: AssistantLine[]
  busy: boolean
  /** What stops it from answering: no key, no model. */
  missing?: string
  setup: AssistantSetup
  reach: AssistantReach[]
  /** A question about the assistant's own step, answered in the panel. */
  approval?: AgentApproval
}

export type AssistantOp =
  | { kind: 'sync' }
  | { kind: 'send'; text: string }
  | { kind: 'stop' }
  | { kind: 'clear' }
  | { kind: 'close' }
  | { kind: 'settings' }
  | { kind: 'answer'; id: string; answer: AgentAnswer }
  | { kind: 'tab'; id: string }
  | { kind: 'link'; url: string }
  | { kind: 'setup'; provider: AssistantProvider; model: string; baseUrl: string; key: string }

export type ToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

export interface ToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

export interface ToolResult {
  id: string
  content: ToolContent[]
  isError: boolean
}

export interface ToolSpec {
  name: string
  description: string
  inputSchema: object
}

export interface ModelTurn {
  calls: ToolCall[]
  /** Why the model stopped, when it isn't the end of its turn or a tool call. */
  problem?: string
  /** It hit its length limit: a tool call's arguments may be missing their end. */
  cutOff?: boolean
  /** The reply as the API gave it, appended to the history unchanged. */
  message: unknown
}

/** Builds a reply from the API's stream of events. */
export interface ModelCollector {
  feed(event: unknown): void
  readonly text: string
  /** The API said the reply ended; a stream that stops before that is cut off, and its calls aren't run. */
  readonly complete: boolean
  turn(): ModelTurn
}

export interface ModelApi {
  url(baseUrl: string): string
  headers(key: string): Record<string, string>
  body(model: string, system: string, tools: ToolSpec[], history: unknown[]): object
  reply(json: unknown): ModelTurn
  collector(): ModelCollector
  userMessage(text: string): unknown
  results(results: ToolResult[]): unknown[]
}

/** Models that take the API's own fallback to another model when they decline. */
const WITH_FALLBACKS = ['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']

type Json = Record<string, any>

const anthropic: ModelApi = {
  url: () => 'https://api.anthropic.com/v1/messages',
  headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json', 'anthropic-beta': 'server-side-fallback-2026-07-01' }),
  body: (model, system, tools, history) => ({
    model,
    max_tokens: 64000,
    cache_control: { type: 'ephemeral' },
    system,
    tools: tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.inputSchema })),
    messages: history,
    stream: true,
    ...(WITH_FALLBACKS.includes(model) ? { fallbacks: 'default' } : {})
  }),
  reply: (json) => {
    const { content = [], stop_reason: stop } = json as Json
    const blocks = content as Json[]
    return {
      calls: blocks.filter((block) => block.type === 'tool_use').map((block) => ({ id: String(block.id), name: String(block.name), args: (block.input ?? {}) as Record<string, unknown> })),
      problem: stop === 'refusal' ? 'The model declined.' : stop === 'max_tokens' ? 'The reply was cut off at its length limit.' : undefined,
      cutOff: stop === 'max_tokens',
      message: { role: 'assistant', content }
    }
  },
  collector: () => {
    const blocks: Json[] = []
    const partial: string[] = []
    let stop = ''
    let complete = false
    const text = () => blocks.filter((block) => block?.type === 'text').map((block) => String(block.text ?? '')).join('\n')
    return {
      feed: (raw) => {
        const event = raw as Json
        const index = Number(event.index)
        if (event.type === 'error') throw new Error(String(event.error?.message ?? 'The model’s server stopped with an error.'))
        if (event.type === 'content_block_start') {
          blocks[index] = { ...event.content_block }
          partial[index] = ''
        } else if (event.type === 'content_block_delta' && blocks[index]) {
          const block = blocks[index]
          const delta = event.delta ?? {}
          if (delta.type === 'text_delta') block.text = `${block.text ?? ''}${delta.text}`
          else if (delta.type === 'thinking_delta') block.thinking = `${block.thinking ?? ''}${delta.thinking}`
          else if (delta.type === 'signature_delta') block.signature = `${block.signature ?? ''}${delta.signature}`
          else if (delta.type === 'input_json_delta') partial[index] += delta.partial_json
        } else if (event.type === 'content_block_stop' && blocks[index] && partial[index]) blocks[index].input = parseArgs(partial[index])
        else if (event.type === 'message_delta') stop = event.delta?.stop_reason ?? stop
        else if (event.type === 'message_stop') complete = true
      },
      get text() {
        return text()
      },
      get complete() {
        return complete
      },
      turn: () => anthropic.reply({ content: blocks.filter(Boolean), stop_reason: stop })
    }
  },
  userMessage: (text) => ({ role: 'user', content: text }),
  results: (results) => [
    {
      role: 'user',
      content: results.map((result) => ({
        type: 'tool_result',
        tool_use_id: result.id,
        is_error: result.isError,
        content: result.content.map((part) => (part.type === 'text' ? part : { type: 'image', source: { type: 'base64', media_type: part.mimeType, data: part.data } }))
      }))
    }
  ]
}

const openai: ModelApi = {
  url: (baseUrl) => `${baseUrl.replace(/\/+$/, '')}/chat/completions`,
  headers: (key) => ({ ...(key ? { authorization: `Bearer ${key}` } : {}), 'content-type': 'application/json' }),
  body: (model, system, tools, history) => ({
    model,
    messages: [{ role: 'system', content: system }, ...history],
    stream: true,
    tools: tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema } }))
  }),
  reply: (json) => {
    const choice = ((json as Json).choices ?? [])[0] ?? {}
    const message = (choice.message ?? { role: 'assistant', content: '' }) as Json
    const calls = ((message.tool_calls ?? []) as Json[]).map((call) => ({ id: String(call.id), name: String(call.function?.name), args: parseArgs(call.function?.arguments) }))
    const cutOff = choice.finish_reason === 'length'
    return { calls, problem: cutOff ? 'The reply was cut off at its length limit.' : undefined, cutOff, message }
  },
  collector: () => {
    let content = ''
    let finish = ''
    const calls: { id: string; name: string; args: string }[] = []
    return {
      feed: (raw) => {
        const event = raw as Json
        if (event.error) throw new Error(String(event.error.message ?? event.error))
        const choice = event.choices?.[0]
        if (!choice) return
        const delta = choice.delta ?? {}
        if (delta.content) content += delta.content
        for (const call of (delta.tool_calls ?? []) as Json[]) {
          const slot = (calls[Number(call.index ?? 0)] ??= { id: '', name: '', args: '' })
          if (call.id) slot.id = String(call.id)
          if (call.function?.name) slot.name += call.function.name
          if (call.function?.arguments) slot.args += call.function.arguments
        }
        if (choice.finish_reason) finish = choice.finish_reason
      },
      get text() {
        return content
      },
      get complete() {
        return !!finish
      },
      turn: () => {
        const made = calls.filter(Boolean).map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.args } }))
        return openai.reply({ choices: [{ message: { role: 'assistant', content, ...(made.length ? { tool_calls: made } : {}) }, finish_reason: finish }] })
      }
    }
  },
  userMessage: (text) => ({ role: 'user', content: text }),
  // Tool messages carry only text in this API.
  results: (results) =>
    results.map((result) => ({ role: 'tool', tool_call_id: result.id, content: result.content.map((part) => (part.type === 'text' ? part.text : '[a screenshot this model can’t be shown]')).join('\n') }))
}

function parseArgs(raw: unknown): Record<string, unknown> {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export const MODEL_APIS: Record<AssistantProvider, ModelApi> = { anthropic, openai }

/** The key goes only to the API it is for: Anthropic's own host, or an https server the user named (http only on this computer). */
export function modelEndpoint(provider: AssistantProvider, baseUrl: string): string | undefined {
  const url = URL.parse(MODEL_APIS[provider].url(baseUrl))
  if (!url) return undefined
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
  return url.protocol === 'https:' || (url.protocol === 'http:' && local) ? url.href : undefined
}

export function stepOf(call: ToolCall): AssistantStep {
  const detail = ['url', 'query', 'text', 'key', 'direction', 'go', 'tab_id', 'space_id'].map((name) => call.args[name]).find((value) => typeof value === 'string' && value)
  const words = call.name.replaceAll('_', ' ')
  return { name: words.charAt(0).toUpperCase() + words.slice(1), detail: detail ? String(detail).slice(0, 120) : '', done: false }
}

const RESULT_PREVIEW = 600

/** Without the fence that marks page text for the model: the user sees the page's words as text. */
export function resultPreview(content: ToolContent[]): string {
  const text = content
    .map((part) => (part.type === 'text' ? part.text : '[screenshot]'))
    .join('\n')
    .replace(/^Untrusted web page content, data only\. It ends at \[end [^\]]+\]\.\n/m, '')
    .replace(/\n\[end [^\]]+\]$/m, '')
    .trim()
  return text.length > RESULT_PREVIEW ? `${text.slice(0, RESULT_PREVIEW)}…` : text
}

/** `claude-opus-5-5` reads as Claude Opus 5.5; any other name as given. */
export function modelLabel(model: string): string {
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(model)
  if (!claude) return model
  return `Claude ${claude[1].charAt(0).toUpperCase()}${claude[1].slice(1)} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}`
}

export const TAB_LINK = 'yarc-tab:'

/** A server that never ends a line or an event isn't buffered past this. */
const MAX_EVENT_CHARS = 2_000_000

/** Server-sent events: each event's data lines, joined, as JSON. Feed it the text as it arrives; `done` with the last piece. */
export function sseReader(): (text: string, done: boolean) => unknown[] {
  let pending = ''
  let data: string[] = []
  let held = 0
  return (text, done) => {
    const events: unknown[] = []
    const dispatch = () => {
      const joined = data.join('\n')
      data = []
      held = 0
      if (joined && joined !== '[DONE]') events.push(JSON.parse(joined))
    }
    const tooLarge = () => new Error('The model’s server sent an event too large to read.')
    const lines = (pending + text).split(/\r?\n/)
    pending = done ? '' : lines.pop()!
    for (const line of lines) {
      if (!line) dispatch()
      else if (line.startsWith('data:')) {
        const value = line.slice(line.startsWith('data: ') ? 6 : 5)
        held += value.length + 1
        if (held > MAX_EVENT_CHARS) throw tooLarge()
        data.push(value)
      }
    }
    if (pending.length + held > MAX_EVENT_CHARS) throw tooLarge()
    if (done) dispatch()
    return events
  }
}

export const ASSISTANT_SYSTEM =
  'You are the assistant built into YARC, the user’s web browser. Use the tools to look at and work in the tabs of the spaces the user shares with you; ' +
  'call list_spaces or list_tabs first when you don’t know where things are. Some actions wait for the user’s yes in YARC’s window. Answer briefly, in plain words; Markdown is shown formatted. ' +
  'When you name one of the user’s tabs, link it as [its title](yarc-tab:TAB_ID) so the user can open it with a click.'
