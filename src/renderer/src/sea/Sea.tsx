import { lazy, Suspense, useMemo, type CSSProperties } from 'react'
import type { Rect, Space } from '../../../shared/types'
import type { useSeaNow } from './useSeaNow'
import { BIG_DIPPER, LITTLE_DIPPER, NORTH_STAR, SEA_DRAWN_HEIGHT, STAR_STAGGER_SECONDS, STARS, WAVES, wavePath, wavePhase, type Disc, type SeaTime, type SeaView } from '../../../shared/sea'
import './sea.css'

const Harbour = lazy(() => import('./Harbour'))

export function SpaceLandscape({ space, sea, moving, home, sidebar }: { space: Space; sea: ReturnType<typeof useSeaNow>; moving: boolean; home?: Rect; sidebar: number }) {
  if (space.background === 'sea') return <Sea view={sea.view} moving={moving} water={space.color} sky={space.color2} />
  if (space.background !== 'harbour') return null
  return (
    <Suspense fallback={<Sea view={sea.view} moving={false} />}>
      <Harbour clock={sea.clock} localDay={sea.localDay} moving={moving} home={home} sidebar={sidebar} />
    </Suspense>
  )
}

const percent = (value: number) => `${value}%`

const COLOURS = ['sky-1', 'sky-2', 'sky-3', 'sky-4', 'disc', 'glow', 'wave-1', 'wave-2', 'wave-3', 'wave-4']

const coloursOf = (from: SeaTime, to: SeaTime) =>
  Object.fromEntries(COLOURS.flatMap((colour) => [[`--from-${colour}`, `var(--sea-${from}-${colour})`], [`--to-${colour}`, `var(--sea-${to}-${colour})`]]))

/** `water` and `sky` tint a space's own sea, which still darkens with the hour; without them it keeps the time of day's colours. */
export function Sea({ view, moving, water, sky }: { view: SeaView; moving: boolean; water?: string; sky?: string }) {
  const phases = useMemo(() => WAVES.map((wave) => wavePhase(wave.periodSeconds)), [])
  const colours = useMemo(() => coloursOf(view.from, view.to), [view.from, view.to])
  const style = {
    ...colours,
    '--sea-blend': percent(view.blend * 100),
    '--sea-sky-mid': percent(view.skyMid),
    '--sea-dark': percent(view.dark * 100),
    '--sea-sky-dark': percent(Math.min(1, view.dark * 1.25) * 100),
    '--star-opacity': view.stars,
    '--water-tint': water,
    '--sky-tint': sky
  } as CSSProperties
  return (
    <div className="sea" data-moving={moving || undefined} data-water={water ? '' : undefined} data-sky={sky ? '' : undefined} style={style} aria-hidden="true">
      {STARS.map(([left, top], index) => (
        <span key={index} className="sea-star" style={{ left: percent(left), top: percent(top), animationDelay: `${(index % 5) * STAR_STAGGER_SECONDS}s` }} />
      ))}
      {view.constellations ? <Constellations /> : null}
      {view.moon ? <SeaDisc name="sea-moon" disc={view.moon} /> : null}
      {view.sun ? <SeaDisc name="sea-sun" disc={view.sun} /> : null}
      {WAVES.map((wave, index) => (
        <svg
          key={index}
          className="sea-wave"
          style={{ fill: `var(--sea-wave-${index + 1})`, top: percent(wave.top), height: percent((wave.depth / SEA_DRAWN_HEIGHT) * 100), animationDuration: `${wave.periodSeconds}s`, animationDelay: phases[index] }}
          viewBox={`0 0 2560 ${wave.depth}`}
          preserveAspectRatio="none"
        >
          <path d={wavePath(wave)} />
        </svg>
      ))}
    </div>
  )
}

function SeaDisc({ name, disc }: { name: string; disc: Disc }) {
  return <span className={`sea-disc ${name}`} style={{ left: percent(disc.centerX), top: percent(disc.centerY), width: disc.size, height: disc.size }} />
}

const FOUR_POINTS = 'M12 0C12.6 8 16 11.4 24 12C16 12.6 12.6 16 12 24C11.4 16 8 12.6 0 12C8 11.4 11.4 8 12 0Z'

const fromNorthStar = ([x, y]: [number, number]) => ({ left: `calc(${NORTH_STAR[0]}% + ${x}px)`, top: `calc(${NORTH_STAR[1]}% + ${y}px)` })

function Constellations() {
  return (
    <>
      <span className="sea-north-star" style={{ left: percent(NORTH_STAR[0]), top: percent(NORTH_STAR[1]) }}>
        <svg viewBox="0 0 24 24">
          <path d={FOUR_POINTS} />
        </svg>
      </span>
      {BIG_DIPPER.map((star, index) => (
        <span key={`big-${index}`} className="sea-star big-dipper" style={fromNorthStar(star)} />
      ))}
      {LITTLE_DIPPER.map((star, index) => (
        <span key={`little-${index}`} className="sea-star little-dipper" style={fromNorthStar(star)} />
      ))}
    </>
  )
}
