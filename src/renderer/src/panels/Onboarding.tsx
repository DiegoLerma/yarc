import { useEffect, useRef, useState } from 'react'
import { arcLine, bringLabel, importedLine, importProblemLines, ONBOARDING_SCREENS, type OnboardingScreen } from '../../../shared/onboarding'
import { FIXED_DAY } from '../../../shared/sun'
import type { AppState, ImportChoice } from '../../../shared/types'
import { cx, dispatch, isMac } from '../api'
import { Icon } from '../icons'
import Harbour from '../sea/Harbour'
import { useWindowSize } from '../window-size'
import wordmarkY from './wordmark-y.svg'
import './onboarding.css'

/** If the sink's animationend never comes (a hidden window paints no frames), the welcome still ends. */
const SINK_FALLBACK_MS = 900

// The three stills tell one story in every time zone. The first space then uses its own clock.
const WELCOME_HOUR: Record<OnboardingScreen, number> = { hello: 20 + 40 / 60, import: 6.6, aboard: 7.5 }

const show = (screen: OnboardingScreen) => dispatch({ type: 'overlay', mode: { kind: 'onboarding', screen } })

export function Onboarding({ state, screen }: { state: AppState; screen: OnboardingScreen }) {
  const [leaving, setLeaving] = useState<{ tour: boolean }>()
  const finished = useRef(false)
  const finish = (tour: boolean) => {
    if (finished.current) return
    finished.current = true
    dispatch({ type: 'finishOnboarding', tour })
  }
  useEffect(() => {
    if (!leaving) return
    const fallback = setTimeout(() => finish(leaving.tour), SINK_FALLBACK_MS)
    return () => clearTimeout(fallback)
  }, [leaving])

  return (
    <div
      className={cx('onboarding', `onboarding-${screen}`, leaving && 'leaving')}
      onAnimationEnd={(event) => leaving && event.target === event.currentTarget && finish(leaving.tour)}
    >
      <Harbour
        clock={{ hours: WELCOME_HOUR[screen], day: FIXED_DAY }}
        localDay={1}
        moving={false}
        sidebar={0}
        home={{ x: 0, y: 0, ...useWindowSize() }}
      />
      <div className="onboarding-drag" />
      {screen === 'hello' ? <Hello /> : null}
      {screen === 'import' ? <ChangingShips key={state.importChoices?.map((choice) => choice.id).join(' ') ?? 'looking'} choices={state.importChoices} /> : null}
      {screen === 'aboard' ? <AllAboard state={state} leave={(tour) => setLeaving({ tour })} /> : null}
      <Dots screen={screen} />
    </div>
  )
}

function Hello() {
  return (
    <main className="onboarding-screen hello">
      <span className="wordmark" role="img" aria-label="YARC">
        <img src={wordmarkY} alt="" />
        <span aria-hidden="true">ARC</span>
      </span>
      <h1>Hello<span>.</span></h1>
      <p className="lead">Welcome aboard. Your browser, your data, free to change ships.</p>
      <div className="onboarding-go">
        <button type="button" className="onboarding-gold" autoFocus onClick={() => show('import')}>
          Let's Go <Icon name="forward" size={16} />
        </button>
        <span className="onboarding-small">About a minute</span>
      </div>
    </main>
  )
}

function ChangingShips({ choices }: { choices: ImportChoice[] | undefined }) {
  const [picked, setPicked] = useState(() => new Set(choices?.filter((choice) => choice.ticked).map((choice) => choice.id)))
  const [busy, setBusy] = useState(false)
  const toggle = (id: string) => setPicked((now) => new Set(now.has(id) ? [...now].filter((other) => other !== id) : [...now, id]))
  const bring = () => {
    if (!picked.size) return show('aboard')
    setBusy(true)
    dispatch({ type: 'importChoices', ids: [...picked] })
  }
  return (
    <main className="onboarding-screen changing-ships">
      <h1>Changing ships?</h1>
      <p className="lead">Bring your spaces, pinned tabs and Boosts along.<br />Your old browser keeps its own copy.</p>
      <section className="onboarding-card import-card" aria-labelledby="found-here">
        <div className="import-card-head">
          <h2 id="found-here">Found on this {isMac ? 'Mac' : 'computer'}</h2>
          {choices?.some((choice) => choice.browser === 'Arc') ? <p>{arcLine()}</p> : null}
        </div>
        <FoundBrowsers choices={choices} picked={picked} busy={busy} toggle={toggle} />
        <footer>
          <span>
            <strong>Free to come, free to go.</strong> Export Everything hands it all back.
          </span>
          <button type="button" className={cx('btn', choices?.length === 0 && 'primary')} autoFocus={choices?.length === 0} disabled={busy || !choices} onClick={() => show('aboard')}>
            Start Fresh
          </button>
          {choices?.length ? (
            <button type="button" className="btn primary" autoFocus disabled={busy} onClick={bring}>
              {busy ? 'Bringing them aboard…' : bringLabel(picked.size)}
            </button>
          ) : null}
        </footer>
      </section>
    </main>
  )
}

function FoundBrowsers({ choices, picked, busy, toggle }: { choices: ImportChoice[] | undefined; picked: Set<string>; busy: boolean; toggle: (id: string) => void }) {
  if (!choices) return <p className="import-card-note">Looking for other browsers…</p>
  if (!choices.length) return <p className="import-card-note">No other browser found here. To bring one from another computer, pick Import from Arc in the command bar later.</p>
  return (
    <fieldset className="import-card-list">
      <legend>Browsers to import</legend>
      {choices.map((choice) => (
        <label key={choice.id} className={cx(picked.has(choice.id) && 'on')}>
          <input type="checkbox" checked={picked.has(choice.id)} disabled={busy} onChange={() => toggle(choice.id)} />
          <span className="import-card-badge" aria-hidden="true">{choice.browser[0]}</span>
          <span className="import-card-label">
            {choice.name ? `${choice.browser} · ${choice.name}` : choice.browser}
            <small>{choice.detail}</small>
          </span>
        </label>
      ))}
    </fieldset>
  )
}

function AllAboard({ state, leave }: { state: AppState; leave: (tour: boolean) => void }) {
  return (
    <main className="onboarding-screen all-aboard">
      <h1>All aboard.</h1>
      <p className="lead">{importedLine(state.lastImport)}</p>
      {state.lastImport ? importProblemLines(state.lastImport).map((line) => <p key={line} className="onboarding-small">{line}</p>) : null}
      <div className="onboarding-card all-aboard-cards">
        {state.lastImport?.arc ? <StillInArc /> : null}
        <DefaultBrowserRow state={state} />
      </div>
      <div className="onboarding-go">
        <button type="button" className="onboarding-outline" onClick={() => leave(false)}>
          Skip the Tour
        </button>
        <button type="button" className="onboarding-tour" autoFocus onClick={() => leave(true)}>
          Show Me Around <Icon name="forward" size={16} />
        </button>
      </div>
    </main>
  )
}

function DefaultBrowserRow({ state }: { state: AppState }) {
  const current = state.defaultBrowser
  return (
    <section className="default-row" aria-label="Default browser">
      <img className="default-row-mark" src={wordmarkY} alt="" />
      {current?.isYarc ? (
        <>
          <span className="default-row-text">
            <strong>YARC is your default browser</strong>
            Links from other apps now open in YARC.
          </span>
          <Icon name="check" size={20} />
        </>
      ) : (
        <>
          <span className="default-row-text">
            <strong>Open links in YARC?</strong>
            {current?.name ? `${current.name} still opens your links.` : 'Another browser opens your links.'}
          </span>
          <button
            type="button"
            className="btn"
            disabled={current?.busy}
            onClick={() => dispatch({ type: 'command', id: 'setDefaultBrowser', keepOverlay: true })}
          >
            {current?.busy ? 'Setting…' : 'Use YARC'}
          </button>
        </>
      )}
    </section>
  )
}

function Mooring() {
  return (
    <span aria-hidden="true" className="mooring">
      <svg viewBox="0 0 168 54" fill="none">
        <path d="M86 33a23 23 0 0 1 46 0" fill="var(--gold)" opacity=".68" />
        <path d="M0 33h168M19 36h52m-33 4h19m32 2h43m6-4h22m-30 6h15M59 48h22" stroke="currentColor" strokeWidth="1.25" opacity=".45" strokeLinecap="round" />
        <path d="M38 16q5-1 9 3 3-5 10-5-5 1-10 8-3-4-9-6M59 8q4-1 7 2 3-4 8-4-4 2-8 6-3-3-7-4" fill="currentColor" />
      </svg>
      <img alt="" src="./harbour/boat-1-sunset.svg" />
    </span>
  )
}

function StillInArc() {
  return (
    <section className="left-behind" aria-labelledby="left-behind">
      <h2 id="left-behind">What stayed in Arc</h2>
      <Mooring />
      <ul>
        <li>
          <Icon name="lock" size={18} />
          <details>
            <summary>Move your <strong>passwords</strong> to a password manager.<span>How?</span></summary>
            <p>In Arc, export them from <b>arc://settings/passwords</b>, then import the file into your password manager.</p>
          </details>
        </li>
        <li><Icon name="puzzle" size={18} /><span>Reinstall <strong>extensions</strong> from the Chrome Web Store for each profile.</span></li>
        <li><Icon name="note" size={18} /><span><strong>Easels and Notes</strong> can’t be imported.</span></li>
      </ul>
    </section>
  )
}

function Dots({ screen }: { screen: OnboardingScreen }) {
  const at = ONBOARDING_SCREENS.indexOf(screen)
  return (
    <span className="onboarding-dots" role="img" aria-label={`Step ${at + 1} of ${ONBOARDING_SCREENS.length}`}>
      {ONBOARDING_SCREENS.map((each) => (
        <i key={each} className={cx(each === screen && 'on')} />
      ))}
    </span>
  )
}
