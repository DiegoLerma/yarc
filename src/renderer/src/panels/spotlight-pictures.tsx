// Draw with the panel's colors (--space, --panel, --text, --accent, --line) so pictures suit light and dark spaces.
import type { ReactNode } from 'react'
import logo from '../../../../build/icon.svg'
import { arc } from '../api'
import { Icon, type IconName } from '../icons'
import { GalleryDaily, GalleryLocal, GalleryPicture, GallerySetup } from './spotlight-gallery'
import { SeaClockPicture, SeaPicture, SeaStartPage, SeaStill, SeaTurnItOn } from './spotlight-sea'
import { AiApps, AiAppsConnect, AiAppsInCharge, AiAppsReads } from './spotlight-agent'
import './spotlights.css'

export function MiniWindow({ tabs = 4, active = 0, children }: { tabs?: number; active?: number; children?: ReactNode }) {
  return (
    <div className="mini-window">
      <div className="mini-sidebar">
        {Array.from({ length: tabs }, (_, i) => (
          <i key={i} className={i === active ? 'on' : undefined} />
        ))}
      </div>
      <div className="mini-page">{children}</div>
    </div>
  )
}

function FloatingPlayer() {
  return (
    <div className="fp-scene">
      <MiniWindow active={-1}>
        <div className="fp-other">
          <i />
          <i />
          <i />
          <i />
        </div>
      </MiniWindow>
      <span className="fp-tab" />
      <div className="fp-video">
        <span className="fp-play" />
      </div>
    </div>
  )
}

function Canvases() {
  return (
    <div className="cv-scene">
      <MiniWindow active={1}>
        <div className="cv-page">
          <i />
          <span className="cv-photo" />
          <i />
          <i />
        </div>
      </MiniWindow>
      <span className="cv-pick" />
      <div className="cv-board">
        <i />
        <span className="cv-pin" />
        <span className="cv-pin" />
      </div>
      <span className="cv-card" />
    </div>
  )
}

function CanvasNotes() {
  return (
    <div className="cn-scene">
      <div className="cn-note">
        <b />
        <span className="cn-line cn-ticked" />
        <span className="cn-line cn-ticking" />
        <span className="cn-line" />
      </div>
      <div className="cn-note cn-list">
        <b />
        <span className="cn-line" />
        <span className="cn-line" />
        <span className="cn-line cn-link" />
      </div>
    </div>
  )
}

function TrafficControl() {
  return (
    <div className="tc-scene">
      <div className="tc-app">
        <i />
        <i />
        <span className="tc-chip" />
        <i />
      </div>
      <div className="mini-window tc-window">
        <div className="mini-sidebar">
          <span className="tc-tab" />
          <i />
          <i />
          <i />
          <span className="tc-spaces">
            <b />
            <b />
            <b />
          </span>
        </div>
        <div className="mini-page">
          <div className="tc-page">
            <i />
            <i />
            <i />
          </div>
        </div>
      </div>
      <span className="tc-link" />
    </div>
  )
}

function LiveFolders() {
  return (
    <div className="lf-scene">
      <div className="lf-source">
        <b />
        <i />
        <i />
        <i />
      </div>
      <div className="mini-window lf-window">
        <div className="mini-sidebar">
          <i />
          <span className="lf-folder" />
          <span className="lf-item" />
          <span className="lf-item second" />
          <span className="lf-item third" />
          <i />
        </div>
        <div className="mini-page">
          <div className="lf-page">
            <i />
            <i />
            <i />
          </div>
        </div>
      </div>
    </div>
  )
}

const SYNCED_PAGES = ['github.com/yenebeb/yarc', 'en.wikipedia.org/wiki/WebDAV', 'news.ycombinator.com']
const SEALED_FILES = ['9f2c41d07ab35e88c1f6', '04be7719e3c2a6f05d2b', 'c7a0153b9e48d2f61a70']

function HistoryList({ rows }: { rows: string[] }) {
  return (
    <ul>
      {rows.map((row) => (
        <li key={row}>
          <span>{row}</span>
        </li>
      ))}
    </ul>
  )
}

function PasswordGate({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <div className="hs-gate">
      <header>
        <b>
          <Icon name={icon} size={18} stroke={2.2} />
        </b>
        {children}
      </header>
      <ul>
        {SYNCED_PAGES.map((page) => (
          <li key={page}>
            <span className="hs-then" />
          </li>
        ))}
      </ul>
    </div>
  )
}

function HistorySyncFlow() {
  return (
    <div className="hs-flow">
      <section className="hs-stage">
        <header>
          <Icon name="screen" size={28} />
          <h4>This computer</h4>
          <p>Your history, as you browsed it</p>
        </header>
        <HistoryList rows={SYNCED_PAGES} />
      </section>
      <PasswordGate icon="lock">
        Sealed with
        <br />
        your password
      </PasswordGate>
      <section className="hs-stage hs-sealed">
        <header>
          <Icon name="folder" size={28} />
          <h4>A place you own</h4>
          <p>It only ever sees this</p>
        </header>
        <HistoryList rows={SEALED_FILES} />
      </section>
      <PasswordGate icon="unlock">
        Opened with
        <br />
        the same one
      </PasswordGate>
      <section className="hs-stage">
        <header>
          <Icon name="screen" size={28} />
          <h4>Your other computer</h4>
          <p>Same password, same history</p>
        </header>
        <HistoryList rows={SYNCED_PAGES} />
      </section>
    </div>
  )
}

const TURN_IT_ON = ['Open Settings and choose Sync', 'Pick where the files live', 'Choose a sync password', 'Repeat on your other computer']
const PLACES: { icon: IconName; name: string }[] = [
  { icon: 'cloud', name: 'iCloud Drive' },
  { icon: 'folder', name: 'A synced folder' },
  { icon: 'server', name: 'Your own server' },
  { icon: 'nearby', name: 'Nearby computers' }
]
const WHO_CAN_READ_IT = [
  { who: 'Not YARC: no account, no server', canRead: false },
  { who: 'Not the place you store it', canRead: false },
  { who: 'Only you, with your password', canRead: true }
]

function HistorySyncTurnItOn() {
  return (
    <section className="hs-fact">
      <h4>Turn it on</h4>
      <ol className="hs-numbered">
        {TURN_IT_ON.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <button className="hs-try" onPointerDown={(event) => event.stopPropagation()} onClick={() => void arc.canvasSpotlightAction('historySync')}>
        Set Up Sync
      </button>
    </section>
  )
}

function HistorySyncPlaces() {
  return (
    <section className="hs-fact">
      <h4>Where it can live</h4>
      <ul className="hs-places">
        {PLACES.map(({ icon, name }) => (
          <li key={name}>
            <Icon name={icon} size={18} stroke={2} />
            {name}
          </li>
        ))}
      </ul>
      <p>Your own server is any WebDAV address. Nearby is experimental.</p>
    </section>
  )
}

function HistorySyncWhoCanReadIt() {
  return (
    <section className="hs-fact">
      <h4>Who can read it</h4>
      <ul className="hs-readers">
        {WHO_CAN_READ_IT.map(({ who, canRead }) => (
          <li key={who} className={canRead ? 'hs-can-read' : undefined}>
            <b>
              <Icon name={canRead ? 'lock' : 'x'} size={canRead ? 17 : 14} stroke={2.2} />
            </b>
            {who}
          </li>
        ))}
      </ul>
    </section>
  )
}

function HistorySync() {
  return (
    <>
      <HistorySyncFlow />
      <HistorySyncSmall />
    </>
  )
}

function HistorySyncSmall() {
  return (
    <div className="hs-scene">
      <div className="hs-computer">
        <b />
        <i />
        <i />
        <i />
      </div>
      <span className="hs-wire" />
      <div className="hs-place">
        <span className="hs-lock" />
        <i />
        <i />
      </div>
      <span className="hs-wire second" />
      <div className="hs-computer second">
        <b />
        <i />
        <i />
        <i />
      </div>
    </div>
  )
}

function SyncedSidebar({ arriving }: { arriving?: boolean }) {
  return (
    <div className={arriving ? 'ss-sidebar arriving' : 'ss-sidebar'}>
      <div className="ss-favorites">
        <i />
        <i />
        <i />
        <i />
      </div>
      <b />
      <b />
      <b className="ss-new" />
      <div className="ss-spaces">
        <i />
        <i />
        <i />
      </div>
    </div>
  )
}

function SpacesSync() {
  return (
    <div className="ss-scene">
      <SyncedSidebar />
      <span className="ss-link">
        <b>
          <Icon name="lock" size={17} stroke={2.2} />
        </b>
      </span>
      <SyncedSidebar arriving />
    </div>
  )
}

const BENT_STEP_BY_STEP: { icon: IconName; change: string; result: string }[] = [
  { icon: 'bolt', change: 'Zap', result: 'The sign-up box is gone' },
  { icon: 'text', change: 'Text', result: 'Charter, a size larger' },
  { icon: 'sun', change: 'Color', result: 'Washed in your space’s colors' }
]
const ZAP_CHOICES = ['Zap', 'Zap All 3 Like This', 'Blur', 'Restyle…']

function BendsPlay() {
  return (
    <div className="bn-play">
      <article className="bn-site">
        <nav>
          <b>Trailhead</b>
          <span>Stories</span>
          <span>Photos</span>
          <span>Gear</span>
        </nav>
        <small>STORY · 6 MIN</small>
        <h4>Golden hour on the Tagus</h4>
        <p>Take the last ferry before sunset and stand at the stern. For ten minutes the whole city turns the color of toast.</p>
        <aside className="bn-nag">
          <b>Get Trailhead in your inbox</b>
          <span>Sign up</span>
          <div className="bn-pick">
            <ul>
              {ZAP_CHOICES.map((choice) => (
                <li key={choice}>{choice}</li>
              ))}
            </ul>
            <Icon name="pointer" size={22} />
          </div>
        </aside>
        <p>On the south bank the cranes go quiet first, then the bridge lights come on.</p>
        <i className="bn-photo" />
      </article>
      <section className="bn-editor">
        <header>
          <b>
            <Icon name="bend" size={24} stroke={2.2} />
          </b>
          <strong>Calm Trailhead</strong>
          <span>A Bend for trailhead.test</span>
        </header>
        <ol>
          {BENT_STEP_BY_STEP.map(({ icon, change, result }) => (
            <li key={change}>
              <b>
                <Icon name={icon} size={18} stroke={2.2} />
              </b>
              <strong>{change}</strong>
              <span>{result}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  )
}

function BendsSmall() {
  return (
    <div className="bn-scene">
      <MiniWindow active={1}>
        <div className="bn-mini">
          <b />
          <i />
          <i />
          <div className="bn-nag">
            <div className="bn-pick" />
          </div>
          <i />
          <i />
        </div>
      </MiniWindow>
    </div>
  )
}

function Bends() {
  return (
    <>
      <BendsPlay />
      <BendsSmall />
    </>
  )
}

const MAKE_A_BEND = ['Open the site to change', 'Click Bend in its address field', 'Change its look, zap clutter', 'It’s saved as you go']
const BENDABLE: { icon: IconName; name: string }[] = [
  { icon: 'bolt', name: 'Hide or blur' },
  { icon: 'sun', name: 'Colors' },
  { icon: 'text', name: 'Font and size' },
  { icon: 'code', name: 'Your own styles' }
]
const BRING_BOOSTS = ['Open Settings', 'Choose Import & Export', 'Bring Boosts from Arc…', 'Pick the ones to keep']

function BendsMakeOne() {
  return (
    <section className="hs-fact">
      <h4>Make one</h4>
      <ol className="hs-numbered">
        {MAKE_A_BEND.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <button className="hs-try" onPointerDown={(event) => event.stopPropagation()} onClick={() => void arc.canvasSpotlightAction('bendSite')}>
        Bend This Site
      </button>
    </section>
  )
}

function BendsWhatChanges() {
  return (
    <section className="hs-fact">
      <h4>What a Bend can change</h4>
      <ul className="hs-places">
        {BENDABLE.map(({ icon, name }) => (
          <li key={name}>
            <Icon name={icon} size={18} stroke={2} />
            {name}
          </li>
        ))}
      </ul>
      <p>Also light or dark and letter case, each for the sites and Spaces you pick.</p>
    </section>
  )
}

function BendsFromArc() {
  return (
    <section className="hs-fact">
      <h4>Coming from Arc?</h4>
      <ol className="hs-numbered">
        {BRING_BOOSTS.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p>Zaps, fonts and styles come over as they were; colors come close.</p>
    </section>
  )
}

function AddressInSidebar() {
  return (
    <div className="ais-scene">
      <MiniWindow active={2}>
        <div className="ais-title-bar">
          <Icon name="pin" size={9} stroke={2} />
          <Icon name="minimize" size={9} stroke={2} />
          <Icon name="maximize" size={9} stroke={2} />
          <Icon name="x" size={9} stroke={2} />
        </div>
        <div className="ais-page">
          <i />
          <i />
          <i />
        </div>
      </MiniWindow>
      <span className="ais-pointer" />
    </div>
  )
}

function AiHints() {
  return (
    <div className="aih-scene">
      <MiniWindow active={1}>
        <div className="aih-notice">
          <b>AI</b>
          <i />
        </div>
        <div className="ais-page">
          <i />
          <i />
          <i />
        </div>
      </MiniWindow>
      <b className="aih-badge">AI</b>
    </div>
  )
}

function Reader() {
  return (
    <MiniWindow active={1}>
      <div className="rd-page">
        <i />
        <i />
        <i />
        <i />
        <i />
        <i />
      </div>
      <div className="rd-article">
        <b />
        <i />
        <i />
        <i />
        <i />
        <i />
        <i />
        <span className="rd-bar" />
      </div>
    </MiniWindow>
  )
}

function AiChatSpotlight() {
  return (
    <div className="esp-scene">
      <MiniWindow active={1}>
        <div className="esp-layout">
          <div className="esp-page">
            <i />
            <i />
            <i />
          </div>
          <div className="ac-panel">
            <div className="ac-head">
              <b />
              <i />
            </div>
            <div className="ac-msgs">
              <span className="ac-user" />
              <span className="ac-reply" />
              <span className="ac-reply short" />
            </div>
            <div className="ac-input" />
          </div>
        </div>
      </MiniWindow>
    </div>
  )
}

function ExtensionSidePanel() {
  return (
    <div className="esp-scene">
      <MiniWindow active={1}>
        <div className="esp-layout">
          <div className="esp-page">
            <i />
            <i />
            <i />
          </div>
          <div className="esp-panel">
            <div className="esp-head">
              <b />
              <i />
            </div>
            <div className="esp-body">
              <i />
              <i />
            </div>
          </div>
        </div>
      </MiniWindow>
    </div>
  )
}

function BlankWindows() {
  return (
    <div className="bw-scene">
      <div className="bw-back">
        <MiniWindow active={0}>
          <div className="ais-page">
            <i />
            <i />
            <i />
          </div>
        </MiniWindow>
      </div>
      <div className="bw-front">
        <div className="bw-sidebar">
          <div className="bw-return">
            <Icon name="back" size={9} stroke={2.2} />
            <span />
          </div>
          <i className="on" />
          <i />
        </div>
        <div className="bw-page">
          <i />
          <i />
          <i />
        </div>
      </div>
    </div>
  )
}

const PICTURES: Record<string, () => ReactNode> = {
  'ai-chat': AiChatSpotlight,
  reader: Reader,
  gallery: GalleryPicture,
  'gallery-setup': GallerySetup,
  'gallery-daily': GalleryDaily,
  'gallery-local': GalleryLocal,
  'blank-windows': BlankWindows,
  'sea-clock': SeaClockPicture,
  'extension-side-panel': ExtensionSidePanel,
  'ai-hints': AiHints,
  'address-in-sidebar': AddressInSidebar,
  sea: SeaPicture,
  'sea-turn-it-on': SeaTurnItOn,
  'sea-start-page': SeaStartPage,
  'sea-still': SeaStill,
  'ai-apps': AiApps,
  'ai-apps-connect': AiAppsConnect,
  'ai-apps-reads': AiAppsReads,
  'ai-apps-in-charge': AiAppsInCharge,
  bends: Bends,
  'bends-make-one': BendsMakeOne,
  'bends-what-changes': BendsWhatChanges,
  'bends-from-arc': BendsFromArc,
  'spaces-sync': SpacesSync,
  'history-sync': HistorySync,
  'history-sync-turn-it-on': HistorySyncTurnItOn,
  'history-sync-places': HistorySyncPlaces,
  'history-sync-who-can-read-it': HistorySyncWhoCanReadIt,
  'canvas-notes': CanvasNotes,
  'live-folders': LiveFolders,
  'traffic-control': TrafficControl,
  canvases: Canvases,
  'floating-player': FloatingPlayer
}

const WITH_A_BUTTON = ['gallery-setup', 'sea-turn-it-on', 'history-sync-turn-it-on', 'bends-make-one', 'ai-apps-connect']

export function SpotlightPicture({ id }: { id: string }) {
  const draw = PICTURES[id]
  return (
    <div className="spotlight-picture" aria-hidden={!WITH_A_BUTTON.includes(id)}>
      {draw ? draw() : <img className="logo" src={logo} alt="" />}
    </div>
  )
}
