import { arc } from '../api'
import { Icon, type IconName } from '../icons'
import { seaAt, stillSea } from '../../../shared/sea'
import { clockText, FIXED_DAY } from '../../../shared/sun'
import { Sea } from '../sea/Sea'

const GOOD_PARTS = ['Your data, your terms', 'Split view', 'Canvases']

function StartPage() {
  return (
    <div className="sea-pic-start">
      <span className="sea-pic-search">
        <Icon name="search" size={13} />
        Search or Enter URL…
      </span>
      <span className="sea-pic-heading">The good parts</span>
      <span className="sea-pic-cards">
        {GOOD_PARTS.map((name) => (
          <b key={name}>{name}</b>
        ))}
      </span>
    </div>
  )
}

export function SeaPicture() {
  return (
    <div className="sea-pic-scene">
      <div className="sea-pic-window">
        <span className="sea-pic-sea">
          <Sea view={stillSea('sunrise')} moving />
        </span>
        <nav className="sea-pic-sidebar">
          <b>🌱 Personal</b>
          <i />
          <i className="sea-pic-closing" />
        </nav>
        <div className="sea-pic-content">
          <div className="sea-pic-page">
            <b>Trailhead</b>
            <i />
            <i />
            <i />
          </div>
          <StartPage />
        </div>
      </div>
      <ol className="sea-pic-story">
        <li>Close the last tab</li>
        <li>A start page waits there</li>
        <li>Edit Space: Background, Sea</li>
      </ol>
    </div>
  )
}

const HOURS_OF_THE_DAY = [13, 18.75, 23.5]

export function SeaClockPicture() {
  return (
    <div className="sea-clock-scene">
      {HOURS_OF_THE_DAY.map((hour) => (
        <figure key={hour}>
          <span className="sea-clock-sea">
            <Sea view={seaAt(hour, FIXED_DAY)} moving />
          </span>
          <figcaption>{clockText(hour)}</figcaption>
        </figure>
      ))}
    </div>
  )
}

const ON_THE_SEA = ['Right-click the space’s name', 'Choose Edit Space', 'Pick Background: Sea', 'Save']

export function SeaTurnItOn() {
  return (
    <section className="hs-fact">
      <h4>Put a space on the Sea</h4>
      <ol className="hs-numbered">
        {ON_THE_SEA.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <button className="hs-try" onPointerDown={(event) => event.stopPropagation()} onClick={() => void arc.canvasSpotlightAction('editSpace')}>
        Edit Space
      </button>
    </section>
  )
}

const ON_THE_START_PAGE: { icon: IconName; name: string }[] = [
  { icon: 'search', name: 'A search field' },
  { icon: 'split', name: 'Split view' },
  { icon: 'lock', name: 'Your data' },
  { icon: 'canvas', name: 'Canvases' }
]

export function SeaStartPage() {
  return (
    <section className="hs-fact">
      <h4>When no tab is open</h4>
      <ul className="hs-places">
        {ON_THE_START_PAGE.map(({ icon, name }) => (
          <li key={name}>
            <Icon name={icon} size={18} stroke={2} />
            {name}
          </li>
        ))}
      </ul>
      <p>Hide all but the search field for good, right on the page.</p>
    </section>
  )
}

const STILL = ['Waves move only while you look at them', 'Behind a page, or in the back, they stop', 'Reduce Motion stops them for good']

export function SeaStill() {
  return (
    <section className="hs-fact">
      <h4>Calm by default</h4>
      <ul className="hs-readers">
        {STILL.map((line) => (
          <li key={line} className="hs-can-read">
            <b>
              <Icon name="check" size={15} stroke={2.4} />
            </b>
            {line}
          </li>
        ))}
      </ul>
    </section>
  )
}
