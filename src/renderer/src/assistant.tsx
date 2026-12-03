import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ASSISTANT_DEFAULT_MODEL, modelLabel, TAB_LINK, type AssistantLine, type AssistantOp, type AssistantProvider, type AssistantState, type AssistantStep } from '../../shared/assistant'
import { markdown, type Inline } from '../../shared/markdown'
import { arc } from './api'
import { Icon } from './icons'
import './styles.css'
import './assistant.css'

const send = (op: AssistantOp) => void arc.assistant(op)

const EXAMPLES = ['Summarise this page', 'Which of my tabs are about travel?', 'Close the tabs I’m done with']

function Inlines({ parts }: { parts: Inline[] }) {
  return parts.map((part, index) => {
    if (part.kind === 'text') return part.text
    if (part.kind === 'code') return <code key={index}>{part.text}</code>
    if (part.kind === 'strong') return <strong key={index}><Inlines parts={part.children} /></strong>
    if (part.kind === 'em') return <em key={index}><Inlines parts={part.children} /></em>
    if (part.href.startsWith(TAB_LINK))
      return (
        <button key={index} className="assistant-tab" onClick={() => send({ kind: 'tab', id: part.href.slice(TAB_LINK.length) })}>
          <Icon name="toTab" size={13} />
          <Inlines parts={part.children} />
        </button>
      )
    if (!/^https?:\/\//i.test(part.href)) return <Inlines key={index} parts={part.children} />
    return (
      <a key={index} href={part.href} title={part.href} onClick={(event) => (event.preventDefault(), send({ kind: 'link', url: part.href }))}>
        <Inlines parts={part.children} />
      </a>
    )
  })
}

function Answer({ text, live }: { text: string; live?: boolean }) {
  return (
    <div className="assistant-answer">
      {markdown(text).map((block, index) => {
        if (block.kind === 'code') return <pre key={index}>{block.text}</pre>
        if (block.kind === 'h') return <h4 key={index}><Inlines parts={block.inline} /></h4>
        if (block.kind === 'p') return <p key={index}><Inlines parts={block.inline} /></p>
        const List = block.kind
        return (
          <List key={index}>
            {block.items.map((item, at) => (
              <li key={at}><Inlines parts={item} /></li>
            ))}
          </List>
        )
      })}
      {live && <span className="assistant-caret" aria-hidden="true" />}
    </div>
  )
}

function Steps({ steps, working }: { steps: AssistantStep[]; working: boolean }) {
  const [open, setOpen] = useState<boolean>()
  const [shown, setShown] = useState<number>()
  const running = working && steps.some((step) => !step.done)
  const expanded = open ?? running
  const current = steps.find((step) => !step.done)
  return (
    <div className="assistant-steps">
      <button className="assistant-steps-head" aria-expanded={expanded} onClick={() => setOpen(!expanded)}>
        <Icon name={expanded ? 'down' : 'chevron'} size={12} stroke={2} />
        <span>{running && current ? `${current.name}…` : `Used ${steps.length} ${steps.length === 1 ? 'tool' : 'tools'}`}</span>
      </button>
      {expanded &&
        steps.map((step, index) => (
          <div key={index} className="assistant-step">
            <button onClick={() => setShown(shown === index ? undefined : index)} disabled={!step.result} aria-expanded={shown === index}>
              {step.done ? <span className={step.failed ? 'assistant-failed' : 'assistant-done'}><Icon name={step.failed ? 'x' : 'check'} size={13} stroke={2.4} /></span> : <span className="assistant-running" role="img" aria-label="Running" />}
              <strong>{step.name}</strong>
              <span className="assistant-step-detail">{step.detail}</span>
            </button>
            {shown === index && step.result && <pre>{step.result}</pre>}
          </div>
        ))}
    </div>
  )
}

function Question({ state }: { state: AssistantState }) {
  const approval = state.approval!
  const answer = (value: 'deny' | 'once' | 'site' | 'everything') => send({ kind: 'answer', id: approval.id, answer: value })
  return (
    <div className="assistant-ask" role="alertdialog" aria-label={`Let the assistant ${approval.action}?`} onKeyDown={(event) => event.key === 'Escape' && answer('deny')}>
      <div className="assistant-ask-title">
        <Icon name="shield" size={16} stroke={2} />
        <strong>{approval.action.charAt(0).toUpperCase() + approval.action.slice(1)}?</strong>
      </div>
      <p>It read your pages first, and what it sends can carry what it read. Allow only a site you trust with that.</p>
      <div className="assistant-ask-answers">
        <button className="assistant-deny" autoFocus onClick={() => answer('deny')}>
          Deny
        </button>
        <button onClick={() => answer('once')}>Allow Once</button>
        {approval.site && <button onClick={() => answer('site')}>Allow on {approval.site}</button>}
        <button onClick={() => answer('everything')}>Allow All for 30 min</button>
      </div>
      <small>Esc denies. Unanswered, it is denied in 2 minutes. Allow on a site and Allow All also count for apps connected over MCP.</small>
    </div>
  )
}

function Setup({ state }: { state: AssistantState }) {
  const [choice, setChoice] = useState<'claude' | 'local' | 'other'>(state.setup.provider === 'anthropic' ? 'claude' : /^http:/.test(state.setup.baseUrl) ? 'local' : 'other')
  const [key, setKey] = useState('')
  const [model, setModel] = useState(state.setup.provider === 'anthropic' ? '' : state.setup.model)
  const [baseUrl, setBaseUrl] = useState(state.setup.baseUrl || 'http://127.0.0.1:11434/v1')
  const provider: AssistantProvider = choice === 'claude' ? 'anthropic' : 'openai'
  const keySaved = state.setup.hasKey && provider === state.setup.provider
  const ready = choice === 'claude' ? !!key.trim() || keySaved : !!model.trim() && !!baseUrl.trim()
  const claudeModel = state.setup.provider === 'anthropic' && state.setup.model ? state.setup.model : ASSISTANT_DEFAULT_MODEL.anthropic
  // A key typed for one provider never goes to another's server.
  const choose = (value: typeof choice) => {
    if (value !== choice) setKey('')
    setChoice(value)
  }
  const options: { value: typeof choice; title: string; hint: string }[] = [
    { value: 'claude', title: 'Claude API', hint: 'A key from the Claude Console' },
    { value: 'local', title: 'A model on this computer', hint: 'Ollama or LM Studio: no key, nothing leaves the computer' },
    { value: 'other', title: 'Another OpenAI-compatible server', hint: 'Its https address and a key' }
  ]
  return (
    <form
      className="assistant-intro"
      onSubmit={(event) => {
        event.preventDefault()
        send({ kind: 'setup', provider, key, model: choice === 'claude' ? claudeModel : model, baseUrl: choice === 'claude' ? '' : baseUrl })
      }}
    >
      <h3>Pick a model to talk to</h3>
      <p>The assistant uses your own model. Your messages and the pages it reads go to that model, nothing to YARC.</p>
      <div className="assistant-choices" role="radiogroup" aria-label="Model">
        {options.map((option) => (
          <button key={option.value} type="button" role="radio" aria-checked={choice === option.value} className={choice === option.value ? 'on' : ''} onClick={() => choose(option.value)}>
            <strong>{option.title}</strong>
            <span>{option.hint}</span>
          </button>
        ))}
      </div>
      {choice !== 'claude' && (
        <>
          <input className="text-input" aria-label="Server address" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://…/v1" />
          <input className="text-input" aria-label="Model name" value={model} onChange={(event) => setModel(event.target.value)} placeholder="Model name, e.g. llama3.1" />
        </>
      )}
      {choice !== 'local' && (
        <input className="text-input" type="password" aria-label="API key" value={key} onChange={(event) => setKey(event.target.value)} placeholder={keySaved ? '••••••••  (saved)' : choice === 'claude' ? 'sk-ant-…' : 'API key'} />
      )}
      <button className="btn primary" type="submit" disabled={!ready}>
        Save
      </button>
      <small>{choice === 'claude' ? 'Kept in a file only you can read, sent only to Anthropic.' : 'A key is kept in a file only you can read, sent only to this server.'}</small>
    </form>
  )
}

function Empty({ state, ask }: { state: AssistantState; ask: (text: string) => void }) {
  return (
    <div className="assistant-intro">
      <h3>Ask about your tabs</h3>
      <p>It reads and works only in the spaces you share, and asks you before it goes to a new site or sends a form.</p>
      <div className="assistant-reach">
        <span className="assistant-label">It can reach</span>
        {state.reach.length ? (
          state.reach.map((space) => (
            <div key={space.id} className="assistant-reach-row">
              <span className="assistant-dot" style={{ background: space.color }} />
              <span>{space.emoji ? `${space.emoji} ` : ''}{space.name}</span>
              <strong className={space.level === 'act' ? 'assistant-act' : ''}>{space.level === 'act' ? 'Act' : 'Read'}</strong>
            </div>
          ))
        ) : (
          <span>No space yet.</span>
        )}
        <button className="assistant-link" onClick={() => send({ kind: 'settings' })}>
          Change in Settings
        </button>
      </div>
      {state.reach.length > 0 && (
        <div className="assistant-examples">
          {EXAMPLES.map((example) => (
            <button key={example} onClick={() => ask(example)}>
              {example}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function Line({ line, working }: { line: AssistantLine; working: boolean }): ReactNode {
  if (line.kind === 'user') return <div className="assistant-you">{line.text}</div>
  if (line.kind === 'tools') return <Steps steps={line.steps} working={working} />
  if (line.kind === 'error') return <div className="assistant-error">{line.text}</div>
  return <Answer text={line.text} live={line.live} />
}

function App() {
  const [state, setState] = useState<AssistantState>()
  const [draft, setDraft] = useState('')
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const off = arc.onAssistant(setState)
    send({ kind: 'sync' })
    return off
  }, [])

  const lastText = state?.lines.at(-1)
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [state?.lines.length, lastText?.kind === 'assistant' ? lastText.text.length : 0, state?.approval?.id])

  if (!state) return null
  const ask = (text: string) => {
    if (!text.trim()) return
    send({ kind: 'send', text })
    setDraft('')
  }
  const reach = state.reach.map((space) => `${space.name} · ${space.level === 'act' ? 'Act' : 'Read'}`).join(', ')

  return (
    <div className="assistant">
      <header className="assistant-head">
        <Icon name="sparkle" size={15} stroke={2} />
        <strong>Assistant</strong>
        <span className="assistant-model">{state.missing ? 'No model yet' : modelLabel(state.setup.model)}</span>
        <span className="assistant-grow" />
        <button className="assistant-icon" title="New conversation" aria-label="New conversation" onClick={() => send({ kind: 'clear' })}>
          <Icon name="plus" size={15} />
        </button>
        <button className="assistant-icon" title="Close" aria-label="Close" onClick={() => send({ kind: 'close' })}>
          <Icon name="x" size={15} />
        </button>
      </header>
      <div className="assistant-lines" role="log" aria-live="polite">
        {state.missing && !state.lines.length ? (
          <Setup state={state} />
        ) : !state.lines.length ? (
          <Empty state={state} ask={ask} />
        ) : (
          state.lines.map((line, index) => <Line key={index} line={line} working={state.busy && index === state.lines.length - 1} />)
        )}
        {state.approval && <Question state={state} />}
        {state.missing && state.lines.length > 0 && <Setup state={state} />}
        <div ref={end} />
      </div>
      <form
        className="assistant-compose"
        aria-disabled={!!state.missing}
        onSubmit={(event) => {
          event.preventDefault()
          ask(draft)
        }}
      >
        <textarea
          aria-label="Message to the assistant"
          placeholder={state.missing ? 'Pick a model first' : state.busy ? 'Add to what you asked…' : 'Ask about your tabs…'}
          rows={2}
          value={draft}
          disabled={!!state.missing}
          autoFocus
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
            event.preventDefault()
            ask(draft)
          }}
        />
        <div className="assistant-compose-row">
          <span className="assistant-permissions" title="The spaces it may read or act in. Change them in Settings → AI Apps.">
            <strong>Permissions</strong> {reach || 'none yet'}
          </span>
          <span className="assistant-grow" />
          {state.busy && !draft.trim() ? (
            <button type="button" className="assistant-round stop" aria-label="Stop" title="Stop" onClick={() => send({ kind: 'stop' })}>
              <span />
            </button>
          ) : (
            <button type="submit" className="assistant-round" aria-label="Send" title="Send" disabled={!draft.trim() || !!state.missing}>
              <Icon name="up" size={15} stroke={2.2} />
            </button>
          )}
        </div>
      </form>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
