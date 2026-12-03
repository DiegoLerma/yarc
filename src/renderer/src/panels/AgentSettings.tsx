import { useState } from 'react'
import { AGENT_LEVELS } from '../../../shared/agent'
import { ASSISTANT_DEFAULT_MODEL, ASSISTANT_PROVIDERS } from '../../../shared/assistant'
import type { AppState, Space } from '../../../shared/types'
import { dispatch } from '../api'
import { Icon } from '../icons'
import { Group, patch, Row, ToggleRow } from './settings-controls'

const AGENT_RISKS = [
  'What a page says reaches the AI app, and a page can try to steer it (prompt injection). Only share spaces whose pages you’d show the app.',
  'An app that may act in a space can use every site that space’s profile is signed in to: your mail, your bank. Use a separate profile for AI work.',
  'YARC asks before the app goes to a new site after reading your pages, types a password, or sends most forms. Not every one: a page can submit later than YARC watches, or pass on what the app typed, so only let it go to sites you trust.',
  'Anything running as you on this computer can read the token, as it can read the rest of YARC’s files. Stop or turn this off when you’re not using it.'
]

export function AgentSettings({ state }: { state: AppState }) {
  const settings = state.settings
  const connect = state.agentConnect
  return (
    <>
      <p className="set-note">
        AI apps on this computer, like Claude Code, Cursor or Codex, can read and use the tabs of the spaces you choose, and your Bends. They connect
        over MCP to YARC itself, on this computer only.
      </p>
      <div className="set-risks" role="note">
        <strong>
          <Icon name="warning" size={15} stroke={2} /> Know the risks before you turn this on
        </strong>
        <ul>
          {AGENT_RISKS.map((risk) => (
            <li key={risk}>{risk}</li>
          ))}
        </ul>
      </div>
      <Group>
        <ToggleRow title="Let AI apps use YARC" hint="Turns itself off when YARC quits, so it's on only while you want it. Nothing listens while it's off." checked={settings.agentControl} onChange={(on) => patch({ agentControl: on })} />
        {settings.agentControl && (
          <>
            <Row title="Connect" hint={connect?.error ?? `Copies the command that adds YARC to Claude Code. Other apps take ${connect?.address ?? 'the same address'} with the same Authorization header.`}>
              {connect?.listening && (
                <button className="btn primary" onClick={() => dispatch({ type: 'agentCopyCommand' })}>
                  Copy Command
                </button>
              )}
              <button className="btn" title="Apps using the old token are cut off" onClick={() => dispatch({ type: 'agentNewToken' })}>
                New Token
              </button>
            </Row>
            {connect?.listening && <code className="set-command">claude mcp add --transport http yarc {connect.address} --header "Authorization: Bearer ••••••••"</code>}
            <Row title="Port" hint="On 127.0.0.1. Change it if another app uses it.">
              <input
                className="text-input set-port"
                aria-label="Port"
                inputMode="numeric"
                defaultValue={settings.agentPort}
                onBlur={(event) => patch({ agentPort: Number(event.target.value) })}
              />
            </Row>
          </>
        )}
      </Group>
      <AssistantGroup state={state} />
      <Group title="What AI apps can do">
        {state.spaces.map((space) => (
          <SpaceAccessRow key={space.id} space={space} />
        ))}
      </Group>
      <p className="set-note">
        Read: list tabs, read pages, take screenshots. Act: also open tabs, go to pages, click and type. YARC asks you first when an app would send data to
        a site, go to a new site after reading your pages, or type into a password or card field. An app that may act can use every site this space’s
        profile is signed in to. Favorites are never shared; history only for a profile whose every space is shared.
      </p>
    </>
  )
}

function AssistantGroup({ state }: { state: AppState }) {
  const { assistantProvider: provider, assistantModel: model, assistantBaseUrl: baseUrl } = state.settings
  const [key, setKey] = useState('')
  const saveKey = (value: string) => {
    dispatch({ type: 'assistantKey', key: value })
    setKey('')
  }
  return (
    <Group title="Assistant">
      <p className="set-note">
        The assistant in the side panel (Show / Hide Assistant) uses these tools with your own model. It sees what an AI app would: the spaces below, and
        it asks the same questions. Your messages and what it reads go to the model’s server.
      </p>
      <Row title="Model from">
        <div className="set-seg" role="radiogroup" aria-label="Model from">
          {ASSISTANT_PROVIDERS.map(({ value, label }) => (
            <button
              key={value}
              role="radio"
              aria-checked={provider === value}
              className={provider === value ? 'on' : ''}
              onClick={() => patch({ assistantProvider: value, ...(model === ASSISTANT_DEFAULT_MODEL[provider] ? { assistantModel: ASSISTANT_DEFAULT_MODEL[value] } : {}) })}
            >
              {label}
            </button>
          ))}
        </div>
      </Row>
      <Row title="Model" hint={provider === 'anthropic' ? 'A Claude model id.' : 'As the server names it, e.g. llama3.1 or gpt-5.'}>
        <input key={`${provider}-model`} className="text-input" aria-label="Model" defaultValue={model} onBlur={(event) => patch({ assistantModel: event.target.value.trim() })} />
      </Row>
      {provider === 'openai' && (
        <Row title="Server" hint="Its address up to /v1: https, or http on this computer (Ollama: http://127.0.0.1:11434/v1).">
          <input className="text-input" aria-label="Server" defaultValue={baseUrl} onBlur={(event) => patch({ assistantBaseUrl: event.target.value.trim() })} />
        </Row>
      )}
      <Row title="API key" hint={state.assistantKeySet ? 'Saved in a file only you can read. It goes only to this provider’s server.' : provider === 'openai' ? 'Not needed for a server on this computer.' : 'From the Claude Console.'}>
        <input className="text-input" type="password" aria-label="API key" placeholder={state.assistantKeySet ? '••••••••' : ''} value={key} onChange={(event) => setKey(event.target.value)} />
        <button className="btn" disabled={!key.trim()} onClick={() => saveKey(key)}>
          Save
        </button>
        {state.assistantKeySet && (
          <button className="btn" onClick={() => saveKey('')}>
            Remove
          </button>
        )}
      </Row>
    </Group>
  )
}

function SpaceAccessRow({ space }: { space: Space }) {
  const level = space.agentAccess ?? ''
  return (
    <Row title={`${space.emoji ? `${space.emoji} ` : ''}${space.name}`}>
      <div className="set-seg" role="radiogroup" aria-label={`AI apps in ${space.name}`}>
        {AGENT_LEVELS.map(({ value, label }) => (
          <button key={label} role="radio" aria-checked={level === value} className={level === value ? 'on' : ''} onClick={() => dispatch({ type: 'updateSpace', id: space.id, agentAccess: value })}>
            {label}
          </button>
        ))}
      </div>
    </Row>
  )
}
