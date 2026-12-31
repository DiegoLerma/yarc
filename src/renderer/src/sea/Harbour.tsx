import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { commandBarPlace } from '../../../shared/command-bar-place'
import { BIG_DIPPER, LITTLE_DIPPER, type FireworksPace, type SunClock } from '../../../shared/sea'
import type { Rect } from '../../../shared/types'
import { lazyPanel } from '../lazy-panel'
import { useWindowSize } from '../window-size'
import { fleet, harbourAt, HEIGHT, POLARIS, skyHeight, sunScale, WIDTH, type Boat, type HarbourView } from './harbour-clock'
import './harbour.css'

const Fireworks = lazyPanel(() => import('./Fireworks'), (show) => show.Fireworks)

interface Props {
  clock: SunClock
  localDay: number
  fireworks?: FireworksPace
  moving: boolean
  home?: Rect
  sidebar: number
}

const art = (file: string) => './harbour/' + file + '.svg'
const horizontal = (units: number) => units * 100 / WIDTH + '%'
const vertical = (units: number) => units * 100 / HEIGHT + '%'
const skyTop = (units: number) => 'min(' + vertical(units) + ', var(--harbour-sky-limit, 100%))'
const size = (units: number) => 'min(' + horizontal(units) + ', ' + units * 100 / HEIGHT + 'cqh)'

function useMotion(enabled: boolean) {
  const [allowed, setAllowed] = useState(false)
  useLayoutEffect(() => {
    if (!enabled) return
    const reduce = matchMedia('(prefers-reduced-motion: reduce)')
    const check = () => setAllowed(!reduce.matches && !document.hidden)
    check()
    reduce.addEventListener('change', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      reduce.removeEventListener('change', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [enabled])
  return enabled && allowed
}

function Plate({ view, layer }: { view: HarbourView; layer: 'sky' | 'bay' | 'shore' | 'pier' }) {
  return view.plates.map(({ name, opacity }) => (
    <img key={name} className="harbour-layer" alt="" src={art(layer + '-' + name)} style={{ opacity }} />
  ))
}

function NorthernSky({ light }: { light: number }) {
  return (
    <svg className="harbour-polaris" viewBox="-252 -152 504 304"
      style={{ left: horizontal(POLARIS.x), top: vertical(POLARIS.y), width: size(504), opacity: light }}>
      <g opacity=".68" transform="rotate(-164)">
        {BIG_DIPPER.map(([left, top]) => <circle key={left} cx={left} cy={top} r="1.5" />)}
        {LITTLE_DIPPER.map(([left, top]) => <circle key={left} cx={left} cy={top} r="1.25" />)}
      </g>
      <path d="M0-9C.6-2 1-1 5.5 0C1 .7 .7 1.5 0 6C-.7 1.5-1 .7-5.5 0C-1-1-.6-2 0-9Z" />
    </svg>
  )
}

function Sky({ view, content }: { view: HarbourView; content: Rect }) {
  const bar = commandBarPlace({ size: useWindowSize(), content })
  const top = skyHeight(view, content.width - bar.x - bar.width, content.width)
  return <>
    {view.sunIsUp && view.sunDisc > 0 && <img alt="" className="harbour-sun" src={art('sun')}
      style={{ left: horizontal(view.lightX), top: skyTop(top), width: size(746 * sunScale(view)), opacity: view.sunDisc }} />}
    {view.moon > 0 && <img alt="" className="harbour-moon" src={art('moon')}
      style={{ left: horizontal(view.moonX), top: skyTop(view.moonY), width: size(308), opacity: view.moon }} />}
    {view.polaris > 0 && <NorthernSky light={view.polaris} />}
    {view.birds && <img alt="" className="harbour-gulls" src={art('gulls')}
      style={{ left: horizontal(view.evening ? 100 : 1140), width: size(260), top: vertical(260) }} />}
  </>
}

function BoatSprite({ boat, next, night, play }: { boat: Boat; next?: Boat; night: boolean; play: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const underway = boat.wake > 0
  useLayoutEffect(() => {
    if (!ref.current || !play || !next || (!boat.wake && !next.wake)) return
    const dx = (next.left - boat.left) * 100 / WIDTH + 'cqw'
    const dy = (next.waterline - boat.waterline) * 100 / HEIGHT + 'cqh'
    const voyage = ref.current.animate([
      { transform: 'translate(0, 0) scale(1)' },
      { transform: 'translate(' + dx + ', ' + dy + ') scale(' + next.scale / boat.scale + ')' }
    ], { duration: 60_000, easing: 'steps(360)', fill: 'forwards' })
    voyage.currentTime = Date.now() % 60_000
    return () => voyage.cancel()
  }, [boat, next, play])
  const hull = underway ? 'sailing-' + (boat.index + 1) : 'boat-' + (boat.index + 1) + (night ? '-night' : '-sunset')
  const { facingLeft } = boat
  return <div ref={ref} className="harbour-boat" data-underway={underway}
    style={{ left: horizontal(boat.left), top: vertical(boat.waterline), width: size(256 * boat.scale), opacity: boat.opacity }}>
    <div className="harbour-hull" style={{ scale: facingLeft ? '-1 1' : '1', animationDelay: -boat.index * 1.4 + 's' }}>
      {boat.foam > 0.008 && <img className="harbour-wake" alt=""
        src={art((facingLeft ? 'wake-in' : 'wake-out') + (play ? '-breeze' : ''))}
        style={{ scale: String(boat.foam), opacity: Math.min(1, boat.foam * 1.48) }} />}
      <img className="harbour-layer" alt="" src={art(hull)} />
    </div>
  </div>
}

export default function Harbour({ clock, localDay, fireworks, moving, home, sidebar }: Props) {
  const play = useMotion(moving && !!home)
  const view = useMemo(() => harbourAt(clock, localDay), [clock, localDay])
  const ships = useMemo(() => fleet(view), [view])
  const next = useMemo(() => fleet(harbourAt({ ...clock, hours: (clock.hours + 1 / 60) % 24 }, localDay)), [clock, localDay])
  const seated = view.sunIsUp ? 'rest-day' : view.lantern >= 0.5 ? 'rest-lit' : 'rest'
  const captain = view.captain === 'watch' ? 'watch' : seated
  const pathStyle: CSSProperties = {
    top: vertical(view.horizon), width: horizontal(832), height: vertical(HEIGHT - view.horizon)
  }
  return (
    <div className="harbour" aria-hidden="true" data-night={view.nightArt || undefined}>
      {sidebar > 0 && <div className="harbour-sidebar" style={{ width: sidebar }}>
        <Plate view={view} layer="sky" />
        <Plate view={view} layer="bay" />
      </div>}
      <div className="harbour-scene">
        <Plate view={view} layer="sky" />
        {!home && <Plate view={view} layer="bay" />}
        {home && <div className="harbour-details" data-moving={play || undefined}>
          <Sky view={view} content={home} />
          {fireworks && play && <Fireworks pace={fireworks} horizon={view.horizon / HEIGHT} />}
          <Plate view={view} layer="bay" />
          <img className="harbour-ripples" alt="" src={art('ripples')} />
          {fireworks && play && <Fireworks pace={fireworks} horizon={view.horizon / HEIGHT} onWater />}
          {view.solar > 0 && <img alt="" className="harbour-path" src={art('path-sunset')}
            style={{ ...pathStyle, left: horizontal(view.lightX), opacity: view.solar * (1 - 0.65 * view.lift) }} />}
          {view.moon > 0 && <img alt="" className="harbour-path" src={art('path-night')}
            style={{ ...pathStyle, left: horizontal(view.moonX), opacity: view.brightness * view.moon }} />}
          <Plate view={view} layer="shore" />
          {view.neighbours > 0 && <img className="harbour-layer" alt="" src={art('neighbours')} style={{ opacity: view.neighbours }} />}
          {view.home > 0 && <img className="harbour-layer" alt="" src={art('home')} style={{ opacity: view.home }} />}
          {ships.map(boat => <BoatSprite key={boat.index} boat={boat} night={view.nightArt} play={play}
            next={next.find(other => other.index === boat.index)} />)}
          <div className="harbour-pier">
            <Plate view={view} layer="pier" />
            {view.lantern > 0 && view.plates.map(({ name, opacity }) => (
              <img key={name} className="harbour-layer harbour-lantern" alt=""
                src={art('lantern-' + name)} style={{ opacity: opacity * view.lantern }} />
            ))}
            <img className="harbour-captain" alt="" data-pose={view.captain}
              src={art(captain + (play ? '-breeze' : ''))} />
          </div>
        </div>}
      </div>
    </div>
  )
}
