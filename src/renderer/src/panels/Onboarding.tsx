import { useEffect, useRef, useState } from 'react'
import { arcLine, bringLabel, importedLine, ONBOARDING_SCREENS, SEA_TIME_OF, type OnboardingScreen } from '../../../shared/onboarding'
import type { AppState, ImportChoice } from '../../../shared/types'
import { cx, dispatch, isMac } from '../api'
import { Icon } from '../icons'
import { stillSea } from '../../../shared/sea'
import { Sea } from '../sea/Sea'
import wordmarkY from './wordmark-y.svg'
import './onboarding.css'

/** If the sink's animationend never comes (a hidden window paints no frames), the welcome still ends. */
const SINK_FALLBACK_MS = 900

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
      <Sea view={stillSea(SEA_TIME_OF[screen])} moving={state.seaMoving} />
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
      <h1>Hello.</h1>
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
      <p className="lead">Bring your spaces, pinned tabs and Boosts along. Your old browser keeps its own copy.</p>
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
          <button type="button" className="btn" disabled={busy} onClick={() => show('aboard')}>
            Start Fresh
          </button>
          <button type="button" className="btn primary" autoFocus disabled={busy || !choices} onClick={bring}>
            {busy ? 'Bringing them aboard…' : bringLabel(picked.size)}
          </button>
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
          <span className="import-card-badge">{choice.browser[0]}</span>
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
      {state.lastImport?.failure ? <p className="onboarding-small">{state.lastImport.failure}</p> : null}
      <div className="all-aboard-cards">
        <DefaultBrowserRow state={state} />
        {state.lastImport?.arc ? <LeftOnTheOldShip /> : null}
      </div>
      <div className="onboarding-go row">
        <button type="button" className="onboarding-outline" onClick={() => leave(false)}>
          Skip the Tour
        </button>
        <button type="button" className="onboarding-light" autoFocus onClick={() => leave(true)}>
          Show Me Around <Icon name="forward" size={16} />
        </button>
      </div>
    </main>
  )
}

function DefaultBrowserRow({ state }: { state: AppState }) {
  const current = state.defaultBrowser
  return (
    <section className="onboarding-card default-row" aria-label="Default browser">
      <span className="default-row-tile">
        <Icon name="link" size={18} />
      </span>
      {current?.isYarc ? (
        <>
          <span className="default-row-text">
            <strong>YARC opens your links now.</strong> They land in a Little Window you can keep or turn into a tab.
          </span>
          <Icon name="check" size={20} />
        </>
      ) : (
        <>
          <span className="default-row-text">
            <strong>{current?.name ? `${current.name} still opens your links.` : 'Another browser opens your links.'}</strong> Links from Mail, Slack and other apps go there.
          </span>
          <button
            type="button"
            className="btn primary"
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

const LEFT_BEHIND: { what: string; how: string }[] = [
  { what: 'Passwords', how: 'Export them in Arc from arc://settings/passwords, then import the file into your password manager.' },
  { what: 'Extensions', how: 'Add them again from the Chrome Web Store, per profile.' },
  { what: 'Easels, Notes', how: 'These stay in Arc.' }
]

function LeftOnTheOldShip() {
  return (
    <section className="onboarding-card left-behind" aria-labelledby="left-behind">
      <h2 id="left-behind">Left on the old ship</h2>
      {LEFT_BEHIND.map(({ what, how }) => (
        <div key={what} className="left-behind-row">
          <strong>{what}</strong>
          <span>{how}</span>
        </div>
      ))}
    </section>
  )
}

function Dots({ screen }: { screen: OnboardingScreen }) {
  const at = ONBOARDING_SCREENS.indexOf(screen)
  return (
    <span className="onboarding-dots" aria-label={`Step ${at + 1} of ${ONBOARDING_SCREENS.length}`}>
      {ONBOARDING_SCREENS.map((each) => (
        <i key={each} className={cx(each === screen && 'on')} />
      ))}
    </span>
  )
}
