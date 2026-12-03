import { AGENT_INSTRUCTIONS, agentSpaces, isWebUrl, readableItem } from '../../shared/agent'
import {
  ASSISTANT_SYSTEM,
  MODEL_APIS,
  modelEndpoint,
  resultPreview,
  stepOf,
  type AssistantLine,
  type AssistantOp,
  type AssistantState,
  type AssistantStep,
  type ToolCall,
  type ToolResult
} from '../../shared/assistant'
import { hasModelKey, saveModelKey } from '../net/model-key'
import { streamModel } from '../net/outbound'
import type { Browser } from '../browser'
import type { Agent } from './agent'

const MAX_TOOL_CALLS = 40
const REPLY_WAIT_MS = 10 * 60_000
const MAX_LINES = 200
/** The Claude API takes a request of 32 MB; screenshots are most of a long conversation. */
const MAX_HISTORY_CHARS = 20_000_000
/** A streaming answer redraws the panel at most this often. */
const REDRAW_MS = 60

export class Assistant {
  private history: unknown[] = []
  private historyFor = ''
  /** Goes up with New conversation: a turn still unwinding writes nothing into the new one. */
  private conversation = 0
  private lines: AssistantLine[] = []
  /** What the user typed while it worked: it goes with the next step's results, or starts the next turn. */
  private queued: string[] = []
  private historyChars = 0
  private keySaves = 0
  private running: AbortController | undefined
  private redraw: ReturnType<typeof setTimeout> | undefined
  private readonly browser: Browser
  private readonly agent: Agent
  private readonly changed: () => void

  constructor(browser: Browser, agent: Agent, changed: () => void) {
    this.browser = browser
    this.agent = agent
    this.changed = changed
  }

  hasKey(): boolean {
    const { assistantProvider, assistantBaseUrl } = this.browser.state.settings
    return hasModelKey(assistantProvider, assistantBaseUrl)
  }

  setKey(key: string): void {
    const { assistantProvider, assistantBaseUrl } = this.browser.state.settings
    saveModelKey(assistantProvider, assistantBaseUrl, key)
    this.keySaves++
    this.browser.changed()
    this.changed()
  }

  private missing(): string | undefined {
    const { assistantProvider: provider, assistantModel: model, assistantBaseUrl: baseUrl } = this.browser.state.settings
    if (provider === 'anthropic' && !this.hasKey()) return 'Add your Claude API key.'
    if (!model.trim()) return 'Name the model to use.'
    if (!modelEndpoint(provider, baseUrl)) return 'Give the server’s address: https, or http on this computer.'
    return undefined
  }

  get busy(): boolean {
    return !!this.running
  }

  get state(): AssistantState {
    const { assistantProvider: provider, assistantModel: model, assistantBaseUrl: baseUrl } = this.browser.state.settings
    const reach = agentSpaces(this.browser.state).map((space) => ({ id: space.id, name: space.name, emoji: space.emoji, color: space.color, level: space.agentAccess! }))
    return { lines: this.lines, busy: this.busy, missing: this.missing(), setup: { provider, model, baseUrl, hasKey: this.hasKey() }, reach, approval: this.agent.assistantApproval() }
  }

  op(op: AssistantOp): void {
    if (op.kind === 'send') return this.send(String(op.text).trim().slice(0, 20_000))
    if (op.kind === 'stop') return this.stop()
    if (op.kind === 'clear') {
      this.stop()
      this.conversation++
      this.forget()
      this.lines = []
      this.queued = []
      return this.changed()
    }
    if (op.kind === 'tab' && readableItem(this.browser.state, String(op.id))) return this.browser.activate(String(op.id))
    if (op.kind === 'link' && isWebUrl(String(op.url))) return void this.agent.openAssistantLink(String(op.url))
    if (op.kind === 'setup') return void this.setUp(op)
    if (op.kind === 'answer') return this.agent.barOp({ kind: 'answer', id: String(op.id), answer: op.answer }, this.browser)
  }

  private async setUp(op: Extract<AssistantOp, { kind: 'setup' }>): Promise<void> {
    await this.browser.dispatch({ type: 'settings', patch: { assistantProvider: op.provider, assistantModel: String(op.model).trim(), assistantBaseUrl: String(op.baseUrl).trim() } })
    if (String(op.key).trim()) this.setKey(String(op.key))
    this.changed()
  }

  private forget(): void {
    this.history = []
    this.historyChars = 0
  }

  /** `history` is the turn's own: a turn still unwinding after New conversation doesn't count against the new one. */
  private remember(history: unknown[], ...messages: unknown[]): void {
    history.push(...messages)
    if (history === this.history) this.historyChars += messages.reduce<number>((chars, message) => chars + JSON.stringify(message).length, 0)
  }

  stop(): void {
    this.queued = []
    this.running?.abort()
    this.agent.assistantStopped()
  }

  private say(line: AssistantLine): void {
    this.lines.push(line)
    if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES)
    this.changed()
  }

  private changedSoon(): void {
    this.redraw ??= setTimeout(() => {
      this.redraw = undefined
      this.changed()
    }, REDRAW_MS)
  }

  private send(text: string): void {
    if (!text) return
    if (this.running) {
      this.queued.push(text)
      return this.say({ kind: 'user', text })
    }
    const missing = this.missing()
    if (missing) return this.say({ kind: 'error', text: missing })
    void this.turn(text)
  }

  /** `shown`: typed while the last turn ran, so it is in the conversation already. */
  private async turn(text: string, shown = false): Promise<void> {
    const { assistantProvider: provider, assistantModel: model, assistantBaseUrl: baseUrl } = this.browser.state.settings
    const api = MODEL_APIS[provider]
    const keySaves = this.keySaves
    const sameSetup = () => {
      const now = this.browser.state.settings
      return now.assistantProvider === provider && now.assistantModel === model && now.assistantBaseUrl === baseUrl && this.keySaves === keySaves
    }
    // A conversation is in one API's format; another provider or model starts it again.
    if (this.historyFor !== `${provider} ${model} ${baseUrl}`) this.forget()
    this.historyFor = `${provider} ${model} ${baseUrl}`
    const history = this.history
    const conversation = this.conversation
    const current = () => conversation === this.conversation
    const say = (line: AssistantLine) => current() && this.say(line)
    const running = new AbortController()
    this.running = running
    this.remember(history, api.userMessage(text))
    if (!shown) say({ kind: 'user', text })
    const tools = this.agent.tools()
    const system = `${ASSISTANT_SYSTEM}\n\n${AGENT_INSTRUCTIONS}`
    let callsLeft = MAX_TOOL_CALLS
    try {
      while (!running.signal.aborted) {
        if (!sameSetup()) throw new Error('The assistant’s setup changed, so it stopped. Ask again.')
        if (this.historyChars > MAX_HISTORY_CHARS) throw new Error('This conversation has grown too long to send. Start a new one.')
        const collector = api.collector()
        const answer: AssistantLine = { kind: 'assistant', text: '', live: true }
        const signal = AbortSignal.any([running.signal, AbortSignal.timeout(REPLY_WAIT_MS)])
        try {
          await streamModel(provider, baseUrl, api.body(model, system, tools, history), signal, (event) => {
            collector.feed(event)
            if (!collector.text.trim() || !current()) return
            if (!this.lines.includes(answer)) say(answer)
            answer.text = collector.text.trim()
            this.changedSoon()
          })
        } finally {
          answer.live = false
        }
        if (!collector.complete) throw new Error('The model’s reply stopped before it finished.')
        const turn = collector.turn()
        this.remember(history, turn.message)
        if (turn.problem) say({ kind: 'error', text: turn.problem })
        if (!turn.calls.length) break
        const steps = this.stepsLine(current)
        const results: ToolResult[] = []
        for (const call of turn.calls) {
          const notRun = turn.cutOff
            ? 'the reply was cut off, so its arguments may be incomplete'
            : callsLeft <= 0
              ? `${MAX_TOOL_CALLS} tool calls in one turn is the limit`
              : !sameSetup()
                ? 'the assistant’s setup changed'
                : ''
          results.push(notRun ? { id: call.id, content: [{ type: 'text', text: `Not run: ${notRun}.` }], isError: true } : await this.use(call, steps, running.signal))
          callsLeft--
        }
        this.remember(history, ...api.results(results))
        if (turn.cutOff) break
        if (callsLeft <= 0) {
          say({ kind: 'error', text: `Stopped after ${MAX_TOOL_CALLS} tool calls. Ask again to go on.` })
          break
        }
        if (this.queued.length && current() && !running.signal.aborted && sameSetup()) this.remember(history, api.userMessage(this.queued.splice(0).join('\n\n')))
      }
    } catch (err) {
      if (!running.signal.aborted) say({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      this.running = undefined
      if (running.signal.aborted) say({ kind: 'error', text: 'Stopped.' })
      this.changed()
    }
    const next = this.queued.splice(0).join('\n\n')
    if (!next) return
    const missing = this.missing()
    if (missing) this.say({ kind: 'error', text: missing })
    else void this.turn(next, true)
  }

  /** Steps in a row, with no answer between them, show as one group. */
  private stepsLine(current: () => boolean): AssistantStep[] {
    const last = this.lines.at(-1)
    if (current() && last?.kind === 'tools') return last.steps
    const line: AssistantLine = { kind: 'tools', steps: [] }
    if (current()) this.say(line)
    return line.steps
  }

  /** Every call goes through the same checks as an AI app's: the space's level, Pause, and the questions before sending data. */
  private async use(call: ToolCall, steps: AssistantStep[], stopped: AbortSignal): Promise<ToolResult> {
    if (stopped.aborted) return { id: call.id, content: [{ type: 'text', text: 'The user stopped you.' }], isError: true }
    const step = stepOf(call)
    steps.push(step)
    this.changed()
    let result: ToolResult
    try {
      result = { id: call.id, content: await this.agent.callInside(call.name, call.args, stopped), isError: false }
    } catch (err) {
      result = { id: call.id, content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true }
    }
    Object.assign(step, { done: true, failed: result.isError, result: resultPreview(result.content) })
    this.changed()
    return result
  }
}
