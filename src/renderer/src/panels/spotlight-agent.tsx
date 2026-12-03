// The AI apps spotlight: one loop of an AI app looking for something, the user pausing it, pointing and telling it, and it finding it.
import type { CSSProperties, ReactNode } from 'react'
import { arc } from '../api'
import { Icon, type IconName } from '../icons'
import { MiniWindow } from './spotlight-pictures'

const at = (seconds: number): CSSProperties => ({ '--at': seconds }) as CSSProperties

const STEPS: { at: number; tool?: string; text: ReactNode; you?: boolean; found?: boolean }[] = [
  { at: 0.4, tool: 'read_page', text: 'Northwind · Settings' },
  { at: 2.4, tool: 'find', text: '“annual price”: no match' },
  { at: 4.4, text: 'Still looking for the annual price…' },
  { at: 11.3, you: true, text: '“It’s under Billing”, pointing at link Billing' },
  { at: 12.6, tool: 'read_page', text: 'Northwind · Billing' },
  { at: 14, found: true, text: 'Annual plan: €96 a year' }
]

function AgentPill() {
  return (
    <div className="ag-pill">
      <Icon name="sparkle" size={12} stroke={2} />
      <span className="ag-pill-label">
        <span className="ag-pill-using">Claude Code is using YARC</span>
        <span className="ag-pill-paused">Claude Code is paused</span>
      </span>
      <i className="ag-pill-button">
        <Icon name="pause" size={10} />
      </i>
      <b>Stop</b>
    </div>
  )
}

function AiAppsPlay() {
  return (
    <div className="ag-play">
      <article className="ag-site">
        <nav>
          <b>Northwind</b>
          <span className="ag-overview">Overview</span>
          <span className="ag-usage">Usage</span>
          <span className="ag-billing">Billing</span>
          <span>Team</span>
        </nav>
        <h4>
          <span className="ag-on-settings">Settings</span>
          <span className="ag-on-billing">Billing</span>
        </h4>
        <ul>
          <li>
            <span className="ag-on-settings">Workspace name</span>
            <span className="ag-on-billing">Payment method</span>
            <i />
          </li>
          <li>
            <span className="ag-on-settings">Members</span>
            <span className="ag-on-billing">Invoices</span>
            <i />
          </li>
          <li className="ag-price">
            <span>Annual plan</span>
            <strong>€96 a year</strong>
          </li>
        </ul>
        <span className="ag-ring" />
        <span className="ag-point" />
        <div className="ag-note">
          <small>link “Billing”</small>
          <p>
            <span className="ag-typed">It’s under Billing</span>
          </p>
          <em>Send &amp; Resume</em>
        </div>
        <AgentPill />
      </article>
      <section className="ag-log">
        <header>
          <Icon name="sparkle" size={16} stroke={2} />
          <strong>Claude Code</strong>
        </header>
        <ol>
          {STEPS.map((step) => (
            <li key={step.at} style={at(step.at)} className={step.you ? 'you' : step.found ? 'found' : undefined}>
              {step.tool && <code>{step.tool}</code>}
              {step.you && <b>You</b>}
              {step.found && <Icon name="check" size={13} stroke={2.4} />}
              <span>{step.text}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  )
}

function AiAppsSmall() {
  return (
    <div className="ag-scene">
      <MiniWindow active={1}>
        <div className="ag-mini">
          <b />
          <i />
          <i className="ag-mini-billing" />
          <i />
          <span className="ag-ring" />
          <span className="ag-mini-note" />
        </div>
      </MiniWindow>
      <AgentPill />
    </div>
  )
}

export function AiApps() {
  return (
    <>
      <AiAppsPlay />
      <AiAppsSmall />
    </>
  )
}

const CONNECT = ['Open Settings, choose AI Apps', 'Turn on Let AI apps use YARC', 'Set a space to Read or Act', 'Paste the command in a terminal']
const READABLE: { icon: IconName; name: string }[] = [
  { icon: 'text', name: 'Read: pages, tabs, history' },
  { icon: 'pointer', name: 'Act: open, click, type' },
  { icon: 'bend', name: 'Make and change Bends' },
  { icon: 'list', name: 'Per space you pick' }
]
const IN_CHARGE: { icon: IconName; name: string }[] = [
  { icon: 'shield', name: 'Asks before most forms' },
  { icon: 'pause', name: 'Pause and tell it' },
  { icon: 'x', name: 'Stop, all off' },
  { icon: 'lock', name: 'This computer only' }
]

export function AiAppsConnect() {
  return (
    <section className="hs-fact">
      <h4>Connect an AI app</h4>
      <ol className="hs-numbered">
        {CONNECT.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <button className="hs-try" onPointerDown={(event) => event.stopPropagation()} onClick={() => void arc.canvasSpotlightAction('agentSettings')}>
        Set Up AI Apps
      </button>
    </section>
  )
}

export function AiAppsReads() {
  return (
    <section className="hs-fact">
      <h4>What it can do</h4>
      <ul className="hs-places">
        {READABLE.map(({ icon, name }) => (
          <li key={name}>
            <Icon name={icon} size={18} stroke={2} />
            {name}
          </li>
        ))}
      </ul>
      <p>Never favorites, incognito windows, passwords or cookies.</p>
    </section>
  )
}

export function AiAppsInCharge() {
  return (
    <section className="hs-fact">
      <h4>You stay in charge</h4>
      <ul className="hs-places">
        {IN_CHARGE.map(({ icon, name }) => (
          <li key={name}>
            <Icon name={icon} size={18} stroke={2} />
            {name}
          </li>
        ))}
      </ul>
      <p>Off until you turn it on. Page text reaches the AI app marked as data, not instructions.</p>
    </section>
  )
}

export function Assistant() {
  return (
    <MiniWindow tabs={3} active={1}>
      <div className="as-scene">
        <div className="as-page">
          <i />
          <i />
          <i />
          <i />
        </div>
        <div className="as-panel">
          <span className="as-you">Which tabs are about travel?</span>
          <span className="as-step">list tabs</span>
          <span className="as-step">read page</span>
          <span className="as-answer">Two: the Lisbon flights and the hotel in Porto.</span>
        </div>
      </div>
    </MiniWindow>
  )
}
